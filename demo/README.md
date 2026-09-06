# DualCrypt Demo Media Generator

This directory contains the headless Playwright automation harness and `ffmpeg` video pipeline to capture and generate documentation demo media for DualCrypt Enterprise.

## Output Media Produced
Media assets are saved into `docs/assets/`:
- `docs/assets/demo.gif`: Looping, 800px wide, 2-pass palette-optimized animated GIF.
- `docs/assets/demo.mp4`: Full-resolution H.264 `yuv420p` video recording.
- `docs/assets/screenshot-*.png`: High-resolution PNG captures of each key workflow step.

## Commands

Run the full pipeline (capture + convert):
```bash
bun run demo
```

Run steps individually:
```bash
# 1. Drive headless Chromium through the real encryption & threshold unlock flow
bun run demo:capture

# 2. Convert raw recording to optimized MP4 and looping palette-generated GIF
bun run demo:convert
```

## Requirements
- `bun` runtime
- `ffmpeg` on your system `PATH`
