import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { performance } from "node:perf_hooks";

const args = process.argv.slice(2);
const benchOnly = args.includes("--bench-only");
const pkgDirArg = args.find((a) => !a.startsWith("--"));
const pkgDir = path.resolve(pkgDirArg || "crates/denc-wasm/pkg");

const require = createRequire(import.meta.url);
const wasm = require(path.join(pkgDir, "denc_wasm.js"));

const ENCRYPT_PARAMS = JSON.stringify({
  cipher: "Aes256Gcm",
  threshold_k: 2,
  total_n: 2,
  chunk_size: 65536,
  custodians: [
    { custodian_id: 1, label: "Custodian 1", auth_type: "KeyFile" },
    { custodian_id: 2, label: "Custodian 2", auth_type: "KeyFile" },
  ],
});

function buildCredentialsJson(exportedShares) {
  return JSON.stringify(
    exportedShares.map((s) => ({
      custodian_id: s.custodian_id,
      direct_share: s.share,
    })),
  );
}

function assertBytesEqual(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label}: length mismatch`);
  for (let i = 0; i < expected.length; i++) {
    if (actual[i] !== expected[i]) {
      assert.fail(`${label}: byte mismatch at index ${i} (${actual[i]} !== ${expected[i]})`);
    }
  }
}

function runRegressionChecks() {
  const testSizes = [0, 17, 65536, 65537, 200_000];
  for (const size of testSizes) {
    const payload = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      payload[i] = (i * 31 + 7) & 0xff;
    }

    const encResult = wasm.wasm_encrypt_payload(payload, ENCRYPT_PARAMS);

    // Verify exact JS object keys are preserved
    assert.deepEqual(
      Object.keys(encResult).sort(),
      ["author_signature_block", "encrypted_bytes", "exported_shares"],
      `Unexpected object keys for payload size ${size}`,
    );

    // Regression check: fails if encrypted_bytes reverts to a plain JS Array
    assert.ok(
      encResult.encrypted_bytes instanceof Uint8Array,
      `Expected encrypted_bytes to be Uint8Array (size=${size}), got ${Object.prototype.toString.call(encResult.encrypted_bytes)}`,
    );
    assert.ok(
      !Array.isArray(encResult.encrypted_bytes),
      `encrypted_bytes must not be a plain JavaScript Array (size=${size})`,
    );

    const credsJson = buildCredentialsJson(encResult.exported_shares);
    const decrypted = wasm.wasm_decrypt_payload(encResult.encrypted_bytes, credsJson);

    assert.ok(
      decrypted instanceof Uint8Array,
      `Expected wasm_decrypt_payload to return Uint8Array (size=${size})`,
    );
    assertBytesEqual(decrypted, payload, `roundtrip size=${size}`);
  }
  console.log(`PASS: Regression checks passed for payload sizes [${testSizes.join(", ")}]`);
}

function run10MiBBenchmark() {
  const payloadSize = 10 * 1024 * 1024; // 10 MiB
  const payload = new Uint8Array(payloadSize);
  for (let i = 0; i < payloadSize; i++) {
    payload[i] = (i * 131 + 17) & 0xff;
  }

  // Warmup on a small payload
  const warm = wasm.wasm_encrypt_payload(new Uint8Array(1024), ENCRYPT_PARAMS);
  const warmBytes =
    warm.encrypted_bytes instanceof Uint8Array
      ? warm.encrypted_bytes
      : new Uint8Array(warm.encrypted_bytes);
  wasm.wasm_decrypt_payload(warmBytes, buildCredentialsJson(warm.exported_shares));

  if (global.gc) global.gc();
  const heapBeforeEncrypt = process.memoryUsage().heapUsed;

  const t0 = performance.now();
  const encResult = wasm.wasm_encrypt_payload(payload, ENCRYPT_PARAMS);
  const tAfterWasmEncrypt = performance.now();

  const isUint8Array = encResult.encrypted_bytes instanceof Uint8Array;
  const isPlainArray = Array.isArray(encResult.encrypted_bytes);

  // Measure the full webCrypto.ts path (copy only if not already Uint8Array)
  const containerBytes = isUint8Array
    ? encResult.encrypted_bytes
    : new Uint8Array(encResult.encrypted_bytes);
  const tAfterCopy = performance.now();

  const heapAfterEncrypt = process.memoryUsage().heapUsed;

  const credsJson = buildCredentialsJson(encResult.exported_shares);
  const tDec0 = performance.now();
  const decrypted = wasm.wasm_decrypt_payload(containerBytes, credsJson);
  const tDec1 = performance.now();

  if (!benchOnly) {
    assert.ok(isUint8Array, "10 MiB encrypted_bytes must be a Uint8Array");
    assert.ok(!isPlainArray, "10 MiB encrypted_bytes must not be a plain JS Array");
    assert.ok(decrypted instanceof Uint8Array, "10 MiB decrypted output must be a Uint8Array");
  }
  assertBytesEqual(decrypted, payload, "10 MiB roundtrip");

  const stats = {
    payload_bytes: payloadSize,
    encrypted_bytes_type: isUint8Array
      ? "Uint8Array"
      : isPlainArray
        ? "Array"
        : typeof encResult.encrypted_bytes,
    wasm_encrypt_ms: Number((tAfterWasmEncrypt - t0).toFixed(2)),
    js_copy_ms: Number((tAfterCopy - tAfterWasmEncrypt).toFixed(2)),
    total_encrypt_ms: Number((tAfterCopy - t0).toFixed(2)),
    wasm_decrypt_ms: Number((tDec1 - tDec0).toFixed(2)),
    heap_delta_mib: Number(((heapAfterEncrypt - heapBeforeEncrypt) / (1024 * 1024)).toFixed(2)),
    container_bytes: containerBytes.length,
  };

  console.log("BENCHMARK_10MIB:", JSON.stringify(stats, null, 2));
}

if (!benchOnly) {
  runRegressionChecks();
}
run10MiBBenchmark();
