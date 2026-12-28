import type React from "react";
import { type AuthMethod, CustodianCard } from "./CustodianCard";

export interface CustodianState {
  custodianId: number;
  label: string;
  authType: AuthMethod;
  isVerified: boolean;
  isVerifying?: boolean;
  verificationError?: string | null;
  passphrase?: string;
  shareDataJson?: string;
  publicKeyBase64?: string;
  pqcPrivateKeyBase64?: string;
  timelockNotBeforeUtc?: number;
}

interface CustodianGridProps {
  custodians: CustodianState[];
  mode: "encrypt_setup" | "decrypt_unlock";
  resetKey?: number;
  onCredentialSubmit: (data: {
    custodianId: number;
    passphrase?: string;
    keyFileContent?: string;
    pqcPrivateKeyBase64?: string;
    publicKeyBase64?: string;
    authType: AuthMethod;
    label?: string;
  }) => void;
  onUpdateSetup?: (
    custodianId: number,
    data: {
      label: string;
      authType: AuthMethod;
      passphrase?: string;
      publicKeyBase64?: string;
      timelockNotBeforeUtc?: number;
    },
  ) => void;
  onEditCustodian?: (custodianId: number) => void;
  onClearCustodianError?: (custodianId: number) => void;
  onAirGapClick?: (custodianId: number) => void;
}

export const CustodianGrid: React.FC<CustodianGridProps> = ({
  custodians,
  mode,
  resetKey,
  onCredentialSubmit,
  onUpdateSetup,
  onEditCustodian,
  onClearCustodianError,
  onAirGapClick,
}) => {
  return (
    <div
      className={
        custodians.length <= 2
          ? "grid grid-cols-1 md:grid-cols-2 gap-4"
          : "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
      }
    >
      {custodians.map((c) => (
        <CustodianCard
          key={c.custodianId}
          custodianId={c.custodianId}
          label={c.label}
          authType={c.authType}
          isVerified={c.isVerified}
          isVerifying={c.isVerifying}
          verificationError={c.verificationError}
          mode={mode}
          resetKey={resetKey}
          initialPassphrase={c.passphrase}
          initialPublicKeyBase64={c.publicKeyBase64}
          timelockNotBeforeUtc={c.timelockNotBeforeUtc}
          onCredentialSubmit={onCredentialSubmit}
          onUpdateSetup={(data) => onUpdateSetup?.(c.custodianId, data)}
          onEdit={onEditCustodian ? () => onEditCustodian(c.custodianId) : undefined}
          onClearError={
            onClearCustodianError ? () => onClearCustodianError(c.custodianId) : undefined
          }
          onAirGapClick={onAirGapClick}
        />
      ))}
    </div>
  );
};
