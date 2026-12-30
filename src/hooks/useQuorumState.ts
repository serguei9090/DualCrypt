import { useCallback, useMemo, useState } from "react";
import type { AuthMethod } from "../components/quorum/CustodianCard";
import type { CustodianState } from "../components/quorum/CustodianGrid";
import {
  clampQuorumBounds,
  FALLBACK_CRYPTO_DEFAULTS,
  isValidDefaultCipher,
  MAX_QUORUM_VALUE,
  MIN_QUORUM_VALUE,
} from "../lib/cryptoDefaultsStore";
import { type StagedPinKeyFile, validateShareIdMatchesSlot } from "../lib/keyfileRouting";

export { MAX_QUORUM_VALUE, MIN_QUORUM_VALUE };

export interface CredentialSubmitPayload {
  custodianId: number;
  passphrase?: string;
  keyFileContent?: string;
  pqcPrivateKeyBase64?: string;
  publicKeyBase64?: string;
  authType: AuthMethod;
  label?: string;
  parsedCustodianId?: number;
  preserveAuthType?: boolean;
}

export function applyCredentialSubmission(
  custodians: CustodianState[],
  data: CredentialSubmitPayload,
  preserveAuthType = false,
): { accepted: boolean; custodians: CustodianState[] } {
  if (!validateShareIdMatchesSlot(data.custodianId, data.keyFileContent, data.parsedCustodianId)) {
    return { accepted: false, custodians };
  }

  const keepSlotAuthType = preserveAuthType || Boolean(data.preserveAuthType);
  return {
    accepted: true,
    custodians: custodians.map((c) =>
      c.custodianId === data.custodianId
        ? {
            ...c,
            isVerified: true,
            isVerifying: false,
            verificationError: null,
            passphrase: data.passphrase,
            shareDataJson: data.keyFileContent,
            publicKeyBase64: data.publicKeyBase64,
            pqcPrivateKeyBase64: data.pqcPrivateKeyBase64,
            label: data.label || c.label,
            authType: keepSlotAuthType ? c.authType : data.authType,
            stagedPinKeyFile: undefined,
          }
        : c,
    ),
  };
}

export function stagePinKeyFileOnCustodians(
  custodians: CustodianState[],
  custodianId: number,
  staged: StagedPinKeyFile,
): CustodianState[] {
  if (staged.custodianId !== custodianId) {
    return custodians;
  }
  return custodians.map((c) =>
    c.custodianId === custodianId && !c.isVerified
      ? {
          ...c,
          stagedPinKeyFile: staged,
        }
      : c,
  );
}

export function clearStagedPinKeyFileOnCustodians(
  custodians: CustodianState[],
  custodianId: number,
): CustodianState[] {
  return custodians.map((c) =>
    c.custodianId === custodianId
      ? {
          ...c,
          stagedPinKeyFile: undefined,
        }
      : c,
  );
}

function createDefaultCustodians(count: number, existing?: CustodianState[]): CustodianState[] {
  return Array.from({ length: count }, (_, i) => {
    const prev = existing?.find((p) => p.custodianId === i + 1);
    if (prev) return prev;
    return {
      custodianId: i + 1,
      label: `Custodian ${i + 1}`,
      authType: (i === 0 ? "passphrase" : "keyfile") as AuthMethod,
      isVerified: false,
    };
  });
}

export function resolveInitialQuorumState(
  initialK = FALLBACK_CRYPTO_DEFAULTS.defaultThreshold,
  initialN = FALLBACK_CRYPTO_DEFAULTS.defaultTotal,
  initialCipher: string = FALLBACK_CRYPTO_DEFAULTS.defaultCipher,
): {
  thresholdK: number;
  totalN: number;
  cipher: string;
  custodians: CustodianState[];
} {
  const { k, n } = clampQuorumBounds(initialK, initialN);
  const cipher = isValidDefaultCipher(initialCipher)
    ? initialCipher
    : FALLBACK_CRYPTO_DEFAULTS.defaultCipher;

  return {
    thresholdK: k,
    totalN: n,
    cipher,
    custodians: createDefaultCustodians(n),
  };
}

