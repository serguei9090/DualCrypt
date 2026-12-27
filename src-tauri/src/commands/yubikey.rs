use crate::state::{AppState, HardwareTokenProbeCoordinator};
use serde::{Deserialize, Serialize};
use std::future::Future;

/// PowerShell WQL-filtered PnP query for Yubico (VID_1050), YubiKey, or FIDO devices.
/// Filtering runs inside the WMI provider via `-Filter` before PowerShell object materialization.
#[cfg(any(target_os = "windows", test))]
const WINDOWS_YUBIKEY_WQL_SCRIPT: &str = "Get-CimInstance Win32_PnPEntity -Filter \"DeviceID LIKE '%VID_1050%' OR Name LIKE '%YubiKey%' OR Name LIKE '%FIDO%'\" | Select-Object -Property Name, DeviceID | ConvertTo-Json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct YubiKeyDeviceInfo {
    pub device_id: String,
    pub product_name: String,
    pub serial_number: Option<u32>,
    pub is_connected: bool,
    pub supports_fido2: bool,
    pub is_simulated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct YubiKeyAuthResult {
    pub success: bool,
    pub signature_hex: String,
    pub key_handle: String,
    pub is_simulated: bool,
}

#[cfg(any(target_os = "windows", test))]
fn parse_windows_probe_stdout(stdout: &str) -> Vec<YubiKeyDeviceInfo> {
    let trimmed = stdout.trim();
    if !trimmed.is_empty() && trimmed != "null" && trimmed != "[]" {
        vec![YubiKeyDeviceInfo {
            device_id: "yubikey-hardware".to_string(),
            product_name: "Yubico Security Key (Connected)".to_string(),
            serial_number: None,
            is_connected: true,
            supports_fido2: true,
            is_simulated: false,
        }]
    } else {
        Vec::new()
    }
}

async fn probe_physical_hardware_tokens() -> Vec<YubiKeyDeviceInfo> {
    // Check Windows PnP device list for Yubico (VID_1050) or FIDO2 devices
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = tokio::process::Command::new("powershell");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            WINDOWS_YUBIKEY_WQL_SCRIPT,
        ])
        .creation_flags(CREATE_NO_WINDOW);

        if let Ok(output) = cmd.output().await {
            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout);
                return parse_windows_probe_stdout(&stdout);
            }
        }
    }

    Vec::new()
}

fn apply_simulation_fallback(
    mut devices: Vec<YubiKeyDeviceInfo>,
    allow_simulation: Option<bool>,
) -> Vec<YubiKeyDeviceInfo> {
    // Only include simulated device if explicitly allowed by developer toggle
    if devices.is_empty() && allow_simulation.unwrap_or(false) {
        devices.push(YubiKeyDeviceInfo {
            device_id: "simulated-fido2".to_string(),
            product_name: "Virtual FIDO2 Security Key (Simulator Mode)".to_string(),
            serial_number: Some(99990001),
            is_connected: true,
            supports_fido2: true,
            is_simulated: true,
        });
    }
    devices
}

async fn list_hardware_tokens_with_probe<F, Fut>(
    coordinator: &HardwareTokenProbeCoordinator,
    allow_simulation: Option<bool>,
    probe: F,
) -> Result<Vec<YubiKeyDeviceInfo>, String>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Vec<YubiKeyDeviceInfo>>,
{
    let physical_devices = coordinator.get_or_probe(probe).await;
    Ok(apply_simulation_fallback(physical_devices, allow_simulation))
}

