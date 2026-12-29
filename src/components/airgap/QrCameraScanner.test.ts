import { describe, expect, it } from "bun:test";
import jsQR from "jsqr";
import QRCode from "qrcode";
import {
  type AirGapChallenge,
  AirGapFrameCollector,
  type CollectorProgress,
  createQrScanLoopState,
  encodePayloadToFrames,
  runQrScanStep,
  type ScanCanvasContext2DLike,
  type ScanCanvasLike,
  type ScanVideoSource,
} from "../../lib/airgapProtocol";

/**
 * Renders a QR code string into a 1280x720 RGBA frame (centered in the 720x720 square
 * matching the aspect-square preview reticle) and provides a software bilinear/nearest
 * downscaler for `drawImage` + `getImageData` so `jsQR` decodes real pixel data.
 */
function renderQrInto1280x720Frame(text: string): Uint8ClampedArray {
  const width = 1280;
  const height = 720;
  const rgba = new Uint8ClampedArray(width * height * 4);
  // Fill with white background
  rgba.fill(255);

  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const modules = qr.modules;
  const moduleCount = modules.size;
  const quietZone = 4;
  const totalModules = moduleCount + quietZone * 2;

  // Render QR code centered inside the 720x720 square (600x600 area)
  const qrDisplaySize = 600;
  const offsetX = Math.floor((width - qrDisplaySize) / 2);
  const offsetY = Math.floor((height - qrDisplaySize) / 2);

  for (let y = 0; y < qrDisplaySize; y++) {
    const my = Math.floor((y / qrDisplaySize) * totalModules) - quietZone;
    for (let x = 0; x < qrDisplaySize; x++) {
      const mx = Math.floor((x / qrDisplaySize) * totalModules) - quietZone;
      const isDark =
        mx >= 0 && mx < moduleCount && my >= 0 && my < moduleCount && modules.get(my, mx) === 1;
      if (isDark) {
        const px = offsetX + x;
        const py = offsetY + y;
        const idx = (py * width + px) * 4;
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 255;
      }
    }
  }

  return rgba;
}

interface SyntheticVideoFrame extends ScanVideoSource {
  pixels: Uint8ClampedArray;
}

function createSoftwareCanvas(): ScanCanvasLike<SyntheticVideoFrame> {
  let width = 0;
  let height = 0;
  let buffer = new Uint8ClampedArray(0);

  const ctx: ScanCanvasContext2DLike<SyntheticVideoFrame> = {
    drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh) {
      if (buffer.length !== width * height * 4) {
        buffer = new Uint8ClampedArray(width * height * 4);
      }
      for (let y = 0; y < dh; y++) {
        const srcY = Math.min(video.videoHeight - 1, sy + Math.floor((y * sh) / dh));
        for (let x = 0; x < dw; x++) {
          const srcX = Math.min(video.videoWidth - 1, sx + Math.floor((x * sw) / dw));
          const srcIdx = (srcY * video.videoWidth + srcX) * 4;
          const dstIdx = ((dy + y) * width + (dx + x)) * 4;
          buffer[dstIdx] = video.pixels[srcIdx];
          buffer[dstIdx + 1] = video.pixels[srcIdx + 1];
          buffer[dstIdx + 2] = video.pixels[srcIdx + 2];
          buffer[dstIdx + 3] = video.pixels[srcIdx + 3];
        }
      }
    },
    getImageData(_sx, _sy, sw, sh) {
      return {
        data: buffer,
        width: sw,
        height: sh,
      };
    },
  };

  return {
    get width() {
      return width;
    },
    set width(v: number) {
      width = v;
      buffer = new Uint8ClampedArray(width * height * 4);
    },
    get height() {
      return height;
    },
    set height(v: number) {
      height = v;
      buffer = new Uint8ClampedArray(width * height * 4);
    },
    getContext() {
      return ctx;
    },
  };
}

describe("QrCameraScanner end-to-end 180-byte DENC1 optical decoding", () => {
  for (const streamFps of [3, 6, 12]) {
    it(`decodes 180-byte chunk DENC1 stream at ${streamFps} FPS on 480x480 downscaled canvas`, () => {
      const challenge: AirGapChallenge = {
        protocol: "DENC-AIRGAP-V1",
        type: "CHALLENGE",
        sessionId: `ses_e2e_${streamFps}fps`,
        fileName: "Board_Minutes_Confidential_2026.denc",
        classification: "TOP_SECRET",
        purpose: "Emergency key release verification",
        organization: "DualCrypt Vault",
        createdAtUtc: 1771940000,
        thresholdK: 2,
        totalN: 3,
        custodianId: 2,
        custodianLabel: "General Counsel",
        authType: "pqc",
        saltBase64: "denc_salt_embedded_9876543210",
        encryptedShareBase64:
          "ZW5jcnlwdGVkX3NoYXJlX2RhdGFfMTgwX2J5dGVfY2h1bmtfdmVyaWZpY2F0aW9uX3BheWxvYWQ=",
      };

      const frames = encodePayloadToFrames(challenge, 180);
      expect(frames.length).toBeGreaterThanOrEqual(2);

      // Pre-render each DENC1 frame into a 1280x720 RGBA buffer
      const renderedFrames = frames.map((f) => renderQrInto1280x720Frame(f));

      const canvas = createSoftwareCanvas();
      const state = createQrScanLoopState<SyntheticVideoFrame>();
      const collector = new AirGapFrameCollector<AirGapChallenge>();
      let lastProgress: CollectorProgress<AirGapChallenge> = {
        completed: false,
        receivedCount: 0,
        totalCount: 0,
        percentage: 0,
      };
      let completedPayload: AirGapChallenge | null = null;
      let progressUpdates = 0;

      const decodeFrame = (data: Uint8ClampedArray, width: number, height: number) =>
        jsQR(data, width, height, { inversionAttempts: "dontInvert" });

      // Simulate 60 FPS rAF ticks for up to 5 seconds
      const frameDurationMs = 1000 / streamFps;
      for (let tick = 0; tick < 300; tick++) {
        const now = tick * (1000 / 60);
        const frameIdx = Math.floor(now / frameDurationMs) % renderedFrames.length;
        const video: SyntheticVideoFrame = {
          readyState: 4,
          videoWidth: 1280,
          videoHeight: 720,
          currentTime: now / 1000,
          pixels: renderedFrames[frameIdx],
        };

        const result = runQrScanStep({
          now,
          video,
          canvas,
          state,
          collector,
          lastProgress,
          decode: decodeFrame,
          onProgress: (p) => {
            lastProgress = p;
            progressUpdates += 1;
          },
          onCompleted: (payload) => {
            completedPayload = payload;
          },
        });

        if (result.completed) break;
      }

      expect(completedPayload).toEqual(challenge);
      expect(progressUpdates).toBe(frames.length);
      expect(canvas.width).toBe(480);
      expect(canvas.height).toBe(480);
    });
  }
});
