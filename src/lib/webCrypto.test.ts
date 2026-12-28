import { describe, expect, test } from "bun:test";
import { executeWebDecryption, normalizeWebDecryptCredentials } from "./webCrypto";

describe("webCrypto credential custodian ID validation", () => {
  test("accepts direct share when share.id matches custodian_id", () => {
    const normalized = normalizeWebDecryptCredentials([
      {
        custodian_id: 2,
        share_data_json: JSON.stringify({ id: 2, data: [10, 20, 30] }),
      },
    ]);
    expect(normalized).toEqual([
      {
        custodian_id: 2,
        passphrase: undefined,
        direct_share: { id: 2, data: [10, 20, 30] },
        pqc_private_key_base64: undefined,
      },
    ]);
  });

  test("rejects direct share when share.id does not match custodian_id", () => {
    expect(() =>
      normalizeWebDecryptCredentials([
        {
          custodian_id: 99,
          share_data_json: JSON.stringify({ id: 2, data: [10, 20, 30] }),
        },
      ]),
    ).toThrow(
      "Custodian ID mismatch: credential specifies custodian 99, but share belongs to custodian 2",
    );
  });

  test("rejects wrapped share object when share.id does not match custodian_id", () => {
    expect(() =>
      normalizeWebDecryptCredentials([
        {
          custodian_id: 5,
          share_data_json: JSON.stringify({ share: { id: 2, data: [1, 2, 3] } }),
        },
      ]),
    ).toThrow(
      "Custodian ID mismatch: credential specifies custodian 5, but share belongs to custodian 2",
    );
  });

  test("executeWebDecryption rejects mismatched direct share before invoking WASM worker", async () => {
    await expect(
      executeWebDecryption(
        {
          input_path: "locked.denc",
          output_path: "out.txt",
          file_bytes: new Uint8Array(64),
          credentials: [
            {
              custodian_id: 99,
              share_data_json: JSON.stringify({ id: 2, data: [1, 2, 3, 4] }),
            },
          ],
        },
        () => {},
      ),
    ).rejects.toThrow("Custodian ID mismatch");
  });
});
