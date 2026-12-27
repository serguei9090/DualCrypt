use denc_core::pqc::{
    decrypt_pqc_keyfile_with_pin, encrypt_pqc_keyfile_with_pin, PlainPqcKeyFile, PqcKeyFilePayload,
    PqcKeypair,
};
use denc_core::sss::{KeyFilePayload, SecretShare};
use denc_core::ExportedKeyShare;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::Write;
use std::path::Path;
use std::sync::Arc;
use tokio::sync::Semaphore;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const MAX_BULK_ZIP_CONCURRENCY: usize = 4;

#[cfg(test)]
mod test_hooks {
    use std::sync::{Mutex, OnceLock};
    use std::thread::ThreadId;

    static WORKER_THREADS: OnceLock<Mutex<Vec<ThreadId>>> = OnceLock::new();

    fn storage() -> &'static Mutex<Vec<ThreadId>> {
        WORKER_THREADS.get_or_init(|| Mutex::new(Vec::new()))
    }

    pub(super) fn record_worker_thread() {
        if let Ok(mut guard) = storage().lock() {
            guard.push(std::thread::current().id());
        }
    }

    pub(super) fn clear_worker_threads() {
        if let Ok(mut guard) = storage().lock() {
            guard.clear();
        }
    }

    pub(super) fn snapshot_worker_threads() -> Vec<ThreadId> {
        storage()
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct KeyFileParseResponse {
    pub share: Option<SecretShare>,
    pub is_pin_protected: bool,
    pub custodian_id: u8,
    pub pqc_private_key_base64: Option<String>,
    pub is_pqc: bool,
}

struct PreparedZipEntry {
    filename: String,
    bytes: Vec<u8>,
}

fn bulk_zip_max_concurrency() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .min(MAX_BULK_ZIP_CONCURRENCY)
        .max(1)
}

