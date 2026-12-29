import type { AuthType } from "../types/container";
import type { KeyFileParseResult } from "./tauri";

export const KEYFILE_EXTENSIONS = ["dkey", "pqc", "key", "json"] as const;

export interface StagedPinKeyFile {
  fileName: string;
  filePath: string;
  rawContent?: string;
  isPqc: boolean;
  custodianId: number;
}

export interface RoutableCustodian {
  custodianId: number;
  label: string;
  authType: AuthType;
  isVerified: boolean;
  timelockNotBeforeUtc?: number;
}

export interface BulkKeyfileVerifiedItem {
  fileName: string;
  custodianId: number;
  custodianLabel: string;
  isPqc: boolean;
}

export interface BulkKeyfilePinPendingItem {
  fileName: string;
  custodianId: number;
  custodianLabel: string;
  isPqc: boolean;
}

export interface BulkKeyfileRejectedItem {
  fileName: string;
  reason: string;
}

export interface BulkKeyfileRoutingSummary {
  verified: BulkKeyfileVerifiedItem[];
  pinPending: BulkKeyfilePinPendingItem[];
  rejected: BulkKeyfileRejectedItem[];
}

export type SingleCardValidationResult =
  | {
      status: "verified";
      custodianId: number;
      authType: "keyfile" | "pqc";
      keyFileContent?: string;
      pqcPrivateKeyBase64?: string;
    }
  | {
      status: "pin_required";
      custodianId: number;
      isPqc: boolean;
    }
  | {
      status: "rejected";
      reason: string;
    };

export type BulkRouteDecision =
  | {
      status: "verified";
      custodian: RoutableCustodian;
      authType: "keyfile" | "pqc";
      keyFileContent?: string;
      pqcPrivateKeyBase64?: string;
    }
  | {
      status: "pin_pending";
      custodian: RoutableCustodian;
      isPqc: boolean;
    }
  | {
      status: "rejected";
      reason: string;
    };

export function isPqcAuthType(authType: AuthType | string): boolean {
  return authType === "pqc" || authType === "postquantum";
}

export function isKeyfileCapableAuthType(authType: AuthType | string): boolean {
  return authType === "keyfile" || isPqcAuthType(authType);
}

export function hasKeyfileCustodians(custodians: ReadonlyArray<{ authType: AuthType }>): boolean {
  return custodians.some((c) => isKeyfileCapableAuthType(c.authType));
}

export function isKeyfilePath(pathOrName: string): boolean {
  const lower = pathOrName.trim().toLowerCase();
  if (!lower || lower.endsWith(".pqc.pub")) {
    return false;
  }
  return KEYFILE_EXTENSIONS.some((ext) => lower.endsWith(`.${ext}`));
}

export function isCustodianTimelocked(
  timelockNotBeforeUtc: number | undefined,
  nowUtc = Math.floor(Date.now() / 1000),
): boolean {
  return timelockNotBeforeUtc !== undefined && nowUtc < timelockNotBeforeUtc;
}

function formatCustodianRef(custodian: Pick<RoutableCustodian, "custodianId" | "label">): string {
  const name = custodian.label.trim() || `Custodian ${custodian.custodianId}`;
  return `${name} (P${custodian.custodianId})`;
}

/**
 * Validates that a parsed keyfile matches a specific target custodian card
 * (time-lock, authType, and custodianId).
 */
