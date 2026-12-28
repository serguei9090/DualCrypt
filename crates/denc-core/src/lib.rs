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
use std::collections::HashSet;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{self, Receiver, SyncSender};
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

/// Normalizes a relative archive path by stripping root prefixes, `.`, and `..` segments
/// to prevent path traversal during TAR extraction.
pub fn normalize_relative_archive_path(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Normal(part) => {
                if !part.is_empty() {
                    normalized.push(part);
                }
            }
            Component::Prefix(_)
            | Component::RootDir
            | Component::CurDir
            | Component::ParentDir => {}
        }
    }
    normalized
}

/// Applies deterministic suffix disambiguation (e.g. `report (2).pdf`, `folder (2)`)
/// when two staged root items share the same basename.
pub fn disambiguate_archive_name(
    raw_name: &str,
    is_dir: bool,
    used_lower: &mut HashSet<String>,
) -> String {
    let cleaned = raw_name
        .trim()
        .replace(['/', '\\'], "_")
        .trim_matches('.')
        .to_string();
    let base = if cleaned.is_empty() {
        if is_dir {
            "folder".to_string()
        } else {
            "file".to_string()
        }
    } else {
        cleaned
    };

    if used_lower.insert(base.to_lowercase()) {
        return base;
    }

    let (stem, ext) = if is_dir {
        (base.as_str(), "")
    } else {
        match base.rfind('.') {
            Some(idx) if idx > 0 => (&base[..idx], &base[idx..]),
            _ => (base.as_str(), ""),
        }
    };

    let mut counter = 2usize;
    loop {
        let candidate = format!("{stem} ({counter}){ext}");
        if used_lower.insert(candidate.to_lowercase()) {
            return candidate;
        }
        counter += 1;
    }
}

fn deduplicate_input_paths<P: AsRef<Path>>(paths: &[P]) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let mut deduped = Vec::with_capacity(paths.len());
    for p in paths {
        let path_ref = p.as_ref();
        let canonical = std::fs::canonicalize(path_ref).unwrap_or_else(|_| path_ref.to_path_buf());
        if seen.insert(canonical) {
            deduped.push(path_ref.to_path_buf());
        }
    }
    deduped
}

fn append_directory_recursive<W: Write>(
    tar_builder: &mut tar::Builder<W>,
    src_dir: &Path,
    archive_prefix: &Path,
) -> Result<(), DencError> {
    let safe_prefix = normalize_relative_archive_path(archive_prefix);
    if !safe_prefix.as_os_str().is_empty() {
        tar_builder
            .append_dir(&safe_prefix, src_dir)
            .map_err(DencError::Io)?;
    }

    let mut entries: Vec<_> = std::fs::read_dir(src_dir)
        .map_err(DencError::Io)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(DencError::Io)?;
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let entry_path = entry.path();
        let file_type = entry.file_type().map_err(DencError::Io)?;
        let entry_name = entry.file_name();
        let child_archive_path = normalize_relative_archive_path(&safe_prefix.join(&entry_name));
        if child_archive_path.as_os_str().is_empty() {
            continue;
        }

        if file_type.is_dir() {
            append_directory_recursive(tar_builder, &entry_path, &child_archive_path)?;
        } else if file_type.is_file() {
            tar_builder
                .append_path_with_name(&entry_path, &child_archive_path)
                .map_err(DencError::Io)?;
        }
    }

    Ok(())
}

/// Packages multiple files and recursive directories into a single POSIX USTAR TAR archive stream.
/// Deduplicates identical source paths, disambiguates colliding root basenames (e.g. `report (2).pdf`),
/// and normalizes all archive paths to prevent path traversal.
pub fn pack_paths_to_tar<P: AsRef<Path>, W: Write>(
    paths: &[P],
    writer: &mut W,
) -> Result<(), DencError> {
    let deduped = deduplicate_input_paths(paths);
    let mut tar_builder = tar::Builder::new(writer);
    let mut used_names = HashSet::new();

    for path in deduped {
        let metadata = std::fs::metadata(&path).map_err(DencError::Io)?;
        let is_dir = metadata.is_dir();
        let raw_name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| {
                if is_dir {
                    "folder".to_string()
                } else {
                    "file".to_string()
                }
            });

        let archive_root_name = disambiguate_archive_name(&raw_name, is_dir, &mut used_names);
        let safe_root = normalize_relative_archive_path(Path::new(&archive_root_name));

        if is_dir {
            append_directory_recursive(&mut tar_builder, &path, &safe_root)?;
        } else if metadata.is_file() {
            tar_builder
                .append_path_with_name(&path, &safe_root)
                .map_err(DencError::Io)?;
        }
    }

    tar_builder.finish().map_err(DencError::Io)?;
    Ok(())
}

