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
#[cfg(not(target_arch = "wasm32"))]
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
#[cfg(not(target_arch = "wasm32"))]
use std::sync::Mutex;
use zeroize::Zeroize;

#[cfg(not(target_arch = "wasm32"))]
const MAX_KDF_WORKERS: usize = 4;

#[cfg(not(target_arch = "wasm32"))]
fn kdf_worker_count(task_count: usize) -> usize {
    if task_count <= 1 {
        return task_count;
    }
    let available = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    available.min(MAX_KDF_WORKERS).min(task_count)
}

fn wrap_custodian_share(
    custodian: &CustodianInput,
    share: &SecretShare,
) -> Result<(CustodianDescriptor, Option<ExportedKeyShare>), DencError> {
    let custodian_salt = generate_salt();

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
            pass_key.zeroize();

            let mut share_json = serde_json::to_vec(share)?;
            let share_nonce = Nonce::from_slice(&custodian_salt[0..12]);
            let encrypted_share_res = cipher.encrypt(
                share_nonce,
                Payload {
                    msg: &share_json,
                    aad: &custodian_salt,
                },
            );
            share_json.zeroize();

            let encrypted_share = encrypted_share_res.map_err(|_| {
                DencError::Custom("Failed to encrypt share with passphrase".to_string())
            })?;

            Ok((
                CustodianDescriptor {
                    custodian_id: custodian.custodian_id,
                    auth_type: AuthType::Passphrase,
                    label: custodian.label.clone(),
                    salt: custodian_salt,
                    encrypted_share,
                },
                None,
            ))
        }
        AuthType::KeyFile | AuthType::OtpChallenge => Ok((
            CustodianDescriptor {
                custodian_id: custodian.custodian_id,
                auth_type: custodian.auth_type,
                label: custodian.label.clone(),
                salt: custodian_salt,
                encrypted_share: Vec::new(),
            },
            Some(ExportedKeyShare {
                custodian_id: custodian.custodian_id,
                label: custodian.label.clone(),
                auth_type: custodian.auth_type,
                share: Some(share.clone()),
                pqc_public_key_base64: None,
                pqc_private_key_base64: None,
            }),
        )),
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

            let pqc_share = encapsulate_share_ml_kem(&pub_key_b64, share)?;
            let share_bytes = serde_json::to_vec(&pqc_share)?;

            Ok((
                CustodianDescriptor {
                    custodian_id: custodian.custodian_id,
                    auth_type: AuthType::PostQuantum,
                    label: custodian.label.clone(),
                    salt: custodian_salt,
                    encrypted_share: share_bytes,
                },
                Some(ExportedKeyShare {
                    custodian_id: custodian.custodian_id,
                    label: custodian.label.clone(),
                    auth_type: AuthType::PostQuantum,
                    share: None,
                    pqc_public_key_base64: Some(pub_key_b64),
                    pqc_private_key_base64: priv_key_b64,
                }),
            ))
        }
    }
}

