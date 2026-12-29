import type React from "react";
import { cn } from "../../lib/utils";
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
  columns?: 2 | 3;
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
  onAirGapClick?: (custodianId: number) => void;
  onOpenSettings?: (section?: "hardware" | "smtp") => void;
}

export const CustodianGrid: React.FC<CustodianGridProps> = ({
  custodians,
  mode,
  columns = 3,
  resetKey,
  onCredentialSubmit,
  onUpdateSetup,
  onEditCustodian,
  onAirGapClick,
  onOpenSettings,
}) => {
  return (
    <div className={cn("grid grid-cols-1 md:grid-cols-2 gap-4", columns === 3 && "lg:grid-cols-3")}>
      {custodians.map((c) => (
        <CustodianCard
          key={c.custodianId}
          custodianId={c.custodianId}
          label={c.label}
          authType={c.authType}
          isVerified={c.isVerified}
          mode={mode}
          resetKey={resetKey}
          initialPassphrase={c.passphrase}
          initialPublicKeyBase64={c.publicKeyBase64}
          timelockNotBeforeUtc={c.timelockNotBeforeUtc}
          onCredentialSubmit={onCredentialSubmit}
          onUpdateSetup={(data) => onUpdateSetup?.(c.custodianId, data)}
          onEdit={
            mode === "encrypt_setup" && onEditCustodian
              ? () => onEditCustodian(c.custodianId)
              : undefined
          }
          onAirGapClick={onAirGapClick}
          onOpenSettings={onOpenSettings}
        />
      ))}
    </div>
  );
};
