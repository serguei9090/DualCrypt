use crate::commands::yubikey::YubiKeyDeviceInfo;
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tokio::sync::{watch, Mutex};
use tokio_util::sync::CancellationToken;

/// Default cache TTL for physical hardware-token discovery probes.
/// Kept short (2.5s) so USB hot-plug/unplug events surface promptly.
pub const DEFAULT_HARDWARE_TOKEN_CACHE_TTL: Duration = Duration::from_millis(2500);

struct CachedPhysicalProbe {
    devices: Vec<YubiKeyDeviceInfo>,
    fetched_at: Instant,
}

struct InFlightProbe {
    id: u64,
    rx: watch::Receiver<Option<Vec<YubiKeyDeviceInfo>>>,
}

#[derive(Default)]
struct ProbeCoordinatorState {
    cached: Option<CachedPhysicalProbe>,
    in_flight: Option<InFlightProbe>,
    next_flight_id: u64,
}

struct ProbeCoordinatorInner {
    ttl: Duration,
    state: StdMutex<ProbeCoordinatorState>,
}

/// Coordinates physical hardware-token probes across concurrent Tauri commands.
///
/// Concurrent callers share a single in-flight probe future, and completed
/// physical scan results are cached for `ttl`. Uses a dedicated short-lived
/// `std::sync::Mutex` that is never held across `.await` points so unrelated
/// `AppState` job operations are never blocked.
#[derive(Clone)]
pub struct HardwareTokenProbeCoordinator {
    inner: Arc<ProbeCoordinatorInner>,
}

impl Default for HardwareTokenProbeCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

struct InFlightGuard<'a> {
    coordinator: &'a HardwareTokenProbeCoordinator,
    flight_id: u64,
    completed: bool,
}

impl Drop for InFlightGuard<'_> {
    fn drop(&mut self) {
        if !self.completed {
            let mut state = self
                .coordinator
                .inner
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if state
                .in_flight
                .as_ref()
                .is_some_and(|flight| flight.id == self.flight_id)
            {
                state.in_flight = None;
            }
        }
    }
}

impl HardwareTokenProbeCoordinator {
    pub fn new() -> Self {
        Self::with_ttl(DEFAULT_HARDWARE_TOKEN_CACHE_TTL)
    }

    pub fn with_ttl(ttl: Duration) -> Self {
        Self {
            inner: Arc::new(ProbeCoordinatorInner {
                ttl,
                state: StdMutex::new(ProbeCoordinatorState::default()),
            }),
        }
    }

    pub async fn get_or_probe<F, Fut>(&self, probe: F) -> Vec<YubiKeyDeviceInfo>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Vec<YubiKeyDeviceInfo>>,
    {
        enum Action {
            Cached(Vec<YubiKeyDeviceInfo>),
            Wait(watch::Receiver<Option<Vec<YubiKeyDeviceInfo>>>),
            Lead {
                flight_id: u64,
                tx: watch::Sender<Option<Vec<YubiKeyDeviceInfo>>>,
            },
        }

        loop {
            let action = {
                let mut state = self
                    .inner
                    .state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());

                if let Some(entry) = &state.cached {
                    if entry.fetched_at.elapsed() < self.inner.ttl {
                        Action::Cached(entry.devices.clone())
                    } else if let Some(flight) = &state.in_flight {
                        Action::Wait(flight.rx.clone())
                    } else {
                        let flight_id = state.next_flight_id;
                        state.next_flight_id = state.next_flight_id.wrapping_add(1);
                        let (tx, rx) = watch::channel(None);
                        state.in_flight = Some(InFlightProbe { id: flight_id, rx });
                        Action::Lead { flight_id, tx }
                    }
                } else if let Some(flight) = &state.in_flight {
                    Action::Wait(flight.rx.clone())
                } else {
                    let flight_id = state.next_flight_id;
                    state.next_flight_id = state.next_flight_id.wrapping_add(1);
                    let (tx, rx) = watch::channel(None);
                    state.in_flight = Some(InFlightProbe { id: flight_id, rx });
                    Action::Lead { flight_id, tx }
                }
            };

            match action {
                Action::Cached(devices) => return devices,
                Action::Wait(mut rx) => {
                    if let Ok(guard) = rx.wait_for(|v| v.is_some()).await {
                        if let Some(devices) = guard.as_ref() {
                            return devices.clone();
                        }
                    }
                    // The leader future was dropped before publishing a result; retry.
                }
                Action::Lead { flight_id, tx } => {
                    let mut guard = InFlightGuard {
                        coordinator: self,
                        flight_id,
                        completed: false,
                    };

                    let devices = probe().await;

                    {
                        let mut state = self
                            .inner
                            .state
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        state.cached = Some(CachedPhysicalProbe {
                            devices: devices.clone(),
                            fetched_at: Instant::now(),
                        });
                        if state
                            .in_flight
                            .as_ref()
                            .is_some_and(|flight| flight.id == flight_id)
                        {
                            state.in_flight = None;
                        }
                    }

                    guard.completed = true;
                    let _ = tx.send(Some(devices.clone()));
                    return devices;
                }
            }
        }
    }
}

#[derive(Default, Clone)]
pub struct AppState {
    jobs: Arc<Mutex<HashMap<String, CancellationToken>>>,
    hardware_token_probe: HardwareTokenProbeCoordinator,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            jobs: Arc::new(Mutex::new(HashMap::new())),
            hardware_token_probe: HardwareTokenProbeCoordinator::new(),
        }
    }

    pub fn hardware_token_probe(&self) -> &HardwareTokenProbeCoordinator {
        &self.hardware_token_probe
    }

    pub async fn register_job(&self, job_id: &str, token: CancellationToken) {
        let mut map = self.jobs.lock().await;
        map.insert(job_id.to_string(), token);
    }

    pub async fn abort_job(&self, job_id: &str) -> Result<(), String> {
        let mut map = self.jobs.lock().await;
        if let Some(token) = map.remove(job_id) {
            token.cancel();
            Ok(())
        } else {
            Err(format!("Job with ID {job_id} not found"))
        }
    }

    pub async fn finish_job(&self, job_id: &str) {
        let mut map = self.jobs.lock().await;
        map.remove(job_id);
    }
}
