export interface MappedError {
  title: string;
  message: string;
  guidance: string;
  affectedCustodianId?: number;
}

function extractErrorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err ?? "");
}

function formatUtcTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "its scheduled release time";
  return new Date(seconds * 1000).toLocaleString();
}

export function formatCustodianVerificationError(err: unknown, custodianLabel: string): string {
  const raw = extractErrorText(err);
  const lower = raw.toLowerCase();

  const timelockMatch = raw.match(/time-locked until (?:UTC )?timestamp (\d+)/i);
  if (timelockMatch) {
    const unlockDate = formatUtcTimestamp(Number(timelockMatch[1]));
    return `${custodianLabel} is time-locked until ${unlockDate} and cannot be used yet.`;
  }

  const wrongCustodianMatch = raw.match(/belongs to custodian (\d+)/i);
  if (wrongCustodianMatch) {
    return `This key file belongs to Custodian ${wrongCustodianMatch[1]}, not ${custodianLabel}. Select the matching .dkey file.`;
  }

  if (lower.includes("passphrase required")) {
    return `Enter the passphrase for ${custodianLabel} and try again.`;
  }

  if (
    lower.includes("invalid passphrase") ||
    lower.includes("operationerror") ||
    lower.includes("decryption failed")
  ) {
    return `Incorrect passphrase for ${custodianLabel}. Check for typos and try again.`;
  }

  if (
    lower.includes("ml-kem") ||
    lower.includes("decapsulat") ||
    lower.includes("pqc") ||
    lower.includes("private key")
  ) {
    return `Invalid ML-KEM private key for ${custodianLabel}. Verify the .pqc key file or pasted key and try again.`;
  }

  if (lower.includes("key share") || lower.includes("share file")) {
    return `Invalid key share file for ${custodianLabel}. Select a valid .dkey file and try again.`;
  }

  if (lower.includes("not found in container")) {
    return `${custodianLabel} was not found in this container header.`;
  }

  return `Could not verify ${custodianLabel}. Check your credential and try again.`;
}

export function mapDecryptionError(
  rawError: string,
  custodians?: Array<{ custodianId: number; label: string }>,
): MappedError {
  const lower = rawError.toLowerCase();

  // 1. Active timelock
  const timelockMatch = rawError.match(
    /Custodian(?: share)? (\d+)(?: share)? is time-locked until (?:UTC )?timestamp (\d+)/i,
  );
  if (timelockMatch) {
    const cid = Number(timelockMatch[1]);
    const unlockDate = formatUtcTimestamp(Number(timelockMatch[2]));
    const label = custodians?.find((c) => c.custodianId === cid)?.label || `Custodian ${cid}`;
    return {
      title: "Custodian Share Time-Locked",
      message: `${label} is sealed under escrow until ${unlockDate}.`,
      guidance:
        "Click Edit on the affected custodian card to use another unlocked custodian if your quorum allows, or wait until the release timestamp.",
      affectedCustodianId: cid,
    };
  }

  // 2. Invalid passphrase for a specific custodian
  const invalidPassMatch = rawError.match(/Invalid passphrase for custodian (.+)/i);
  if (invalidPassMatch) {
    const targetLabel = invalidPassMatch[1].trim();
    const matched = custodians?.find((c) => c.label.toLowerCase() === targetLabel.toLowerCase());
    return {
      title: "Incorrect Custodian Passphrase",
      message: `The passphrase entered for ${matched?.label || targetLabel} could not unlock its share.`,
      guidance:
        "Click Edit on the affected custodian card to re-enter the passphrase, or click Reset All Credentials to start fresh.",
      affectedCustodianId: matched?.custodianId,
    };
  }

  // 3. ML-KEM / PQC failure
  if (lower.includes("ml-kem") || lower.includes("decapsulat") || lower.includes("pqc")) {
    const pqcCustodianMatch = rawError.match(/for custodian ([^:]+)/i);
    const targetLabel = pqcCustodianMatch?.[1]?.trim();
    const matched = targetLabel
      ? custodians?.find((c) => c.label.toLowerCase() === targetLabel.toLowerCase())
      : undefined;
    return {
      title: "Post-Quantum Key Decapsulation Failed",
      message: matched
        ? `The ML-KEM-768 private key for ${matched.label} could not decapsulate its custodian share.`
        : "One of the ML-KEM-768 private keys could not decapsulate its custodian share.",
      guidance:
        "Click Edit on the Post-Quantum custodian card, verify you selected the matching .pqc private key, and try again.",
      affectedCustodianId: matched?.custodianId,
    };
  }

  // 4. Insufficient shares
  const insuffMatch = rawError.match(/provided (\d+), required (\d+)/i);
  if (lower.includes("insufficient shares") || insuffMatch) {
    const provided = insuffMatch?.[1] ?? "too few";
    const required = insuffMatch?.[2] ?? "the required";
    return {
      title: "Quorum Threshold Not Met",
      message: `Only ${provided} of the ${required} required custodian shares were verified.`,
      guidance: `Verify at least ${required} custodian cards, then click Retry Decryption.`,
    };
  }

  // 5. AEAD integrity / wrong combined key / corrupted container
  if (
    lower.includes("integrity check failed") ||
    lower.includes("aead") ||
    lower.includes("operationerror") ||
    lower.includes("premature") ||
    lower.includes("ciphertext")
  ) {
    return {
      title: "Container Integrity Check Failed",
      message:
        "The reconstructed key could not authenticate the encrypted container payload, or the file was modified or truncated.",
      guidance:
        "Confirm that the .denc file is intact and that each custodian submitted the share belonging to this container. Click Edit on any card to replace a share, or click Reset All Credentials.",
    };
  }

  // 6. Header parse error
  if (lower.includes("failed to parse .denc header") || lower.includes("invalid magic")) {
    return {
      title: "Unrecognized Container Format",
      message: "The selected file is not a valid DualCrypt (.denc) container.",
      guidance: "Select a valid .denc file created by DualCrypt and try again.",
    };
  }

  // 7. File I/O / permission / path error
  if (
    lower.includes("i/o error") ||
    lower.includes("permission denied") ||
    lower.includes("no such file") ||
    lower.includes("os error") ||
    lower.includes("eacces") ||
    lower.includes("enoent")
  ) {
    return {
      title: "File Read or Output Write Failed",
      message: "DualCrypt could not read the source container or write the decrypted output file.",
      guidance:
        "Check that the .denc file is still accessible and the destination folder is writable with available disk space, then click Retry Decryption.",
    };
  }

  // 8. Cancelled
  if (lower.includes("cancelled") || lower.includes("canceled")) {
    return {
      title: "Decryption Cancelled",
      message: "The operation was cancelled and temporary key buffers were cleared from memory.",
      guidance:
        "Your verified custodian shares remain ready. Click Retry Decryption to run again, or Reset All to clear all credentials.",
    };
  }

  // 9. Generic fallback (never echo raw secret material)
  return {
    title: "Decryption Failed",
    message: "DualCrypt could not complete decryption with the current credentials and container.",
    guidance:
      "Review your verified custodian cards or click Retry Decryption. If the error persists, click Reset All to re-enter all shares.",
  };
}
