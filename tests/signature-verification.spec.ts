import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FileMetadataCard } from "../src/components/dropzone/FileMetadataCard";
import { inspectWebDenc } from "../src/lib/webCrypto";
import type { ContainerHeaderInfo } from "../src/types/container";

const baseMetadata: ContainerHeaderInfo = {
  version: 2,
  cipher: "AES-256-GCM",
  kdf_id: 1,
  kdf: "Argon2id (64MB)",
  threshold_k: 2,
  total_n: 2,
  chunk_size: 65536,
  custodians: [
    { custodian_id: 1, label: "Custodian 1", auth_type: "passphrase", has_embedded_share: true },
    { custodian_id: 2, label: "Custodian 2", auth_type: "keyfile", has_embedded_share: false },
  ],
  signature_block: {
    algorithm: "NIST-FIPS-204-ML-DSA-65",
    author_label: "Chief Security Officer",
    author_public_key_base64: "AAAA",
    signature_base64: "BBBB",
  },
};

describe("Fail-closed ML-DSA-65 signature verification (Frontend)", () => {
  test("inspectWebDenc fails closed without WASM and never returns is_signature_valid === true", async () => {
    const fakeDencBytes = new Uint8Array([0x44, 0x45, 0x4e, 0x43, 0x02, 0x00, 0x01, 0x01, 0x02, 0x02]);
    let resolvedMeta: ContainerHeaderInfo | undefined;
    let caughtError: Error | undefined;

    try {
      resolvedMeta = await inspectWebDenc(fakeDencBytes);
    } catch (err) {
      caughtError = err instanceof Error ? err : new Error(String(err));
    }

    expect(resolvedMeta?.is_signature_valid).not.toBe(true);
    expect(caughtError).toBeDefined();
    expect(caughtError?.message).toContain("WebAssembly crypto core is unavailable");
  });

  test("FileMetadataCard renders invalid/tampered alert when is_signature_valid is false", () => {
    const html = renderToStaticMarkup(
      React.createElement(FileMetadataCard, {
        metadata: { ...baseMetadata, is_signature_valid: false },
        fileName: "forged_signed.denc",
      }),
    );

    expect(html).not.toContain("FIPS 204 Signature Valid");
    expect(html).not.toContain("Anti-Tamper Verified");
    expect(html).toContain("FIPS 204 Signature Invalid / Tampered");
    expect(html).toContain('role="alert"');
  });

  test("FileMetadataCard renders unverified warning when is_signature_valid is undefined", () => {
    const html = renderToStaticMarkup(
      React.createElement(FileMetadataCard, {
        metadata: { ...baseMetadata, is_signature_valid: undefined },
        fileName: "unverified_signed.denc",
      }),
    );

    expect(html).not.toContain("FIPS 204 Signature Valid");
    expect(html).not.toContain("Anti-Tamper Verified");
    expect(html).toContain("Signature Unverified");
  });

  test("FileMetadataCard renders valid badge only when is_signature_valid is true", () => {
    const html = renderToStaticMarkup(
      React.createElement(FileMetadataCard, {
        metadata: { ...baseMetadata, is_signature_valid: true },
        fileName: "valid_signed.denc",
      }),
    );

    expect(html).toContain("FIPS 204 Signature Valid");
    expect(html).toContain("Anti-Tamper Verified");
    expect(html).not.toContain("FIPS 204 Signature Invalid / Tampered");
  });
});
