export const MIN_PASSPHRASE_LENGTH = 8;

export type StrengthScore = 0 | 1 | 2 | 3 | 4;
export type StrengthLabel = "" | "Weak" | "Fair" | "Good" | "Strong";

export interface PassphraseStrengthResult {
  score: StrengthScore;
  label: StrengthLabel;
  entropyBits: number;
  tip: string;
}

export type PassphraseValidationReason =
  | "empty"
  | "too_short"
  | "confirm_empty"
  | "mismatch"
  | "ok";

export interface PassphraseValidationResult {
  isValid: boolean;
  reason: PassphraseValidationReason;
  message: string | null;
}

const LOWERCASE_CHARS = "abcdefghijkmnopqrstuvwxyz";
const UPPERCASE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGIT_CHARS = "23456789";
const SYMBOL_CHARS = "!@#$%^&*-_=+?";
const ALL_GENERATOR_CHARS = `${LOWERCASE_CHARS}${UPPERCASE_CHARS}${DIGIT_CHARS}${SYMBOL_CHARS}`;

const COMMON_WEAK_PASSWORDS = new Set([
  "password",
  "password1",
  "password123",
  "12345678",
  "123456789",
  "1234567890",
  "qwerty12",
  "qwerty123",
  "qwertyuiop",
  "letmein1",
  "welcome1",
  "admin123",
  "changeme",
  "passphrase",
  "dualcrypt",
  "iloveyou",
  "abc12345",
  "00000000",
  "11111111",
  "aaaaaaaa",
]);

function hasSequentialRun(value: string): boolean {
  const lower = value.toLowerCase();
  let ascending = 1;
  let descending = 1;

  for (let i = 1; i < lower.length; i++) {
    const diff = lower.charCodeAt(i) - lower.charCodeAt(i - 1);
    if (diff === 1) {
      ascending += 1;
      descending = 1;
    } else if (diff === -1) {
      descending += 1;
      ascending = 1;
    } else {
      ascending = 1;
      descending = 1;
    }

    if (ascending >= 4 || descending >= 4) {
      return true;
    }
  }

  return false;
}

export function evaluatePassphraseStrength(passphrase: string): PassphraseStrengthResult {
  if (!passphrase) {
    return {
      score: 0,
      label: "",
      entropyBits: 0,
      tip: `Use at least ${MIN_PASSPHRASE_LENGTH} characters with mixed character types.`,
    };
  }

  const length = passphrase.length;
  const hasLower = /[a-z]/.test(passphrase);
  const hasUpper = /[A-Z]/.test(passphrase);
  const hasDigit = /[0-9]/.test(passphrase);
  const hasSymbol = /[^a-zA-Z0-9]/.test(passphrase);

  let poolSize = 0;
  if (hasLower) poolSize += 26;
  if (hasUpper) poolSize += 26;
  if (hasDigit) poolSize += 10;
  if (hasSymbol) poolSize += 32;

  const uniqueCount = new Set(passphrase).size;
  const effectiveLength = uniqueCount + (length - uniqueCount) * 0.35;

  let rawEntropy = poolSize > 0 ? effectiveLength * Math.log2(poolSize) : 0;

  // Penalize repeated character runs (e.g. "aaa", "1111")
  const repeatedRuns = passphrase.match(/(.)\1{2,}/g);
  if (repeatedRuns) {
    rawEntropy -= repeatedRuns.reduce((sum, run) => sum + run.length * 4, 0);
  }

  // Penalize simple 4+ character ascending/descending sequences (e.g. "1234", "abcd")
  const hasSequence = hasSequentialRun(passphrase);
  if (hasSequence) {
    rawEntropy -= 14;
  }

  // Strongly penalize well-known weak passphrases
  const normalized = passphrase.toLowerCase().trim();
  const isCommonWeak = COMMON_WEAK_PASSWORDS.has(normalized);
  if (isCommonWeak) {
    rawEntropy = Math.min(rawEntropy, 18);
  }

  const entropyBits = Math.max(0, Math.round(rawEntropy));

  let score: StrengthScore;
  let label: StrengthLabel;

  if (length < MIN_PASSPHRASE_LENGTH || entropyBits < 36 || isCommonWeak) {
    score = 1;
    label = "Weak";
  } else if (entropyBits < 56) {
    score = 2;
    label = "Fair";
  } else if (entropyBits < 76) {
    score = 3;
    label = "Good";
  } else {
    score = 4;
    label = "Strong";
  }

  let tip: string;
  if (length < MIN_PASSPHRASE_LENGTH) {
    const remaining = MIN_PASSPHRASE_LENGTH - length;
    tip = `Add ${remaining} more character${remaining === 1 ? "" : "s"} (minimum ${MIN_PASSPHRASE_LENGTH}).`;
  } else if (isCommonWeak) {
    tip = "Avoid common passphrases; use Generate for random entropy.";
  } else if (score === 4) {
    tip = "Strong entropy — store safely in a password manager.";
  } else if (!hasUpper || !hasLower) {
    tip = "Mix uppercase and lowercase letters.";
  } else if (!hasDigit) {
    tip = "Add numbers or symbols to increase entropy.";
  } else if (!hasSymbol) {
    tip = "Add symbols or extend length to 12+ characters.";
  } else if (hasSequence || repeatedRuns) {
    tip = "Avoid repeated or sequential characters.";
  } else {
    tip = "Use 12+ characters to reach Strong entropy.";
  }

  return {
    score,
    label,
    entropyBits,
    tip,
  };
}

