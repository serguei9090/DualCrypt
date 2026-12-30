use crate::state::AppState;
use denc_core::cipher::CipherSuite;
use denc_core::container::AuthType;
use denc_core::{encrypt_file, CustodianInput, EncryptionParams, ExportedKeyShare};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tauri::ipc::Channel;

#[derive(Debug, Serialize, Clone)]
pub struct ProgressPayload {
    pub job_id: String,
    pub bytes_processed: u64,
    pub total_bytes: u64,
    pub percentage: f32,
    pub throughput_bytes_per_sec: u64,
    pub eta_seconds: u32,
    pub phase: String,
}

#[derive(Debug, Deserialize)]
pub struct EncryptCustodianPayload {
    pub custodian_id: u8,
    pub label: String,
    pub auth_type: String, // "passphrase" | "keyfile" | "otp" | "postquantum"
    pub passphrase: Option<String>,
    pub public_key_base64: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct StartEncryptRequest {
    #[serde(default)]
    pub job_id: Option<String>,
    #[serde(default)]
    pub input_path: String,
    #[serde(default)]
    pub input_paths: Option<Vec<String>>,
    pub output_path: String,
    pub cipher: String, // "aes-256-gcm" | "xchacha20-poly1305"
    pub threshold_k: u8,
    pub total_n: u8,
    pub custodians: Vec<EncryptCustodianPayload>,
    pub author_signing_key_base64: Option<String>,
    pub author_label: Option<String>,
    pub manifest: Option<denc_core::container::DencManifest>,
}

impl StartEncryptRequest {
    /// Returns the effective list of input paths, preferring `input_paths` when non-empty
    /// and falling back to the backward-compatible `input_path`.
    pub fn resolved_input_paths(&self) -> Vec<String> {
        if let Some(ref paths) = self.input_paths {
            let filtered: Vec<String> = paths
                .iter()
                .map(|p| p.trim().to_string())
                .filter(|p| !p.is_empty())
                .collect();
            if !filtered.is_empty() {
                return filtered;
            }
        }
        let single = self.input_path.trim();
        if !single.is_empty() {
            vec![single.to_string()]
        } else {
            Vec::new()
        }
    }

    /// Returns the trimmed client-supplied `job_id` when non-empty, or generates a fresh UUID v4.
    pub fn resolved_job_id(&self) -> String {
        self.job_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string())
    }
}

#[derive(Debug, Serialize)]
pub struct EncryptResponse {
    pub job_id: String,
    pub bytes_encrypted: u64,
    pub exported_shares: Vec<ExportedKeyShare>,
    pub author_signature_block: Option<denc_core::container::DencSignatureBlock>,
}

pub fn validate_encrypt_request(
    request: &StartEncryptRequest,
) -> Result<Vec<CustodianInput>, String> {
    if request.resolved_input_paths().is_empty() {
        return Err("At least one input file or folder path is required for encryption.".to_string());
    }

    if request.threshold_k < 2 || request.total_n < request.threshold_k || request.total_n > 16 {
        return Err(format!(
            "Invalid quorum policy ({}-of-{}): threshold must satisfy 2 <= k <= n <= 16.",
            request.threshold_k, request.total_n
        ));
    }

    if request.custodians.len() != request.total_n as usize {
        return Err(format!(
            "Quorum custodian count mismatch: expected {} custodians, received {}.",
            request.total_n,
            request.custodians.len()
        ));
    }

    if let Some(ref signing_key) = request.author_signing_key_base64 {
        if signing_key.trim().is_empty() {
            return Err(
                "Author signing key cannot be empty when author signature is enabled.".to_string(),
            );
        }
    }

    let mut custodians = Vec::with_capacity(request.custodians.len());
    for c in &request.custodians {
        let display_label = if c.label.trim().is_empty() {
            format!("Custodian {}", c.custodian_id)
        } else {
            c.label.trim().to_string()
        };

        let auth_type = match c.auth_type.to_lowercase().as_str() {
            "keyfile" => AuthType::KeyFile,
            "otp" => AuthType::OtpChallenge,
            "postquantum" | "pqc" => AuthType::PostQuantum,
            _ => AuthType::Passphrase,
        };

        if matches!(auth_type, AuthType::Passphrase) {
            let has_passphrase = c
                .passphrase
                .as_deref()
                .map(|p| !p.trim().is_empty())
                .unwrap_or(false);
            if !has_passphrase {
                return Err(format!(
                    "{} (Custodian #{}) requires a non-empty passphrase.",
                    display_label, c.custodian_id
                ));
            }
        }

        if matches!(auth_type, AuthType::PostQuantum) {
            if let Some(ref pk) = c.public_key_base64 {
                if pk.trim().is_empty() {
                    return Err(format!(
                        "{} (Custodian #{}) has an empty Post-Quantum public key.",
                        display_label, c.custodian_id
                    ));
                }
            }
        }

        custodians.push(CustodianInput {
            custodian_id: c.custodian_id,
            label: c.label.clone(),
            auth_type,
            passphrase: c.passphrase.clone(),
            public_key_base64: c.public_key_base64.clone(),
        });
    }

    Ok(custodians)
}

