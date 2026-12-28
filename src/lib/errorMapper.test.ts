import { describe, expect, it } from "bun:test";
import { formatCustodianVerificationError, mapDecryptionError } from "./errorMapper";

describe("formatCustodianVerificationError", () => {
  it("formats incorrect passphrase errors with custodian attribution", () => {
    const msg = formatCustodianVerificationError(
      new Error("Invalid passphrase for custodian Custodian 2"),
      "Custodian 2",
    );
    expect(msg).toBe("Incorrect passphrase for Custodian 2. Check for typos and try again.");
  });

  it("formats ML-KEM decapsulation errors with custodian attribution", () => {
    const msg = formatCustodianVerificationError(
      "ML-KEM decapsulation failed for custodian Bob (PQC): invalid tag",
      "Bob (PQC)",
    );
    expect(msg).toContain("Invalid ML-KEM private key for Bob (PQC)");
  });

  it("formats mismatched keyfile custodian ID errors", () => {
    const msg = formatCustodianVerificationError(
      "Key share belongs to Custodian 1, not Custodian 2",
      "Custodian 2",
    );
    expect(msg).toContain("belongs to Custodian 1, not Custodian 2");
  });

  it("formats active timelock errors from both denc-core and denc-wasm", () => {
    const coreMsg = formatCustodianVerificationError(
      "Custodian share 3 is time-locked until timestamp 2000000000 (current time: 1999999999)",
      "Carol (Escrow)",
    );
    expect(coreMsg).toContain("Carol (Escrow) is time-locked until");

    const wasmMsg = formatCustodianVerificationError(
      "Custodian 3 share is time-locked until UTC timestamp 2000000000 (current: 1999999999)",
      "Carol (Escrow)",
    );
    expect(wasmMsg).toContain("Carol (Escrow) is time-locked until");
  });
});

describe("mapDecryptionError", () => {
  const custodians = [
    { custodianId: 1, label: "Custodian 1" },
    { custodianId: 2, label: "Bob (PQC)" },
  ];

  it("maps passphrase error to affected custodian", () => {
    const mapped = mapDecryptionError("Invalid passphrase for custodian Custodian 1", custodians);
    expect(mapped.title).toBe("Incorrect Custodian Passphrase");
    expect(mapped.affectedCustodianId).toBe(1);
    expect(mapped.guidance).toContain("Reset All Credentials");
  });

  it("maps ML-KEM error to affected PQC custodian", () => {
    const mapped = mapDecryptionError(
      "ML-KEM decapsulation failed for custodian Bob (PQC): decapsulation mismatch",
      custodians,
    );
    expect(mapped.title).toBe("Post-Quantum Key Decapsulation Failed");
    expect(mapped.affectedCustodianId).toBe(2);
    expect(mapped.message).toContain("Bob (PQC)");
  });

  it("maps AEAD integrity failures with recovery guidance", () => {
    const mapped = mapDecryptionError(
      "AEAD integrity check failed: ciphertext chunk was modified, truncated, or incorrect keys",
      custodians,
    );
    expect(mapped.title).toBe("Container Integrity Check Failed");
    expect(mapped.guidance).toContain("Reset All Credentials");
  });

  it("maps header parse failures for invalid .denc files", () => {
    const mapped = mapDecryptionError(
      "Failed to parse .denc header: Invalid magic bytes in header",
      custodians,
    );
    expect(mapped.title).toBe("Unrecognized Container Format");
    expect(mapped.message).toContain(".denc");
  });
});
