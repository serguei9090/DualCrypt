import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const wasmCrateDir = path.join(rootDir, "crates", "denc-wasm");
const coreCrateDir = path.join(rootDir, "crates", "denc-core", "src");
const wasmOutDir = path.join(rootDir, "src", "wasm");
const wasmJsEntry = path.join(wasmOutDir, "denc_wasm.js");
const wasmBinary = path.join(wasmOutDir, "denc_wasm_bg.wasm");

function getNewestMtimeMs(targetPath) {
  if (!fs.existsSync(targetPath)) return 0;
  const stat = fs.statSync(targetPath);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    const entryPath = path.join(targetPath, entry.name);
    newest = Math.max(newest, getNewestMtimeMs(entryPath));
  }
  return newest;
}

const forceRebuild = process.argv.includes("--force");
const hasOutputs = fs.existsSync(wasmJsEntry) && fs.existsSync(wasmBinary);
const outputMtime = hasOutputs
  ? Math.min(fs.statSync(wasmJsEntry).mtimeMs, fs.statSync(wasmBinary).mtimeMs)
  : 0;
const sourceMtime = Math.max(
  getNewestMtimeMs(path.join(wasmCrateDir, "src")),
  getNewestMtimeMs(path.join(wasmCrateDir, "Cargo.toml")),
  getNewestMtimeMs(coreCrateDir),
);

if (!forceRebuild && hasOutputs && outputMtime >= sourceMtime) {
  console.log("[ensure-wasm] src/wasm/denc_wasm.js is up to date.");
  process.exit(0);
}

console.log("[ensure-wasm] Building crates/denc-wasm into src/wasm...");
const existingRustFlags = process.env.RUSTFLAGS ? `${process.env.RUSTFLAGS} ` : "";
const rustFlags = existingRustFlags.includes("getrandom_backend")
  ? existingRustFlags.trim()
  : `${existingRustFlags}--cfg getrandom_backend="wasm_js"`.trim();

try {
  execFileSync("wasm-pack", ["build", "--target", "web", "--out-dir", "../../src/wasm"], {
    cwd: wasmCrateDir,
    stdio: "inherit",
    env: {
      ...process.env,
      RUSTFLAGS: rustFlags,
    },
  });
} catch (error) {
  console.error(
    "[ensure-wasm] Failed to build crates/denc-wasm. Ensure Rust (wasm32-unknown-unknown) and wasm-pack are installed.",
  );
  process.exit(error?.status || 1);
}
