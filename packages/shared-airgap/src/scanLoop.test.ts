import { describe, expect, it } from "bun:test";
import {
  type AirGapChallenge,
  AirGapFrameCollector,
  type CollectorProgress,
  computeSquareCropRegion,
  createQrScanLoopState,
  encodePayloadToFrames,
  hasCollectorProgressChanged,
  QR_SCAN_INTERVAL_MS,
  QR_SCAN_MAX_DIMENSION,
  runQrScanStep,
  type ScanCanvasContext2DLike,
  type ScanCanvasLike,
  type ScanVideoSource,
} from "./index";

interface MockCanvasMetrics {
  widthAssignments: number;
  heightAssignments: number;
  getContextCalls: number;
  drawImageCalls: number;
  getImageDataCalls: number;
  bytesRead: number;
  lastDrawArgs: [number, number, number, number, number, number, number, number] | null;
}

function createMockCanvas(): { canvas: ScanCanvasLike; metrics: MockCanvasMetrics } {
  const metrics: MockCanvasMetrics = {
    widthAssignments: 0,
    heightAssignments: 0,
    getContextCalls: 0,
    drawImageCalls: 0,
    getImageDataCalls: 0,
    bytesRead: 0,
    lastDrawArgs: null,
  };

  let width = 0;
  let height = 0;

  const ctx: ScanCanvasContext2DLike = {
    drawImage(_image, sx, sy, sw, sh, dx, dy, dw, dh) {
      metrics.drawImageCalls += 1;
      metrics.lastDrawArgs = [sx, sy, sw, sh, dx, dy, dw, dh];
    },
    getImageData(_sx, _sy, sw, sh) {
      metrics.getImageDataCalls += 1;
      const byteLength = sw * sh * 4;
      metrics.bytesRead += byteLength;
      return {
        data: new Uint8ClampedArray(byteLength),
        width: sw,
        height: sh,
      };
    },
  };

  const canvas: ScanCanvasLike = {
    get width() {
      return width;
    },
    set width(value: number) {
      metrics.widthAssignments += 1;
      width = value;
    },
    get height() {
      return height;
    },
    set height(value: number) {
      metrics.heightAssignments += 1;
      height = value;
    },
    getContext(_contextId) {
      metrics.getContextCalls += 1;
      return ctx;
    },
  };

  return { canvas, metrics };
}

function makeSampleChallenge(sessionId = "ses_scan_test"): AirGapChallenge {
  return {
    protocol: "DENC-AIRGAP-V1",
    type: "CHALLENGE",
    sessionId,
    fileName: "Quarterly_Financials_2026.denc",
    classification: "CONFIDENTIAL",
    purpose: "Air-gap quorum verification",
    organization: "DualCrypt Security",
    createdAtUtc: 1771940000,
    thresholdK: 2,
    totalN: 3,
    custodianId: 1,
    custodianLabel: "Chief Security Officer",
    authType: "pqc",
    saltBase64: "denc_salt_embedded_0123456789abcdef",
    encryptedShareBase64: "ZW5jcnlwdGVkX3NoYXJlX2RhdGFfZm9yX2JlbmNobWFya190ZXN0",
  };
}

