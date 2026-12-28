import { useMemo, useState } from "react";
import type { AuthMethod } from "../components/quorum/CustodianCard";
import type { CustodianState } from "../components/quorum/CustodianGrid";

export const MIN_QUORUM_VALUE = 2;
export const MAX_QUORUM_VALUE = 16;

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

export function useQuorumState(initialK = 2, initialN = 2) {
  const [thresholdK, setThresholdK] = useState(initialK);
  const [totalN, setTotalN] = useState(initialN);
  const [cipher, setCipher] = useState<string>("aes-256-gcm");
  const [resetKey, setResetKey] = useState(0);

  const [custodians, setCustodians] = useState<CustodianState[]>(() => {
    return Array.from({ length: initialN }, (_, i) => ({
      custodianId: i + 1,
      label: `Custodian ${i + 1}`,
      authType: (i === 0 ? "passphrase" : "keyfile") as AuthMethod,
      isVerified: false,
    }));
  });

  const handleThresholdChange = (k: number, n: number) => {
    const clampedN = Math.max(MIN_QUORUM_VALUE, Math.min(MAX_QUORUM_VALUE, Math.floor(n)));
    const clampedK = Math.max(MIN_QUORUM_VALUE, Math.min(clampedN, Math.floor(k)));
    setThresholdK(clampedK);
    setTotalN(clampedN);
    setCustodians((prev) => {
      return Array.from({ length: clampedN }, (_, i) => {
        const existing = prev.find((p) => p.custodianId === i + 1);
        if (existing) return existing;
        return {
          custodianId: i + 1,
          label: `Custodian ${i + 1}`,
          authType: (i === 0 ? "passphrase" : "keyfile") as AuthMethod,
          isVerified: false,
        };
      });
    });
  };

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

  const handleCredentialSubmit = (data: {
    custodianId: number;
    passphrase?: string;
    keyFileContent?: string;
    pqcPrivateKeyBase64?: string;
    publicKeyBase64?: string;
    authType: AuthMethod;
    label?: string;
  }) => {
    setCustodians((prev) =>
      prev.map((c) =>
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
              authType: data.authType,
            }
          : c,
      ),
    );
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
    handleUpdateSetup,
    handleUnlockCustodian,
    handleClearCustodian,
    setCustodianVerifying,
    setCustodianError,
    handleCredentialSubmit,
    resetVerification,
    setFromHeaderCustodians,
  };
}
