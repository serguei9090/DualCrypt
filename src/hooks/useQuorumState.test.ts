import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  FALLBACK_CRYPTO_DEFAULTS,
  loadCryptoDefaults,
  saveCryptoDefaults,
} from "../lib/cryptoDefaultsStore";
import {
  applyCredentialSubmission,
  clearStagedPinKeyFileOnCustodians,
  MAX_QUORUM_VALUE,
  MIN_QUORUM_VALUE,
  resolveInitialQuorumState,
  stagePinKeyFileOnCustodians,
} from "./useQuorumState";

class MemoryStorage implements Storage {
  private store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) ?? null) : null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

const originalLocalStorage = globalThis.localStorage;

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: originalLocalStorage,
    configurable: true,
    writable: true,
  });
});

describe("useQuorumState initialization", () => {
  it("exposes 1-to-10 quorum bounds", () => {
    expect(MIN_QUORUM_VALUE).toBe(1);
    expect(MAX_QUORUM_VALUE).toBe(10);
  });

  it("initializes from saved defaults with custom k-of-n and XChaCha20-Poly1305", () => {
    saveCryptoDefaults({
      defaultCipher: "xchacha20-poly1305",
      defaultThreshold: 3,
      defaultTotal: 4,
      autoPinProtection: true,
    });

    const defaults = loadCryptoDefaults();
    const initial = resolveInitialQuorumState(
      defaults.defaultThreshold,
      defaults.defaultTotal,
      defaults.defaultCipher,
    );

    expect(initial.thresholdK).toBe(3);
    expect(initial.totalN).toBe(4);
    expect(initial.cipher).toBe("xchacha20-poly1305");
    expect(initial.custodians).toHaveLength(4);
    expect(initial.custodians[0]?.authType).toBe("passphrase");
    expect(initial.custodians[1]?.authType).toBe("keyfile");
  });

  it("supports 1-of-1 single-passphrase initialization", () => {
    const initial = resolveInitialQuorumState(1, 1, "aes-256-gcm");
    expect(initial.thresholdK).toBe(1);
    expect(initial.totalN).toBe(1);
    expect(initial.cipher).toBe("aes-256-gcm");
    expect(initial.custodians).toHaveLength(1);
    expect(initial.custodians[0]).toEqual({
      custodianId: 1,
      label: "Custodian 1",
      authType: "passphrase",
      isVerified: false,
    });
  });

  it("clamps invalid initial k, n, and unknown cipher before generating custodians", () => {
    const clampedHigh = resolveInitialQuorumState(15, 12, "invalid-cipher");
    expect(clampedHigh.thresholdK).toBe(10);
    expect(clampedHigh.totalN).toBe(10);
    expect(clampedHigh.cipher).toBe(FALLBACK_CRYPTO_DEFAULTS.defaultCipher);
    expect(clampedHigh.custodians).toHaveLength(10);

    const clampedKAboveN = resolveInitialQuorumState(7, 3, "xchacha20-poly1305");
    expect(clampedKAboveN.thresholdK).toBe(3);
    expect(clampedKAboveN.totalN).toBe(3);
    expect(clampedKAboveN.custodians).toHaveLength(3);

    const clampedLow = resolveInitialQuorumState(0, -2, "aes-256-gcm");
    expect(clampedLow.thresholdK).toBe(1);
    expect(clampedLow.totalN).toBe(1);
    expect(clampedLow.custodians).toHaveLength(1);
  });
});

