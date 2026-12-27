import { describe, expect, it } from "bun:test";
import {
  evaluatePassphraseStrength,
  generateStrongPassphrase,
  MIN_PASSPHRASE_LENGTH,
  validateSetupPassphrase,
} from "./passphraseStrength";

describe("evaluatePassphraseStrength", () => {
  it("returns empty score 0 for an empty passphrase", () => {
    const result = evaluatePassphraseStrength("");
    expect(result.score).toBe(0);
    expect(result.label).toBe("");
    expect(result.entropyBits).toBe(0);
    expect(result.tip).toContain("8");
  });

  it("scores passphrases shorter than 8 characters as Weak", () => {
    const result = evaluatePassphraseStrength("Ab1!x");
    expect(result.score).toBe(1);
    expect(result.label).toBe("Weak");
    expect(result.tip).toContain("3 more");
  });

  it("penalizes common and repeated-character passphrases", () => {
    const repeated = evaluatePassphraseStrength("aaaaaaaaaaaa");
    expect(repeated.score).toBe(1);
    expect(repeated.label).toBe("Weak");

    const common = evaluatePassphraseStrength("password123");
    expect(common.score).toBe(1);
    expect(common.label).toBe("Weak");

    const sequential = evaluatePassphraseStrength("12345678");
    expect(sequential.score).toBe(1);
    expect(sequential.label).toBe("Weak");
  });

  it("scores moderate passphrases as Fair or Good and high-entropy passphrases as Strong", () => {
    const fair = evaluatePassphraseStrength("vault2026");
    expect(fair.score).toBe(2);
    expect(fair.label).toBe("Fair");
    expect(fair.entropyBits).toBeGreaterThanOrEqual(36);
    expect(fair.entropyBits).toBeLessThan(56);

    const good = evaluatePassphraseStrength("VaultKey#29a");
    expect(good.score).toBe(3);
    expect(good.label).toBe("Good");
    expect(good.entropyBits).toBeGreaterThanOrEqual(56);
    expect(good.entropyBits).toBeLessThan(76);

    const strong = evaluatePassphraseStrength("k9#Tq7!mV2$pR8@x");
    expect(strong.score).toBe(4);
    expect(strong.label).toBe("Strong");
    expect(strong.entropyBits).toBeGreaterThanOrEqual(76);
  });
});

describe("validateSetupPassphrase", () => {
  it("blocks empty passphrases", () => {
    const result = validateSetupPassphrase("", "");
    expect(result.isValid).toBe(false);
    expect(result.reason).toBe("empty");
  });

  it("enforces minimum length of 8 characters", () => {
    const shortSingle = validateSetupPassphrase("short7!", "");
    expect(shortSingle.isValid).toBe(false);
    expect(shortSingle.reason).toBe("too_short");
    expect(shortSingle.message).toContain(`${MIN_PASSPHRASE_LENGTH}`);

    const shortMatched = validateSetupPassphrase("short7!", "short7!");
    expect(shortMatched.isValid).toBe(false);
    expect(shortMatched.reason).toBe("too_short");
  });

  it("blocks when confirmation is empty or mismatched", () => {
    const confirmEmpty = validateSetupPassphrase("ValidPass9!", "");
    expect(confirmEmpty.isValid).toBe(false);
    expect(confirmEmpty.reason).toBe("confirm_empty");

    const mismatch = validateSetupPassphrase("ValidPass9!", "ValidPass9?");
    expect(mismatch.isValid).toBe(false);
    expect(mismatch.reason).toBe("mismatch");
    expect(mismatch.message).toBe("Passphrases do not match");
  });

  it("succeeds when passphrase is >= 8 characters and matches confirmation exactly", () => {
    const valid = validateSetupPassphrase("ValidPass9!", "ValidPass9!");
    expect(valid.isValid).toBe(true);
    expect(valid.reason).toBe("ok");
    expect(valid.message).toBe("Passphrases match");
  });
});

describe("generateStrongPassphrase", () => {
  it("generates a 16-character strong passphrase with all character classes", () => {
    const generated = generateStrongPassphrase();
    expect(generated.length).toBe(16);
    expect(/[a-z]/.test(generated)).toBe(true);
    expect(/[A-Z]/.test(generated)).toBe(true);
    expect(/[0-9]/.test(generated)).toBe(true);
    expect(/[^a-zA-Z0-9]/.test(generated)).toBe(true);

    const strength = evaluatePassphraseStrength(generated);
    expect(strength.score).toBe(4);
    expect(strength.label).toBe("Strong");
    expect(strength.entropyBits).toBeGreaterThanOrEqual(76);
  });

  it("produces unique random outputs across repeated calls", () => {
    const samples = new Set<string>();
    for (let i = 0; i < 50; i++) {
      samples.add(generateStrongPassphrase());
    }
    expect(samples.size).toBe(50);
  });
});