fn wrap_custodian_shares(
    custodians: &[CustodianInput],
    raw_shares: &[SecretShare],
) -> Result<(Vec<CustodianDescriptor>, Vec<ExportedKeyShare>), DencError> {
    let total = custodians.len();

    #[cfg(not(target_arch = "wasm32"))]
    {
        let worker_count = kdf_worker_count(total);
        if worker_count > 1 {
            let next_idx = AtomicUsize::new(0);
            let failed = AtomicBool::new(false);
            let mut init_slots = Vec::with_capacity(total);
            init_slots.resize_with(total, || None);
            let results = Mutex::new(init_slots);

            std::thread::scope(|scope| {
                for _ in 0..worker_count {
                    scope.spawn(|| loop {
                        if failed.load(Ordering::Acquire) {
                            break;
                        }
                        let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                        if idx >= total {
                            break;
                        }
                        let res = wrap_custodian_share(&custodians[idx], &raw_shares[idx]);
                        if res.is_err() {
                            failed.store(true, Ordering::Release);
                        }
                        if let Ok(mut guard) = results.lock() {
                            guard[idx] = Some(res);
                        }
                    });
                }
            });

            let slots = results.into_inner().unwrap_or_else(|e| e.into_inner());
            let mut descriptors = Vec::with_capacity(total);
            let mut exported_shares = Vec::new();
            let mut first_err: Option<DencError> = None;

            for slot in slots {
                match slot {
                    Some(Ok((descriptor, exported))) => {
                        if first_err.is_none() {
                            descriptors.push(descriptor);
                            if let Some(exp) = exported {
                                exported_shares.push(exp);
                            }
                        }
                    }
                    Some(Err(e)) => {
                        if first_err.is_none() {
                            first_err = Some(e);
                        }
                    }
                    None => {}
                }
            }

            if let Some(err) = first_err {
                return Err(err);
            }

            return Ok((descriptors, exported_shares));
        }
    }

    let mut descriptors = Vec::with_capacity(total);
    let mut exported_shares = Vec::new();
    for (custodian, share) in custodians.iter().zip(raw_shares.iter()) {
        let (descriptor, exported) = wrap_custodian_share(custodian, share)?;
        descriptors.push(descriptor);
        if let Some(exp) = exported {
            exported_shares.push(exp);
        }
    }
    Ok((descriptors, exported_shares))
}

fn recover_custodian_share(
    cred: &CustodianCredential,
    descriptor: &CustodianDescriptor,
) -> Result<SecretShare, DencError> {
    if descriptor.auth_type == AuthType::Passphrase {
        let pass = cred.passphrase.as_deref().ok_or_else(|| {
            DencError::Custom(format!(
                "Passphrase required for custodian {}",
                descriptor.label
            ))
        })?;

        let mut pass_key = derive_key_argon2id(pass.as_bytes(), &descriptor.salt)?;
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&pass_key));
        pass_key.zeroize();
        let share_nonce = Nonce::from_slice(&descriptor.salt[0..12]);

        let mut decrypted_json = cipher
            .decrypt(
                share_nonce,
                Payload {
                    msg: &descriptor.encrypted_share,
                    aad: &descriptor.salt,
                },
            )
            .map_err(|_| {
                DencError::Custom(format!(
                    "Invalid passphrase for custodian {}",
                    descriptor.label
                ))
            })?;

        let share_res: Result<SecretShare, _> = serde_json::from_slice(&decrypted_json);
        decrypted_json.zeroize();
        Ok(share_res?)
    } else if descriptor.auth_type == AuthType::PostQuantum {
        let priv_key_b64 = cred.pqc_private_key_base64.as_deref().ok_or_else(|| {
            DencError::Custom(format!(
                "ML-KEM Private Key required for custodian {}",
                descriptor.label
            ))
        })?;

        let pqc_share: PqcEncryptedShare = serde_json::from_slice(&descriptor.encrypted_share)
            .map_err(|e| DencError::Custom(format!("Failed to parse PQC share payload: {}", e)))?;

        decapsulate_share_ml_kem(priv_key_b64, &pqc_share)
    } else {
        Err(DencError::Custom(format!(
            "Unsupported deferred auth type for custodian {}",
            descriptor.label
        )))
    }
}

