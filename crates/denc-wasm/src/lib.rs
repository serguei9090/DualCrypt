use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use denc_core::cipher::{
    decrypt_stream_chunks, encrypt_stream_chunks, generate_base_nonce, CipherSuite,
    DEFAULT_CHUNK_SIZE,
};
use denc_core::container::{
    AuthType, CustodianDescriptor, DencHeader, DencManifest, DencSignatureBlock, FORMAT_VERSION_1,
    FORMAT_VERSION_2,
};
use denc_core::error::DencError;
use denc_core::kdf::{derive_key_argon2id, generate_salt};
use denc_core::pqc::{
    decapsulate_share_ml_kem, decrypt_pqc_keyfile_with_pin, encapsulate_share_ml_kem,
    encrypt_pqc_keyfile_with_pin, generate_ml_dsa_keypair, generate_ml_kem_keypair,
    sign_digest_ml_dsa, PlainPqcKeyFile, PqcEncryptedShare, PqcKeyFilePayload, PqcKeypair,
};
use denc_core::sss::{combine_shares, split_secret, KeyFilePayload, SecretShare};
use denc_core::{validate_timelocks, verify_header_signature, CustodianCredential, EncryptionParams};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use std::io::{BufReader, Cursor, Write};
use wasm_bindgen::prelude::*;
use zeroize::Zeroize;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WasmCustodianInspection {
    pub custodian_id: u8,
    pub label: String,
    pub auth_type: String,
    pub has_embedded_share: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timelock_not_before_utc: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WasmHeaderInspection {
    pub version: u16,
    pub cipher: String,
    pub kdf_id: u8,
    pub kdf: String,
    pub threshold_k: u8,
    pub total_n: u8,
    pub chunk_size: u32,
    pub custodians: Vec<WasmCustodianInspection>,
    pub signature_block: Option<DencSignatureBlock>,
    pub is_signature_valid: Option<bool>,
    pub manifest: Option<DencManifest>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WasmExportedShare {
    pub custodian_id: u8,
    pub label: String,
    pub auth_type: String,
    pub share: Option<SecretShare>,
    pub pqc_public_key_base64: Option<String>,
    pub pqc_private_key_base64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WasmEncResult {
    pub encrypted_bytes: Vec<u8>,
    pub exported_shares: Vec<WasmExportedShare>,
    pub author_signature_block: Option<DencSignatureBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WasmKeyFileParseResult {
    pub custodian_id: u8,
    pub share: Option<SecretShare>,
    pub pqc_private_key_base64: Option<String>,
    pub is_pin_protected: bool,
    pub is_pqc: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub algorithm: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

fn auth_type_to_str(auth_type: AuthType) -> &'static str {
    match auth_type {
        AuthType::Passphrase => "passphrase",
        AuthType::KeyFile => "keyfile",
        AuthType::OtpChallenge => "otp",
        AuthType::PostQuantum => "pqc",
    }
}

fn cipher_to_str(cipher: CipherSuite) -> &'static str {
    match cipher {
        CipherSuite::Aes256Gcm => "AES-256-GCM",
        CipherSuite::XChaCha20Poly1305 => "XChaCha20-Poly1305",
    }
}

fn kdf_id_to_str(kdf_id: u8) -> String {
    match kdf_id {
        1 => "Argon2id (64MB)".to_string(),
        other => format!("Unknown KDF (ID {other})"),
    }
}

/// Returns the current UTC Unix timestamp in seconds.
///
/// NOTE: Client-side UTC clock checks are advisory against an adversary who controls
/// the local OS or browser clock.
fn current_utc_timestamp() -> u64 {
    #[cfg(target_arch = "wasm32")]
    {
        (js_sys::Date::now() / 1000.0) as u64
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
    }
}

fn inspect_denc_internal(bytes: &[u8]) -> Result<WasmHeaderInspection, String> {
    let mut reader = BufReader::new(bytes);
    let (header, _, _) = DencHeader::deserialize(&mut reader)
        .map_err(|e| format!("Failed to parse DENC header: {e}"))?;

    let is_signature_valid = verify_header_signature(&header).unwrap_or(Some(false));

    let timelocks_map = header
        .manifest
        .as_ref()
        .and_then(|m| m.custodian_timelocks.as_ref());

    let custodians: Vec<WasmCustodianInspection> = header
        .custodians
        .into_iter()
        .map(|c| {
            let timelock = timelocks_map.and_then(|m| m.get(&c.custodian_id).copied());
            WasmCustodianInspection {
                custodian_id: c.custodian_id,
                label: c.label,
                auth_type: auth_type_to_str(c.auth_type).to_string(),
                has_embedded_share: !c.encrypted_share.is_empty(),
                timelock_not_before_utc: timelock,
            }
        })
        .collect();

    Ok(WasmHeaderInspection {
        version: header.version,
        cipher: cipher_to_str(header.cipher_suite).to_string(),
        kdf_id: header.kdf_id,
        kdf: kdf_id_to_str(header.kdf_id),
        threshold_k: header.threshold_k,
        total_n: header.total_n,
        chunk_size: header.chunk_size,
        custodians,
        signature_block: header.signature_block,
        is_signature_valid,
        manifest: header.manifest,
    })
}

fn encrypt_payload_internal(
    payload_bytes: &[u8],
    params_json: &str,
) -> Result<WasmEncResult, String> {
    let params: EncryptionParams =
        serde_json::from_str(params_json).map_err(|e| format!("Invalid params JSON: {e}"))?;

    if params.custodians.len() != params.total_n as usize {
        return Err(format!(
            "Expected {} custodians, provided {}",
            params.total_n,
            params.custodians.len()
        ));
    }

    // 1. Generate random 32-byte DEK
    let mut dek = [0u8; 32];
    OsRng.fill_bytes(&mut dek);

    // 2. Split DEK with Shamir Secret Sharing
    let mut raw_shares = split_secret(&dek, params.threshold_k, params.total_n)
        .map_err(|e| format!("SSS splitting failed: {e}"))?;

    let master_salt = generate_salt();
    let base_nonce = generate_base_nonce();
    let chunk_size = params.chunk_size.unwrap_or(DEFAULT_CHUNK_SIZE);

    let mut descriptors = Vec::with_capacity(params.custodians.len());
    let mut exported_shares = Vec::new();

    for (idx, custodian) in params.custodians.iter().enumerate() {
        let custodian_salt = generate_salt();
        let share = raw_shares[idx].clone();

        match custodian.auth_type {
            AuthType::Passphrase => {
                let passphrase = custodian
                    .passphrase
                    .as_deref()
                    .ok_or_else(|| format!("Passphrase required for custodian {}", custodian.label))?;

                let mut pass_key = derive_key_argon2id(passphrase.as_bytes(), &custodian_salt)
                    .map_err(|e| format!("KDF failed: {e}"))?;
                let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&pass_key));
                let share_json = serde_json::to_vec(&share)
                    .map_err(|e| format!("Serialize share error: {e}"))?;

                let share_nonce = Nonce::from_slice(&custodian_salt[0..12]);
                let encrypted_share = cipher
                    .encrypt(
                        share_nonce,
                        Payload {
                            msg: &share_json,
                            aad: &custodian_salt,
                        },
                    )
                    .map_err(|_| "Failed to encrypt share with passphrase".to_string())?;

                pass_key.zeroize();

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

                exported_shares.push(WasmExportedShare {
                    custodian_id: custodian.custodian_id,
                    label: custodian.label.clone(),
                    auth_type: auth_type_to_str(custodian.auth_type).to_string(),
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
                    let kp = generate_ml_kem_keypair()
                        .map_err(|e| format!("PQC keygen error: {e}"))?;
                    (
                        kp.public_key_base64.clone(),
                        Some(kp.private_key_base64.clone()),
                    )
                };

                let pqc_share = encapsulate_share_ml_kem(&pub_key_b64, &share)
                    .map_err(|e| format!("ML-KEM Encapsulation failed: {e}"))?;
                let share_bytes = serde_json::to_vec(&pqc_share)
                    .map_err(|e| format!("Serialize PQC share error: {e}"))?;

                descriptors.push(CustodianDescriptor {
                    custodian_id: custodian.custodian_id,
                    auth_type: AuthType::PostQuantum,
                    label: custodian.label.clone(),
                    salt: custodian_salt,
                    encrypted_share: share_bytes,
                });

                exported_shares.push(WasmExportedShare {
                    custodian_id: custodian.custodian_id,
                    label: custodian.label.clone(),
                    auth_type: "pqc".to_string(),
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
        let (_, draft_digest) = draft_header
            .serialize()
            .map_err(|e| format!("Draft header error: {e}"))?;
        let signature_base64 =
            sign_digest_ml_dsa(author_key, &draft_digest).map_err(|e| format!("Signing failed: {e}"))?;
        let author_pub = denc_core::pqc::derive_author_public_key_ml_dsa(author_key)
            .map_err(|e| format!("Derive public key failed: {e}"))?;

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
        manifest: params.manifest.clone(),
    };

    let (header_bytes, header_digest) = header
        .serialize()
        .map_err(|e| format!("Serialize header failed: {e}"))?;

    let mut output_bytes = Vec::new();
    output_bytes
        .write_all(&header_bytes)
        .map_err(|e| format!("Write header error: {e}"))?;

    let mut input_cursor = Cursor::new(payload_bytes);
    let total_bytes = payload_bytes.len() as u64;

    encrypt_stream_chunks(
        &mut input_cursor,
        &mut output_bytes,
        &dek,
        &base_nonce,
        params.cipher,
        &header_digest,
        total_bytes,
        chunk_size,
        |_, _| {},
        None,
    )
    .map_err(|e| format!("Stream encryption error: {e}"))?;

    dek.zeroize();
    raw_shares.zeroize();

    Ok(WasmEncResult {
        encrypted_bytes: output_bytes,
        exported_shares,
        author_signature_block: signature_block,
    })
}

fn decrypt_payload_internal(denc_bytes: &[u8], creds_json: &str) -> Result<Vec<u8>, String> {
    decrypt_payload_internal_at_time(denc_bytes, creds_json, current_utc_timestamp())
}

fn decrypt_payload_internal_at_time(
    denc_bytes: &[u8],
    creds_json: &str,
    now_utc: u64,
) -> Result<Vec<u8>, String> {
    let credentials: Vec<CustodianCredential> = serde_json::from_str(creds_json)
        .map_err(|e| format!("Invalid credentials JSON: {e}"))?;

    let mut reader = BufReader::new(denc_bytes);
    let (header, header_digest, header_bytes_len) = DencHeader::deserialize(&mut reader)
        .map_err(|e| format!("Deserialize header error: {e}"))?;

    // Fail closed on invalid or forged ML-DSA-65 signatures before KDF or payload decryption
    match verify_header_signature(&header) {
        Ok(None) | Ok(Some(true)) => {}
        Ok(Some(false)) | Err(_) => return Err(DencError::InvalidSignature.to_string()),
    }

    // Enforce Dead Man's Quorum timelocks & direct_share custodian ID bindings via denc-core
    let now_utc = current_utc_timestamp();
    validate_timelocks(&header, &credentials, &[], now_utc).map_err(|e| e.to_string())?;

    let total_cipher_payload = (denc_bytes.len() as u64).saturating_sub(header_bytes_len as u64);
    let mut recovered_shares = Vec::new();

    for cred in &credentials {
        if let Some(share) = &cred.direct_share {
            recovered_shares.push(share.clone());
            continue;
        }

        if let Some(descriptor) = header
            .custodians
            .iter()
            .find(|c| c.custodian_id == cred.custodian_id)
        {
            if descriptor.auth_type == AuthType::Passphrase {
                let pass = cred
                    .passphrase
                    .as_deref()
                    .ok_or_else(|| format!("Passphrase required for custodian {}", descriptor.label))?;

                let mut pass_key = derive_key_argon2id(pass.as_bytes(), &descriptor.salt)
                    .map_err(|e| format!("KDF error: {e}"))?;
                let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&pass_key));
                let share_nonce = Nonce::from_slice(&descriptor.salt[0..12]);

                let decrypted_json = cipher
                    .decrypt(
                        share_nonce,
                        Payload {
                            msg: &descriptor.encrypted_share,
                            aad: &descriptor.salt,
                        },
                    )
                    .map_err(|_| format!("Invalid passphrase for custodian {}", descriptor.label))?;

                pass_key.zeroize();

                let share: SecretShare = serde_json::from_slice(&decrypted_json)
                    .map_err(|e| format!("Parse share JSON failed: {e}"))?;
                recovered_shares.push(share);
            } else if descriptor.auth_type == AuthType::PostQuantum {
                let priv_key_b64 = cred.pqc_private_key_base64.as_deref().ok_or_else(|| {
                    format!("ML-KEM Private Key required for custodian {}", descriptor.label)
                })?;

                let pqc_share: PqcEncryptedShare =
                    serde_json::from_slice(&descriptor.encrypted_share)
                        .map_err(|e| format!("Parse PQC share error: {e}"))?;

                let share = decapsulate_share_ml_kem(priv_key_b64, &pqc_share)
                    .map_err(|e| format!("ML-KEM Decapsulation error: {e}"))?;
                recovered_shares.push(share);
            }
        }
    }

    // Re-validate timelocks against every recovered share.id before reconstructing DEK
    validate_timelocks(&header, &credentials, &recovered_shares, now_utc)
        .map_err(|e| e.to_string())?;

    if (recovered_shares.len() as u8) < header.threshold_k {
        return Err(format!(
            "Insufficient shares: provided {}, required {}",
            recovered_shares.len(),
            header.threshold_k
        ));
    }

    let mut reconstructed_dek_vec =
        combine_shares(&recovered_shares[0..header.threshold_k as usize])
            .map_err(|e| format!("Combine shares error: {e}"))?;

    if reconstructed_dek_vec.len() != 32 {
        reconstructed_dek_vec.zeroize();
        return Err("DEK integrity check failed".to_string());
    }

    let mut dek = [0u8; 32];
    dek.copy_from_slice(&reconstructed_dek_vec);
    reconstructed_dek_vec.zeroize();

    let mut decrypted_output = Vec::new();

    decrypt_stream_chunks(
        &mut reader,
        &mut decrypted_output,
        &dek,
        &header.base_nonce,
        header.cipher_suite,
        &header_digest,
        total_cipher_payload,
        |_, _| {},
        None,
    )
    .map_err(|e| format!("Stream decryption error: {e}"))?;

    dek.zeroize();
    recovered_shares.zeroize();

    Ok(decrypted_output)
}

fn encrypt_share_keyfile_internal(share_json: &str, pin: Option<&str>) -> Result<String, String> {
    let share: SecretShare =
        serde_json::from_str(share_json).map_err(|e| format!("Invalid share JSON: {e}"))?;
    if let Some(pin_str) = pin.filter(|p| !p.trim().is_empty()) {
        let enc_share = share
            .encrypt_with_pin(pin_str)
            .map_err(|e| format!("Failed to encrypt share with PIN: {e}"))?;
        serde_json::to_string_pretty(&enc_share).map_err(|e| e.to_string())
    } else {
        serde_json::to_string_pretty(&share).map_err(|e| e.to_string())
    }
}

fn encrypt_pqc_keyfile_internal(
    public_key_base64: &str,
    private_key_base64: &str,
    custodian_id: u8,
    label: &str,
    algorithm: &str,
    pin: Option<&str>,
) -> Result<String, String> {
    let algo = if algorithm.trim().is_empty() {
        "NIST-FIPS-203-ML-KEM-768"
    } else {
        algorithm.trim()
    };
    let keypair = PqcKeypair {
        public_key_base64: public_key_base64.to_string(),
        private_key_base64: private_key_base64.to_string(),
        algorithm: algo.to_string(),
    };

    if let Some(pin_str) = pin.filter(|p| !p.trim().is_empty()) {
        let enc_pqc = encrypt_pqc_keyfile_with_pin(&keypair, custodian_id, label, pin_str)
            .map_err(|e| format!("Failed to encrypt key with PIN: {e}"))?;
        serde_json::to_string_pretty(&enc_pqc).map_err(|e| e.to_string())
    } else {
        let plain_pqc = PlainPqcKeyFile {
            algorithm: algo.to_string(),
            custodian_id,
            label: label.to_string(),
            public_key_base64: public_key_base64.to_string(),
            private_key_base64: private_key_base64.to_string(),
        };
        serde_json::to_string_pretty(&plain_pqc).map_err(|e| e.to_string())
    }
}

fn parse_keyfile_internal(
    content: &str,
    pin: Option<&str>,
) -> Result<WasmKeyFileParseResult, String> {
    // 1. Try parsing as Post-Quantum Key File (.pqc / .dsa)
    if let Ok(pqc_payload) = serde_json::from_str::<PqcKeyFilePayload>(content) {
        return match pqc_payload {
            PqcKeyFilePayload::Plain(plain) => Ok(WasmKeyFileParseResult {
                custodian_id: plain.custodian_id,
                share: None,
                is_pin_protected: false,
                pqc_private_key_base64: Some(plain.private_key_base64),
                is_pqc: true,
                algorithm: Some(plain.algorithm),
                label: Some(plain.label),
            }),
            PqcKeyFilePayload::Encrypted(enc) => {
                let custodian_id = enc.custodian_id;
                let algorithm = Some(enc.algorithm.clone());
                let label = Some(enc.label.clone());
                if let Some(pin_str) = pin.filter(|p| !p.trim().is_empty()) {
                    let decrypted_priv = decrypt_pqc_keyfile_with_pin(&enc, pin_str)
                        .map_err(|e| format!("PIN decryption failed: {e}"))?;
                    Ok(WasmKeyFileParseResult {
                        custodian_id,
                        share: None,
                        is_pin_protected: true,
                        pqc_private_key_base64: Some(decrypted_priv),
                        is_pqc: true,
                        algorithm,
                        label,
                    })
                } else {
                    Ok(WasmKeyFileParseResult {
                        custodian_id,
                        share: None,
                        is_pin_protected: true,
                        pqc_private_key_base64: None,
                        is_pqc: true,
                        algorithm,
                        label,
                    })
                }
            }
        };
    }

    // 2. Try parsing as Shamir Secret Share (.dkey)
    let parsed: KeyFilePayload = serde_json::from_str(content)
        .map_err(|e| format!("Invalid key file format. Expected a valid .dkey, .pqc, or .dsa JSON file: {e}"))?;

    match parsed {
        KeyFilePayload::Plain(share) => Ok(WasmKeyFileParseResult {
            custodian_id: share.id,
            share: Some(share),
            is_pin_protected: false,
            pqc_private_key_base64: None,
            is_pqc: false,
            algorithm: Some("Shamir GF(256)".to_string()),
            label: None,
        }),
        KeyFilePayload::Encrypted(enc_share) => {
            let custodian_id = enc_share.id;
            if let Some(pin_str) = pin.filter(|p| !p.trim().is_empty()) {
                let decrypted_share = enc_share
                    .decrypt_with_pin(pin_str)
                    .map_err(|e| format!("PIN decryption failed: {e}"))?;
                Ok(WasmKeyFileParseResult {
                    custodian_id,
                    share: Some(decrypted_share),
                    is_pin_protected: true,
                    pqc_private_key_base64: None,
                    is_pqc: false,
                    algorithm: Some("Shamir GF(256) + Argon2id/AES-256-GCM".to_string()),
                    label: None,
                })
            } else {
                Ok(WasmKeyFileParseResult {
                    custodian_id,
                    share: None,
                    is_pin_protected: true,
                    pqc_private_key_base64: None,
                    is_pqc: false,
                    algorithm: Some("Shamir GF(256) + Argon2id/AES-256-GCM".to_string()),
                    label: None,
                })
            }
        }
    }
}

#[wasm_bindgen]
pub fn wasm_generate_pqc_keypair() -> Result<JsValue, JsValue> {
    let keypair = generate_ml_kem_keypair()
        .map_err(|e| JsValue::from_str(&format!("PQC Keygen failed: {e}")))?;
    serde_wasm_bindgen::to_value(&keypair)
        .map_err(|e| JsValue::from_str(&format!("Serialization failed: {e}")))
}

#[wasm_bindgen]
pub fn wasm_generate_ml_dsa_keypair() -> Result<JsValue, JsValue> {
    let keypair = generate_ml_dsa_keypair()
        .map_err(|e| JsValue::from_str(&format!("ML-DSA Keygen failed: {e}")))?;
    serde_wasm_bindgen::to_value(&keypair)
        .map_err(|e| JsValue::from_str(&format!("Serialization failed: {e}")))
}

#[wasm_bindgen]
pub fn wasm_inspect_denc(bytes: &[u8]) -> Result<JsValue, JsValue> {
    let inspection = inspect_denc_internal(bytes).map_err(|e| JsValue::from_str(&e))?;
    serde_wasm_bindgen::to_value(&inspection)
        .map_err(|e| JsValue::from_str(&format!("Serialization failed: {e}")))
}

#[wasm_bindgen]
pub fn wasm_encrypt_payload(payload_bytes: &[u8], params_json: &str) -> Result<JsValue, JsValue> {
    let out =
        encrypt_payload_internal(payload_bytes, params_json).map_err(|e| JsValue::from_str(&e))?;
    serde_wasm_bindgen::to_value(&out)
        .map_err(|e| JsValue::from_str(&format!("Serialization error: {e}")))
}

#[wasm_bindgen]
pub fn wasm_decrypt_payload(denc_bytes: &[u8], creds_json: &str) -> Result<Vec<u8>, JsValue> {
    decrypt_payload_internal(denc_bytes, creds_json).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn wasm_encrypt_share_keyfile(share_json: &str, pin: Option<String>) -> Result<String, JsValue> {
    encrypt_share_keyfile_internal(share_json, pin.as_deref()).map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn wasm_encrypt_pqc_keyfile(
    public_key_base64: &str,
    private_key_base64: &str,
    custodian_id: u8,
    label: &str,
    algorithm: &str,
    pin: Option<String>,
) -> Result<String, JsValue> {
    encrypt_pqc_keyfile_internal(
        public_key_base64,
        private_key_base64,
        custodian_id,
        label,
        algorithm,
        pin.as_deref(),
    )
    .map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn wasm_parse_keyfile(content: &str, pin: Option<String>) -> Result<JsValue, JsValue> {
    let parsed = parse_keyfile_internal(content, pin.as_deref()).map_err(|e| JsValue::from_str(&e))?;
    serde_wasm_bindgen::to_value(&parsed)
        .map_err(|e| JsValue::from_str(&format!("Serialization failed: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use denc_core::CustodianInput;

    #[test]
    fn test_wasm_xchacha20_ml_kem_ml_dsa_roundtrip_and_tamper_detection() {
        let dsa_kp = generate_ml_dsa_keypair().expect("ML-DSA keygen failed");
        let kem_kp = generate_ml_kem_keypair().expect("ML-KEM keygen failed");

        let payload = b"Zero-knowledge WASM XChaCha20-Poly1305 + ML-KEM-768 + ML-DSA-65 payload!";
        let params = EncryptionParams {
            cipher: CipherSuite::XChaCha20Poly1305,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(65536),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Alice (PQC)".to_string(),
                    auth_type: AuthType::PostQuantum,
                    passphrase: None,
                    public_key_base64: Some(kem_kp.public_key_base64.clone()),
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Bob (KeyFile)".to_string(),
                    auth_type: AuthType::KeyFile,
                    passphrase: None,
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: Some(dsa_kp.private_key_base64.clone()),
            author_label: Some("Security Officer".to_string()),
            manifest: None,
        };

        let params_json = serde_json::to_string(&params).unwrap();
        let enc = encrypt_payload_internal(payload, &params_json).expect("WASM encrypt failed");

        // Inspect header
        let inspection =
            inspect_denc_internal(&enc.encrypted_bytes).expect("WASM header inspection failed");
        assert_eq!(inspection.cipher, "XChaCha20-Poly1305");
        assert_eq!(inspection.kdf_id, 1);
        assert_eq!(inspection.kdf, "Argon2id (64MB)");
        assert_eq!(inspection.is_signature_valid, Some(true));
        assert_eq!(inspection.custodians[0].auth_type, "pqc");
        assert_eq!(inspection.custodians[1].auth_type, "keyfile");

        // Tamper with a byte in the author label inside the header -> signature must become invalid
        let mut tampered = enc.encrypted_bytes.clone();
        let label_bytes = b"Alice (PQC)";
        let pos = tampered
            .windows(label_bytes.len())
            .position(|w| w == label_bytes)
            .expect("Expected custodian label in header");
        tampered[pos] ^= 0x01;
        let tampered_inspection =
            inspect_denc_internal(&tampered).expect("Tampered header should still parse");
        assert_eq!(tampered_inspection.is_signature_valid, Some(false));

        // Decrypt with ML-KEM private key + direct share
        let bob_share = enc
            .exported_shares
            .iter()
            .find(|s| s.custodian_id == 2)
            .and_then(|s| s.share.clone())
            .expect("Expected Bob's share");

        let creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: None,
                direct_share: None,
                pqc_private_key_base64: Some(kem_kp.private_key_base64.clone()),
            },
            CustodianCredential {
                custodian_id: 2,
                passphrase: None,
                direct_share: Some(bob_share),
                pqc_private_key_base64: None,
            },
        ];
        let creds_json = serde_json::to_string(&creds).unwrap();
        let decrypted =
            decrypt_payload_internal(&enc.encrypted_bytes, &creds_json).expect("WASM decrypt failed");
        assert_eq!(decrypted, payload);

        // Tampered header (invalid signature) must fail closed on decrypt
        let tampered_err = decrypt_payload_internal(&tampered, &creds_json)
            .expect_err("Tampered signed container must fail closed in WASM decrypt");
        assert!(
            tampered_err.contains("signature verification failed"),
            "Expected signature verification error, got: {tampered_err}"
        );

        // Forged signature block with matching AEAD header AAD digest must also fail closed
        let mut forged_reader = BufReader::new(enc.encrypted_bytes.as_slice());
        let (mut forged_header, _, _) = DencHeader::deserialize(&mut forged_reader).unwrap();
        forged_header.signature_block = Some(DencSignatureBlock {
            algorithm: "NIST-FIPS-204-ML-DSA-65".to_string(),
            author_label: "Forged Author".to_string(),
            author_public_key_base64: dsa_kp.public_key_base64.clone(),
            signature_base64: "AAAA".to_string(),
        });

        let pqc_share: PqcEncryptedShare =
            serde_json::from_slice(&forged_header.custodians[0].encrypted_share).unwrap();
        let alice_share = decapsulate_share_ml_kem(&kem_kp.private_key_base64, &pqc_share).unwrap();
        let dek_vec = combine_shares(&[alice_share, creds[1].direct_share.clone().unwrap()]).unwrap();
        let mut dek = [0u8; 32];
        dek.copy_from_slice(&dek_vec);

        let (forged_header_bytes, forged_header_digest) = forged_header.serialize().unwrap();
        let mut forged_bytes = Vec::new();
        forged_bytes.extend_from_slice(&forged_header_bytes);
        let mut payload_cursor = Cursor::new(payload.as_slice());
        encrypt_stream_chunks(
            &mut payload_cursor,
            &mut forged_bytes,
            &dek,
            &forged_header.base_nonce,
            forged_header.cipher_suite,
            &forged_header_digest,
            payload.len() as u64,
            forged_header.chunk_size as usize,
            |_, _| {},
            None,
        )
        .unwrap();

        let forged_inspection = inspect_denc_internal(&forged_bytes).unwrap();
        assert_eq!(forged_inspection.is_signature_valid, Some(false));

        let forged_err = decrypt_payload_internal(&forged_bytes, &creds_json)
            .expect_err("Forged signed container with valid AEAD AAD must fail closed in WASM");
        assert!(
            forged_err.contains("signature verification failed"),
            "Expected signature verification error, got: {forged_err}"
        );
    }

    #[test]
    fn test_wasm_pin_protected_keyfiles_roundtrip_and_wrong_pin() {
        // 1. Shamir .dkey PIN protection
        let share = SecretShare {
            id: 2,
            data: vec![1, 2, 3, 4, 5, 6, 7, 8],
        };
        let share_json = serde_json::to_string(&share).unwrap();
        let enc_dkey =
            encrypt_share_keyfile_internal(&share_json, Some("CorrectPin#99")).unwrap();
        assert!(!enc_dkey.contains("[1,2,3,4,5,6,7,8]"));

        // Without PIN -> detects PIN protection without leaking share
        let locked = parse_keyfile_internal(&enc_dkey, None).unwrap();
        assert!(locked.is_pin_protected);
        assert!(locked.share.is_none());

        // Wrong PIN -> explicit error
        assert!(parse_keyfile_internal(&enc_dkey, Some("WrongPin")).is_err());

        // Correct PIN -> recovers exact share
        let unlocked = parse_keyfile_internal(&enc_dkey, Some("CorrectPin#99")).unwrap();
        assert!(unlocked.is_pin_protected);
        assert_eq!(unlocked.share, Some(share));

        // 2. Post-Quantum .pqc PIN protection
        let kem_kp = generate_ml_kem_keypair().expect("ML-KEM keygen failed");
        let enc_pqc = encrypt_pqc_keyfile_internal(
            &kem_kp.public_key_base64,
            &kem_kp.private_key_base64,
            1,
            "Alice",
            "NIST-FIPS-203-ML-KEM-768",
            Some("QuantumPin!42"),
        )
        .unwrap();
        assert!(!enc_pqc.contains(&kem_kp.private_key_base64));

        let locked_pqc = parse_keyfile_internal(&enc_pqc, None).unwrap();
        assert!(locked_pqc.is_pin_protected);
        assert!(locked_pqc.is_pqc);
        assert!(locked_pqc.pqc_private_key_base64.is_none());

        assert!(parse_keyfile_internal(&enc_pqc, Some("BadPin")).is_err());

        let unlocked_pqc = parse_keyfile_internal(&enc_pqc, Some("QuantumPin!42")).unwrap();
        assert_eq!(
            unlocked_pqc.pqc_private_key_base64.as_deref(),
            Some(kem_kp.private_key_base64.as_str())
        );
    }

    #[test]
    fn test_wasm_timelock_enforced_before_unlock_and_rejects_spoofed_share_id() {
        use std::collections::HashMap;

        let payload = b"WASM Dead Man's Quorum time-locked secret payload";
        let unlock_time = 2_000_000_000u64;
        let mut timelocks = HashMap::new();
        timelocks.insert(2, unlock_time);

        let manifest = DencManifest {
            classification: "TOP_SECRET".to_string(),
            purpose: Some("WASM Timelock Test".to_string()),
            organization: None,
            created_at_utc: 1_900_000_000,
            original_filename: Some("vault.bin".to_string()),
            is_directory: None,
            custodian_timelocks: Some(timelocks),
        };

        let params = EncryptionParams {
            cipher: CipherSuite::Aes256Gcm,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(65536),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Alice".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("AlicePass#1".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Bob (Locked)".to_string(),
                    auth_type: AuthType::KeyFile,
                    passphrase: None,
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: None,
            author_label: None,
            manifest: Some(manifest),
        };

        let params_json = serde_json::to_string(&params).unwrap();
        let enc = encrypt_payload_internal(payload, &params_json).expect("WASM encrypt failed");

        let bob_share = enc
            .exported_shares
            .iter()
            .find(|s| s.custodian_id == 2)
            .and_then(|s| s.share.clone())
            .expect("Expected Bob's share");

        // 1. Before unlock_time with real ID -> blocked by timelock
        let valid_creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("AlicePass#1".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 2,
                passphrase: None,
                direct_share: Some(bob_share.clone()),
                pqc_private_key_base64: None,
            },
        ];
        let valid_creds_json = serde_json::to_string(&valid_creds).unwrap();

        let err = decrypt_payload_internal_at_time(
            &enc.encrypted_bytes,
            &valid_creds_json,
            unlock_time - 1,
        )
        .expect_err("WASM decrypt before unlock_time must fail");
        assert!(
            err.contains("time-locked"),
            "Expected timelock error, got: {err}"
        );

        // 2. Before unlock_time with spoofed custodian_id=99 -> blocked by ID mismatch
        let spoofed_creds = vec![
            CustodianCredential {
                custodian_id: 1,
                passphrase: Some("AlicePass#1".to_string()),
                direct_share: None,
                pqc_private_key_base64: None,
            },
            CustodianCredential {
                custodian_id: 99,
                passphrase: None,
                direct_share: Some(bob_share),
                pqc_private_key_base64: None,
            },
        ];
        let spoofed_creds_json = serde_json::to_string(&spoofed_creds).unwrap();

        let err = decrypt_payload_internal_at_time(
            &enc.encrypted_bytes,
            &spoofed_creds_json,
            unlock_time - 1,
        )
        .expect_err("WASM decrypt with spoofed direct_share ID must fail");
        assert!(
            err.contains("Custodian ID mismatch"),
            "Expected Custodian ID mismatch error, got: {err}"
        );

        // 3. At/after unlock_time with real ID -> succeeds
        let decrypted =
            decrypt_payload_internal_at_time(&enc.encrypted_bytes, &valid_creds_json, unlock_time)
                .expect("WASM decrypt at unlock_time should succeed");
        assert_eq!(decrypted, payload);
    }
}
