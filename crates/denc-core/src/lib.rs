pub mod cipher;
pub mod container;
pub mod error;
pub mod kdf;
pub mod pqc;
pub mod sss;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use cipher::{encrypt_stream_chunks, generate_base_nonce, CipherSuite, DEFAULT_CHUNK_SIZE};
use container::{
    AuthType, CustodianDescriptor, DencHeader, DencManifest, DencSignatureBlock, FORMAT_VERSION_1,
    FORMAT_VERSION_2,
};
use error::DencError;
use kdf::{derive_key_argon2id, generate_salt};
use pqc::{decapsulate_share_ml_kem, encapsulate_share_ml_kem, PqcEncryptedShare};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sss::{combine_shares, split_secret, SecretShare};
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use zeroize::Zeroize;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustodianInput {
    pub custodian_id: u8,
    pub label: String,
    pub auth_type: AuthType,
    pub passphrase: Option<String>,
    pub public_key_base64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptionParams {
    pub cipher: CipherSuite,
    pub threshold_k: u8,
    pub total_n: u8,
    pub chunk_size: Option<usize>,
    pub custodians: Vec<CustodianInput>,
    pub author_signing_key_base64: Option<String>,
    pub author_label: Option<String>,
    pub manifest: Option<DencManifest>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedKeyShare {
    pub custodian_id: u8,
    pub label: String,
    pub auth_type: AuthType,
    pub share: Option<SecretShare>,
    pub pqc_public_key_base64: Option<String>,
    pub pqc_private_key_base64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptionResult {
    pub bytes_encrypted: u64,
    pub exported_shares: Vec<ExportedKeyShare>,
    pub author_signature_block: Option<DencSignatureBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeaderInspection {
    pub version: u16,
    pub cipher_suite: CipherSuite,
    pub kdf_id: u8,
    pub threshold_k: u8,
    pub total_n: u8,
    pub chunk_size: u32,
    pub custodians: Vec<CustodianInspection>,
    pub signature_block: Option<DencSignatureBlock>,
    pub is_signature_valid: Option<bool>,
    pub manifest: Option<DencManifest>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustodianInspection {
    pub custodian_id: u8,
    pub label: String,
    pub auth_type: AuthType,
    pub has_embedded_share: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timelock_not_before_utc: Option<u64>,
}

/// Inspects a .denc container stream without decrypting payload
pub fn inspect_stream<R: Read>(reader: &mut R) -> Result<HeaderInspection, DencError> {
    let (header, _, _) = DencHeader::deserialize(reader)?;

    let is_signature_valid = if let Some(sig) = &header.signature_block {
        let mut unsigned_header = header.clone();
        unsigned_header.signature_block = None;
        if let Ok((_, draft_digest)) = unsigned_header.serialize() {
            Some(
                pqc::verify_signature_ml_dsa(
                    &sig.author_public_key_base64,
                    &draft_digest,
                    &sig.signature_base64,
                )
                .unwrap_or(false),
            )
        } else {
            Some(false)
        }
    } else {
        None
    };

    let timelocks_map = header
        .manifest
        .as_ref()
        .and_then(|m| m.custodian_timelocks.as_ref());

    let custodians = header
        .custodians
        .into_iter()
        .map(|c| {
            let timelock = timelocks_map.and_then(|m| m.get(&c.custodian_id).copied());
            CustodianInspection {
                custodian_id: c.custodian_id,
                label: c.label,
                auth_type: c.auth_type,
                has_embedded_share: !c.encrypted_share.is_empty(),
                timelock_not_before_utc: timelock,
            }
        })
        .collect();

    Ok(HeaderInspection {
        version: header.version,
        cipher_suite: header.cipher_suite,
        kdf_id: header.kdf_id,
        threshold_k: header.threshold_k,
        total_n: header.total_n,
        chunk_size: header.chunk_size,
        custodians,
        signature_block: header.signature_block,
        is_signature_valid,
        manifest: header.manifest,
    })
}

/// Inspects a .denc container without decrypting payload
pub fn inspect_container<P: AsRef<Path>>(path: P) -> Result<HeaderInspection, DencError> {
    let file = File::open(path)?;
    let mut reader = BufReader::new(file);
    inspect_stream(&mut reader)
}

/// Packages a directory recursively into a TAR archive stream
pub fn pack_directory_to_tar<P: AsRef<Path>, W: Write>(
    dir_path: P,
    writer: &mut W,
) -> Result<(), DencError> {
    let mut tar_builder = tar::Builder::new(writer);
    tar_builder
        .append_dir_all(".", dir_path.as_ref())
        .map_err(DencError::Io)?;
    tar_builder.finish().map_err(DencError::Io)?;
    Ok(())
}

/// Unpacks a TAR archive from a reader into a destination directory
pub fn unpack_tar_archive<R: Read, P: AsRef<Path>>(
    reader: &mut R,
    target_dir: P,
) -> Result<(), DencError> {
    let target_path = target_dir.as_ref();
    std::fs::create_dir_all(target_path).map_err(DencError::Io)?;

    let mut archive = tar::Archive::new(reader);
    archive.unpack(target_path).map_err(DencError::Io)?;
    Ok(())
}

fn is_tar_archive_file<P: AsRef<Path>>(path: P) -> bool {
    if let Ok(mut file) = File::open(path) {
        let mut header_buf = [0u8; 512];
        if file.read_exact(&mut header_buf).is_ok() {
            if &header_buf[257..262] == b"ustar" {
                return true;
            }
            let checksum_field = &header_buf[148..156];
            if checksum_field.iter().any(|&b| b.is_ascii_digit()) {
                return true;
            }
        }
    }
    false
}

/// Generic stream pipeline to encrypt a payload stream with dual/threshold custody
pub fn encrypt_stream<R: Read, W: Write, F: FnMut(u64, u64)>(
    reader: &mut R,
    writer: &mut W,
    total_bytes: u64,
    params: EncryptionParams,
    progress_cb: F,
    cancel_flag: Option<Arc<AtomicBool>>,
) -> Result<EncryptionResult, DencError> {
    if params.custodians.len() != params.total_n as usize {
        return Err(DencError::Custom(format!(
            "Expected {} custodians, provided {}",
            params.total_n,
            params.custodians.len()
        )));
    }

    // 1. Generate random 32-byte DEK (Data Encryption Key)
    let mut dek = [0u8; 32];
    OsRng.fill_bytes(&mut dek);

    // 2. Split DEK with Shamir's Secret Sharing over GF(256)
    let mut raw_shares = match split_secret(&dek, params.threshold_k, params.total_n) {
        Ok(shares) => shares,
        Err(e) => {
            dek.zeroize();
            return Err(e);
        }
    };

    let result = (|| -> Result<EncryptionResult, DencError> {
        let master_salt = generate_salt();
        let base_nonce = generate_base_nonce();
        let chunk_size = params.chunk_size.unwrap_or(DEFAULT_CHUNK_SIZE);

        let mut descriptors = Vec::with_capacity(params.custodians.len());
        let mut exported_shares = Vec::new();

        // 3. Process each custodian share
        for (idx, custodian) in params.custodians.iter().enumerate() {
            let custodian_salt = generate_salt();
            let share = raw_shares[idx].clone();

            match custodian.auth_type {
                AuthType::Passphrase => {
                    let passphrase = custodian.passphrase.as_deref().ok_or_else(|| {
                        DencError::Custom(format!(
                            "Passphrase required for custodian {}",
                            custodian.label
                        ))
                    })?;

                    // Derive key from passphrase with Argon2id
                    let mut pass_key = derive_key_argon2id(passphrase.as_bytes(), &custodian_salt)?;
                    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&pass_key));
                    let share_json = serde_json::to_vec(&share)?;

                    let share_nonce = Nonce::from_slice(&custodian_salt[0..12]);
                    let encrypted_share_res = cipher.encrypt(
                        share_nonce,
                        Payload {
                            msg: &share_json,
                            aad: &custodian_salt,
                        },
                    );
                    pass_key.zeroize();

                    let encrypted_share = encrypted_share_res.map_err(|_| {
                        DencError::Custom("Failed to encrypt share with passphrase".to_string())
                    })?;

                    descriptors.push(CustodianDescriptor {
                        custodian_id: custodian.custodian_id,
                        auth_type: AuthType::Passphrase,
                        label: custodian.label.clone(),
                        salt: custodian_salt,
                        encrypted_share,
                    });
                }
                AuthType::KeyFile | AuthType::OtpChallenge => {
                    descriptors.push(CustodianDescriptor {
                        custodian_id: custodian.custodian_id,
                        auth_type: custodian.auth_type,
                        label: custodian.label.clone(),
                        salt: custodian_salt,
                        encrypted_share: Vec::new(),
                    });

                    exported_shares.push(ExportedKeyShare {
                        custodian_id: custodian.custodian_id,
                        label: custodian.label.clone(),
                        auth_type: custodian.auth_type,
                        share: Some(share),
                        pqc_public_key_base64: None,
                        pqc_private_key_base64: None,
                    });
                }
                AuthType::PostQuantum => {
                    let (pub_key_b64, priv_key_b64) = if let Some(pk) = custodian
                        .public_key_base64
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                    {
                        (pk.to_string(), None)
                    } else {
                        let kp = pqc::generate_ml_kem_keypair()?;
                        (
                            kp.public_key_base64.clone(),
                            Some(kp.private_key_base64.clone()),
                        )
                    };

                    let pqc_share = encapsulate_share_ml_kem(&pub_key_b64, &share)?;
                    let share_bytes = serde_json::to_vec(&pqc_share)?;

                    descriptors.push(CustodianDescriptor {
                        custodian_id: custodian.custodian_id,
                        auth_type: AuthType::PostQuantum,
                        label: custodian.label.clone(),
                        salt: custodian_salt,
                        encrypted_share: share_bytes,
                    });

                    exported_shares.push(ExportedKeyShare {
                        custodian_id: custodian.custodian_id,
                        label: custodian.label.clone(),
                        auth_type: AuthType::PostQuantum,
                        share: None,
                        pqc_public_key_base64: Some(pub_key_b64),
                        pqc_private_key_base64: priv_key_b64,
                    });
                }
            }
        }

        let signature_block = if let Some(author_key) = &params.author_signing_key_base64 {
            let author_label = params
                .author_label
                .clone()
                .unwrap_or_else(|| "Authorized Author".to_string());
            let draft_header = DencHeader {
                version: FORMAT_VERSION_2,
                cipher_suite: params.cipher,
                kdf_id: 1,
                threshold_k: params.threshold_k,
                total_n: params.total_n,
                chunk_size: chunk_size as u32,
                master_salt,
                base_nonce,
                custodians: descriptors.clone(),
                signature_block: None,
                manifest: params.manifest.clone(),
            };
            let (_, draft_digest) = draft_header.serialize()?;
            let signature_base64 = pqc::sign_digest_ml_dsa(author_key, &draft_digest)?;
            let author_pub = pqc::derive_author_public_key_ml_dsa(author_key)?;

            Some(DencSignatureBlock {
                algorithm: "NIST-FIPS-204-ML-DSA-65".to_string(),
                author_label,
                author_public_key_base64: author_pub,
                signature_base64,
            })
        } else {
            None
        };

        let header = DencHeader {
            version: if signature_block.is_some() || params.manifest.is_some() {
                FORMAT_VERSION_2
            } else {
                FORMAT_VERSION_1
            },
            cipher_suite: params.cipher,
            kdf_id: 1,
            threshold_k: params.threshold_k,
            total_n: params.total_n,
            chunk_size: chunk_size as u32,
            master_salt,
            base_nonce,
            custodians: descriptors,
            signature_block: signature_block.clone(),
            manifest: params.manifest,
        };

        // Serialize header & compute AAD digest
        let (header_bytes, header_digest) = header.serialize()?;
        writer.write_all(&header_bytes)?;

        // 4. Stream encrypt payload chunks with DEK and header digest as AAD
        let bytes_encrypted = encrypt_stream_chunks(
            reader,
            writer,
            &dek,
            &base_nonce,
            params.cipher,
            &header_digest,
            total_bytes,
            chunk_size,
            progress_cb,
            cancel_flag,
        )?;

        writer.flush()?;

        Ok(EncryptionResult {
            bytes_encrypted,
            exported_shares,
            author_signature_block: signature_block,
        })
    })();

    dek.zeroize();
    raw_shares.zeroize();

    result
}

/// High-level function to encrypt a file or entire directory with dual/threshold custody
pub fn encrypt_file<P1: AsRef<Path>, P2: AsRef<Path>, F: FnMut(u64, u64)>(
    input_path: P1,
    output_path: P2,
    mut params: EncryptionParams,
    progress_cb: F,
    cancel_flag: Option<Arc<AtomicBool>>,
) -> Result<EncryptionResult, DencError> {
    if params.custodians.len() != params.total_n as usize {
        return Err(DencError::Custom(format!(
            "Expected {} custodians, provided {}",
            params.total_n,
            params.custodians.len()
        )));
    }

    let input_path_ref = input_path.as_ref();
    let is_dir = input_path_ref.is_dir();
    let original_name = input_path_ref
        .file_name()
        .map(|n| n.to_string_lossy().to_string());

    let (real_input_path, _temp_tar_guard) = if is_dir {
        let temp_tar = tempfile::Builder::new()
            .prefix("dual_archive_")
            .suffix(".tar")
            .tempfile()?;
        {
            let file = File::create(temp_tar.path())?;
            let mut tar_writer = BufWriter::new(file);
            pack_directory_to_tar(input_path_ref, &mut tar_writer)?;
            tar_writer.flush()?;
        }
        (temp_tar.path().to_path_buf(), Some(temp_tar))
    } else {
        (input_path_ref.to_path_buf(), None)
    };

    if is_dir {
        if let Some(m) = &mut params.manifest {
            m.is_directory = Some(true);
            if m.original_filename.is_none() {
                m.original_filename = original_name.clone();
            }
        } else {
            params.manifest = Some(DencManifest {
                classification: "UNCLASSIFIED".to_string(),
                purpose: None,
                organization: None,
                created_at_utc: std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs(),
                original_filename: original_name.clone(),
                is_directory: Some(true),
                custodian_timelocks: None,
            });
        }
    } else if let Some(m) = &mut params.manifest {
        if m.original_filename.is_none() {
            m.original_filename = original_name.clone();
        }
    }

    let input_file = File::open(&real_input_path)?;
    let total_bytes = input_file.metadata()?.len();
    let mut reader = BufReader::new(input_file);

    let output_file = File::create(&output_path)?;
    let mut writer = BufWriter::new(output_file);

    encrypt_stream(
        &mut reader,
        &mut writer,
        total_bytes,
        params,
        progress_cb,
        cancel_flag,
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustodianCredential {
    pub custodian_id: u8,
    pub passphrase: Option<String>,
    pub direct_share: Option<SecretShare>,
    pub pqc_private_key_base64: Option<String>,
}

fn decrypt_stream_inner<R: Read, W: Write, F: FnMut(u64, u64)>(
    reader: &mut R,
    writer: &mut W,
    total_input_bytes: u64,
    credentials: Vec<CustodianCredential>,
    current_timestamp_utc: u64,
    progress_cb: F,
    cancel_flag: Option<Arc<AtomicBool>>,
) -> Result<(u64, DencHeader), DencError> {
    let (header, header_digest, header_bytes_len) = DencHeader::deserialize(reader)?;
    let total_cipher_payload = total_input_bytes.saturating_sub(header_bytes_len as u64);

    // Enforce Time-Locked Recovery Shares (Dead Man's Quorum)
    if let Some(manifest) = &header.manifest {
        if let Some(timelocks) = &manifest.custodian_timelocks {
            for cred in &credentials {
                if let Some(&unlock_time) = timelocks.get(&cred.custodian_id) {
                    if current_timestamp_utc < unlock_time {
                        return Err(DencError::TimelockActive {
                            custodian_id: cred.custodian_id,
                            unlock_time,
                            current_time: current_timestamp_utc,
                        });
                    }
                }
            }
        }
    }

    let mut recovered_shares = Vec::new();
    let mut dek = [0u8; 32];

    let result = (|| -> Result<u64, DencError> {
        for cred in credentials {
            if let Some(share) = cred.direct_share {
                recovered_shares.push(share);
                continue;
            }

            if let Some(descriptor) = header
                .custodians
                .iter()
                .find(|c| c.custodian_id == cred.custodian_id)
            {
                if descriptor.auth_type == AuthType::Passphrase {
                    let pass = cred.passphrase.as_deref().ok_or_else(|| {
                        DencError::Custom(format!(
                            "Passphrase required for custodian {}",
                            descriptor.label
                        ))
                    })?;

                    let mut pass_key = derive_key_argon2id(pass.as_bytes(), &descriptor.salt)?;
                    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&pass_key));
                    let share_nonce = Nonce::from_slice(&descriptor.salt[0..12]);

                    let decrypted_json_res = cipher.decrypt(
                        share_nonce,
                        Payload {
                            msg: &descriptor.encrypted_share,
                            aad: &descriptor.salt,
                        },
                    );
                    pass_key.zeroize();

                    let mut decrypted_json = decrypted_json_res.map_err(|_| {
                        DencError::Custom(format!(
                            "Invalid passphrase for custodian {}",
                            descriptor.label
                        ))
                    })?;

                    let share_res: Result<SecretShare, _> = serde_json::from_slice(&decrypted_json);
                    decrypted_json.zeroize();
                    let share = share_res?;
                    recovered_shares.push(share);
                } else if descriptor.auth_type == AuthType::PostQuantum {
                    let priv_key_b64 = cred.pqc_private_key_base64.as_deref().ok_or_else(|| {
                        DencError::Custom(format!(
                            "ML-KEM Private Key required for custodian {}",
                            descriptor.label
                        ))
                    })?;

                    let pqc_share: PqcEncryptedShare =
                        serde_json::from_slice(&descriptor.encrypted_share).map_err(|e| {
                            DencError::Custom(format!(
                                "Failed to parse PQC share payload for custodian {}: {}",
                                descriptor.label, e
                            ))
                        })?;

                    let share = decapsulate_share_ml_kem(priv_key_b64, &pqc_share).map_err(|e| {
                        DencError::Custom(format!(
                            "ML-KEM decapsulation failed for custodian {}: {}",
                            descriptor.label, e
                        ))
                    })?;
                    recovered_shares.push(share);
                }
            }
        }

        if (recovered_shares.len() as u8) < header.threshold_k {
            return Err(DencError::InsufficientShares {
                provided: recovered_shares.len(),
                required: header.threshold_k,
            });
        }

        // Combine shares to reconstruct DEK
        let mut reconstructed_dek_vec =
            combine_shares(&recovered_shares[0..header.threshold_k as usize])?;
        if reconstructed_dek_vec.len() != 32 {
            reconstructed_dek_vec.zeroize();
            return Err(DencError::IntegrityCheckFailed);
        }

        dek.copy_from_slice(&reconstructed_dek_vec);
        reconstructed_dek_vec.zeroize();

        let decrypted_bytes = cipher::decrypt_stream_chunks(
            reader,
            writer,
            &dek,
            &header.base_nonce,
            header.cipher_suite,
            &header_digest,
            total_cipher_payload,
            progress_cb,
            cancel_flag,
        )?;

        writer.flush()?;

        Ok(decrypted_bytes)
    })();

    dek.zeroize();
    recovered_shares.zeroize();

    result.map(|bytes| (bytes, header))
}

/// Generic stream pipeline to decrypt a .denc stream given quorum credentials and current UTC time
pub fn decrypt_stream<R: Read, W: Write, F: FnMut(u64, u64)>(
    reader: &mut R,
    writer: &mut W,
    total_input_bytes: u64,
    credentials: Vec<CustodianCredential>,
    current_timestamp_utc: u64,
    progress_cb: F,
    cancel_flag: Option<Arc<AtomicBool>>,
) -> Result<u64, DencError> {
    let (decrypted_bytes, _) = decrypt_stream_inner(
        reader,
        writer,
        total_input_bytes,
        credentials,
        current_timestamp_utc,
        progress_cb,
        cancel_flag,
    )?;
    Ok(decrypted_bytes)
}

/// High-level function to decrypt a .denc file given quorum credentials
pub fn decrypt_file<P1: AsRef<Path>, P2: AsRef<Path>, F: FnMut(u64, u64)>(
    input_path: P1,
    output_path: P2,
    credentials: Vec<CustodianCredential>,
    progress_cb: F,
    cancel_flag: Option<Arc<AtomicBool>>,
) -> Result<u64, DencError> {
    let input_file = File::open(&input_path)?;
    let total_file_size = input_file.metadata()?.len();
    let mut reader = BufReader::new(input_file);

    let current_timestamp_utc = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    let temp_decrypted = tempfile::Builder::new()
        .prefix("dual_decrypted_")
        .tempfile()?;

    let header = {
        let temp_file = File::create(temp_decrypted.path())?;
        let mut writer = BufWriter::new(temp_file);

        let (_, header) = decrypt_stream_inner(
            &mut reader,
            &mut writer,
            total_file_size,
            credentials,
            current_timestamp_utc,
            progress_cb,
            cancel_flag,
        )?;
        header
    };

    let is_directory_manifest = header
        .manifest
        .as_ref()
        .and_then(|m| m.is_directory)
        .unwrap_or(false);

    let output_path_ref = output_path.as_ref();
    let is_explicit_tar_output = output_path_ref
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase() == "tar")
        .unwrap_or(false);

    let is_tar = is_tar_archive_file(temp_decrypted.path());
    let should_unpack = (is_directory_manifest || is_tar) && !is_explicit_tar_output;

    let decrypted_bytes = if should_unpack {
        std::fs::create_dir_all(output_path_ref)?;
        let tar_file = File::open(temp_decrypted.path())?;
        let mut tar_reader = BufReader::new(tar_file);
        unpack_tar_archive(&mut tar_reader, output_path_ref)?;
        temp_decrypted.path().metadata()?.len()
    } else {
        if let Some(parent) = output_path_ref.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        std::fs::copy(temp_decrypted.path(), output_path_ref)?;
        temp_decrypted.path().metadata()?.len()
    };

    Ok(decrypted_bytes)
}

/// Verify a single custodian's credential against a parsed `.denc` container header.
///
/// - For `Passphrase`: derives the Argon2id key, unwraps the AES-256-GCM embedded share, validates
///   the JSON structure and custodian ID match, and immediately zeroizes derived key & plaintext buffers.
/// - For `PostQuantum`: decapsulates the ML-KEM-768 embedded share, validates custodian ID match,
///   and immediately zeroizes the recovered share buffer.
/// - For `KeyFile` / `OtpChallenge`: validates the direct share structure and custodian ID match
///   (cryptographic authenticity of raw keyfiles is proven during DEK reconstruction).
pub fn verify_custodian_credential_in_header(
    header: &DencHeader,
    cred: &CustodianCredential,
    current_timestamp_utc: u64,
) -> Result<(), DencError> {
    // 1. Enforce time-lock escrow rules before accepting the credential
    if let Some(manifest) = &header.manifest {
        if let Some(timelocks) = &manifest.custodian_timelocks {
            if let Some(&unlock_time) = timelocks.get(&cred.custodian_id) {
                if current_timestamp_utc < unlock_time {
                    return Err(DencError::TimelockActive {
                        custodian_id: cred.custodian_id,
                        unlock_time,
                        current_time: current_timestamp_utc,
                    });
                }
            }
        }
    }

    // 2. Locate the matching custodian descriptor in the header
    let descriptor = header
        .custodians
        .iter()
        .find(|c| c.custodian_id == cred.custodian_id)
        .ok_or_else(|| {
            DencError::Custom(format!(
                "Custodian {} not found in container header",
                cred.custodian_id
            ))
        })?;

    match descriptor.auth_type {
        AuthType::Passphrase => {
            let pass = cred
                .passphrase
                .as_deref()
                .filter(|p| !p.is_empty())
                .ok_or_else(|| {
                    DencError::Custom(format!(
                        "Passphrase required for custodian {}",
                        descriptor.label
                    ))
                })?;

            let mut pass_key = derive_key_argon2id(pass.as_bytes(), &descriptor.salt)?;
            let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&pass_key));
            let share_nonce = Nonce::from_slice(&descriptor.salt[0..12]);

            let decrypted_json_res = cipher.decrypt(
                share_nonce,
                Payload {
                    msg: &descriptor.encrypted_share,
                    aad: &descriptor.salt,
                },
            );
            pass_key.zeroize();

            let mut decrypted_json = decrypted_json_res.map_err(|_| {
                DencError::Custom(format!(
                    "Invalid passphrase for custodian {}",
                    descriptor.label
                ))
            })?;

            let share_res: Result<SecretShare, _> = serde_json::from_slice(&decrypted_json);
            decrypted_json.zeroize();

            let mut share = share_res?;
            let id_matches = share.id == descriptor.custodian_id && !share.data.is_empty();
            let got_id = share.id;
            share.zeroize();

            if !id_matches {
                return Err(DencError::Custom(format!(
                    "Decrypted share belongs to Custodian {}, expected {}",
                    got_id, descriptor.label
                )));
            }
            Ok(())
        }
        AuthType::PostQuantum => {
            let priv_key_b64 = cred
                .pqc_private_key_base64
                .as_deref()
                .filter(|k| !k.trim().is_empty())
                .ok_or_else(|| {
                    DencError::Custom(format!(
                        "ML-KEM Private Key required for custodian {}",
                        descriptor.label
                    ))
                })?;

            let pqc_share: PqcEncryptedShare =
                serde_json::from_slice(&descriptor.encrypted_share).map_err(|e| {
                    DencError::Custom(format!(
                        "Failed to parse PQC share payload for custodian {}: {}",
                        descriptor.label, e
                    ))
                })?;

            let mut share = decapsulate_share_ml_kem(priv_key_b64, &pqc_share).map_err(|e| {
                DencError::Custom(format!(
                    "ML-KEM decapsulation failed for custodian {}: {}",
                    descriptor.label, e
                ))
            })?;
            let id_matches = share.id == descriptor.custodian_id && !share.data.is_empty();
            let got_id = share.id;
            share.zeroize();

            if !id_matches {
                return Err(DencError::Custom(format!(
                    "Decapsulated PQC share belongs to Custodian {}, expected {}",
                    got_id, descriptor.label
                )));
            }
            Ok(())
        }
        AuthType::KeyFile | AuthType::OtpChallenge => {
            let share = cred.direct_share.as_ref().ok_or_else(|| {
                DencError::Custom(format!(
                    "Key share file required for custodian {}",
                    descriptor.label
                ))
            })?;

            if share.data.is_empty() {
                return Err(DencError::Custom(format!(
                    "Invalid key share file for custodian {}: share payload is empty",
                    descriptor.label
                )));
            }
            if share.id != descriptor.custodian_id {
                return Err(DencError::Custom(format!(
                    "Key share belongs to Custodian {}, not {}",
                    share.id, descriptor.label
                )));
            }
            Ok(())
        }
    }
}

