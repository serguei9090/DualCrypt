# 🤝 Contributing to DualCrypt

Thank you for your interest in contributing to **DualCrypt**!

Please see our comprehensive engineering guide in [docs/dev/contributing.md](docs/dev/contributing.md) for full architecture standards, cryptographic hygiene, and development setup.

## 🚀 Quality Gate Checklist

Before opening a pull request or submitting code, please ensure:

1. **Pinned Bun & Frozen Lockfiles**:
   Use the repository-pinned Bun version in `.bun-version` (`1.2.14`) and install dependencies with frozen lockfiles:
   ```bash
   bun install --frozen-lockfile
   bun --cwd apps/mobile-android install --frozen-lockfile
   ```
   When updating dependencies in `package.json` or `apps/mobile-android/package.json`, run `bun install` with the pinned Bun version and commit the updated `bun.lock`.
2. **Rust Core Compilation**:
   ```bash
   cargo check --workspace --all-targets
   ```
3. **Cryptographic Test Suites**:
   ```bash
   cargo test --workspace --verbose
   bun test
   ```
4. **Format & Linter**:
   ```bash
   bun run lint
   bun run lint:check
   cargo fmt --all
   ```
5. **Demo Media & Visual Assets**:
   If your changes touch the UI/UX or workflow, re-run the automated demo capture script to refresh the demo GIF, video, and screenshots:
   ```bash
   bun run demo
   ```
6. **Documentation Synchronization**:
   Ensure `README.md` and related documents in `docs/` reflect any new capabilities or modified interfaces.
