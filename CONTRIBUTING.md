# 🤝 Contributing to DualCrypt Enterprise

Thank you for your interest in contributing to **DualCrypt Enterprise**!

Please see our comprehensive engineering guide in [docs/dev/contributing.md](docs/dev/contributing.md) for full architecture standards, cryptographic hygiene, and development setup.

## 🚀 Quality Gate Checklist

Before opening a pull request or submitting code, please ensure:

1. **Rust Core Compilation**:
   ```bash
   cargo check --workspace --all-targets
   ```
2. **Cryptographic Test Suites**:
   ```bash
   cargo test --workspace --verbose
   bun test
   ```
3. **Format & Linter**:
   ```bash
   biome check --write .
   cargo fmt --all
   ```
4. **Demo Media & Visual Assets**:
   If your changes touch the UI/UX or workflow, re-run the automated demo capture script to refresh the demo GIF, video, and screenshots:
   ```bash
   bun run demo
   ```
5. **Documentation Synchronization**:
   Ensure `README.md` and related documents in `docs/` reflect any new capabilities or modified interfaces.
