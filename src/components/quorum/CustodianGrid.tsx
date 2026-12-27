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
  highlightedCustodianId?: number | null;
  onCredentialSubmit: (data: {
    custodianId: number;
    passphrase?: string;
    keyFileContent?: string;
    pqcPrivateKeyBase64?: string;
    publicKeyBase64?: string;
    authType: AuthMethod;
    label?: string;
  }) => boolean | Promise<boolean>;
  onClearCustodian?: (custodianId: number) => void;
  onClearError?: (custodianId: number) => void;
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
  onAirGapClick?: (custodianId: number) => void;
}

export const CustodianGrid: React.FC<CustodianGridProps> = ({
  custodians,
  mode,
  highlightedCustodianId,
  onCredentialSubmit,
  onClearCustodian,
  onClearError,
  onUpdateSetup,
  onAirGapClick,
}) => {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
      {custodians.map((c) => (
        <CustodianCard
          key={c.custodianId}
          custodianId={c.custodianId}
          label={c.label}
          authType={c.authType}
          isVerified={c.isVerified}
          isVerifying={c.isVerifying}
          verificationError={c.verificationError}
          isHighlighted={highlightedCustodianId === c.custodianId}
          mode={mode}
          timelockNotBeforeUtc={c.timelockNotBeforeUtc}
          onCredentialSubmit={onCredentialSubmit}
          onClearCustodian={onClearCustodian}
          onClearError={onClearError}
          onUpdateSetup={(data) => onUpdateSetup?.(c.custodianId, data)}
          onAirGapClick={onAirGapClick}
        />
      ))}
    </div>
  );
};
