import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function checkFfmpeg(): void {
  try {
    execSync("ffmpeg -version", { stdio: "ignore" });
  } catch {
    console.error("\n[ERROR] ffmpeg was not found on your system PATH.");
    console.error("Please install ffmpeg (e.g. winget install Gyan.FFmpeg or brew install ffmpeg)");
    console.error("and ensure it is available in your PATH environment variable.\n");
    process.exit(1);
  }
}

async function convertRecording(): Promise<void> {
  console.log("=== DualCrypt Demo Converter ===");
  checkFfmpeg();

  const rawVideoDir = path.resolve("demo", ".raw_video");
  const assetsDir = path.resolve("docs", "assets");
  const tempPalettePath = path.resolve("demo", ".temp_palette.png");

  fs.mkdirSync(assetsDir, { recursive: true });

  if (!fs.existsSync(rawVideoDir)) {
    console.error(`Raw video directory not found: ${rawVideoDir}`);
    process.exit(1);
  }

  const rawFiles = fs
    .readdirSync(rawVideoDir)
    .filter((f) => f.endsWith(".webm") || f.endsWith(".mp4"));

  if (rawFiles.length === 0) {
    console.error(`No raw video found in ${rawVideoDir}. Run 'bun run demo:capture' first.`);
    process.exit(1);
  }

  // Pick the latest video
  const latestRaw = rawFiles
    .map((f) => ({
      name: f,
      path: path.join(rawVideoDir, f),
      time: fs.statSync(path.join(rawVideoDir, f)).mtimeMs,
    }))
    .sort((a, b) => b.time - a.time)[0].path;

  console.log(`Using raw recording: ${latestRaw}`);

  const outputMp4 = path.join(assetsDir, "demo.mp4");
  const outputGif = path.join(assetsDir, "demo.gif");

  // Trim start offset: 1.2s to remove initial blank frames
  const trimStart = "1.2";

  // 1. Convert to MP4 (H.264, yuv420p, high quality, max-compatibility)
  console.log("Encoding MP4 (H.264, yuv420p)...");
  const mp4Cmd = `ffmpeg -ss ${trimStart} -i "${latestRaw}" -c:v libx264 -preset slow -crf 22 -pix_fmt yuv420p -movflags +faststart -an -y "${outputMp4}"`;
  execSync(mp4Cmd, { stdio: "inherit" });
  console.log(`Generated: ${outputMp4} (${(fs.statSync(outputMp4).size / 1024).toFixed(1)} KB)`);

  // 2. Convert to GIF (two-pass palettegen + paletteuse, <= 800px wide, 12 fps, looping)
  console.log("Generating optimized color palette for GIF...");
  const paletteCmd = `ffmpeg -ss ${trimStart} -i "${latestRaw}" -vf "fps=12,scale=800:-1:flags=lanczos,palettegen=stats_mode=diff" -y "${tempPalettePath}"`;
  execSync(paletteCmd, { stdio: "inherit" });

  console.log("Encoding two-pass animated GIF (<= 800px wide, looping)...");
  const gifCmd = `ffmpeg -ss ${trimStart} -i "${latestRaw}" -i "${tempPalettePath}" -lavfi "fps=12,scale=800:-1:flags=lanczos [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" -loop 0 -y "${outputGif}"`;
  execSync(gifCmd, { stdio: "inherit" });
  console.log(`Generated: ${outputGif} (${(fs.statSync(outputGif).size / 1024).toFixed(1)} KB)`);

  // 3. Clean up intermediates
  console.log("Cleaning up intermediate files...");
  if (fs.existsSync(tempPalettePath)) {
    try {
      fs.unlinkSync(tempPalettePath);
    } catch {}
  }

  for (const f of fs.readdirSync(rawVideoDir)) {
    try {
      fs.unlinkSync(path.join(rawVideoDir, f));
    } catch {}
  }

  const ephemeralDir = path.resolve("demo", ".ephemeral");
  if (fs.existsSync(ephemeralDir)) {
    try {
      fs.rmSync(ephemeralDir, { recursive: true, force: true });
    } catch {}
  }

  console.log("=== Demo conversion finished successfully! ===");
}

convertRecording().catch((err) => {
  console.error("Demo conversion failed:", err);
  process.exit(1);
});