export function validateSetupPassphrase(
  passphrase: string,
  confirmPassphrase: string,
): PassphraseValidationResult {
  if (!passphrase) {
    return {
      isValid: false,
      reason: "empty",
      message: null,
    };
  }

  if (confirmPassphrase.length > 0 && passphrase !== confirmPassphrase) {
    return {
      isValid: false,
      reason: "mismatch",
      message: "Passphrases do not match",
    };
  }

  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return {
      isValid: false,
      reason: "too_short",
      message: `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`,
    };
  }

  if (!confirmPassphrase) {
    return {
      isValid: false,
      reason: "confirm_empty",
      message: "Re-enter passphrase to confirm",
    };
  }

  return {
    isValid: true,
    reason: "ok",
    message: "Passphrases match",
  };
}

function getUnbiasedRandomInt(maxExclusive: number): number {
  if (maxExclusive <= 0) {
    throw new Error("maxExclusive must be positive");
  }

  const maxUnbiased = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  const buffer = new Uint32Array(1);

  while (true) {
    crypto.getRandomValues(buffer);
    const candidate = buffer[0];
    if (candidate < maxUnbiased) {
      return candidate % maxExclusive;
    }
  }
}

export function generateStrongPassphrase(length = 16): string {
  const targetLength = Math.max(length, 12);
  const chars: string[] = [
    LOWERCASE_CHARS[getUnbiasedRandomInt(LOWERCASE_CHARS.length)],
    UPPERCASE_CHARS[getUnbiasedRandomInt(UPPERCASE_CHARS.length)],
    DIGIT_CHARS[getUnbiasedRandomInt(DIGIT_CHARS.length)],
    SYMBOL_CHARS[getUnbiasedRandomInt(SYMBOL_CHARS.length)],
  ];

  for (let i = chars.length; i < targetLength; i++) {
    chars.push(ALL_GENERATOR_CHARS[getUnbiasedRandomInt(ALL_GENERATOR_CHARS.length)]);
  }

  // Fisher-Yates shuffle using WebCrypto CSPRNG
  for (let i = chars.length - 1; i > 0; i--) {
    const j = getUnbiasedRandomInt(i + 1);
    const temp = chars[i];
    chars[i] = chars[j];
    chars[j] = temp;
  }

  return chars.join("");
}