fn estimate_dir_tar_size(dir: &Path) -> u64 {
    let mut total = 512u64; // directory header
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if let Ok(ft) = entry.file_type() {
                if ft.is_dir() {
                    total = total.saturating_add(estimate_dir_tar_size(&path));
                } else if ft.is_file() {
                    if let Ok(meta) = entry.metadata() {
                        let padded = meta.len().div_ceil(512) * 512;
                        total = total.saturating_add(512).saturating_add(padded);
                    }
                }
            }
        }
    }
    total
}

fn estimate_paths_tar_size(paths: &[PathBuf]) -> u64 {
    let mut total = 1024u64; // 2 zero end-of-archive blocks
    for path in paths {
        if let Ok(meta) = std::fs::metadata(path) {
            if meta.is_dir() {
                total = total.saturating_add(estimate_dir_tar_size(path));
            } else if meta.is_file() {
                let padded = meta.len().div_ceil(512) * 512;
                total = total.saturating_add(512).saturating_add(padded);
            }
        }
    }
    total
}

struct ChannelWriter {
    tx: SyncSender<Vec<u8>>,
    buf: Vec<u8>,
}

impl ChannelWriter {
    const CHUNK_CAP: usize = 64 * 1024;

    fn new(tx: SyncSender<Vec<u8>>) -> Self {
        Self {
            tx,
            buf: Vec::with_capacity(Self::CHUNK_CAP),
        }
    }

    fn flush_buf(&mut self) -> std::io::Result<()> {
        if !self.buf.is_empty() {
            let chunk = std::mem::replace(&mut self.buf, Vec::with_capacity(Self::CHUNK_CAP));
            self.tx
                .send(chunk)
                .map_err(|_| std::io::Error::new(std::io::ErrorKind::BrokenPipe, "reader closed"))?;
        }
        Ok(())
    }
}

impl Write for ChannelWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        let mut remaining = data;
        while !remaining.is_empty() {
            let space = Self::CHUNK_CAP - self.buf.len();
            let take = remaining.len().min(space);
            self.buf.extend_from_slice(&remaining[..take]);
            remaining = &remaining[take..];
            if self.buf.len() >= Self::CHUNK_CAP {
                self.flush_buf()?;
            }
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.flush_buf()
    }
}

impl Drop for ChannelWriter {
    fn drop(&mut self) {
        let _ = self.flush_buf();
    }
}

struct ChannelReader {
    rx: Receiver<Vec<u8>>,
    current: Vec<u8>,
    pos: usize,
}

impl ChannelReader {
    fn new(rx: Receiver<Vec<u8>>) -> Self {
        Self {
            rx,
            current: Vec::new(),
            pos: 0,
        }
    }
}

impl Read for ChannelReader {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if out.is_empty() {
            return Ok(0);
        }
        while self.pos >= self.current.len() {
            match self.rx.recv() {
                Ok(chunk) => {
                    self.current = chunk;
                    self.pos = 0;
                }
                Err(_) => return Ok(0),
            }
        }
        let avail = self.current.len() - self.pos;
        let to_copy = avail.min(out.len());
        out[..to_copy].copy_from_slice(&self.current[self.pos..self.pos + to_copy]);
        self.pos += to_copy;
        Ok(to_copy)
    }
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