#[tauri::command]
pub async fn start_encryption(
    request: StartEncryptRequest,
    on_progress: Channel<ProgressPayload>,
    state: tauri::State<'_, AppState>,
) -> Result<EncryptResponse, String> {
    let custodians = validate_encrypt_request(&request)?;

    let job_id = request.resolved_job_id();
    let cancel_token = tokio_util::sync::CancellationToken::new();
    state.register_job(&job_id, cancel_token.clone()).await;

    let cipher = match request.cipher.to_lowercase().as_str() {
        "xchacha20-poly1305" => CipherSuite::XChaCha20Poly1305,
        _ => CipherSuite::Aes256Gcm,
    };

    let input_paths = request.resolved_input_paths();
    let output_path = request.output_path.clone();
    let job_id_clone = job_id.clone();

    let params = EncryptionParams {
        cipher,
        threshold_k: request.threshold_k,
        total_n: request.total_n,
        chunk_size: None,
        custodians,
        author_signing_key_base64: request.author_signing_key_base64,
        author_label: request.author_label,
        manifest: request.manifest,
    };

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let cancel_flag_watcher = cancel_flag.clone();

    tokio::spawn(async move {
        cancel_token.cancelled().await;
        cancel_flag_watcher.store(true, Ordering::Relaxed);
    });

    let task_result = tokio::task::spawn_blocking(move || {
        let start_time = Instant::now();
        let mut last_emit = Instant::now();

        let progress_cb = |processed: u64, total: u64| {
            if last_emit.elapsed().as_millis() > 50 || processed == total {
                last_emit = Instant::now();
                let elapsed_secs = start_time.elapsed().as_secs_f64().max(0.001);
                let throughput = (processed as f64 / elapsed_secs) as u64;
                let percentage = if total > 0 {
                    (processed as f32 / total as f32) * 100.0
                } else {
                    100.0
                };
                let remaining_bytes = total.saturating_sub(processed);
                let eta_seconds = if throughput > 0 {
                    (remaining_bytes / throughput) as u32
                } else {
                    0
                };

                let _ = on_progress.send(ProgressPayload {
                    job_id: job_id_clone.clone(),
                    bytes_processed: processed,
                    total_bytes: total,
                    percentage,
                    throughput_bytes_per_sec: throughput,
                    eta_seconds,
                    phase: if processed == total {
                        "Finalizing Authenticated Container".to_string()
                    } else {
                        "Streaming AEAD Cipher".to_string()
                    },
                });
            }
        };

        if input_paths.len() != 1 {
            return Err(denc_core::error::DencError::Custom(
                "Multi-item bundle encryption requires the USTAR encrypt_paths backend.".to_string(),
            ));
        }

        encrypt_file(
            &input_paths[0],
            &output_path,
            params,
            progress_cb,
            Some(cancel_flag),
        )
    })
    .await;

    state.finish_job(&job_id).await;

    let result = task_result
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;

    Ok(EncryptResponse {
        job_id,
        bytes_encrypted: result.bytes_encrypted,
        exported_shares: result.exported_shares,
        author_signature_block: result.author_signature_block,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_base_request() -> StartEncryptRequest {
        StartEncryptRequest {
            job_id: None,
            input_path: "/tmp/in.pdf".to_string(),
            input_paths: None,
            output_path: "/tmp/in.pdf.denc".to_string(),
            cipher: "aes-256-gcm".to_string(),
            threshold_k: 2,
            total_n: 2,
            custodians: vec![
                EncryptCustodianPayload {
                    custodian_id: 1,
                    label: "Custodian 1".to_string(),
                    auth_type: "passphrase".to_string(),
                    passphrase: Some("correct-horse-battery-staple".to_string()),
                    public_key_base64: None,
                },
                EncryptCustodianPayload {
                    custodian_id: 2,
                    label: "Custodian 2".to_string(),
                    auth_type: "keyfile".to_string(),
                    passphrase: None,
                    public_key_base64: None,
                },
            ],
            author_signing_key_base64: None,
            author_label: None,
            manifest: None,
        }
    }

    #[test]
    fn accepts_valid_encrypt_request() {
        let req = make_base_request();
        let res = validate_encrypt_request(&req);
        assert!(res.is_ok());
        assert_eq!(res.unwrap().len(), 2);
    }

    #[test]
    fn rejects_empty_passphrase() {
        let mut req = make_base_request();
        req.custodians[0].passphrase = Some("   ".to_string());
        let err = validate_encrypt_request(&req).unwrap_err();
        assert!(err.contains("requires a non-empty passphrase"));
    }

    #[test]
    fn rejects_missing_passphrase() {
        let mut req = make_base_request();
        req.custodians[0].passphrase = None;
        let err = validate_encrypt_request(&req).unwrap_err();
        assert!(err.contains("requires a non-empty passphrase"));
    }

    #[test]
    fn rejects_empty_author_signing_key() {
        let mut req = make_base_request();
        req.author_signing_key_base64 = Some("".to_string());
        let err = validate_encrypt_request(&req).unwrap_err();
        assert!(err.contains("Author signing key cannot be empty"));
    }

    #[test]
    fn rejects_invalid_quorum_bounds() {
        let mut req = make_base_request();
        req.threshold_k = 4;
        req.total_n = 3;
        let err = validate_encrypt_request(&req).unwrap_err();
        assert!(err.contains("2 <= k <= n <= 16"));
    }

    #[test]
    fn resolves_multi_input_paths_with_backward_compatibility() {
        let mut req = make_base_request();
        assert_eq!(req.resolved_input_paths(), vec!["/tmp/in.pdf".to_string()]);

        req.input_paths = Some(vec![
            "/tmp/a.txt".to_string(),
            "/tmp/folder".to_string(),
        ]);
        assert_eq!(
            req.resolved_input_paths(),
            vec!["/tmp/a.txt".to_string(), "/tmp/folder".to_string()]
        );
        assert!(validate_encrypt_request(&req).is_ok());

        req.input_path.clear();
        req.input_paths = Some(vec![]);
        let err = validate_encrypt_request(&req).unwrap_err();
        assert!(err.contains("At least one input file or folder path"));
    }

    #[test]
    fn resolves_explicit_job_id_and_trims_whitespace() {
        let mut req = make_base_request();
        req.job_id = Some("  client-encrypt-uuid-123  ".to_string());
        assert_eq!(req.resolved_job_id(), "client-encrypt-uuid-123");
    }

    #[test]
    fn falls_back_to_uuid_when_job_id_is_missing_or_blank() {
        let mut req = make_base_request();
        let generated_from_none = req.resolved_job_id();
        assert!(uuid::Uuid::parse_str(&generated_from_none).is_ok());

        req.job_id = Some("   ".to_string());
        let generated_from_blank = req.resolved_job_id();
        assert!(uuid::Uuid::parse_str(&generated_from_blank).is_ok());
        assert_ne!(generated_from_none, generated_from_blank);
    }

    #[tokio::test]
    async fn app_state_cancels_registered_encrypt_job_by_resolved_id() {
        let mut req = make_base_request();
        req.job_id = Some("encrypt-job-42".to_string());
        let job_id = req.resolved_job_id();

        let state = AppState::new();
        let token = tokio_util::sync::CancellationToken::new();
        state.register_job(&job_id, token.clone()).await;

        assert!(!token.is_cancelled());
        assert!(state.abort_job(&job_id).await.is_ok());
        assert!(token.is_cancelled());
        assert!(state.abort_job(&job_id).await.is_err());
    }
}