describe("useQuorumState PIN staging and credential validation", () => {
  const makeDecryptCustodians = () => [
    {
      custodianId: 1,
      label: "Alice",
      authType: "keyfile" as const,
      isVerified: false,
    },
    {
      custodianId: 2,
      label: "Bob",
      authType: "keyfile" as const,
      isVerified: false,
    },
    {
      custodianId: 3,
      label: "Carol",
      authType: "postquantum" as const,
      isVerified: false,
    },
  ];

  it("rejects mismatched share ID or parsedCustodianId and leaves slot unverified", () => {
    const initial = makeDecryptCustodians();

    const mismatchedShare = applyCredentialSubmission(
      initial,
      {
        custodianId: 2,
        keyFileContent: JSON.stringify({ id: 1, data: [1, 2, 3] }),
        authType: "keyfile",
      },
      true,
    );
    expect(mismatchedShare.accepted).toBe(false);
    expect(mismatchedShare.custodians[1]?.isVerified).toBe(false);

    const mismatchedParsedId = applyCredentialSubmission(
      initial,
      {
        custodianId: 3,
        pqcPrivateKeyBase64: "AAAA",
        authType: "pqc",
        parsedCustodianId: 2,
      },
      true,
    );
    expect(mismatchedParsedId.accepted).toBe(false);
    expect(mismatchedParsedId.custodians[2]?.isVerified).toBe(false);

    const malformedJson = applyCredentialSubmission(
      initial,
      {
        custodianId: 2,
        keyFileContent: "{not-json",
        authType: "keyfile",
      },
      true,
    );
    expect(malformedJson.accepted).toBe(false);
    expect(malformedJson.custodians[1]?.isVerified).toBe(false);
  });

  it("preserves expected slot authType on decrypt submissions and clears stagedPinKeyFile", () => {
    const staged = stagePinKeyFileOnCustodians(makeDecryptCustodians(), 3, {
      fileName: "carol_p3.pqc",
      filePath: "/keys/carol_p3.pqc",
      isPqc: true,
      custodianId: 3,
    });
    expect(staged[2]?.stagedPinKeyFile?.fileName).toBe("carol_p3.pqc");

    const submitted = applyCredentialSubmission(
      staged,
      {
        custodianId: 3,
        pqcPrivateKeyBase64: "cHFjLXByaXY=",
        authType: "pqc",
        parsedCustodianId: 3,
      },
      true,
    );

    expect(submitted.accepted).toBe(true);
    expect(submitted.custodians[2]?.isVerified).toBe(true);
    expect(submitted.custodians[2]?.authType).toBe("postquantum");
    expect(submitted.custodians[2]?.stagedPinKeyFile).toBeUndefined();
  });

  it("stages and clears PIN keyfiles only on matching unverified slots", () => {
    const base = makeDecryptCustodians();
    base[0].isVerified = true;

    // Ignored when staged.custodianId !== target custodianId
    const mismatchStage = stagePinKeyFileOnCustodians(base, 2, {
      fileName: "alice_p1.dkey",
      filePath: "/keys/alice_p1.dkey",
      isPqc: false,
      custodianId: 1,
    });
    expect(mismatchStage[1]?.stagedPinKeyFile).toBeUndefined();

    // Ignored when slot is already verified
    const verifiedStage = stagePinKeyFileOnCustodians(base, 1, {
      fileName: "alice_p1.dkey",
      filePath: "/keys/alice_p1.dkey",
      isPqc: false,
      custodianId: 1,
    });
    expect(verifiedStage[0]?.stagedPinKeyFile).toBeUndefined();

    // Stages on matching unverified slot
    const staged = stagePinKeyFileOnCustodians(base, 2, {
      fileName: "bob_p2.dkey",
      filePath: "/keys/bob_p2.dkey",
      rawContent: '{"version":2}',
      isPqc: false,
      custodianId: 2,
    });
    expect(staged[1]?.stagedPinKeyFile).toEqual({
      fileName: "bob_p2.dkey",
      filePath: "/keys/bob_p2.dkey",
      rawContent: '{"version":2}',
      isPqc: false,
      custodianId: 2,
    });

    // Clears staged PIN keyfile
    const cleared = clearStagedPinKeyFileOnCustodians(staged, 2);
    expect(cleared[1]?.stagedPinKeyFile).toBeUndefined();
  });
});
