import { describe, expect, it } from "bun:test";
import { normalizeDecryptCredential, verifyWebCustodian } from "./webCrypto";

describe("normalizeDecryptCredential", () => {
  it("parses direct .dkey share JSON in plain format", () => {
    const result = normalizeDecryptCredential({
      custodian_id: 2,
      share_data_json: JSON.stringify({ id: 2, data: [10, 20, 30] }),
    });
    expect(result.custodian_id).toBe(2);
    expect(result.direct_share).toEqual({ id: 2, data: [10, 20, 30] });
  });

  it("parses direct .dkey share JSON in wrapped share format", () => {
    const result = normalizeDecryptCredential({
      custodian_id: 3,
      share_data_json: JSON.stringify({ share: { id: 3, data: [1, 2, 3, 4] } }),
    });
    expect(result.direct_share).toEqual({ id: 3, data: [1, 2, 3, 4] });
  });

  it("throws a structured custodian-attributed error for malformed share JSON", () => {
    expect(() =>
      normalizeDecryptCredential({
        custodian_id: 2,
        share_data_json: "{not-json",
      }),
    ).toThrow("Invalid key share file format for Custodian 2");
  });

  it("throws a structured error when JSON is missing id/data fields", () => {
    expect(() =>
      normalizeDecryptCredential({
        custodian_id: 2,
        share_data_json: JSON.stringify({ foo: "bar" }),
      }),
    ).toThrow("Invalid key share file structure for Custodian 2");
  });
});

describe("verifyWebCustodian", () => {
  it("rejects missing or truncated .denc payloads before touching WASM", async () => {
    await expect(
      verifyWebCustodian({
        input_path: "broken.denc",
        credential: { custodian_id: 1, passphrase: "secret" },
        file_bytes: new Uint8Array([1, 2, 3]),
      }),
    ).rejects.toThrow("No binary .denc container payload provided for verification");
  });
});
