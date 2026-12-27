import { useCallback, useMemo, useState } from "react";
import type { AuthMethod } from "../components/quorum/CustodianCard";
import type { CustodianState } from "../components/quorum/CustodianGrid";
import { formatCustodianVerificationError } from "../lib/errorMapper";
import { verifyCustodianCredential } from "../lib/tauri";

export interface CredentialSubmitPayload {
  custodianId: number;
  passphrase?: string;
  keyFileContent?: string;
  pqcPrivateKeyBase64?: string;
  publicKeyBase64?: string;
  authType: AuthMethod;
  label?: string;
}

export interface VerificationContext {
  inputPath: string;
  fileBytes?: Uint8Array;
}

export function useQuorumState(initialK = 2, initialN = 2) {
  const [thresholdK, setThresholdK] = useState(initialK);
  const [totalN, setTotalN] = useState(initialN);
  const [cipher, setCipher] = useState<string>("aes-256-gcm");

  const [custodians, setCustodians] = useState<CustodianState[]>(() => {
    return Array.from({ length: initialN }, (_, i) => ({
      custodianId: i + 1,
      label: `Custodian ${i + 1}`,
      authType: (i === 0 ? "passphrase" : "keyfile") as AuthMethod,
      isVerified: false,
      isVerifying: false,
      verificationError: null,
    }));
  });

  const handleThresholdChange = (k: number, n: number) => {
    setThresholdK(k);
    setTotalN(n);
    setCustodians((prev) => {
      return Array.from({ length: n }, (_, i) => {
        const existing = prev.find((p) => p.custodianId === i + 1);
        if (existing) return existing;
        return {
          custodianId: i + 1,
          label: `Custodian ${i + 1}`,
          authType: (i === 0 ? "passphrase" : "keyfile") as AuthMethod,
          isVerified: false,
          isVerifying: false,
          verificationError: null,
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

  const handleCredentialSubmit = useCallback((data: CredentialSubmitPayload): boolean => {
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
    return true;
  }, []);

  const verifyAndSubmitCredential = useCallback(
    async (data: CredentialSubmitPayload, context: VerificationContext): Promise<boolean> => {
      const targetLabel =
        custodians.find((c) => c.custodianId === data.custodianId)?.label ||
        data.label ||
        `Custodian ${data.custodianId}`;

      setCustodians((prev) =>
        prev.map((c) =>
          c.custodianId === data.custodianId
            ? {
                ...c,
                isVerifying: true,
                verificationError: null,
              }
            : c,
        ),
      );

      // Yield a tick so React renders the verifying spinner before KDF/decapsulation runs
      await new Promise((resolve) => setTimeout(resolve, 0));

      try {
        await verifyCustodianCredential({
          input_path: context.inputPath,
          file_bytes: context.fileBytes,
          credential: {
            custodian_id: data.custodianId,
            passphrase: data.passphrase,
            share_data_json: data.keyFileContent,
            pqc_private_key_base64: data.pqcPrivateKeyBase64,
          },
        });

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
        return true;
      } catch (err) {
        const message = formatCustodianVerificationError(err, targetLabel);
        setCustodians((prev) =>
          prev.map((c) =>
            c.custodianId === data.custodianId
              ? {
                  ...c,
                  isVerified: false,
                  isVerifying: false,
                  verificationError: message,
                }
              : c,
          ),
        );
        return false;
      }
    },
    [custodians],
  );

  const clearCustodian = useCallback((custodianId: number) => {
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
  }, []);

  const clearCustodianError = useCallback((custodianId: number) => {
    setCustodians((prev) =>
      prev.map((c) =>
        c.custodianId === custodianId && c.verificationError
          ? { ...c, verificationError: null }
          : c,
      ),
    );
  }, []);

  const setCustodianError = useCallback((custodianId: number, error: string | null) => {
    setCustodians((prev) =>
      prev.map((c) => (c.custodianId === custodianId ? { ...c, verificationError: error } : c)),
    );
  }, []);

  const verifiedCount = useMemo(() => {
    return custodians.filter((c) => c.isVerified).length;
  }, [custodians]);

  const isQuorumMet = useMemo(() => {
    return verifiedCount >= thresholdK;
  }, [verifiedCount, thresholdK]);

  const resetVerification = useCallback(() => {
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
  }, []);

  const setFromHeaderCustodians = useCallback(
    (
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
    },
    [],
  );

  return {
    thresholdK,
    totalN,
    cipher,
    custodians,
    verifiedCount,
    isQuorumMet,
    setCipher,
    handleThresholdChange,
    handleUpdateSetup,
    handleCredentialSubmit,
    verifyAndSubmitCredential,
    clearCustodian,
    clearCustodianError,
    setCustodianError,
    resetVerification,
    setFromHeaderCustodians,
  };
}
