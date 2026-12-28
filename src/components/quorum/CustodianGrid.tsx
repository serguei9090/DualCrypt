import type React from "react";
import type { StagedPinKeyFile } from "../../lib/keyfileRouting";
import { type AuthMethod, CustodianCard } from "./CustodianCard";

export interface CustodianState {
  custodianId: number;
  label: string;
  authType: AuthMethod;
  isVerified: boolean;
  passphrase?: string;
  shareDataJson?: string;
  publicKeyBase64?: string;
  pqcPrivateKeyBase64?: string;
  timelockNotBeforeUtc?: number;
  stagedPinKeyFile?: StagedPinKeyFile;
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
    parsedCustodianId?: number;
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
  onClearStagedPinKeyFile?: (custodianId: number) => void;
  onEditCustodian?: (custodianId: number) => void;
  onAirGapClick?: (custodianId: number) => void;
}

export const CustodianGrid: React.FC<CustodianGridProps> = ({
  custodians,
  mode,
  resetKey,
  onCredentialSubmit,
  onUpdateSetup,
  onClearStagedPinKeyFile,
  onEditCustodian,
  onAirGapClick,
}) => {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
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
          stagedPinKeyFile={c.stagedPinKeyFile}
          onClearStagedPinKeyFile={
            onClearStagedPinKeyFile ? () => onClearStagedPinKeyFile(c.custodianId) : undefined
          }
          onCredentialSubmit={onCredentialSubmit}
          onUpdateSetup={(data) => onUpdateSetup?.(c.custodianId, data)}
          onEdit={
            mode === "encrypt_setup" && onEditCustodian
              ? () => onEditCustodian(c.custodianId)
              : undefined
          }
          onAirGapClick={onAirGapClick}
        />
      ))}
    </div>
  );
};