export function getCustodianEncryptIssue(custodian: CustodianState): string | null {
  const displayName = custodian.label.trim() || `Custodian ${custodian.custodianId}`;

  if (custodian.authType === "passphrase") {
    if (!custodian.passphrase || custodian.passphrase.trim().length === 0) {
      return `${displayName} needs a passphrase`;
    }
    if (!custodian.isVerified) {
      return `${displayName} needs to be confirmed`;
    }
    return null;
  }

  if (!custodian.isVerified) {
    if (custodian.authType === "keyfile") {
      return `${displayName} needs Key File (.dkey) confirmation`;
    }
    if (custodian.authType === "yubikey") {
      return `${displayName} needs YubiKey binding`;
    }
    if (custodian.authType === "pqc" || custodian.authType === "postquantum") {
      return `${displayName} needs PQC KEM confirmation`;
    }
    if (custodian.authType === "otp") {
      return `${displayName} needs OTP verification`;
    }
    return `${displayName} needs to be confirmed`;
  }

  return null;
}

export function useQuorumState(
  initialK = FALLBACK_CRYPTO_DEFAULTS.defaultThreshold,
  initialN = FALLBACK_CRYPTO_DEFAULTS.defaultTotal,
  initialCipher: string = FALLBACK_CRYPTO_DEFAULTS.defaultCipher,
) {
  const [thresholdK, setThresholdK] = useState(() => clampQuorumBounds(initialK, initialN).k);
  const [totalN, setTotalN] = useState(() => clampQuorumBounds(initialK, initialN).n);
  const [cipher, setCipher] = useState<string>(() =>
    isValidDefaultCipher(initialCipher) ? initialCipher : FALLBACK_CRYPTO_DEFAULTS.defaultCipher,
  );
  const [resetKey, setResetKey] = useState(0);
  const [isHeaderLocked, setIsHeaderLocked] = useState(false);

  const [custodians, setCustodians] = useState<CustodianState[]>(
    () => resolveInitialQuorumState(initialK, initialN, initialCipher).custodians,
  );

  const handleThresholdChange = useCallback((k: number, n: number) => {
    const { k: clampedK, n: clampedN } = clampQuorumBounds(k, n);
    setThresholdK(clampedK);
    setTotalN(clampedN);
    setCustodians((prev) => createDefaultCustodians(clampedN, prev));
  }, []);

  const applyDefaults = useCallback(
    (k: number, n: number, defaultCipher: string, options?: { resetCredentials?: boolean }) => {
      const { k: clampedK, n: clampedN } = clampQuorumBounds(k, n);
      const nextCipher = isValidDefaultCipher(defaultCipher)
        ? defaultCipher
        : FALLBACK_CRYPTO_DEFAULTS.defaultCipher;

      setThresholdK(clampedK);
      setTotalN(clampedN);
      setCipher(nextCipher);

      if (options?.resetCredentials) {
        setResetKey((prev) => prev + 1);
        setCustodians((prev) =>
          createDefaultCustodians(clampedN, prev).map((c) => ({
            ...c,
            isVerified: false,
            passphrase: undefined,
            shareDataJson: undefined,
            pqcPrivateKeyBase64: undefined,
            stagedPinKeyFile: undefined,
          })),
        );
      } else {
        setCustodians((prev) => createDefaultCustodians(clampedN, prev));
      }
    },
    [],
  );

  const handleUpdateSetup = (
    custodianId: number,
    data: {
      label: string;
      authType: AuthMethod;
      passphrase?: string;
      publicKeyBase64?: string;
      timelockNotBeforeUtc?: number;
    },
  ) => {
    setCustodians((prev) =>
      prev.map((c) =>
        c.custodianId === custodianId
          ? {
              ...c,
              label: data.label,
              authType: data.authType,
              passphrase: data.passphrase,
              publicKeyBase64: data.publicKeyBase64,
              timelockNotBeforeUtc: data.timelockNotBeforeUtc,
            }
          : c,
      ),
    );
  };

  const handleUnlockCustodian = (custodianId: number) => {
    setCustodians((prev) =>
      prev.map((c) =>
        c.custodianId === custodianId
          ? {
              ...c,
              isVerified: false,
              verificationError: null,
              isVerifying: false,
            }
          : c,
      ),
    );
  };

  const handleClearCustodian = (custodianId: number) => {
    setCustodians((prev) =>
      prev.map((c) =>
        c.custodianId === custodianId
          ? {
              ...c,
              isVerified: false,
              isVerifying: false,
              verificationError: null,
              passphrase: undefined,
              shareDataJson: undefined,
              pqcPrivateKeyBase64: undefined,
              stagedPinKeyFile: undefined,
            }
          : c,
      ),
    );
  };

  const setCustodianVerifying = (custodianId: number, isVerifying: boolean) => {
    setCustodians((prev) =>
      prev.map((c) =>
        c.custodianId === custodianId
          ? {
              ...c,
              isVerifying,
              verificationError: isVerifying ? null : c.verificationError,
            }
          : c,
      ),
    );
  };

  const setCustodianError = (custodianId: number, error: string | null) => {
    setCustodians((prev) =>
      prev.map((c) =>
        c.custodianId === custodianId
          ? {
              ...c,
              isVerified: error ? false : c.isVerified,
              isVerifying: false,
              verificationError: error,
            }
          : c,
      ),
    );
  };

  const handleCredentialSubmit = (data: CredentialSubmitPayload): boolean => {
    if (
      !validateShareIdMatchesSlot(data.custodianId, data.keyFileContent, data.parsedCustodianId)
    ) {
      return false;
    }

    setCustodians((prev) => applyCredentialSubmission(prev, data, isHeaderLocked).custodians);
    return true;
  };

  const handleStagePinKeyFile = (custodianId: number, staged: StagedPinKeyFile) => {
    if (staged.custodianId !== custodianId) {
      return;
    }
    setCustodians((prev) => stagePinKeyFileOnCustodians(prev, custodianId, staged));
  };

  const handleClearStagedPinKeyFile = (custodianId: number) => {
    setCustodians((prev) => clearStagedPinKeyFileOnCustodians(prev, custodianId));
  };

  const verifiedCount = useMemo(() => {
    return custodians.filter((c) => c.isVerified).length;
  }, [custodians]);

  const encryptReadinessIssues = useMemo(() => {
    const issues: string[] = [];
    if (
      thresholdK < MIN_QUORUM_VALUE ||
      totalN < thresholdK ||
      totalN > MAX_QUORUM_VALUE ||
      custodians.length !== totalN
    ) {
      issues.push(
        `Quorum configuration must satisfy ${MIN_QUORUM_VALUE} <= k <= n <= ${MAX_QUORUM_VALUE}`,
      );
    }
    for (const custodian of custodians) {
      const issue = getCustodianEncryptIssue(custodian);
      if (issue) {
        issues.push(issue);
      }
    }
    return issues;
  }, [custodians, thresholdK, totalN]);

  const configuredCount = useMemo(() => {
    return custodians.filter((c) => getCustodianEncryptIssue(c) === null).length;
  }, [custodians]);

  const isEncryptReady = useMemo(() => {
    return custodians.length === totalN && encryptReadinessIssues.length === 0;
  }, [custodians.length, totalN, encryptReadinessIssues.length]);

  const isQuorumMet = useMemo(() => {
    return verifiedCount >= thresholdK;
  }, [verifiedCount, thresholdK]);

  const resetVerification = () => {
    setResetKey((prev) => prev + 1);
    setCustodians((prev) =>
      prev.map((c) => ({
        ...c,
        isVerified: false,
        isVerifying: false,
        verificationError: null,
        passphrase: undefined,
        shareDataJson: undefined,
        pqcPrivateKeyBase64: undefined,
        publicKeyBase64: undefined,
        stagedPinKeyFile: undefined,
      })),
    );
  };

  const setFromHeaderCustodians = (
    k: number,
    n: number,
    cipherSuite: string,
    items: Array<{
      custodian_id: number;
      label: string;
      auth_type: AuthMethod;
      timelock_not_before_utc?: number;
    }>,
  ) => {
    setResetKey((prev) => prev + 1);
    setIsHeaderLocked(true);
    setThresholdK(k);
    setTotalN(n);
    setCipher(cipherSuite);
    setCustodians(
      items.map((it) => ({
        custodianId: it.custodian_id,
        label: it.label,
        authType: it.auth_type,
        isVerified: false,
        isVerifying: false,
        verificationError: null,
        timelockNotBeforeUtc: it.timelock_not_before_utc,
        stagedPinKeyFile: undefined,
      })),
    );
  };

  return {
    thresholdK,
    totalN,
    cipher,
    custodians,
    verifiedCount,
    configuredCount,
    encryptReadinessIssues,
    isEncryptReady,
    isQuorumMet,
    resetKey,
    setCipher,
    handleThresholdChange,
    applyDefaults,
    handleUpdateSetup,
    handleUnlockCustodian,
    handleClearCustodian,
    setCustodianVerifying,
    setCustodianError,
    handleCredentialSubmit,
    handleStagePinKeyFile,
    handleClearStagedPinKeyFile,
    resetVerification,
    setFromHeaderCustodians,
  };
}
