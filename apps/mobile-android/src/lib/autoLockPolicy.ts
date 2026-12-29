export type AutoLockTimeoutMs = 60_000 | 120_000 | 300_000 | 0;

export interface AutoLockPolicy {
  lockOnBackground: boolean;
  inactivityTimeoutMs: AutoLockTimeoutMs;
}

export const AUTO_LOCK_POLICY_STORAGE_KEY = "dualcrypt_mobile_autolock_policy_v1";

export const DEFAULT_AUTO_LOCK_POLICY: AutoLockPolicy = {
  lockOnBackground: true,
  inactivityTimeoutMs: 120_000,
};

export const AUTO_LOCK_TIMEOUT_OPTIONS: ReadonlyArray<{
  label: string;
  value: AutoLockTimeoutMs;
}> = [
  { label: "1m", value: 60_000 },
  { label: "2m", value: 120_000 },
  { label: "5m", value: 300_000 },
  { label: "Off", value: 0 },
];

const VALID_TIMEOUTS = new Set<number>(AUTO_LOCK_TIMEOUT_OPTIONS.map((o) => o.value));

export function loadAutoLockPolicy(): AutoLockPolicy {
  try {
    const raw = localStorage.getItem(AUTO_LOCK_POLICY_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AUTO_LOCK_POLICY };

    const parsed = JSON.parse(raw) as Partial<AutoLockPolicy>;
    const lockOnBackground =
      typeof parsed.lockOnBackground === "boolean"
        ? parsed.lockOnBackground
        : DEFAULT_AUTO_LOCK_POLICY.lockOnBackground;

    const inactivityTimeoutMs: AutoLockTimeoutMs =
      typeof parsed.inactivityTimeoutMs === "number" &&
      VALID_TIMEOUTS.has(parsed.inactivityTimeoutMs)
        ? (parsed.inactivityTimeoutMs as AutoLockTimeoutMs)
        : DEFAULT_AUTO_LOCK_POLICY.inactivityTimeoutMs;

    return { lockOnBackground, inactivityTimeoutMs };
  } catch {
    return { ...DEFAULT_AUTO_LOCK_POLICY };
  }
}

export function saveAutoLockPolicy(policy: AutoLockPolicy): void {
  localStorage.setItem(AUTO_LOCK_POLICY_STORAGE_KEY, JSON.stringify(policy));
}