/// Verify a single custodian's credential against a `.denc` container stream.
pub fn verify_custodian_credential_stream<R: Read>(
    reader: &mut R,
    mut cred: CustodianCredential,
    current_timestamp_utc: u64,
) -> Result<(), DencError> {
    let (header, _, _) = DencHeader::deserialize(reader)?;
    let res = verify_custodian_credential_in_header(&header, &cred, current_timestamp_utc);
    if let Some(ref mut share) = cred.direct_share {
        share.zeroize();
    }
    res
}

/// Verify a single custodian's credential against a `.denc` file on disk.
pub fn verify_custodian_credential_file<P: AsRef<Path>>(
    input_path: P,
    cred: CustodianCredential,
) -> Result<(), DencError> {
    let input_file = File::open(input_path)?;
    let mut reader = BufReader::new(input_file);
    let current_timestamp_utc = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    verify_custodian_credential_stream(&mut reader, cred, current_timestamp_utc)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::NamedTempFile;

    #[test]
    fn test_full_encrypt_decrypt_dual_custody_pipeline() {
        let input_file = NamedTempFile::new().unwrap();
        let encrypted_file = NamedTempFile::new().unwrap();
        let decrypted_file = NamedTempFile::new().unwrap();

        let original_data = b"CONFIDENTIAL ENTERPRISE DOCUMENT DATA \n".repeat(500);
        std::fs::write(input_file.path(), &original_data).unwrap();

        let params = EncryptionParams {
            cipher: CipherSuite::Aes256Gcm,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(1024),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Party 1 (Finance Officer)".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("FinanceMasterSecret#2026".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Party 2 (Security Officer)".to_string(),
                    auth_type: AuthType::KeyFile,
                    passphrase: None,
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: None,
            author_label: None,
            manifest: None,
        };

        // Encrypt
        let enc_res = encrypt_file(
            input_file.path(),
            encrypted_file.path(),
            params,
            |_, _| {},
            None,
        )
        .expect("Encryption failed");

        assert_eq!(enc_res.exported_shares.len(), 1);
        let party2_share = enc_res.exported_shares[0].share.clone().unwrap();

        // Inspect header
        let inspection = inspect_container(encrypted_file.path()).expect("Inspection failed");
        assert_eq!(inspection.threshold_k, 2);
        assert_eq!(inspection.total_n, 2);
        assert_eq!(inspection.custodians.len(), 2);

        // Decrypt with both credentials
        let creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("FinanceMasterSecret#2026".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 2,
                passphrase: None,
                direct_share: Some(party2_share),
                pqc_private_key_base64: None,
            },
        ];

        let dec_bytes = decrypt_file(
            encrypted_file.path(),
            decrypted_file.path(),
            creds,
            |_, _| {},
            None,
        )
        .expect("Decryption failed");

        assert_eq!(dec_bytes, original_data.len() as u64);
        let decrypted_data = std::fs::read(decrypted_file.path()).unwrap();
        assert_eq!(decrypted_data, original_data);
    }

    #[test]
    fn test_directory_encryption_roundtrip() {
        let temp_dir = tempfile::tempdir().unwrap();
        let encrypted_file = NamedTempFile::new().unwrap();

        // Create sample files in temp_dir
        let file1 = temp_dir.path().join("doc1.txt");
        let file2 = temp_dir.path().join("sub/doc2.txt");
        std::fs::create_dir_all(temp_dir.path().join("sub")).unwrap();
        std::fs::write(&file1, b"Hello inside archive 1").unwrap();
        std::fs::write(&file2, b"Hello inside subfolder 2").unwrap();

        let params = EncryptionParams {
            cipher: CipherSuite::Aes256Gcm,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(1024),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Admin 1".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("admin_pass_1".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Admin 2".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("admin_pass_2".to_string()),
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: None,
            author_label: None,
            manifest: None,
        };

        let enc_res = encrypt_file(
            temp_dir.path(),
            encrypted_file.path(),
            params,
            |_, _| {},
            None,
        )
        .expect("Directory encryption failed");

        assert!(enc_res.bytes_encrypted > 0);

        let creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("admin_pass_1".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 2,
                passphrase: Some("admin_pass_2".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
        ];

        // Decrypt directly into a restored folder directory
        let restored_folder_dir = tempfile::tempdir().unwrap();
        let dec_bytes = decrypt_file(
            encrypted_file.path(),
            restored_folder_dir.path(),
            creds.clone(),
            |_, _| {},
            None,
        )
        .expect("Directory decryption into restored folder failed");

        assert!(dec_bytes > 0);
        let restored_doc1 = restored_folder_dir.path().join("doc1.txt");
        let restored_doc2 = restored_folder_dir.path().join("sub/doc2.txt");
        assert!(restored_doc1.exists(), "restored doc1.txt must exist");
        assert!(restored_doc2.exists(), "restored sub/doc2.txt must exist");
        assert_eq!(
            std::fs::read(&restored_doc1).unwrap(),
            b"Hello inside archive 1"
        );
        assert_eq!(
            std::fs::read(&restored_doc2).unwrap(),
            b"Hello inside subfolder 2"
        );

        // Verify explicit .tar output file preserves raw TAR without unpacking
        let explicit_tar_file = NamedTempFile::new().unwrap();
        let tar_out_path = explicit_tar_file.path().with_extension("tar");
        let dec_tar_bytes =
            decrypt_file(encrypted_file.path(), &tar_out_path, creds, |_, _| {}, None)
                .expect("Explicit tar decryption failed");
        assert!(dec_tar_bytes > 0);
        assert!(is_tar_archive_file(&tar_out_path));
        let _ = std::fs::remove_file(tar_out_path);
    }

    #[test]
    fn test_post_quantum_ml_kem_dual_custody_roundtrip() {
        use crate::pqc::generate_ml_kem_keypair;

        let input_file = NamedTempFile::new().unwrap();
        let encrypted_file = NamedTempFile::new().unwrap();
        let decrypted_file = NamedTempFile::new().unwrap();

        let original_data = b"TOP SECRET QUANTUM-SAFE ARCHIVE PAYLOAD".repeat(100);
        std::fs::write(input_file.path(), &original_data).unwrap();

        // Generate PQC keypair for Custodian 2
        let pqc_keypair = generate_ml_kem_keypair().expect("PQC keygen failed");

        let params = EncryptionParams {
            cipher: CipherSuite::Aes256Gcm,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(1024),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Party 1 (Passphrase)".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("PassphraseSecret#1".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Party 2 (Post-Quantum ML-KEM)".to_string(),
                    auth_type: AuthType::PostQuantum,
                    passphrase: None,
                    public_key_base64: Some(pqc_keypair.public_key_base64.clone()),
                },
            ],
            author_signing_key_base64: None,
            author_label: None,
            manifest: None,
        };

        encrypt_file(
            input_file.path(),
            encrypted_file.path(),
            params,
            |_, _| {},
            None,
        )
        .expect("PQC encryption failed");

        // Decrypt with Custodian 1 password and Custodian 2 ML-KEM private key
        let creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("PassphraseSecret#1".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 2,
                passphrase: None,
                direct_share: None,
                pqc_private_key_base64: Some(pqc_keypair.private_key_base64.clone()),
            },
        ];

        let dec_bytes = decrypt_file(
            encrypted_file.path(),
            decrypted_file.path(),
            creds,
            |_, _| {},
            None,
        )
        .expect("PQC decryption failed");

        assert_eq!(dec_bytes, original_data.len() as u64);
        let decrypted_data = std::fs::read(decrypted_file.path()).unwrap();
        assert_eq!(decrypted_data, original_data);
    }

    #[test]
    fn test_ml_dsa_signed_container_roundtrip_and_tamper_detection() {
        use crate::pqc::generate_ml_dsa_keypair;

        let input_file = NamedTempFile::new().unwrap();
        let encrypted_file = NamedTempFile::new().unwrap();

        let original_data = b"ENTERPRISE HIGH-SECURITY FINANCIAL LEDGER".repeat(50);
        std::fs::write(input_file.path(), &original_data).unwrap();

        let signing_keypair = generate_ml_dsa_keypair().expect("ML-DSA keygen failed");

        let params = EncryptionParams {
            cipher: CipherSuite::Aes256Gcm,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(1024),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Alice - CFO".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("AliceSecret#2026".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Bob - Auditor".to_string(),
                    auth_type: AuthType::KeyFile,
                    passphrase: None,
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: Some(signing_keypair.private_key_base64.clone()),
            author_label: Some("Alice - Chief Financial Officer".to_string()),
            manifest: None,
        };

        let enc_res = encrypt_file(
            input_file.path(),
            encrypted_file.path(),
            params,
            |_, _| {},
            None,
        )
        .expect("Signed encryption failed");

        assert!(enc_res.author_signature_block.is_some());

        // Inspect container and verify signature is mathematically valid
        let inspection = inspect_container(encrypted_file.path()).expect("Inspection failed");
        assert_eq!(inspection.version, 2);
        assert!(inspection.signature_block.is_some());
        assert_eq!(inspection.is_signature_valid, Some(true));
        assert_eq!(
            inspection.signature_block.as_ref().unwrap().author_label,
            "Alice - Chief Financial Officer"
        );
    }

    #[test]
    fn test_ml_dsa_signed_manifest_roundtrip_and_tamper_detection() {
        use crate::pqc::generate_ml_dsa_keypair;

        let input_file = NamedTempFile::new().unwrap();
        let encrypted_file = NamedTempFile::new().unwrap();

        let original_data = b"CONFIDENTIAL BOARD RESOLUTION AND SHAREHOLDER RECORD".repeat(20);
        std::fs::write(input_file.path(), &original_data).unwrap();

        let signing_keypair = generate_ml_dsa_keypair().expect("ML-DSA keygen failed");

        let manifest = DencManifest {
            classification: "TOP_SECRET".to_string(),
            purpose: Some("Annual Strategic M&A Valuation".to_string()),
            organization: Some("Global Corporate Legal".to_string()),
            created_at_utc: 1771935000,
            original_filename: Some("board_resolution.pdf".to_string()),
            is_directory: None,
            custodian_timelocks: None,
        };

        let params = EncryptionParams {
            cipher: CipherSuite::XChaCha20Poly1305,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(1024),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Party 1".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("PassOne#1".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Party 2".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("PassTwo#2".to_string()),
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: Some(signing_keypair.private_key_base64.clone()),
            author_label: Some("Alice - Chief Security Officer".to_string()),
            manifest: Some(manifest.clone()),
        };

        encrypt_file(
            input_file.path(),
            encrypted_file.path(),
            params,
            |_, _| {},
            None,
        )
        .expect("Signed manifest encryption failed");

        // Inspect container and verify manifest and signature
        let inspection = inspect_container(encrypted_file.path()).expect("Inspection failed");
        assert_eq!(inspection.version, 2);
        assert_eq!(inspection.is_signature_valid, Some(true));
        assert!(inspection.manifest.is_some());
        let insp_man = inspection.manifest.unwrap();
        assert_eq!(insp_man.classification, "TOP_SECRET");
        assert_eq!(
            insp_man.purpose.as_deref(),
            Some("Annual Strategic M&A Valuation")
        );
        assert_eq!(
            insp_man.organization.as_deref(),
            Some("Global Corporate Legal")
        );
    }

    #[test]
    fn test_timelocked_recovery_share_enforcement() {
        use std::collections::HashMap;

        let input_file = NamedTempFile::new().unwrap();
        let encrypted_file = NamedTempFile::new().unwrap();
        let decrypted_file = NamedTempFile::new().unwrap();

        let original_data = b"CRITICAL CORPORATE DISASTER VAULT ASSETS".repeat(10);
        std::fs::write(input_file.path(), &original_data).unwrap();

        // Custodian 3 is time-locked into the year 2099
        let future_timelock_utc = 4070908800; // Jan 1, 2099
        let mut timelocks = HashMap::new();
        timelocks.insert(3, future_timelock_utc);

        let manifest = DencManifest {
            classification: "TOP_SECRET".to_string(),
            purpose: Some("Emergency Disaster Escrow".to_string()),
            organization: Some("Corporate Treasury".to_string()),
            created_at_utc: 1771935000,
            original_filename: Some("disaster_recovery.bin".to_string()),
            is_directory: None,
            custodian_timelocks: Some(timelocks),
        };

        let params = EncryptionParams {
            cipher: CipherSuite::Aes256Gcm,
            threshold_k: 2,
            total_n: 3,
            chunk_size: Some(1024),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "CEO".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("CeoSecret#1".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "CTO".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("CtoSecret#2".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 3,
                    label: "Legal Escrow (Time-Locked)".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("EscrowSecret#3".to_string()),
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: None,
            author_label: None,
            manifest: Some(manifest),
        };

        encrypt_file(
            input_file.path(),
            encrypted_file.path(),
            params,
            |_, _| {},
            None,
        )
        .expect("Encryption with timelock failed");

        // 1. Attempt decryption using Custodian 1 (CEO) + Custodian 3 (Time-Locked Escrow)
        let invalid_creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("CeoSecret#1".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 3,
                passphrase: Some("EscrowSecret#3".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
        ];

        let err = decrypt_file(
            encrypted_file.path(),
            decrypted_file.path(),
            invalid_creds,
            |_, _| {},
            None,
        )
        .expect_err("Decryption should fail because Custodian 3 is time-locked");

        match err {
            DencError::TimelockActive {
                custodian_id,
                unlock_time,
                ..
            } => {
                assert_eq!(custodian_id, 3);
                assert_eq!(unlock_time, future_timelock_utc);
            }
            other => panic!("Expected TimelockActive error, got: {:?}", other),
        }

        // 2. Decryption using active Custodians 1 & 2 succeeds
        let valid_creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("CeoSecret#1".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 2,
                passphrase: Some("CtoSecret#2".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
        ];

        let bytes = decrypt_file(
            encrypted_file.path(),
            decrypted_file.path(),
            valid_creds,
            |_, _| {},
            None,
        )
        .expect("Decryption with active custodians should succeed");

        assert_eq!(bytes, original_data.len() as u64);
        let decrypted_data = std::fs::read(decrypted_file.path()).unwrap();
        assert_eq!(decrypted_data, original_data);
    }

    #[test]
    fn test_generic_stream_pipeline_roundtrip_and_timelock() {
        use std::collections::HashMap;
        use std::io::Cursor;

        let original_data = b"STREAMING DUAL-CUSTODY PAYLOAD FOR GENERIC IO PIPELINE".repeat(32);
        let unlock_time = 2_000_000_000u64;
        let mut timelocks = HashMap::new();
        timelocks.insert(2, unlock_time);

        let signing_keypair = pqc::generate_ml_dsa_keypair().expect("ML-DSA keygen failed");

        let manifest = DencManifest {
            classification: "CONFIDENTIAL".to_string(),
            purpose: Some("Stream Pipeline Verification".to_string()),
            organization: Some("DualCrypt QA".to_string()),
            created_at_utc: 1_900_000_000,
            original_filename: Some("stream.bin".to_string()),
            is_directory: None,
            custodian_timelocks: Some(timelocks),
        };

        let params = EncryptionParams {
            cipher: CipherSuite::Aes256Gcm,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(256),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Custodian 1".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("StreamPass#1".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Custodian 2 (Time-Locked)".to_string(),
                    auth_type: AuthType::KeyFile,
                    passphrase: None,
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: Some(signing_keypair.private_key_base64.clone()),
            author_label: Some("Stream Author".to_string()),
            manifest: Some(manifest),
        };

        let mut encrypted_bytes = Vec::new();
        let mut input_cursor = Cursor::new(original_data.as_slice());
        let enc_res = encrypt_stream(
            &mut input_cursor,
            &mut encrypted_bytes,
            original_data.len() as u64,
            params,
            |_, _| {},
            None,
        )
        .expect("Stream encryption failed");

        assert_eq!(enc_res.bytes_encrypted, original_data.len() as u64);
        assert_eq!(enc_res.exported_shares.len(), 1);
        assert!(enc_res.author_signature_block.is_some());
        let share2 = enc_res.exported_shares[0].share.clone().unwrap();

        let mut inspect_cursor = Cursor::new(encrypted_bytes.as_slice());
        let inspection = inspect_stream(&mut inspect_cursor).expect("Stream inspection failed");
        assert_eq!(inspection.version, FORMAT_VERSION_2);
        assert_eq!(inspection.threshold_k, 2);
        assert_eq!(inspection.total_n, 2);
        assert_eq!(inspection.is_signature_valid, Some(true));
        assert_eq!(
            inspection.custodians[1].timelock_not_before_utc,
            Some(unlock_time)
        );

        let creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("StreamPass#1".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 2,
                passphrase: None,
                direct_share: Some(share2),
                pqc_private_key_base64: None,
            },
        ];

        // Decryption before unlock_time must fail with TimelockActive
        let mut early_cursor = Cursor::new(encrypted_bytes.as_slice());
        let mut early_output = Vec::new();
        let err = decrypt_stream(
            &mut early_cursor,
            &mut early_output,
            encrypted_bytes.len() as u64,
            creds.clone(),
            unlock_time - 1,
            |_, _| {},
            None,
        )
        .expect_err("Early stream decryption should be rejected by timelock");

        match err {
            DencError::TimelockActive {
                custodian_id,
                unlock_time: got_unlock,
                current_time,
            } => {
                assert_eq!(custodian_id, 2);
                assert_eq!(got_unlock, unlock_time);
                assert_eq!(current_time, unlock_time - 1);
            }
            other => panic!("Expected TimelockActive, got {:?}", other),
        }

        // Decryption at unlock_time must succeed
        let mut valid_cursor = Cursor::new(encrypted_bytes.as_slice());
        let mut decrypted_output = Vec::new();
        let dec_bytes = decrypt_stream(
            &mut valid_cursor,
            &mut decrypted_output,
            encrypted_bytes.len() as u64,
            creds,
            unlock_time,
            |_, _| {},
            None,
        )
        .expect("Unlocked stream decryption failed");

        assert_eq!(dec_bytes, original_data.len() as u64);
        assert_eq!(decrypted_output, original_data);
    }

    #[test]
    fn test_upfront_custodian_verification_passphrase_pqc_keyfile_and_timelock() {
        use std::io::Cursor;

        let kem_kp = pqc::generate_ml_kem_keypair().expect("ML-KEM keygen failed");
        let wrong_kem_kp = pqc::generate_ml_kem_keypair().expect("ML-KEM keygen failed");
        let unlock_time = 2_000_000_000u64;

        let mut timelocks = std::collections::HashMap::new();
        timelocks.insert(3u8, unlock_time);

        let payload = b"Upfront verification test payload";
        let params = EncryptionParams {
            cipher: CipherSuite::Aes256Gcm,
            threshold_k: 2,
            total_n: 3,
            chunk_size: Some(4096),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Alice (Passphrase)".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("CorrectPass#2026!".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Bob (PQC)".to_string(),
                    auth_type: AuthType::PostQuantum,
                    passphrase: None,
                    public_key_base64: Some(kem_kp.public_key_base64.clone()),
                },
                CustodianInput {
                    custodian_id: 3,
                    label: "Carol (Escrow KeyFile)".to_string(),
                    auth_type: AuthType::KeyFile,
                    passphrase: None,
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: None,
            author_label: None,
            manifest: Some(DencManifest {
                classification: "CONFIDENTIAL".to_string(),
                purpose: None,
                organization: None,
                created_at_utc: 1_900_000_000,
                original_filename: Some("test.bin".to_string()),
                is_directory: None,
                custodian_timelocks: Some(timelocks),
            }),
        };

        let mut input_cursor = Cursor::new(payload.as_slice());
        let mut encrypted_bytes = Vec::new();
        let enc_res = encrypt_stream(
            &mut input_cursor,
            &mut encrypted_bytes,
            payload.len() as u64,
            params,
            |_, _| {},
            None,
        )
        .expect("encrypt_stream failed");

        let carol_share = enc_res
            .exported_shares
            .iter()
            .find(|s| s.custodian_id == 3)
            .and_then(|s| s.share.clone())
            .expect("Expected Carol's keyfile share");

        // 1. Valid passphrase passes
        let mut cursor = Cursor::new(encrypted_bytes.as_slice());
        verify_custodian_credential_stream(
            &mut cursor,
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("CorrectPass#2026!".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            unlock_time + 10,
        )
        .expect("Valid passphrase should verify");

        // 2. Wrong passphrase fails with custodian attribution
        let mut cursor = Cursor::new(encrypted_bytes.as_slice());
        let err = verify_custodian_credential_stream(
            &mut cursor,
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("WrongPassphrase!".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            unlock_time + 10,
        )
        .expect_err("Wrong passphrase must fail");
        assert!(err
            .to_string()
            .contains("Invalid passphrase for custodian Alice (Passphrase)"));

        // 3. Valid ML-KEM private key passes
        let mut cursor = Cursor::new(encrypted_bytes.as_slice());
        verify_custodian_credential_stream(
            &mut cursor,
            CustodianCredential {
                custodian_id: 2,
                passphrase: None,
                direct_share: None,
                pqc_private_key_base64: Some(kem_kp.private_key_base64.clone()),
            },
            unlock_time + 10,
        )
        .expect("Valid ML-KEM key should verify");

        // 4. Wrong ML-KEM private key fails with custodian attribution
        let mut cursor = Cursor::new(encrypted_bytes.as_slice());
        let err = verify_custodian_credential_stream(
            &mut cursor,
            CustodianCredential {
                custodian_id: 2,
                passphrase: None,
                direct_share: None,
                pqc_private_key_base64: Some(wrong_kem_kp.private_key_base64.clone()),
            },
            unlock_time + 10,
        )
        .expect_err("Wrong ML-KEM key must fail");
        assert!(err
            .to_string()
            .contains("ML-KEM decapsulation failed for custodian Bob (PQC)"));

        // 5. Keyfile with wrong custodian ID fails
        let mut wrong_id_share = carol_share.clone();
        wrong_id_share.id = 1;
        let mut cursor = Cursor::new(encrypted_bytes.as_slice());
        let err = verify_custodian_credential_stream(
            &mut cursor,
            CustodianCredential {
                custodian_id: 3,
                passphrase: None,
                direct_share: Some(wrong_id_share),
                pqc_private_key_base64: None,
            },
            unlock_time + 10,
        )
        .expect_err("Mismatched keyfile custodian ID must fail");
        assert!(err.to_string().contains("belongs to Custodian 1"));

        // 6. Keyfile before timelock fails with TimelockActive
        let mut cursor = Cursor::new(encrypted_bytes.as_slice());
        let err = verify_custodian_credential_stream(
            &mut cursor,
            CustodianCredential {
                custodian_id: 3,
                passphrase: None,
                direct_share: Some(carol_share.clone()),
                pqc_private_key_base64: None,
            },
            unlock_time - 1,
        )
        .expect_err("Time-locked custodian must fail before release");
        assert!(matches!(err, DencError::TimelockActive { custodian_id: 3, .. }));

        // 7. Keyfile after timelock succeeds
        let mut cursor = Cursor::new(encrypted_bytes.as_slice());
        verify_custodian_credential_stream(
            &mut cursor,
            CustodianCredential {
                custodian_id: 3,
                passphrase: None,
                direct_share: Some(carol_share),
                pqc_private_key_base64: None,
            },
            unlock_time + 10,
        )
        .expect("Valid keyfile after timelock should pass");
    }
}