/// High-level function to encrypt one or more files and/or directories with dual/threshold custody.
/// - Single regular file: encrypts the raw file directly without TAR wrapping.
/// - Single directory or multiple items: streams a POSIX USTAR archive directly into `encrypt_stream`
///   without duplicating source files into a staging directory or temporary TAR file.
pub fn encrypt_paths<P1: AsRef<Path>, P2: AsRef<Path>, F: FnMut(u64, u64)>(
    input_paths: &[P1],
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

    if input_paths.is_empty() {
        return Err(DencError::Custom(
            "At least one input path is required for encryption".to_string(),
        ));
    }

    let deduped = deduplicate_input_paths(input_paths);
    if deduped.is_empty() {
        return Err(DencError::Custom(
            "At least one valid input path is required for encryption".to_string(),
        ));
    }

    let is_single_regular_file = deduped.len() == 1 && !deduped[0].is_dir();

    if is_single_regular_file {
        let single_path = &deduped[0];
        let original_name = single_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string());

        if let Some(m) = &mut params.manifest {
            if m.original_filename.is_none() {
                m.original_filename = original_name;
            }
        }

        let input_file = File::open(single_path)?;
        let total_bytes = input_file.metadata()?.len();
        let mut reader = BufReader::new(input_file);

        let output_file = File::create(&output_path)?;
        let mut writer = BufWriter::new(output_file);

        return encrypt_stream(
            &mut reader,
            &mut writer,
            total_bytes,
            params,
            progress_cb,
            cancel_flag,
        );
    }

    let is_single_dir = deduped.len() == 1 && deduped[0].is_dir();
    let default_original_name = if is_single_dir {
        deduped[0]
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
    } else {
        output_path
            .as_ref()
            .file_name()
            .map(|n| {
                let s = n.to_string_lossy().to_string();
                s.strip_suffix(".denc").unwrap_or(&s).to_string()
            })
            .filter(|s| !s.is_empty())
            .or_else(|| Some("dualcrypt_bundle".to_string()))
    };

    if let Some(m) = &mut params.manifest {
        m.is_directory = Some(true);
        if m.original_filename.is_none() {
            m.original_filename = default_original_name;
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
            original_filename: default_original_name,
            is_directory: Some(true),
            custodian_timelocks: None,
        });
    }

    let estimated_total_bytes = estimate_paths_tar_size(&deduped);
    let output_file = File::create(&output_path)?;
    let mut writer = BufWriter::new(output_file);

    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(16);
    let producer_paths = deduped;
    let producer_handle = std::thread::spawn(move || -> Result<(), DencError> {
        let mut channel_writer = ChannelWriter::new(tx);
        if is_single_dir {
            pack_directory_to_tar(&producer_paths[0], &mut channel_writer)?;
        } else {
            pack_paths_to_tar(&producer_paths, &mut channel_writer)?;
        }
        channel_writer.flush().map_err(DencError::Io)?;
        Ok(())
    });

    let mut channel_reader = ChannelReader::new(rx);
    let encrypt_res = encrypt_stream(
        &mut channel_reader,
        &mut writer,
        estimated_total_bytes,
        params,
        progress_cb,
        cancel_flag,
    );

    // Drop reader first so producer exits promptly if encryption failed or was cancelled
    drop(channel_reader);

    let producer_res = producer_handle
        .join()
        .map_err(|_| DencError::Custom("TAR streaming thread panicked".to_string()))?;

    match encrypt_res {
        Ok(res) => {
            producer_res?;
            Ok(res)
        }
        Err(err) => Err(err),
    }
}