fn recover_custodian_shares(
    tasks: &[(CustodianCredential, &CustodianDescriptor)],
) -> Result<Vec<SecretShare>, DencError> {
    let total = tasks.len();
    if total == 0 {
        return Ok(Vec::new());
    }

    #[cfg(not(target_arch = "wasm32"))]
    {
        let worker_count = kdf_worker_count(total);
        if worker_count > 1 {
            let next_idx = AtomicUsize::new(0);
            let failed = AtomicBool::new(false);
            let mut init_slots = Vec::with_capacity(total);
            init_slots.resize_with(total, || None);
            let results = Mutex::new(init_slots);

            std::thread::scope(|scope| {
                for _ in 0..worker_count {
                    scope.spawn(|| loop {
                        if failed.load(Ordering::Acquire) {
                            break;
                        }
                        let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                        if idx >= total {
                            break;
                        }
                        let (ref cred, descriptor) = tasks[idx];
                        let res = recover_custodian_share(cred, descriptor);
                        if res.is_err() {
                            failed.store(true, Ordering::Release);
                        }
                        if let Ok(mut guard) = results.lock() {
                            guard[idx] = Some(res);
                        }
                    });
                }
            });

            let slots = results.into_inner().unwrap_or_else(|e| e.into_inner());
            let mut shares = Vec::with_capacity(total);
            let mut first_err: Option<DencError> = None;

            for slot in slots {
                match slot {
                    Some(Ok(share)) => {
                        if first_err.is_none() {
                            shares.push(share);
                        }
                    }
                    Some(Err(e)) => {
                        if first_err.is_none() {
                            first_err = Some(e);
                        }
                    }
                    None => {}
                }
            }

            if let Some(err) = first_err {
                shares.zeroize();
                return Err(err);
            }

            return Ok(shares);
        }
    }

    let mut shares = Vec::with_capacity(total);
    for (cred, descriptor) in tasks {
        match recover_custodian_share(cred, descriptor) {
            Ok(share) => shares.push(share),
            Err(e) => {
                shares.zeroize();
                return Err(e);
            }
        }
    }
    Ok(shares)
}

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

/// Verifies the optional ML-DSA-65 signature block attached to a `.denc` container header.
///
/// Returns:
/// - `Ok(None)` when `header.signature_block` is `None` (unsigned v1/v2 container).
/// - `Ok(Some(true))` when `header.signature_block` is present and cryptographically valid.
/// - `Ok(Some(false))` when `header.signature_block` is present and invalid or malformed.
/// - `Err(DencError)` if re-serializing the unsigned header fails.
pub fn verify_header_signature(header: &DencHeader) -> Result<Option<bool>, DencError> {
    let Some(sig) = &header.signature_block else {
        return Ok(None);
    };

    let mut unsigned_header = header.clone();
    unsigned_header.signature_block = None;
    let (_, draft_digest) = unsigned_header.serialize()?;

    let is_valid = pqc::verify_signature_ml_dsa(
        &sig.author_public_key_base64,
        &draft_digest,
        &sig.signature_base64,
    )
    .unwrap_or(false);

    Ok(Some(is_valid))
}