export function validateKeyfileForCustodian(
  parsed: KeyFileParseResult,
  target: RoutableCustodian,
  fileName: string,
  nowUtc = Math.floor(Date.now() / 1000),
): SingleCardValidationResult {
  const targetRef = formatCustodianRef(target);

  if (isCustodianTimelocked(target.timelockNotBeforeUtc, nowUtc)) {
    const releaseStr = new Date((target.timelockNotBeforeUtc ?? 0) * 1000).toLocaleString();
    return {
      status: "rejected",
      reason: `${targetRef} is time-locked until ${releaseStr} and cannot accept keyfiles yet.`,
    };
  }

  const targetExpectsPqc = isPqcAuthType(target.authType);
  const targetExpectsKeyfile = target.authType === "keyfile";

  if (!targetExpectsKeyfile && !targetExpectsPqc) {
    return {
      status: "rejected",
      reason: `${targetRef} uses ${target.authType} authentication, not a keyfile.`,
    };
  }

  if (parsed.is_pqc && !targetExpectsPqc) {
    return {
      status: "rejected",
      reason: `Wrong keyfile type: ${fileName} is a Post-Quantum (.pqc) key for Custodian ${parsed.custodian_id} (P${parsed.custodian_id}), but ${targetRef} expects a .dkey share.`,
    };
  }

  if (!parsed.is_pqc && targetExpectsPqc) {
    return {
      status: "rejected",
      reason: `Wrong keyfile type: ${fileName} is a Shamir (.dkey) share for Custodian ${parsed.custodian_id} (P${parsed.custodian_id}), but ${targetRef} expects a .pqc key.`,
    };
  }

  if (parsed.custodian_id !== target.custodianId) {
    return {
      status: "rejected",
      reason: `Keyfile mismatch: ${fileName} belongs to Custodian ${parsed.custodian_id} (P${parsed.custodian_id}), not ${targetRef}.`,
    };
  }

  if (parsed.is_pqc) {
    if (parsed.pqc_private_key_base64) {
      return {
        status: "verified",
        custodianId: target.custodianId,
        authType: "pqc",
        pqcPrivateKeyBase64: parsed.pqc_private_key_base64,
      };
    }
    if (parsed.is_pin_protected) {
      return {
        status: "pin_required",
        custodianId: target.custodianId,
        isPqc: true,
      };
    }
    return {
      status: "rejected",
      reason: `${fileName} does not contain a valid Post-Quantum private key.`,
    };
  }

  if (parsed.share) {
    if (parsed.share.id !== target.custodianId) {
      return {
        status: "rejected",
        reason: `Keyfile share ID mismatch: ${fileName} contains share P${parsed.share.id}, not ${targetRef}.`,
      };
    }
    return {
      status: "verified",
      custodianId: target.custodianId,
      authType: "keyfile",
      keyFileContent: JSON.stringify(parsed.share),
    };
  }

  if (parsed.is_pin_protected) {
    return {
      status: "pin_required",
      custodianId: target.custodianId,
      isPqc: false,
    };
  }

  return {
    status: "rejected",
    reason: `${fileName} does not contain a valid Shamir key share.`,
  };
}

/**
 * Resolves the target custodian slot for a keyfile dropped onto the bulk drop zone.
 */
export function resolveBulkKeyfileRoute(
  parsed: KeyFileParseResult,
  custodians: ReadonlyArray<RoutableCustodian>,
  fileName: string,
  alreadyVerifiedIds: ReadonlySet<number>,
  nowUtc = Math.floor(Date.now() / 1000),
): BulkRouteDecision {
  const target = custodians.find((c) => c.custodianId === parsed.custodian_id);
  if (!target) {
    return {
      status: "rejected",
      reason: `No custodian slot in this container matches Custodian ${parsed.custodian_id} (P${parsed.custodian_id}).`,
    };
  }

  if (target.isVerified || alreadyVerifiedIds.has(target.custodianId)) {
    return {
      status: "rejected",
      reason: `${formatCustodianRef(target)} is already verified.`,
    };
  }

  const validation = validateKeyfileForCustodian(parsed, target, fileName, nowUtc);
  if (validation.status === "rejected") {
    return validation;
  }

  if (validation.status === "pin_required") {
    return {
      status: "pin_pending",
      custodian: target,
      isPqc: validation.isPqc,
    };
  }

  return {
    status: "verified",
    custodian: target,
    authType: validation.authType,
    keyFileContent: validation.keyFileContent,
    pqcPrivateKeyBase64: validation.pqcPrivateKeyBase64,
  };
}

/**
 * Enforces that a submitted share's custodian ID matches the target slot ID.
 * Returns true if valid (or if no share/parsed ID is attached, e.g. passphrase mode).
 */
export function validateShareIdMatchesSlot(
  targetCustodianId: number,
  keyFileContent?: string,
  parsedCustodianId?: number,
): boolean {
  if (parsedCustodianId !== undefined && parsedCustodianId !== targetCustodianId) {
    return false;
  }

  if (keyFileContent !== undefined) {
    try {
      const parsed = JSON.parse(keyFileContent) as { id?: unknown };
      if (typeof parsed.id === "number" && parsed.id !== targetCustodianId) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}