describe("QR Scan Loop Optimization Utilities", () => {
  it("computes center-cropped square regions bounded to maxDimension", () => {
    expect(computeSquareCropRegion(1280, 720, 480)).toEqual({
      sx: 280,
      sy: 0,
      sSize: 720,
      targetSize: 480,
    });

    expect(computeSquareCropRegion(720, 1280, 480)).toEqual({
      sx: 0,
      sy: 280,
      sSize: 720,
      targetSize: 480,
    });

    // Does not upscale smaller streams
    expect(computeSquareCropRegion(320, 240, 480)).toEqual({
      sx: 40,
      sy: 0,
      sSize: 240,
      targetSize: 240,
    });
  });

  it("detects only meaningful CollectorProgress changes", () => {
    const base: CollectorProgress<AirGapChallenge> = {
      completed: false,
      receivedCount: 1,
      totalCount: 3,
      percentage: 33,
      sessionId: "ses_1",
    };

    expect(hasCollectorProgressChanged(base, { ...base })).toBe(false);
    expect(hasCollectorProgressChanged(base, { ...base, receivedCount: 2, percentage: 67 })).toBe(
      true,
    );
    expect(hasCollectorProgressChanged(base, { ...base, totalCount: 4 })).toBe(true);
    expect(hasCollectorProgressChanged(base, { ...base, completed: true })).toBe(true);
    expect(hasCollectorProgressChanged(base, { ...base, sessionId: "ses_2" })).toBe(true);
    expect(
      hasCollectorProgressChanged(base, { ...base, error: "Corrupted QR frame checksum" }),
    ).toBe(true);
  });

  it("enforces throttle interval, skips unchanged video.currentTime, and reuses canvas", () => {
    expect(QR_SCAN_INTERVAL_MS).toBeGreaterThanOrEqual(66);
    expect(QR_SCAN_INTERVAL_MS).toBeLessThanOrEqual(80);
    expect(QR_SCAN_MAX_DIMENSION).toBe(480);

    const { canvas, metrics } = createMockCanvas();
    const state = createQrScanLoopState();
    const collector = new AirGapFrameCollector<AirGapChallenge>();
    let lastProgress: CollectorProgress<AirGapChallenge> = {
      completed: false,
      receivedCount: 0,
      totalCount: 0,
      percentage: 0,
    };

    let decodeCalls = 0;
    const decode = () => {
      decodeCalls += 1;
      return null;
    };

    const video: ScanVideoSource = {
      readyState: 4,
      videoWidth: 1280,
      videoHeight: 720,
      currentTime: 0,
    };

    // Frame 1 at t=0 decodes immediately
    const r1 = runQrScanStep({
      now: 0,
      video,
      canvas,
      state,
      collector,
      lastProgress,
      decode,
      onProgress: (p) => {
        lastProgress = p;
      },
      onCompleted: () => {},
    });
    expect(r1.decoded).toBe(true);
    expect(decodeCalls).toBe(1);
    expect(metrics.widthAssignments).toBe(1);
    expect(metrics.heightAssignments).toBe(1);
    expect(metrics.lastDrawArgs).toEqual([280, 0, 720, 720, 0, 0, 480, 480]);

    // Frame 2 at t=16.67ms (within throttle window) is skipped even if video.currentTime advances
    const r2 = runQrScanStep({
      now: 16.67,
      video: { ...video, currentTime: 0.01667 },
      canvas,
      state,
      collector,
      lastProgress,
      decode,
      onProgress: (p) => {
        lastProgress = p;
      },
      onCompleted: () => {},
    });
    expect(r2.decoded).toBe(false);
    expect(decodeCalls).toBe(1);

    // Frame 3 at t=80ms (past throttle window) but same video.currentTime=0 is skipped
    const r3 = runQrScanStep({
      now: 80,
      video: { ...video, currentTime: 0 },
      canvas,
      state,
      collector,
      lastProgress,
      decode,
      onProgress: (p) => {
        lastProgress = p;
      },
      onCompleted: () => {},
    });
    expect(r3.decoded).toBe(false);
    expect(decodeCalls).toBe(1);

    // Frame 4 at t=80ms with new video.currentTime decodes and reuses canvas without resizing
    const r4 = runQrScanStep({
      now: 80,
      video: { ...video, currentTime: 0.08 },
      canvas,
      state,
      collector,
      lastProgress,
      decode,
      onProgress: (p) => {
        lastProgress = p;
      },
      onCompleted: () => {},
    });
    expect(r4.decoded).toBe(true);
    expect(decodeCalls).toBe(2);
    expect(metrics.widthAssignments).toBe(1);
    expect(metrics.heightAssignments).toBe(1);
    expect(metrics.getContextCalls).toBe(1);
  });

  it("updates progress state only when unique DENC1 frames arrive (deduplication regression)", () => {
    const challenge = makeSampleChallenge("ses_dedup_regression");
    const frames = encodePayloadToFrames(challenge, 180);
    expect(frames.length).toBeGreaterThanOrEqual(3);

    const { canvas } = createMockCanvas();
    const state = createQrScanLoopState();
    const collector = new AirGapFrameCollector<AirGapChallenge>();
    let lastProgress: CollectorProgress<AirGapChallenge> = {
      completed: false,
      receivedCount: 0,
      totalCount: 0,
      percentage: 0,
    };

    let progressUpdateCount = 0;
    let completedPayload: AirGapChallenge | null = null;
    let currentFrameText = frames[0];

    const decode = () => ({ data: currentFrameText });

    // Feed each frame 5 times in a row at 100ms intervals with advancing video.currentTime
    let now = 0;
    for (const frame of frames) {
      currentFrameText = frame;
      for (let repeat = 0; repeat < 5; repeat++) {
        const res = runQrScanStep({
          now,
          video: {
            readyState: 4,
            videoWidth: 1280,
            videoHeight: 720,
            currentTime: now / 1000,
          },
          canvas,
          state,
          collector,
          lastProgress,
          decode,
          onProgress: (p) => {
            lastProgress = p;
            progressUpdateCount += 1;
          },
          onCompleted: (payload) => {
            completedPayload = payload;
          },
        });
        now += 100;
        if (res.completed) break;
      }
    }

    // Must trigger exactly once per unique frame (zero redundant updates on duplicates)
    expect(progressUpdateCount).toBe(frames.length);
    expect(completedPayload).toEqual(challenge);
  });

  it("benchmark: 5s at 60 FPS achieves >=10x pixel readback reduction and zero duplicate renders", () => {
    const durationMs = 5000;
    const fps = 60;
    const totalTicks = (durationMs / 1000) * fps; // 300 ticks
    const tickIntervalMs = 1000 / fps;

    // 4-frame DENC1 stream rotating at 4 FPS (each frame stays on screen for 250ms = 15 ticks).
    // Only the first 3 frames are shown during the 5s window so the scanner stays active all 5s
    // and repeatedly sees duplicate frames (simulating waiting for the final missing frame).
    const challenge = makeSampleChallenge("ses_bench_5s");
    const frames = encodePayloadToFrames(challenge, 120);
    expect(frames.length).toBeGreaterThanOrEqual(4);
    const partialStream = frames.slice(0, frames.length - 1);

    // --- Baseline: unthrottled 1280x720 every rAF, unconditional setCollectorProgress ---
    const baselineCanvas = createMockCanvas();
    const baselineCollector = new AirGapFrameCollector<AirGapChallenge>();
    let baselineDecodeCalls = 0;
    let baselineRenderCount = 0;

    for (let tick = 0; tick < totalTicks; tick++) {
      const now = tick * tickIntervalMs;
      const frameIndex = Math.floor(now / 250) % partialStream.length;
      const qrText = partialStream[frameIndex];

      const ctx = baselineCanvas.canvas.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        baselineCanvas.canvas.width = 1280;
        baselineCanvas.canvas.height = 720;
        ctx.drawImage(null, 0, 0, 1280, 720, 0, 0, 1280, 720);
        ctx.getImageData(0, 0, 1280, 720);
        baselineDecodeCalls += 1;
        baselineCollector.addFrame(qrText);
        baselineRenderCount += 1; // Unconditional setCollectorProgress(progress)
      }
    }

    // --- Optimized: throttled (~13.3 Hz), 480x480 center-crop, canvas reuse, deduplicated ---
    const optimizedCanvas = createMockCanvas();
    const optimizedCollector = new AirGapFrameCollector<AirGapChallenge>();
    const optimizedState = createQrScanLoopState();
    let optimizedLastProgress: CollectorProgress<AirGapChallenge> = {
      completed: false,
      receivedCount: 0,
      totalCount: 0,
      percentage: 0,
    };
    let optimizedDecodeCalls = 0;
    let optimizedRenderCount = 0;

    for (let tick = 0; tick < totalTicks; tick++) {
      const now = tick * tickIntervalMs;
      const frameIndex = Math.floor(now / 250) % partialStream.length;
      const qrText = partialStream[frameIndex];

      runQrScanStep({
        now,
        video: {
          readyState: 4,
          videoWidth: 1280,
          videoHeight: 720,
          currentTime: now / 1000,
        },
        canvas: optimizedCanvas.canvas,
        state: optimizedState,
        collector: optimizedCollector,
        lastProgress: optimizedLastProgress,
        decode: () => {
          optimizedDecodeCalls += 1;
          return { data: qrText };
        },
        onProgress: (p) => {
          optimizedLastProgress = p;
          optimizedRenderCount += 1;
        },
        onCompleted: () => {},
      });
    }

    const baselineBytesPerSec = baselineCanvas.metrics.bytesRead / (durationMs / 1000);
    const optimizedBytesPerSec = optimizedCanvas.metrics.bytesRead / (durationMs / 1000);
    const readbackReductionRatio =
      baselineCanvas.metrics.bytesRead / optimizedCanvas.metrics.bytesRead;

    // Log benchmark metrics for test visibility
    console.info(
      `[QR Scan Benchmark 5s @ 60 FPS]\n` +
        `  Baseline:  decodes=${baselineDecodeCalls}, bytes=${baselineCanvas.metrics.bytesRead} (${(baselineBytesPerSec / 1e6).toFixed(1)} MB/s), renders=${baselineRenderCount}, canvasResizes=${baselineCanvas.metrics.widthAssignments}\n` +
        `  Optimized: decodes=${optimizedDecodeCalls}, bytes=${optimizedCanvas.metrics.bytesRead} (${(optimizedBytesPerSec / 1e6).toFixed(1)} MB/s), renders=${optimizedRenderCount}, canvasResizes=${optimizedCanvas.metrics.widthAssignments}\n` +
        `  Reduction: ${readbackReductionRatio.toFixed(1)}x pixel readback reduction`,
    );

    // Baseline exceeds 220 MB/s
    expect(baselineBytesPerSec).toBeGreaterThan(220_000_000);
    // Optimized drops under 20 MB/s and achieves >= 10x reduction
    expect(optimizedBytesPerSec).toBeLessThan(20_000_000);
    expect(readbackReductionRatio).toBeGreaterThanOrEqual(10);
    // Optimized decode rate is within 12-15 Hz over 5s (~60-75 decodes)
    expect(optimizedDecodeCalls).toBeGreaterThanOrEqual(60);
    expect(optimizedDecodeCalls).toBeLessThanOrEqual(75);
    // Canvas resized only once in optimized loop vs 300 times in baseline
    expect(baselineCanvas.metrics.widthAssignments).toBe(totalTicks);
    expect(optimizedCanvas.metrics.widthAssignments).toBe(1);
    // Zero extra React renders on duplicate frames (only unique frames trigger progress updates)
    expect(optimizedRenderCount).toBe(partialStream.length);
    expect(baselineRenderCount).toBe(totalTicks);
  });
});