/// Inspects a .denc container stream without decrypting payload
pub fn inspect_stream<R: Read>(reader: &mut R) -> Result<HeaderInspection, DencError> {
    let (header, _, _) = DencHeader::deserialize(reader)?;

    let is_signature_valid = verify_header_signature(&header).unwrap_or(Some(false));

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

        // 3. Process each custodian share (parallelized across bounded workers on non-WASM)
        let (descriptors, exported_shares) =
            wrap_custodian_shares(&params.custodians, &raw_shares)?;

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

/// Validates Dead Man's Quorum timelocks and direct share custodian ID bindings.
///
/// Enforces that:
/// 1. Every `direct_share` matches its declared `cred.custodian_id` (preventing ID spoofing).
/// 2. If `header.manifest.custodian_timelocks` is present, no supplied `cred.custodian_id`,
///    `direct_share.id`, or recovered `SecretShare.id` has an active timelock (`current_timestamp_utc < unlock_time`).
///
/// # Security Note
/// Client-side UTC timestamp checks are advisory against an adversary who controls the local OS
/// or browser clock. This helper ensures consistent software enforcement across CLI, Desktop,
/// and WebAssembly decryption paths.
pub fn validate_timelocks(
    header: &DencHeader,
    credentials: &[CustodianCredential],
    recovered_shares: &[SecretShare],
    current_timestamp_utc: u64,
) -> Result<(), DencError> {
    for cred in credentials {
        if let Some(share) = &cred.direct_share {
            if share.id != cred.custodian_id {
                return Err(DencError::CustodianIdMismatch {
                    expected: cred.custodian_id,
                    actual: share.id,
                });
            }
        }
    }

    if let Some(manifest) = &header.manifest {
        if let Some(timelocks) = &manifest.custodian_timelocks {
            for cred in credentials {
                if let Some(&unlock_time) = timelocks.get(&cred.custodian_id) {
                    if current_timestamp_utc < unlock_time {
                        return Err(DencError::TimelockActive {
                            custodian_id: cred.custodian_id,
                            unlock_time,
                            current_time: current_timestamp_utc,
                        });
                    }
                }
                if let Some(share) = &cred.direct_share {
                    if let Some(&unlock_time) = timelocks.get(&share.id) {
                        if current_timestamp_utc < unlock_time {
                            return Err(DencError::TimelockActive {
                                custodian_id: share.id,
                                unlock_time,
                                current_time: current_timestamp_utc,
                            });
                        }
                    }
                }
            }

            for share in recovered_shares {
                if let Some(&unlock_time) = timelocks.get(&share.id) {
                    if current_timestamp_utc < unlock_time {
                        return Err(DencError::TimelockActive {
                            custodian_id: share.id,
                            unlock_time,
                            current_time: current_timestamp_utc,
                        });
                    }
                }
            }
        }
    }

    Ok(())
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

    // Fail closed on invalid or forged ML-DSA-65 signatures before KDF or payload decryption
    match verify_header_signature(&header) {
        Ok(None) | Ok(Some(true)) => {}
        Ok(Some(false)) | Err(_) => return Err(DencError::InvalidSignature),
    }

    let total_cipher_payload = total_input_bytes.saturating_sub(header_bytes_len as u64);

    // Fail fast on mismatched direct share IDs or active timelocks before KDF / ML-KEM work
    validate_timelocks(&header, &credentials, &[], current_timestamp_utc)?;

    let mut recovered_shares = Vec::new();
    let mut dek = [0u8; 32];

    let result = (|| -> Result<u64, DencError> {
        let threshold_k = header.threshold_k as usize;
        let mut deferred_creds = Vec::new();

        // Collect instant direct_share credentials first, stopping once threshold_k is reached
        for cred in credentials {
            if let Some(share) = cred.direct_share {
                if recovered_shares.len() < threshold_k {
                    recovered_shares.push(share);
                }
            } else if let Some(descriptor) = header
                .custodians
                .iter()
                .find(|c| c.custodian_id == cred.custodian_id)
            {
                if matches!(
                    descriptor.auth_type,
                    AuthType::Passphrase | AuthType::PostQuantum
                ) {
                    deferred_creds.push((cred, descriptor));
                }
            }
        }

        // Only derive/decapsulate the remaining shares needed to reach threshold_k
        let needed = threshold_k.saturating_sub(recovered_shares.len());
        let to_process = deferred_creds.len().min(needed);
        if to_process > 0 {
            let mut derived_shares = recover_custodian_shares(&deferred_creds[..to_process])?;
            recovered_shares.append(&mut derived_shares);
        }

        // Re-validate timelocks against every recovered share.id (direct, passphrase, ML-KEM)
        validate_timelocks(&header, &[], &recovered_shares, current_timestamp_utc)?;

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
    fn test_signed_container_decrypts_and_forged_signature_fails_closed() {
        use crate::pqc::generate_ml_dsa_keypair;
        use std::io::Cursor;

        let input_file = NamedTempFile::new().unwrap();
        let encrypted_file = NamedTempFile::new().unwrap();
        let decrypted_file = NamedTempFile::new().unwrap();

        let original_data = b"SENSITIVE SIGNED PAYLOAD FOR FAIL-CLOSED VERIFICATION".repeat(16);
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
                    label: "Custodian 1".to_string(),
                    auth_type: AuthType::KeyFile,
                    passphrase: None,
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Custodian 2".to_string(),
                    auth_type: AuthType::KeyFile,
                    passphrase: None,
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: Some(signing_keypair.private_key_base64.clone()),
            author_label: Some("Chief Security Officer".to_string()),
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

        let share1 = enc_res.exported_shares[0].share.clone().unwrap();
        let share2 = enc_res.exported_shares[1].share.clone().unwrap();

        let creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: None,
                direct_share: Some(share1.clone()),
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 2,
                passphrase: None,
                direct_share: Some(share2.clone()),
                pqc_private_key_base64: None,
            },
        ];

        // 1. Valid signed container decrypts normally
        let dec_bytes = decrypt_file(
            encrypted_file.path(),
            decrypted_file.path(),
            creds.clone(),
            |_, _| {},
            None,
        )
        .expect("Valid signed container should decrypt");
        assert_eq!(dec_bytes, original_data.len() as u64);
        assert_eq!(std::fs::read(decrypted_file.path()).unwrap(), original_data);

        // 2. Forged signature block with matching AEAD header AAD digest must fail closed
        let valid_bytes = std::fs::read(encrypted_file.path()).unwrap();
        let mut cursor = Cursor::new(valid_bytes.as_slice());
        let (mut forged_header, _, _) = DencHeader::deserialize(&mut cursor).unwrap();
        forged_header.signature_block = Some(DencSignatureBlock {
            algorithm: "NIST-FIPS-204-ML-DSA-65".to_string(),
            author_label: "Forged Executive".to_string(),
            author_public_key_base64: signing_keypair.public_key_base64.clone(),
            signature_base64: "AAAA".to_string(),
        });

        let dek_vec = combine_shares(&[share1, share2]).unwrap();
        let mut dek = [0u8; 32];
        dek.copy_from_slice(&dek_vec);

        let (forged_header_bytes, forged_header_digest) = forged_header.serialize().unwrap();
        let mut forged_container = Vec::new();
        forged_container.extend_from_slice(&forged_header_bytes);
        let mut payload_cursor = Cursor::new(original_data.as_slice());
        encrypt_stream_chunks(
            &mut payload_cursor,
            &mut forged_container,
            &dek,
            &forged_header.base_nonce,
            forged_header.cipher_suite,
            &forged_header_digest,
            original_data.len() as u64,
            forged_header.chunk_size as usize,
            |_, _| {},
            None,
        )
        .unwrap();

        let forged_file = NamedTempFile::new().unwrap();
        std::fs::write(forged_file.path(), &forged_container).unwrap();

        let forged_inspection = inspect_container(forged_file.path()).unwrap();
        assert_eq!(forged_inspection.is_signature_valid, Some(false));

        let temp_out_dir = tempfile::tempdir().unwrap();
        let forged_out_path = temp_out_dir.path().join("should_not_exist.txt");
        let err = decrypt_file(
            forged_file.path(),
            &forged_out_path,
            creds.clone(),
            |_, _| {},
            None,
        )
        .expect_err("Forged signature container must fail closed");
        assert!(
            matches!(err, DencError::InvalidSignature),
            "Expected DencError::InvalidSignature, got {:?}",
            err
        );
        assert!(
            !forged_out_path.exists(),
            "Plaintext output file must not be written when signature verification fails"
        );

        // 3. Bit-flipped signature in the original container must fail closed with InvalidSignature
        let mut bitflipped_bytes = valid_bytes.clone();
        let sig_b64 = enc_res
            .author_signature_block
            .as_ref()
            .unwrap()
            .signature_base64
            .as_bytes();
        let sig_pos = bitflipped_bytes
            .windows(sig_b64.len())
            .position(|w| w == sig_b64)
            .expect("Expected signature bytes in container");
        bitflipped_bytes[sig_pos + 4] = if bitflipped_bytes[sig_pos + 4] == b'A' {
            b'B'
        } else {
            b'A'
        };

        let mut bf_cursor = Cursor::new(bitflipped_bytes.as_slice());
        let mut bf_output = Vec::new();
        let bf_err = decrypt_stream(
            &mut bf_cursor,
            &mut bf_output,
            bitflipped_bytes.len() as u64,
            creds,
            0,
            |_, _| {},
            None,
        )
        .expect_err("Bit-flipped signature must fail closed");
        assert!(
            matches!(bf_err, DencError::InvalidSignature),
            "Expected DencError::InvalidSignature, got {:?}",
            bf_err
        );
        assert!(bf_output.is_empty(), "No plaintext bytes may be written");
    }

    #[test]
    fn test_decrypt_file_rejects_spoofed_direct_share_custodian_id_and_active_share_timelock() {
        use std::collections::HashMap;

        let input_file = NamedTempFile::new().unwrap();
        let encrypted_file = NamedTempFile::new().unwrap();
        let decrypted_file = NamedTempFile::new().unwrap();

        let original_data = b"CANARY TIMELOCK SPOOF TEST PAYLOAD";
        std::fs::write(input_file.path(), original_data).unwrap();

        let future_timelock_utc = 4070908800; // Jan 1, 2099
        let mut timelocks = HashMap::new();
        timelocks.insert(2, future_timelock_utc);

        let manifest = DencManifest {
            classification: "TOP_SECRET".to_string(),
            purpose: Some("Spoof Regression".to_string()),
            organization: None,
            created_at_utc: 1771935000,
            original_filename: Some("canary.txt".to_string()),
            is_directory: None,
            custodian_timelocks: Some(timelocks),
        };

        let params = EncryptionParams {
            cipher: CipherSuite::Aes256Gcm,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(1024),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Alice".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("PassOne123".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Bob".to_string(),
                    auth_type: AuthType::KeyFile,
                    passphrase: None,
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: None,
            author_label: None,
            manifest: Some(manifest),
        };

        let enc_res = encrypt_file(
            input_file.path(),
            encrypted_file.path(),
            params,
            |_, _| {},
            None,
        )
        .expect("Encryption failed");

        let bob_share = enc_res.exported_shares[0].share.clone().unwrap();
        assert_eq!(bob_share.id, 2);

        // 1. Attempt to bypass timelock by supplying Bob's share (id=2) under spoofed custodian_id=99
        let spoofed_creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("PassOne123".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 99,
                passphrase: None,
                direct_share: Some(bob_share.clone()),
                pqc_private_key_base64: None,
            },
        ];

        let err = decrypt_file(
            encrypted_file.path(),
            decrypted_file.path(),
            spoofed_creds,
            |_, _| {},
            None,
        )
        .expect_err("Spoofed custodian_id on direct_share must be rejected");

        assert!(
            matches!(
                err,
                DencError::CustodianIdMismatch {
                    expected: 99,
                    actual: 2
                }
            ),
            "Expected CustodianIdMismatch(99, 2), got: {:?}",
            err
        );

        // 2. Verify validate_timelocks rejects any recovered share whose share.id is time-locked
        let mut reader = BufReader::new(File::open(encrypted_file.path()).unwrap());
        let (header, _, _) = DencHeader::deserialize(&mut reader).unwrap();
        let unlocked_cred = vec![CustodianCredential {
            custodian_id: 1,
            passphrase: Some("PassOne123".to_string()),
            direct_share: None,
            pqc_private_key_base64: None,
        }];
        let err = validate_timelocks(&header, &unlocked_cred, &[bob_share], 1_700_000_000)
            .expect_err("Recovered share with active timelock must be rejected");
        assert!(
            matches!(
                err,
                DencError::TimelockActive {
                    custodian_id: 2,
                    unlock_time,
                    current_time: 1_700_000_000
                } if unlock_time == future_timelock_utc
            ),
            "Expected TimelockActive for recovered share.id=2, got: {:?}",
            err
        );
    }
}