fn save_keyfile_blocking(
    file_path: String,
    share: Option<SecretShare>,
    pqc_public_key_base64: Option<String>,
    pqc_private_key_base64: Option<String>,
    custodian_id: Option<u8>,
    label: Option<String>,
    pin: Option<String>,
) -> Result<(), String> {
    #[cfg(test)]
    test_hooks::record_worker_thread();

    if let Some(parent) = Path::new(&file_path).parent() {
        if !parent.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(parent);
        }
    }

    let cid = custodian_id.unwrap_or(1);
    let lbl = label.unwrap_or_else(|| format!("Custodian {}", cid));

    let json = if let Some(priv_b64) = pqc_private_key_base64 {
        let pub_b64 = pqc_public_key_base64.unwrap_or_default();
        let keypair = PqcKeypair {
            public_key_base64: pub_b64.clone(),
            private_key_base64: priv_b64.clone(),
            algorithm: "NIST-FIPS-203-ML-KEM-768".to_string(),
        };

        if let Some(pin_str) = pin.as_deref().filter(|p| !p.trim().is_empty()) {
            let enc_pqc = encrypt_pqc_keyfile_with_pin(&keypair, cid, &lbl, pin_str)
                .map_err(|e| format!("Failed to encrypt Post-Quantum key with PIN: {e}"))?;
            serde_json::to_string_pretty(&enc_pqc).map_err(|e| e.to_string())?
        } else {
            let plain_pqc = PlainPqcKeyFile {
                algorithm: "NIST-FIPS-203-ML-KEM-768".to_string(),
                custodian_id: cid,
                label: lbl,
                public_key_base64: pub_b64,
                private_key_base64: priv_b64,
            };
            serde_json::to_string_pretty(&plain_pqc).map_err(|e| e.to_string())?
        }
    } else if let Some(pub_b64) = pqc_public_key_base64 {
        let pub_obj = serde_json::json!({
            "algorithm": "NIST-FIPS-203-ML-KEM-768",
            "type": "public_key",
            "custodian_id": cid,
            "label": lbl,
            "public_key_base64": pub_b64,
        });
        serde_json::to_string_pretty(&pub_obj).map_err(|e| e.to_string())?
    } else if let Some(s) = share {
        if let Some(pin_str) = pin.as_deref().filter(|p| !p.trim().is_empty()) {
            let enc_share = s
                .encrypt_with_pin(pin_str)
                .map_err(|e| format!("Failed to encrypt share with PIN: {e}"))?;
            serde_json::to_string_pretty(&enc_share).map_err(|e| e.to_string())?
        } else {
            serde_json::to_string_pretty(&s).map_err(|e| e.to_string())?
        }
    } else {
        return Err("No share or PQC key provided to save".to_string());
    };

    std::fs::write(&file_path, json)
        .map_err(|e| format!("Failed to save key file to '{file_path}': {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn save_keyfile(
    file_path: String,
    share: Option<SecretShare>,
    pqc_public_key_base64: Option<String>,
    pqc_private_key_base64: Option<String>,
    custodian_id: Option<u8>,
    label: Option<String>,
    pin: Option<String>,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        save_keyfile_blocking(
            file_path,
            share,
            pqc_public_key_base64,
            pqc_private_key_base64,
            custodian_id,
            label,
            pin,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

fn prepare_custodian_zip_entries(
    s: ExportedKeyShare,
    pin: Option<String>,
) -> Result<Vec<PreparedZipEntry>, String> {
    #[cfg(test)]
    test_hooks::record_worker_thread();

    let sanitized_label = s
        .label
        .replace(|c: char| !c.is_alphanumeric() && c != '_', "_");
    let mut entries = Vec::new();

    if let Some(priv_b64) = &s.pqc_private_key_base64 {
        let pub_b64 = s.pqc_public_key_base64.clone().unwrap_or_default();
        let keypair = PqcKeypair {
            public_key_base64: pub_b64.clone(),
            private_key_base64: priv_b64.clone(),
            algorithm: "NIST-FIPS-203-ML-KEM-768".to_string(),
        };

        // Prepare Private Key (.pqc)
        let priv_filename = format!("custodian_{}_{}.pqc", s.custodian_id, sanitized_label);
        let json = if let Some(pin_str) = pin.as_deref().filter(|p| !p.trim().is_empty()) {
            let enc_pqc = encrypt_pqc_keyfile_with_pin(&keypair, s.custodian_id, &s.label, pin_str)
                .map_err(|e| {
                    format!("Failed to encrypt PQC key with PIN for {priv_filename}: {e}")
                })?;
            serde_json::to_string_pretty(&enc_pqc)
                .map_err(|e| format!("Serialization error for {priv_filename}: {e}"))?
        } else {
            let plain_pqc = PlainPqcKeyFile {
                algorithm: "NIST-FIPS-203-ML-KEM-768".to_string(),
                custodian_id: s.custodian_id,
                label: s.label.clone(),
                public_key_base64: pub_b64.clone(),
                private_key_base64: priv_b64.clone(),
            };
            serde_json::to_string_pretty(&plain_pqc)
                .map_err(|e| format!("Serialization error for {priv_filename}: {e}"))?
        };
        entries.push(PreparedZipEntry {
            filename: priv_filename,
            bytes: json.into_bytes(),
        });

        // Prepare Public Key (.pqc.pub)
        if !pub_b64.is_empty() {
            let pub_filename = format!("custodian_{}_{}.pqc.pub", s.custodian_id, sanitized_label);
            let pub_obj = serde_json::json!({
                "algorithm": "NIST-FIPS-203-ML-KEM-768",
                "type": "public_key",
                "custodian_id": s.custodian_id,
                "label": s.label.clone(),
                "public_key_base64": pub_b64,
            });
            let pub_json = serde_json::to_string_pretty(&pub_obj)
                .map_err(|e| format!("Serialization error for {pub_filename}: {e}"))?;
            entries.push(PreparedZipEntry {
                filename: pub_filename,
                bytes: pub_json.into_bytes(),
            });
        }
    } else if let Some(share) = &s.share {
        let filename = format!("custodian_{}_{}.dkey", s.custodian_id, sanitized_label);
        let json = if let Some(pin_str) = pin.as_deref().filter(|p| !p.trim().is_empty()) {
            let enc_share = share
                .encrypt_with_pin(pin_str)
                .map_err(|e| format!("Failed to encrypt share with PIN: {e}"))?;
            serde_json::to_string_pretty(&enc_share)
                .map_err(|e| format!("Serialization error for {filename}: {e}"))?
        } else {
            serde_json::to_string_pretty(share)
                .map_err(|e| format!("Serialization error for {filename}: {e}"))?
        };
        entries.push(PreparedZipEntry {
            filename,
            bytes: json.into_bytes(),
        });
    }

    Ok(entries)
}

fn write_zip_entries_blocking(
    file_path: String,
    entries: Vec<PreparedZipEntry>,
    total_shares: usize,
) -> Result<(), String> {
    #[cfg(test)]
    test_hooks::record_worker_thread();

    if let Some(parent) = Path::new(&file_path).parent() {
        if !parent.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(parent);
        }
    }

    let file = File::create(&file_path)
        .map_err(|e| format!("Failed to create zip file at '{file_path}': {e}"))?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    for entry in entries {
        zip.start_file(&entry.filename, options)
            .map_err(|e| format!("Failed to add entry '{}' to zip: {e}", entry.filename))?;
        zip.write_all(&entry.bytes)
            .map_err(|e| format!("Write error for {}: {e}", entry.filename))?;
    }

    // Add a README text file inside the zip for enterprise custodians
    zip.start_file("README_CUSTODIAN_KEYS.txt", options)
        .map_err(|e| format!("Failed to add README to zip: {e}"))?;
    let readme_text = format!(
        "DualCrypt Key Share Archive\n\
        ========================================\n\
        Total Key Share / Token slots in this archive: {}\n\n\
        FILE FORMATS:\n\
        - .dkey     : Shamir Secret Sharing (SSS) key file\n\
        - .pqc      : NIST FIPS 203 ML-KEM-768 Post-Quantum Private Key (Secret - do not share)\n\
        - .pqc.pub  : NIST FIPS 203 ML-KEM-768 Public Key (Shareable for future encryptions)\n\n\
        INSTRUCTIONS:\n\
        - Distribute each .pqc private key securely to its authorized custodian.\n\
        - The .pqc.pub public keys can be stored in public directories or sent to team members who encrypt future files on behalf of the custodian.\n\
        - If PIN/passphrase protection was enabled during export, the custodian must enter their PIN to unlock their key during decryption.\n\
        - Do NOT store all private keys on the same workstation or unencrypted channel.\n\
        - To decrypt the container, the required quorum of custodians must provide their keys in DualCrypt.\n",
        total_shares
    );
    zip.write_all(readme_text.as_bytes())
        .map_err(|e| format!("Write error for README: {e}"))?;

    zip.finish()
        .map_err(|e| format!("Failed to finalize zip file: {e}"))?;

    Ok(())
}

async fn save_all_keyfiles_zip_with_concurrency(
    file_path: String,
    shares: Vec<ExportedKeyShare>,
    pins: Option<HashMap<u8, String>>,
    max_concurrency: usize,
) -> Result<(), String> {
    let total_shares = shares.len();
    let pins_map = pins.unwrap_or_default();
    let semaphore = Arc::new(Semaphore::new(max_concurrency.max(1)));

    let mut handles = Vec::with_capacity(total_shares);
    for share in shares {
        let pin = pins_map
            .get(&share.custodian_id)
            .filter(|p| !p.trim().is_empty())
            .cloned();
        let permit_sem = Arc::clone(&semaphore);
        handles.push(tokio::spawn(async move {
            let _permit = permit_sem
                .acquire_owned()
                .await
                .map_err(|e| format!("Failed to acquire encryption permit: {e}"))?;
            tokio::task::spawn_blocking(move || prepare_custodian_zip_entries(share, pin))
                .await
                .map_err(|e| e.to_string())?
        }));
    }

    let mut prepared_entries = Vec::new();
    let mut handles_iter = handles.into_iter();
    while let Some(handle) = handles_iter.next() {
        match handle.await {
            Ok(Ok(entries)) => prepared_entries.extend(entries),
            Ok(Err(err)) => {
                for remaining in handles_iter {
                    remaining.abort();
                }
                return Err(err);
            }
            Err(join_err) => {
                for remaining in handles_iter {
                    remaining.abort();
                }
                return Err(join_err.to_string());
            }
        }
    }

    tokio::task::spawn_blocking(move || {
        write_zip_entries_blocking(file_path, prepared_entries, total_shares)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_all_keyfiles_zip(
    file_path: String,
    shares: Vec<ExportedKeyShare>,
    pins: Option<HashMap<u8, String>>,
) -> Result<(), String> {
    save_all_keyfiles_zip_with_concurrency(file_path, shares, pins, bulk_zip_max_concurrency())
        .await
}

fn parse_keyfile_blocking(
    file_path: String,
    pin: Option<String>,
) -> Result<KeyFileParseResponse, String> {
    #[cfg(test)]
    test_hooks::record_worker_thread();

    let content = std::fs::read_to_string(&file_path)
        .map_err(|e| format!("Failed to read key file '{file_path}': {e}"))?;

    // 1. Try parsing as Post-Quantum Key File (.pqc)
    if let Ok(pqc_payload) = serde_json::from_str::<PqcKeyFilePayload>(&content) {
        return match pqc_payload {
            PqcKeyFilePayload::Plain(plain) => Ok(KeyFileParseResponse {
                custodian_id: plain.custodian_id,
                share: None,
                is_pin_protected: false,
                pqc_private_key_base64: Some(plain.private_key_base64),
                is_pqc: true,
            }),
            PqcKeyFilePayload::Encrypted(enc) => {
                let custodian_id = enc.custodian_id;
                if let Some(pin_str) = pin.as_deref().filter(|p| !p.trim().is_empty()) {
                    let decrypted_priv = decrypt_pqc_keyfile_with_pin(&enc, pin_str)
                        .map_err(|e| format!("PIN decryption failed: {e}"))?;
                    Ok(KeyFileParseResponse {
                        custodian_id,
                        share: None,
                        is_pin_protected: true,
                        pqc_private_key_base64: Some(decrypted_priv),
                        is_pqc: true,
                    })
                } else {
                    Ok(KeyFileParseResponse {
                        custodian_id,
                        share: None,
                        is_pin_protected: true,
                        pqc_private_key_base64: None,
                        is_pqc: true,
                    })
                }
            }
        };
    }

    // 2. Try parsing as Shamir Secret Share (.dkey)
    let parsed: KeyFilePayload = serde_json::from_str(&content)
        .map_err(|e| format!("Invalid key share file format in '{file_path}': {e}"))?;

    match parsed {
        KeyFilePayload::Plain(share) => Ok(KeyFileParseResponse {
            custodian_id: share.id,
            share: Some(share),
            is_pin_protected: false,
            pqc_private_key_base64: None,
            is_pqc: false,
        }),
        KeyFilePayload::Encrypted(enc_share) => {
            let custodian_id = enc_share.id;
            if let Some(pin_str) = pin.as_deref().filter(|p| !p.trim().is_empty()) {
                let decrypted_share = enc_share
                    .decrypt_with_pin(pin_str)
                    .map_err(|e| format!("PIN decryption failed: {e}"))?;
                Ok(KeyFileParseResponse {
                    custodian_id,
                    share: Some(decrypted_share),
                    is_pin_protected: true,
                    pqc_private_key_base64: None,
                    is_pqc: false,
                })
            } else {
                Ok(KeyFileParseResponse {
                    custodian_id,
                    share: None,
                    is_pin_protected: true,
                    pqc_private_key_base64: None,
                    is_pqc: false,
                })
            }
        }
    }
}

#[tauri::command]
pub async fn parse_keyfile(
    file_path: String,
    pin: Option<String>,
) -> Result<KeyFileParseResponse, String> {
    tokio::task::spawn_blocking(move || parse_keyfile_blocking(file_path, pin))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn generate_pqc_keypair() -> Result<denc_core::pqc::PqcKeypair, String> {
    denc_core::pqc::generate_ml_kem_keypair()
        .map_err(|e| format!("ML-KEM keypair generation failed: {e}"))
}

#[tauri::command]
pub fn generate_ml_dsa_keypair() -> Result<denc_core::pqc::MlDsaKeypair, String> {
    denc_core::pqc::generate_ml_dsa_keypair()
        .map_err(|e| format!("ML-DSA keypair generation failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use denc_core::container::AuthType;
    use std::io::Read;
    use std::path::PathBuf;
    use std::time::Instant;
    use zip::ZipArchive;

    struct TempTestDir {
        path: PathBuf,
    }

    impl TempTestDir {
        fn new(prefix: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("dualcrypt_{prefix}_{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).expect("failed to create temp test directory");
            Self { path }
        }

        fn join(&self, name: impl AsRef<Path>) -> PathBuf {
            self.path.join(name)
        }
    }

    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    fn make_shamir_share(id: u8) -> SecretShare {
        SecretShare {
            id,
            data: vec![id, id.wrapping_mul(3), 42, 99, 200, 17],
        }
    }

    fn make_mixed_exported_shares() -> Vec<ExportedKeyShare> {
        vec![
            ExportedKeyShare {
                custodian_id: 1,
                label: "Alice Ops/Lead".to_string(),
                auth_type: AuthType::PostQuantum,
                share: None,
                pqc_public_key_base64: Some("PUB_KEY_ALICE_BASE64".to_string()),
                pqc_private_key_base64: Some("PRIV_KEY_ALICE_BASE64".to_string()),
            },
            ExportedKeyShare {
                custodian_id: 2,
                label: "Bob Finance".to_string(),
                auth_type: AuthType::KeyFile,
                share: Some(make_shamir_share(2)),
                pqc_public_key_base64: None,
                pqc_private_key_base64: None,
            },
            ExportedKeyShare {
                custodian_id: 3,
                label: "Carol_Security".to_string(),
                auth_type: AuthType::PostQuantum,
                share: None,
                pqc_public_key_base64: None,
                pqc_private_key_base64: Some("PRIV_KEY_CAROL_ONLY".to_string()),
            },
            ExportedKeyShare {
                custodian_id: 4,
                label: "Dave Legal!".to_string(),
                auth_type: AuthType::KeyFile,
                share: Some(make_shamir_share(4)),
                pqc_public_key_base64: None,
                pqc_private_key_base64: None,
            },
        ]
    }

    fn read_zip_entries(zip_path: &Path) -> Vec<(String, String)> {
        let file = File::open(zip_path).expect("failed to open zip file");
        let mut archive = ZipArchive::new(file).expect("failed to parse zip archive");
        let mut out = Vec::with_capacity(archive.len());
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).expect("failed to read zip entry");
            let name = entry.name().to_string();
            let mut content = String::new();
            entry
                .read_to_string(&mut content)
                .expect("failed to read entry text");
            out.push((name, content));
        }
        out
    }

    #[test]
    fn bulk_zip_concurrency_is_bounded_between_one_and_four() {
        let expected = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
            .min(4)
            .max(1);
        let actual = bulk_zip_max_concurrency();
        assert_eq!(actual, expected);
        assert!((1..=4).contains(&actual));
    }

    #[tokio::test]
    async fn save_all_keyfiles_zip_matches_sequential_entries_order_and_payloads() {
        let dir = TempTestDir::new("zip_regression");
        let shares = make_mixed_exported_shares();
        let mut pins = HashMap::new();
        pins.insert(1u8, "alice-pin-123".to_string());
        pins.insert(2u8, "bob-pin-456".to_string());
        // Custodian 3 has whitespace-only PIN (treated as plain)
        pins.insert(3u8, "   ".to_string());
        // Custodian 4 has no PIN (plain)

        let seq_zip = dir.join("sequential.zip");
        let par_zip = dir.join("parallel.zip");

        save_all_keyfiles_zip_with_concurrency(
            seq_zip.to_string_lossy().to_string(),
            shares.clone(),
            Some(pins.clone()),
            1,
        )
        .await
        .expect("sequential zip export should succeed");

        save_all_keyfiles_zip(par_zip.to_string_lossy().to_string(), shares, Some(pins))
            .await
            .expect("parallel zip export should succeed");

        let seq_entries = read_zip_entries(&seq_zip);
        let par_entries = read_zip_entries(&par_zip);

        let expected_names = vec![
            "custodian_1_Alice_Ops_Lead.pqc",
            "custodian_1_Alice_Ops_Lead.pqc.pub",
            "custodian_2_Bob_Finance.dkey",
            "custodian_3_Carol_Security.pqc",
            "custodian_4_Dave_Legal_.dkey",
            "README_CUSTODIAN_KEYS.txt",
        ];

        let seq_names: Vec<&str> = seq_entries.iter().map(|(n, _)| n.as_str()).collect();
        let par_names: Vec<&str> = par_entries.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(seq_names, expected_names);
        assert_eq!(par_names, expected_names);

        // README_CUSTODIAN_KEYS.txt must be byte-for-byte identical
        assert_eq!(par_entries[5].1, seq_entries[5].1);
        assert!(par_entries[5]
            .1
            .contains("Total Key Share / Token slots in this archive: 4"));

        // Plain entries (.pqc.pub, plain .pqc, plain .dkey) must be byte-for-byte identical
        assert_eq!(par_entries[1].1, seq_entries[1].1);
        assert_eq!(par_entries[3].1, seq_entries[3].1);
        assert_eq!(par_entries[4].1, seq_entries[4].1);

        // Every non-README entry must be valid JSON and round-trip through parse_keyfile
        for (name, content) in &par_entries[..5] {
            let parsed_json: serde_json::Value = serde_json::from_str(content)
                .unwrap_or_else(|e| panic!("entry {name} is not valid JSON: {e}"));
            assert!(
                parsed_json.is_object(),
                "entry {name} must be a JSON object"
            );
        }

        // Round-trip encrypted PQC keyfile from parallel ZIP
        let extracted_pqc = dir.join("extracted_alice.pqc");
        std::fs::write(&extracted_pqc, &par_entries[0].1).unwrap();
        let parsed_pqc = parse_keyfile(
            extracted_pqc.to_string_lossy().to_string(),
            Some("alice-pin-123".to_string()),
        )
        .await
        .expect("encrypted PQC entry should decrypt with valid PIN");
        assert!(parsed_pqc.is_pqc);
        assert!(parsed_pqc.is_pin_protected);
        assert_eq!(parsed_pqc.custodian_id, 1);
        assert_eq!(
            parsed_pqc.pqc_private_key_base64.as_deref(),
            Some("PRIV_KEY_ALICE_BASE64")
        );

        // Round-trip encrypted Shamir .dkey from parallel ZIP
        let extracted_dkey = dir.join("extracted_bob.dkey");
        std::fs::write(&extracted_dkey, &par_entries[2].1).unwrap();
        let parsed_dkey = parse_keyfile(
            extracted_dkey.to_string_lossy().to_string(),
            Some("bob-pin-456".to_string()),
        )
        .await
        .expect("encrypted Shamir entry should decrypt with valid PIN");
        assert!(!parsed_dkey.is_pqc);
        assert!(parsed_dkey.is_pin_protected);
        assert_eq!(parsed_dkey.custodian_id, 2);
        assert_eq!(parsed_dkey.share, Some(make_shamir_share(2)));
    }

    #[test]
    fn keyfile_commands_execute_off_calling_thread_and_preserve_errors() {
        // Use a single-threaded Tokio runtime so the async caller is pinned to this thread
        // and any spawn_blocking execution MUST run on a different ThreadId.
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("failed to build current_thread runtime");

        let caller_thread_id = std::thread::current().id();

        rt.block_on(async move {
            let dir = TempTestDir::new("offload_and_errors");

            // 1. Verify save_keyfile runs off the calling thread
            let dkey_path = dir.join("custodian_1.dkey");
            test_hooks::clear_worker_threads();
            save_keyfile(
                dkey_path.to_string_lossy().to_string(),
                Some(make_shamir_share(1)),
                None,
                None,
                Some(1),
                Some("Custodian 1".to_string()),
                Some("correct-pin".to_string()),
            )
            .await
            .expect("save_keyfile should succeed");

            let save_workers = test_hooks::snapshot_worker_threads();
            assert!(
                !save_workers.is_empty(),
                "save_keyfile must execute work on a blocking worker thread"
            );
            for tid in &save_workers {
                assert_ne!(
                    *tid, caller_thread_id,
                    "save_keyfile ran on the async caller thread instead of a blocking worker"
                );
            }

            // 2. Verify parse_keyfile runs off the calling thread and preserves invalid-PIN error
            test_hooks::clear_worker_threads();
            let wrong_pin_err = parse_keyfile(
                dkey_path.to_string_lossy().to_string(),
                Some("wrong-pin".to_string()),
            )
            .await
            .expect_err("wrong PIN must fail");
            assert!(
                wrong_pin_err.starts_with("PIN decryption failed:"),
                "unexpected invalid PIN error: {wrong_pin_err}"
            );
            let parse_workers = test_hooks::snapshot_worker_threads();
            assert!(
                !parse_workers.is_empty(),
                "parse_keyfile must execute work on a blocking worker thread"
            );
            for tid in &parse_workers {
                assert_ne!(
                    *tid, caller_thread_id,
                    "parse_keyfile ran on the async caller thread instead of a blocking worker"
                );
            }

            // 3. Verify parse_keyfile preserves missing-file error message
            let missing_path = dir.join("does_not_exist.dkey");
            let missing_str = missing_path.to_string_lossy().to_string();
            let missing_err = parse_keyfile(missing_str.clone(), None)
                .await
                .expect_err("missing file must fail");
            assert!(
                missing_err.starts_with(&format!("Failed to read key file '{missing_str}':")),
                "unexpected missing file error: {missing_err}"
            );

            // 4. Verify save_keyfile + parse_keyfile invalid-PIN error for PQC keyfile
            let pqc_path = dir.join("custodian_2.pqc");
            save_keyfile(
                pqc_path.to_string_lossy().to_string(),
                None,
                Some("PUB_B64".to_string()),
                Some("PRIV_B64".to_string()),
                Some(2),
                Some("PQC Custodian".to_string()),
                Some("pqc-pin".to_string()),
            )
            .await
            .expect("PQC save_keyfile should succeed");

            let pqc_wrong_pin_err = parse_keyfile(
                pqc_path.to_string_lossy().to_string(),
                Some("bad-pqc-pin".to_string()),
            )
            .await
            .expect_err("wrong PQC PIN must fail");
            assert!(
                pqc_wrong_pin_err.starts_with("PIN decryption failed:"),
                "unexpected PQC invalid PIN error: {pqc_wrong_pin_err}"
            );

            // 5. Verify save_all_keyfiles_zip runs both crypto and ZIP writing off the calling thread
            let zip_path = dir.join("bulk.zip");
            let shares = vec![
                ExportedKeyShare {
                    custodian_id: 1,
                    label: "Custodian One".to_string(),
                    auth_type: AuthType::KeyFile,
                    share: Some(make_shamir_share(1)),
                    pqc_public_key_base64: None,
                    pqc_private_key_base64: None,
                },
                ExportedKeyShare {
                    custodian_id: 2,
                    label: "Custodian Two".to_string(),
                    auth_type: AuthType::PostQuantum,
                    share: None,
                    pqc_public_key_base64: Some("PUB2".to_string()),
                    pqc_private_key_base64: Some("PRIV2".to_string()),
                },
            ];
            test_hooks::clear_worker_threads();
            save_all_keyfiles_zip(zip_path.to_string_lossy().to_string(), shares, None)
                .await
                .expect("save_all_keyfiles_zip should succeed");
            let zip_workers = test_hooks::snapshot_worker_threads();
            assert!(
                zip_workers.len() >= 3,
                "expected at least 2 custodian workers + 1 zip writer worker, got {}",
                zip_workers.len()
            );
            for tid in &zip_workers {
                assert_ne!(
                    *tid, caller_thread_id,
                    "save_all_keyfiles_zip ran on the async caller thread instead of a blocking worker"
                );
            }
        });
    }

    #[tokio::test]
    #[ignore = "Release-mode benchmark comparing sequential vs bounded-parallel bulk ZIP PIN encryption"]
    async fn bench_save_all_keyfiles_zip_sequential_vs_parallel() {
        let dir = TempTestDir::new("zip_bench");
        let concurrency = bulk_zip_max_concurrency();
        println!("Host available_parallelism-capped concurrency: {concurrency}");

        for count in [5usize, 10usize] {
            let mut shares = Vec::with_capacity(count);
            let mut pins = HashMap::with_capacity(count);
            for i in 1..=(count as u8) {
                if i % 2 == 0 {
                    shares.push(ExportedKeyShare {
                        custodian_id: i,
                        label: format!("Custodian_{i}"),
                        auth_type: AuthType::PostQuantum,
                        share: None,
                        pqc_public_key_base64: Some(format!("PUB_KEY_{i}")),
                        pqc_private_key_base64: Some(format!("PRIV_KEY_{i}")),
                    });
                } else {
                    shares.push(ExportedKeyShare {
                        custodian_id: i,
                        label: format!("Custodian_{i}"),
                        auth_type: AuthType::KeyFile,
                        share: Some(make_shamir_share(i)),
                        pqc_public_key_base64: None,
                        pqc_private_key_base64: None,
                    });
                }
                pins.insert(i, format!("strong-pin-{i:02}"));
            }

            let seq_path = dir.join(format!("bench_seq_{count}.zip"));
            let par_path = dir.join(format!("bench_par_{count}.zip"));

            let t0 = Instant::now();
            save_all_keyfiles_zip_with_concurrency(
                seq_path.to_string_lossy().to_string(),
                shares.clone(),
                Some(pins.clone()),
                1,
            )
            .await
            .expect("sequential benchmark run failed");
            let seq_elapsed = t0.elapsed();

            let t1 = Instant::now();
            save_all_keyfiles_zip(par_path.to_string_lossy().to_string(), shares, Some(pins))
                .await
                .expect("parallel benchmark run failed");
            let par_elapsed = t1.elapsed();

            let speedup = seq_elapsed.as_secs_f64() / par_elapsed.as_secs_f64();
            println!(
                "shares={count}: sequential={:.1} ms, bounded_parallel(max={concurrency})={:.1} ms, speedup={speedup:.2}x",
                seq_elapsed.as_secs_f64() * 1000.0,
                par_elapsed.as_secs_f64() * 1000.0,
            );

            if concurrency >= 2 {
                assert!(
                    par_elapsed < seq_elapsed,
                    "expected bounded-parallel ({par_elapsed:?}) to be faster than sequential ({seq_elapsed:?}) for {count} shares on {concurrency}-way concurrency"
                );
            }
        }
    }
}