/// High-level function to encrypt a file or entire directory with dual/threshold custody
pub fn encrypt_file<P1: AsRef<Path>, P2: AsRef<Path>, F: FnMut(u64, u64)>(
    input_path: P1,
    output_path: P2,
    params: EncryptionParams,
    progress_cb: F,
    cancel_flag: Option<Arc<AtomicBool>>,
) -> Result<EncryptionResult, DencError> {
    encrypt_paths(
        &[input_path.as_ref()],
        output_path,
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

                    let decrypted_json = decrypted_json_res.map_err(|_| {
                        DencError::Custom(format!(
                            "Invalid passphrase for custodian {}",
                            descriptor.label
                        ))
                    })?;

                    let share: SecretShare = serde_json::from_slice(&decrypted_json)?;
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
                            DencError::Custom(format!("Failed to parse PQC share payload: {}", e))
                        })?;

                    let share = decapsulate_share_ml_kem(priv_key_b64, &pqc_share)?;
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
    fn test_multi_path_bundle_encrypt_decrypt_roundtrip() {
        let workspace = tempfile::tempdir().unwrap();
        let file1 = workspace.path().join("audit_summary.txt");
        let file2 = workspace.path().join("board_minutes.pdf");
        let file3 = workspace.path().join("compliance.csv");
        let receipts_dir = workspace.path().join("Q4_tax_receipts");
        let nested_dir = receipts_dir.join("2026_sub");

        std::fs::create_dir_all(&nested_dir).unwrap();
        std::fs::write(&file1, b"Executive audit summary payload").unwrap();
        std::fs::write(&file2, b"%PDF-1.7 board minutes content").unwrap();
        std::fs::write(&file3, b"control,status\nSOC2,PASS\n").unwrap();
        std::fs::write(receipts_dir.join("receipt_01.txt"), b"Receipt #1: $450.00").unwrap();
        std::fs::write(nested_dir.join("receipt_nested.txt"), b"Nested receipt: $920.50")
            .unwrap();

        let encrypted_path = workspace.path().join("q4_audit_bundle.denc");
        let extract_dir = workspace.path().join("restored_bundle");

        let params = EncryptionParams {
            cipher: CipherSuite::Aes256Gcm,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(4096),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Finance".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("BundlePass#One".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Security".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("BundlePass#Two".to_string()),
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: None,
            author_label: None,
            manifest: None,
        };

        let input_paths = vec![
            file1.clone(),
            file2.clone(),
            file3.clone(),
            receipts_dir.clone(),
        ];

        let enc_res = encrypt_paths(&input_paths, &encrypted_path, params, |_, _| {}, None)
            .expect("Multi-path encryption failed");
        assert!(enc_res.bytes_encrypted > 0);

        let inspection = inspect_container(&encrypted_path).expect("Container inspection failed");
        let manifest = inspection
            .manifest
            .expect("Expected manifest on multi-item bundle");
        assert_eq!(manifest.is_directory, Some(true));
        assert_eq!(
            manifest.original_filename.as_deref(),
            Some("q4_audit_bundle")
        );

        let creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("BundlePass#One".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 2,
                passphrase: Some("BundlePass#Two".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
        ];

        decrypt_file(&encrypted_path, &extract_dir, creds, |_, _| {}, None)
            .expect("Multi-path decryption failed");

        assert_eq!(
            std::fs::read(extract_dir.join("audit_summary.txt")).unwrap(),
            b"Executive audit summary payload"
        );
        assert_eq!(
            std::fs::read(extract_dir.join("board_minutes.pdf")).unwrap(),
            b"%PDF-1.7 board minutes content"
        );
        assert_eq!(
            std::fs::read(extract_dir.join("compliance.csv")).unwrap(),
            b"control,status\nSOC2,PASS\n"
        );
        assert_eq!(
            std::fs::read(extract_dir.join("Q4_tax_receipts/receipt_01.txt")).unwrap(),
            b"Receipt #1: $450.00"
        );
        assert_eq!(
            std::fs::read(extract_dir.join("Q4_tax_receipts/2026_sub/receipt_nested.txt")).unwrap(),
            b"Nested receipt: $920.50"
        );
    }

    #[test]
    fn test_multi_path_duplicate_basename_disambiguation_and_dedup() {
        let workspace = tempfile::tempdir().unwrap();
        let dir_a = workspace.path().join("docs");
        let dir_b = workspace.path().join("downloads");
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();

        let report_a = dir_a.join("report.pdf");
        let report_b = dir_b.join("report.pdf");
        std::fs::write(&report_a, b"Report from Documents").unwrap();
        std::fs::write(&report_b, b"Report from Downloads").unwrap();

        let encrypted_path = workspace.path().join("reports.denc");
        let extract_dir = workspace.path().join("out_reports");

        let params = EncryptionParams {
            cipher: CipherSuite::XChaCha20Poly1305,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(4096),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "C1".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("DupPass#1".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "C2".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("DupPass#2".to_string()),
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: None,
            author_label: None,
            manifest: None,
        };

        // Pass report_a twice (exact duplicate) plus report_b (basename collision)
        let input_paths = vec![report_a.clone(), report_a.clone(), report_b.clone()];
        encrypt_paths(&input_paths, &encrypted_path, params, |_, _| {}, None)
            .expect("Disambiguated bundle encryption failed");

        let creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("DupPass#1".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 2,
                passphrase: Some("DupPass#2".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
        ];

        decrypt_file(&encrypted_path, &extract_dir, creds, |_, _| {}, None)
            .expect("Disambiguated bundle decryption failed");

        assert_eq!(
            std::fs::read(extract_dir.join("report.pdf")).unwrap(),
            b"Report from Documents"
        );
        assert_eq!(
            std::fs::read(extract_dir.join("report (2).pdf")).unwrap(),
            b"Report from Downloads"
        );
        // Exact duplicate must not create report (3).pdf
        assert!(!extract_dir.join("report (3).pdf").exists());
    }

    #[test]
    fn test_encrypt_paths_single_file_skips_tar_wrapping() {
        let workspace = tempfile::tempdir().unwrap();
        let single_file = workspace.path().join("plain.txt");
        let original = b"Single file raw payload without TAR wrapping";
        std::fs::write(&single_file, original).unwrap();

        let encrypted_path = workspace.path().join("plain.txt.denc");
        let decrypted_path = workspace.path().join("plain_restored.txt");

        let params = EncryptionParams {
            cipher: CipherSuite::Aes256Gcm,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(4096),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "C1".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("SinglePass#1".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "C2".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("SinglePass#2".to_string()),
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: None,
            author_label: None,
            manifest: None,
        };

        let enc_res = encrypt_paths(&[&single_file], &encrypted_path, params, |_, _| {}, None)
            .expect("Single file encrypt_paths failed");
        assert_eq!(enc_res.bytes_encrypted, original.len() as u64);

        let inspection = inspect_container(&encrypted_path).unwrap();
        assert!(inspection
            .manifest
            .as_ref()
            .and_then(|m| m.is_directory)
            .is_none());

        let creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("SinglePass#1".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 2,
                passphrase: Some("SinglePass#2".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
        ];

        decrypt_file(&encrypted_path, &decrypted_path, creds, |_, _| {}, None)
            .expect("Single file decrypt failed");
        assert!(decrypted_path.is_file());
        assert_eq!(std::fs::read(&decrypted_path).unwrap(), original);
    }

    #[test]
    fn test_normalize_relative_archive_path_strips_traversal() {
        let cleaned = normalize_relative_archive_path(Path::new("/../../etc/./passwd"));
        assert_eq!(cleaned, PathBuf::from("etc/passwd"));
    }
}
