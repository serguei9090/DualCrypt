# AGENTS.md

Instructions for AI coding agents and developers working in this repository.

## Lint & Format Parity with CI

Biome is pinned in `package.json` and `bun.lock` (matching the schema version in `biome.json`). Bun is pinned to `1.2.14` in `.bun-version`. Do not install or rely on a global `biome` binary.

1. Install lockfile-pinned dependencies:
   ```bash
   bun install --frozen-lockfile
   bun --cwd apps/mobile-android install --frozen-lockfile
   ```
2. Run read-only lint and format checks (matches the `lint-and-format` job in `.github/workflows/ci.yml`):
   ```bash
   bun run lint:check
   # equivalent to:
   bunx biome check .
   ```
3. Auto-fix formatting and lint issues when needed:
   ```bash
   bun run lint
   # or format only:
   bun run format
   ```

## Additional Quality Checks

- **Shared air-gap unit tests** (matches the `test-shared-airgap` job in `.github/workflows/ci.yml`): `bun run test`
- **Rust workspace**: `cargo check --workspace --all-targets` and `cargo test --workspace --verbose`
- **Desktop web build**: `bun run build`
- **Mobile Android build**: `bun run mobile:build`
