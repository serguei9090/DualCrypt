import type { AirGapFrameCollector, CollectorProgress } from "./index";

/** Minimum interval between QR decode passes (~13.3 Hz, within 66-80 ms target). */
export const QR_SCAN_INTERVAL_MS = 75;

/** Maximum square canvas edge length in pixels matching the aspect-square preview reticle. */
export const QR_SCAN_MAX_DIMENSION = 480;

export interface SquareCropRegion {
  sx: number;
  sy: number;
  sSize: number;
  targetSize: number;
}

export interface ScanVideoSource {
  readonly readyState: number;
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly currentTime: number;
}

export interface ScanImageDataLike {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

export interface ScanCanvasContext2DLike<TVideo = ScanVideoSource> {
  drawImage(
    image: TVideo,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  getImageData(sx: number, sy: number, sw: number, sh: number): ScanImageDataLike;
}

export interface ScanCanvasLike<TVideo = ScanVideoSource> {
  width: number;
  height: number;
  getContext(
    contextId: "2d",
    options?: { willReadFrequently?: boolean },
  ): ScanCanvasContext2DLike<TVideo> | null;
}

export type QrDecodeFn = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
) => { data: string } | null;

export interface QrScanLoopState<TVideo = ScanVideoSource> {
  lastDecodeAt: number;
  lastVideoTime: number;
  cachedCanvas: ScanCanvasLike<TVideo> | null;
  cachedCtx: ScanCanvasContext2DLike<TVideo> | null;
}

export function createQrScanLoopState<TVideo = ScanVideoSource>(): QrScanLoopState<TVideo> {
  return {
    lastDecodeAt: Number.NEGATIVE_INFINITY,
    lastVideoTime: -1,
    cachedCanvas: null,
    cachedCtx: null,
  };
}

/**
 * Computes a center-cropped square source region matching `object-cover` in an
 * `aspect-square` preview container, downscaled to at most `maxDimension` pixels
 * without upscaling smaller video streams.
 */
export function computeSquareCropRegion(
  videoWidth: number,
  videoHeight: number,
  maxDimension: number = QR_SCAN_MAX_DIMENSION,
): SquareCropRegion {
  const sSize = Math.min(videoWidth, videoHeight);
  const sx = Math.floor((videoWidth - sSize) / 2);
  const sy = Math.floor((videoHeight - sSize) / 2);
  const targetSize = Math.min(sSize, maxDimension);
  return { sx, sy, sSize, targetSize };
}

/**
 * Returns true only when observable collector progress fields changed compared
 * to the last committed state, preventing redundant React re-renders on duplicates.
 */
export function hasCollectorProgressChanged<T>(
  prev: CollectorProgress<T>,
  next: CollectorProgress<T>,
): boolean {
  return (
    prev.receivedCount !== next.receivedCount ||
    prev.totalCount !== next.totalCount ||
    prev.completed !== next.completed ||
    prev.sessionId !== next.sessionId ||
    prev.error !== next.error
  );
}

export interface RunQrScanStepOptions<T, TVideo extends ScanVideoSource = ScanVideoSource> {
  now: number;
  video: TVideo | null;
  canvas: ScanCanvasLike<NoInfer<TVideo>> | null;
  state: QrScanLoopState<NoInfer<TVideo>>;
  collector: AirGapFrameCollector<T>;
  lastProgress: CollectorProgress<T>;
  decode: QrDecodeFn;
  onProgress: (progress: CollectorProgress<T>) => void;
  onCompleted: (payload: T) => void;
  intervalMs?: number;
  maxDimension?: number;
}

export interface RunQrScanStepResult<T> {
  decoded: boolean;
  completed: boolean;
  progress: CollectorProgress<T>;
}

/**
 * Executes a single throttled, video-timestamp-deduplicated, center-cropped,
 * downscaled QR scan step while reusing the canvas backing store and skipping
 * redundant progress updates.
 */
export function runQrScanStep<T, TVideo extends ScanVideoSource = ScanVideoSource>({
  now,
  video,
  canvas,
  state,
  collector,
  lastProgress,
  decode,
  onProgress,
  onCompleted,
  intervalMs = QR_SCAN_INTERVAL_MS,
  maxDimension = QR_SCAN_MAX_DIMENSION,
}: RunQrScanStepOptions<T, TVideo>): RunQrScanStepResult<T> {
  if (
    !video ||
    !canvas ||
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0
  ) {
    return { decoded: false, completed: false, progress: lastProgress };
  }

  if (now - state.lastDecodeAt < intervalMs) {
    return { decoded: false, completed: false, progress: lastProgress };
  }

  if (video.currentTime === state.lastVideoTime) {
    return { decoded: false, completed: false, progress: lastProgress };
  }

  if (state.cachedCanvas !== canvas) {
    state.cachedCanvas = canvas;
    state.cachedCtx = canvas.getContext("2d", { willReadFrequently: true });
  }

  const ctx = state.cachedCtx;
  if (!ctx) {
    return { decoded: false, completed: false, progress: lastProgress };
  }

  state.lastDecodeAt = now;
  state.lastVideoTime = video.currentTime;

  const { sx, sy, sSize, targetSize } = computeSquareCropRegion(
    video.videoWidth,
    video.videoHeight,
    maxDimension,
  );

  if (canvas.width !== targetSize || canvas.height !== targetSize) {
    canvas.width = targetSize;
    canvas.height = targetSize;
  }

  ctx.drawImage(video, sx, sy, sSize, sSize, 0, 0, targetSize, targetSize);
  const imageData = ctx.getImageData(0, 0, targetSize, targetSize);
  const qrCode = decode(imageData.data, imageData.width, imageData.height);

  if (!qrCode?.data) {
    return { decoded: true, completed: false, progress: lastProgress };
  }

  const nextProgress = collector.addFrame(qrCode.data);
  let committedProgress = lastProgress;

  if (hasCollectorProgressChanged(lastProgress, nextProgress)) {
    committedProgress = nextProgress;
    onProgress(nextProgress);
  }

  if (nextProgress.completed && nextProgress.payload) {
    onCompleted(nextProgress.payload);
    return { decoded: true, completed: true, progress: committedProgress };
  }

  return { decoded: true, completed: false, progress: committedProgress };
}
