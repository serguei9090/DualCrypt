use denc_core::container::DencSignatureBlock;
use denc_core::error::DencError;
use denc_core::pqc::{generate_ml_dsa_keypair, generate_ml_kem_keypair};
use denc_core::{
    decrypt_stream, encrypt_stream, inspect_stream, CustodianCredential, EncryptionParams,
    ExportedKeyShare, HeaderInspection,
};
use std::io::Cursor;
use wasm_bindgen::prelude::*;

#[derive(serde::Serialize)]
struct WasmEncResult {
    encrypted_bytes: Vec<u8>,
    exported_shares: Vec<ExportedKeyShare>,
    author_signature_block: Option<DencSignatureBlock>,
}

fn inspect_denc_inner(bytes: &[u8]) -> Result<HeaderInspection, DencError> {
    let mut cursor = Cursor::new(bytes);
    inspect_stream(&mut cursor)
}

fn encrypt_payload_inner(
    payload_bytes: &[u8],
    params_json: &str,
) -> Result<WasmEncResult, DencError> {
    let params: EncryptionParams = serde_json::from_str(params_json)?;
    let mut input_cursor = Cursor::new(payload_bytes);
    let mut output_bytes = Vec::new();
    let result = encrypt_stream(
        &mut input_cursor,
        &mut output_bytes,
        payload_bytes.len() as u64,
        params,
        |_, _| {},
        None,
    )?;

    Ok(WasmEncResult {
        encrypted_bytes: output_bytes,
        exported_shares: result.exported_shares,
        author_signature_block: result.author_signature_block,
    })
}

fn decrypt_payload_inner(
    denc_bytes: &[u8],
    creds_json: &str,
    current_timestamp_utc: u64,
) -> Result<Vec<u8>, DencError> {
    let credentials: Vec<CustodianCredential> = serde_json::from_str(creds_json)?;
    let mut input_cursor = Cursor::new(denc_bytes);
    let mut decrypted_output = Vec::new();
    decrypt_stream(
        &mut input_cursor,
        &mut decrypted_output,
        denc_bytes.len() as u64,
        credentials,
        current_timestamp_utc,
        |_, _| {},
        None,
    )?;
    Ok(decrypted_output)
}

#[wasm_bindgen]
pub fn wasm_generate_pqc_keypair() -> Result<JsValue, JsValue> {
    let keypair = generate_ml_kem_keypair()
        .map_err(|e| JsValue::from_str(&format!("PQC Keygen failed: {}", e)))?;
    serde_wasm_bindgen::to_value(&keypair)
        .map_err(|e| JsValue::from_str(&format!("Serialization failed: {}", e)))
}

#[wasm_bindgen]
pub fn wasm_generate_ml_dsa_keypair() -> Result<JsValue, JsValue> {
    let keypair = generate_ml_dsa_keypair()
        .map_err(|e| JsValue::from_str(&format!("ML-DSA Keygen failed: {}", e)))?;
    serde_wasm_bindgen::to_value(&keypair)
        .map_err(|e| JsValue::from_str(&format!("Serialization failed: {}", e)))
}

#[wasm_bindgen]
pub fn wasm_inspect_denc(bytes: &[u8]) -> Result<JsValue, JsValue> {
    let inspection = inspect_denc_inner(bytes)
        .map_err(|e| JsValue::from_str(&format!("Failed to parse DENC header: {}", e)))?;

    serde_wasm_bindgen::to_value(&inspection)
        .map_err(|e| JsValue::from_str(&format!("Serialization failed: {}", e)))
}

#[wasm_bindgen]
pub fn wasm_encrypt_payload(payload_bytes: &[u8], params_json: &str) -> Result<JsValue, JsValue> {
    let out = encrypt_payload_inner(payload_bytes, params_json)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;

    serde_wasm_bindgen::to_value(&out)
        .map_err(|e| JsValue::from_str(&format!("Serialization error: {}", e)))
}

#[wasm_bindgen]
pub fn wasm_decrypt_payload(denc_bytes: &[u8], creds_json: &str) -> Result<Vec<u8>, JsValue> {
    let current_timestamp_utc = (js_sys::Date::now() / 1000.0).max(0.0) as u64;
    decrypt_payload_inner(denc_bytes, creds_json, current_timestamp_utc)
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use denc_core::cipher::CipherSuite;
    use denc_core::container::{AuthType, DencManifest};
    use denc_core::CustodianInput;
    use std::collections::HashMap;

    #[test]
    fn test_wasm_adapter_roundtrip_inspect_and_timelock_enforcement() {
        let original_payload = b"WASM ZERO-KNOWLEDGE ENCRYPTED PAYLOAD".repeat(25);
        let unlock_time = 2_500_000_000u64;
        let mut timelocks = HashMap::new();
        timelocks.insert(2, unlock_time);

        let signing_keypair = generate_ml_dsa_keypair().expect("ML-DSA keygen failed");

        let params = EncryptionParams {
            cipher: CipherSuite::XChaCha20Poly1305,
            threshold_k: 2,
            total_n: 2,
            chunk_size: Some(512),
            custodians: vec![
                CustodianInput {
                    custodian_id: 1,
                    label: "Browser Custodian 1".to_string(),
                    auth_type: AuthType::Passphrase,
                    passphrase: Some("WasmPass#1".to_string()),
                    public_key_base64: None,
                },
                CustodianInput {
                    custodian_id: 2,
                    label: "Browser Custodian 2 (Time-Locked)".to_string(),
                    auth_type: AuthType::KeyFile,
                    passphrase: None,
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: Some(signing_keypair.private_key_base64.clone()),
            author_label: Some("Web Author".to_string()),
            manifest: Some(DencManifest {
                classification: "SECRET".to_string(),
                purpose: Some("WASM Timelock Test".to_string()),
                organization: Some("DualCrypt Web".to_string()),
                created_at_utc: 1_900_000_000,
                original_filename: Some("secret.txt".to_string()),
                is_directory: None,
                custodian_timelocks: Some(timelocks),
            }),
        };

        let params_json = serde_json::to_string(&params).unwrap();
        let enc_out = encrypt_payload_inner(&original_payload, &params_json)
            .expect("WASM encrypt adapter failed");

        assert_eq!(enc_out.exported_shares.len(), 1);
        assert!(enc_out.author_signature_block.is_some());
        let share2 = enc_out.exported_shares[0].share.clone().unwrap();

        let inspection =
            inspect_denc_inner(&enc_out.encrypted_bytes).expect("WASM inspect adapter failed");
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
                passphrase: Some("WasmPass#1".to_string()),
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
        let creds_json = serde_json::to_string(&creds).unwrap();

        // Decryption prior to unlock_time must be rejected with TimelockActive
        let err = decrypt_payload_inner(&enc_out.encrypted_bytes, &creds_json, unlock_time - 60)
            .expect_err("WASM decrypt adapter must reject time-locked share");
        match err {
            DencError::TimelockActive {
                custodian_id,
                unlock_time: got_unlock,
                current_time,
            } => {
                assert_eq!(custodian_id, 2);
                assert_eq!(got_unlock, unlock_time);
                assert_eq!(current_time, unlock_time - 60);
            }
            other => panic!("Expected TimelockActive, got {:?}", other),
        }

        // Decryption at or after unlock_time must succeed
        let decrypted = decrypt_payload_inner(&enc_out.encrypted_bytes, &creds_json, unlock_time)
            .expect("WASM decrypt adapter should succeed once unlocked");
        assert_eq!(decrypted, original_payload);
    }
}
