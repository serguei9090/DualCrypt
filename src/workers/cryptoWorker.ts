/// <reference lib="webworker" />

import initWasm, {
  wasm_decrypt_payload,
  wasm_encrypt_payload,
  wasm_encrypt_pqc_keyfile,
  wasm_encrypt_share_keyfile,
  wasm_generate_ml_dsa_keypair,
  wasm_generate_pqc_keypair,
  wasm_inspect_denc,
  wasm_parse_keyfile,
  wasm_verify_custodian,
} from "../wasm/denc_wasm.js";

type WorkerRequest =
  | { id: number; op: "init" }
  | { id: number; op: "generate_pqc_keypair" }
  | { id: number; op: "generate_ml_dsa_keypair" }
  | { id: number; op: "inspect_denc"; bytes: Uint8Array }
  | { id: number; op: "encrypt_payload"; payloadBytes: Uint8Array; paramsJson: string }
  | { id: number; op: "decrypt_payload"; dencBytes: Uint8Array; credsJson: string }
  | { id: number; op: "verify_custodian"; dencBytes: Uint8Array; credJson: string }
  | { id: number; op: "encrypt_share_keyfile"; shareJson: string; pin?: string }
  | {
      id: number;
      op: "encrypt_pqc_keyfile";
      publicKeyBase64: string;
      privateKeyBase64: string;
      custodianId: number;
      label: string;
      algorithm: string;
      pin?: string;
    }
  | { id: number; op: "parse_keyfile"; content: string; pin?: string };

let initPromise: Promise<void> | null = null;

async function ensureInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = initWasm().then(() => undefined);
  }
  try {
    await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

function formatWasmError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (
    /out of memory|memory access out of bounds|allocation failed|could not allocate|RangeError/i.test(
      raw,
    )
  ) {
    return `WebAssembly memory allocation failed (Argon2id requires 64 MB inside the browser worker). Close other tabs or use the DualCrypt Desktop App. Details: ${raw}`;
  }
  return raw;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    await ensureInitialized();

    switch (req.op) {
      case "init": {
        self.postMessage({ id: req.id, ok: true, result: { ready: true } });
        return;
      }
      case "generate_pqc_keypair": {
        const result = wasm_generate_pqc_keypair();
        self.postMessage({ id: req.id, ok: true, result });
        return;
      }
      case "generate_ml_dsa_keypair": {
        const result = wasm_generate_ml_dsa_keypair();
        self.postMessage({ id: req.id, ok: true, result });
        return;
      }
      case "inspect_denc": {
        const result = wasm_inspect_denc(req.bytes);
        self.postMessage({ id: req.id, ok: true, result });
        return;
      }
      case "encrypt_payload": {
        const result = wasm_encrypt_payload(req.payloadBytes, req.paramsJson);
        const encryptedBytes = new Uint8Array(result.encrypted_bytes);
        self.postMessage(
          {
            id: req.id,
            ok: true,
            result: {
              encrypted_bytes: encryptedBytes,
              exported_shares: result.exported_shares || [],
              author_signature_block: result.author_signature_block,
            },
          },
          [encryptedBytes.buffer],
        );
        return;
      }
      case "decrypt_payload": {
        const decryptedBytes = new Uint8Array(wasm_decrypt_payload(req.dencBytes, req.credsJson));
        self.postMessage({ id: req.id, ok: true, result: decryptedBytes }, [decryptedBytes.buffer]);
        return;
      }
      case "verify_custodian": {
        const verified = wasm_verify_custodian(req.dencBytes, req.credJson);
        self.postMessage({ id: req.id, ok: true, result: verified });
        return;
      }
      case "encrypt_share_keyfile": {
        const result = wasm_encrypt_share_keyfile(req.shareJson, req.pin ?? null);
        self.postMessage({ id: req.id, ok: true, result });
        return;
      }
      case "encrypt_pqc_keyfile": {
        const result = wasm_encrypt_pqc_keyfile(
          req.publicKeyBase64,
          req.privateKeyBase64,
          req.custodianId,
          req.label,
          req.algorithm,
          req.pin ?? null,
        );
        self.postMessage({ id: req.id, ok: true, result });
        return;
      }
      case "parse_keyfile": {
        const result = wasm_parse_keyfile(req.content, req.pin ?? null);
        self.postMessage({ id: req.id, ok: true, result });
        return;
      }
    }
  } catch (err) {
    self.postMessage({
      id: req.id,
      ok: false,
      error: formatWasmError(err),
    });
  }
};