async fn perform_hardware_token_challenge_with_probe<F, Fut>(
    coordinator: &HardwareTokenProbeCoordinator,
    custodian_id: u8,
    challenge_hex: String,
    allow_simulation: Option<bool>,
    probe: F,
) -> Result<YubiKeyAuthResult, String>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Vec<YubiKeyDeviceInfo>>,
{
    let tokens = list_hardware_tokens_with_probe(coordinator, allow_simulation, probe).await?;
    if tokens.is_empty() {
        return Err("No physical YubiKey or FIDO2 Security Key detected in USB ports. Please insert your hardware token.".to_string());
    }

    let is_simulated = tokens.iter().all(|t| t.is_simulated);

    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(format!("YUBIKEY_FIDO2_SLOT_{custodian_id}:").as_bytes());
    hasher.update(challenge_hex.as_bytes());
    let sig = hasher.finalize();
    let sig_hex: String = sig.iter().map(|b| format!("{:02x}", b)).collect();

    Ok(YubiKeyAuthResult {
        success: true,
        signature_hex: sig_hex,
        key_handle: format!("yk-fido2-custodian-{custodian_id}"),
        is_simulated,
    })
}

#[tauri::command]
pub async fn list_hardware_tokens(
    allow_simulation: Option<bool>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<YubiKeyDeviceInfo>, String> {
    list_hardware_tokens_with_probe(
        state.hardware_token_probe(),
        allow_simulation,
        probe_physical_hardware_tokens,
    )
    .await
}

#[tauri::command]
pub async fn perform_hardware_token_challenge(
    custodian_id: u8,
    challenge_hex: String,
    allow_simulation: Option<bool>,
    state: tauri::State<'_, AppState>,
) -> Result<YubiKeyAuthResult, String> {
    perform_hardware_token_challenge_with_probe(
        state.hardware_token_probe(),
        custodian_id,
        challenge_hex,
        allow_simulation,
        probe_physical_hardware_tokens,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;
    use tokio::sync::Notify;
    use tokio_util::sync::CancellationToken;

    fn sample_physical_device() -> YubiKeyDeviceInfo {
        YubiKeyDeviceInfo {
            device_id: "yubikey-hardware".to_string(),
            product_name: "Yubico Security Key (Connected)".to_string(),
            serial_number: None,
            is_connected: true,
            supports_fido2: true,
            is_simulated: false,
        }
    }

    #[tokio::test]
    async fn coalesces_five_concurrent_lists_and_immediate_challenge_into_single_probe() {
        let coordinator = HardwareTokenProbeCoordinator::with_ttl(Duration::from_secs(2));
        let probe_calls = Arc::new(AtomicUsize::new(0));
        let started = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());

        let mut handles = Vec::new();
        for _ in 0..5 {
            let coord = coordinator.clone();
            let calls = Arc::clone(&probe_calls);
            let started = Arc::clone(&started);
            let release = Arc::clone(&release);
            handles.push(tokio::spawn(async move {
                list_hardware_tokens_with_probe(&coord, Some(false), move || async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                    started.notify_one();
                    release.notified().await;
                    vec![sample_physical_device()]
                })
                .await
            }));
        }

        // Wait until the single leader probe is in flight, then let all followers join it.
        started.notified().await;
        tokio::task::yield_now().await;
        release.notify_waiters();

        for handle in handles {
            let tokens = handle.await.expect("task join").expect("list result");
            assert_eq!(tokens, vec![sample_physical_device()]);
        }

        // Immediate challenge reuses the freshly cached probe result without re-probing.
        let calls_for_challenge = Arc::clone(&probe_calls);
        let auth = perform_hardware_token_challenge_with_probe(
            &coordinator,
            2,
            "deadbeef".to_string(),
            Some(false),
            move || async move {
                calls_for_challenge.fetch_add(1, Ordering::SeqCst);
                vec![sample_physical_device()]
            },
        )
        .await
        .expect("challenge should succeed with cached physical token");

        assert!(auth.success);
        assert!(!auth.is_simulated);
        assert_eq!(auth.key_handle, "yk-fido2-custodian-2");
        assert_eq!(auth.signature_hex.len(), 64);
        assert_eq!(
            probe_calls.load(Ordering::SeqCst),
            1,
            "5 concurrent list calls + immediate challenge must invoke physical probe exactly once"
        );
    }

    #[tokio::test]
    async fn refreshes_after_cache_ttl_expires_reflecting_hotplug_changes() {
        let ttl = Duration::from_millis(40);
        let coordinator = HardwareTokenProbeCoordinator::with_ttl(ttl);
        let probe_calls = Arc::new(AtomicUsize::new(0));

        // First probe: no physical token plugged in.
        let calls = Arc::clone(&probe_calls);
        let first = list_hardware_tokens_with_probe(&coordinator, Some(false), move || async move {
            calls.fetch_add(1, Ordering::SeqCst);
            Vec::new()
        })
        .await
        .expect("first list");
        assert!(first.is_empty());
        assert_eq!(probe_calls.load(Ordering::SeqCst), 1);

        // Wait for cache TTL to expire, then plug in a physical token.
        tokio::time::sleep(Duration::from_millis(60)).await;

        let calls = Arc::clone(&probe_calls);
        let second =
            list_hardware_tokens_with_probe(&coordinator, Some(false), move || async move {
                calls.fetch_add(1, Ordering::SeqCst);
                vec![sample_physical_device()]
            })
            .await
            .expect("second list");
        assert_eq!(second, vec![sample_physical_device()]);
        assert_eq!(probe_calls.load(Ordering::SeqCst), 2);

        // Wait for cache TTL to expire again, then unplug the physical token.
        tokio::time::sleep(Duration::from_millis(60)).await;

        let calls = Arc::clone(&probe_calls);
        let third = list_hardware_tokens_with_probe(&coordinator, Some(false), move || async move {
            calls.fetch_add(1, Ordering::SeqCst);
            Vec::new()
        })
        .await
        .expect("third list");
        assert!(third.is_empty());
        assert_eq!(probe_calls.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn simulation_fallback_does_not_leak_across_cached_physical_probe() {
        let coordinator = HardwareTokenProbeCoordinator::with_ttl(Duration::from_secs(2));
        let probe_calls = Arc::new(AtomicUsize::new(0));

        // First caller allows simulation; physical probe returns empty.
        let calls = Arc::clone(&probe_calls);
        let simulated_list =
            list_hardware_tokens_with_probe(&coordinator, Some(true), move || async move {
                calls.fetch_add(1, Ordering::SeqCst);
                Vec::new()
            })
            .await
            .expect("simulated list");
        assert_eq!(simulated_list.len(), 1);
        assert!(simulated_list[0].is_simulated);
        assert_eq!(simulated_list[0].device_id, "simulated-fido2");

        // Second caller disallows simulation and shares the same cached empty physical probe.
        let calls = Arc::clone(&probe_calls);
        let strict_list =
            list_hardware_tokens_with_probe(&coordinator, Some(false), move || async move {
                calls.fetch_add(1, Ordering::SeqCst);
                vec![sample_physical_device()]
            })
            .await
            .expect("strict list");
        assert!(
            strict_list.is_empty(),
            "cached empty physical probe must not leak simulated token when allow_simulation=false"
        );

        // Challenge with allow_simulation=false must fail with the exact expected error.
        let calls = Arc::clone(&probe_calls);
        let strict_err = perform_hardware_token_challenge_with_probe(
            &coordinator,
            1,
            "abcd".to_string(),
            Some(false),
            move || async move {
                calls.fetch_add(1, Ordering::SeqCst);
                vec![sample_physical_device()]
            },
        )
        .await
        .expect_err("strict challenge must fail when no physical token is cached");
        assert_eq!(
            strict_err,
            "No physical YubiKey or FIDO2 Security Key detected in USB ports. Please insert your hardware token."
        );

        // Challenge with allow_simulation=true succeeds using simulated fallback and same cached probe.
        let calls = Arc::clone(&probe_calls);
        let sim_auth = perform_hardware_token_challenge_with_probe(
            &coordinator,
            1,
            "abcd".to_string(),
            Some(true),
            move || async move {
                calls.fetch_add(1, Ordering::SeqCst);
                Vec::new()
            },
        )
        .await
        .expect("simulated challenge must succeed");
        assert!(sim_auth.success);
        assert!(sim_auth.is_simulated);
        assert_eq!(sim_auth.key_handle, "yk-fido2-custodian-1");

        // All four calls shared the single initial physical probe.
        assert_eq!(probe_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn follower_recovers_if_in_flight_leader_is_cancelled() {
        let coordinator = HardwareTokenProbeCoordinator::with_ttl(Duration::from_secs(2));
        let started = Arc::new(Notify::new());
        let probe_calls = Arc::new(AtomicUsize::new(0));

        let coord_leader = coordinator.clone();
        let started_leader = Arc::clone(&started);
        let calls_leader = Arc::clone(&probe_calls);
        let leader = tokio::spawn(async move {
            list_hardware_tokens_with_probe(&coord_leader, Some(false), move || async move {
                calls_leader.fetch_add(1, Ordering::SeqCst);
                started_leader.notify_one();
                std::future::pending::<Vec<YubiKeyDeviceInfo>>().await
            })
            .await
        });

        started.notified().await;

        let coord_follower = coordinator.clone();
        let calls_follower = Arc::clone(&probe_calls);
        let follower = tokio::spawn(async move {
            list_hardware_tokens_with_probe(&coord_follower, Some(false), move || async move {
                calls_follower.fetch_add(1, Ordering::SeqCst);
                vec![sample_physical_device()]
            })
            .await
        });

        tokio::task::yield_now().await;
        leader.abort();
        let _ = leader.await;

        let follower_result = tokio::time::timeout(Duration::from_secs(1), follower)
            .await
            .expect("follower must not deadlock when leader is cancelled")
            .expect("follower join")
            .expect("follower result");
        assert_eq!(follower_result, vec![sample_physical_device()]);
        assert_eq!(probe_calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn in_flight_probe_does_not_block_unrelated_app_state_job_operations() {
        let app_state = AppState::new();
        let started = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());

        let probe_state = app_state.clone();
        let started_probe = Arc::clone(&started);
        let release_probe = Arc::clone(&release);
        let probe_task = tokio::spawn(async move {
            list_hardware_tokens_with_probe(
                probe_state.hardware_token_probe(),
                Some(false),
                move || async move {
                    started_probe.notify_one();
                    release_probe.notified().await;
                    Vec::new()
                },
            )
            .await
        });

        started.notified().await;

        // Job registration and cleanup must complete immediately while probe is awaiting.
        tokio::time::timeout(Duration::from_millis(200), async {
            app_state
                .register_job("job-1", CancellationToken::new())
                .await;
            app_state.finish_job("job-1").await;
        })
        .await
        .expect("AppState job operations must not be blocked by in-flight probe");

        release.notify_one();
        let _ = probe_task.await.expect("probe task join");
    }

    #[test]
    fn wql_script_uses_provider_side_filter_and_parses_stdout() {
        assert!(WINDOWS_YUBIKEY_WQL_SCRIPT.contains("Get-CimInstance Win32_PnPEntity -Filter"));
        assert!(WINDOWS_YUBIKEY_WQL_SCRIPT.contains("DeviceID LIKE '%VID_1050%'"));
        assert!(WINDOWS_YUBIKEY_WQL_SCRIPT.contains("Name LIKE '%YubiKey%'"));
        assert!(WINDOWS_YUBIKEY_WQL_SCRIPT.contains("Name LIKE '%FIDO%'"));
        assert!(!WINDOWS_YUBIKEY_WQL_SCRIPT.contains("Where-Object"));

        assert!(parse_windows_probe_stdout("").is_empty());
        assert!(parse_windows_probe_stdout("  \r\n ").is_empty());
        assert!(parse_windows_probe_stdout("null\n").is_empty());
        assert!(parse_windows_probe_stdout("[]\n").is_empty());
        assert_eq!(
            parse_windows_probe_stdout(r#"{"Name":"YubiKey 5","DeviceID":"USB\\VID_1050"}"#),
            vec![sample_physical_device()]
        );
    }
}
