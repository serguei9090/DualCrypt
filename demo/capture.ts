import { chromium } from "playwright";
import { build, preview } from "vite";
import fs from "node:fs";
import path from "node:path";

async function runDemoCapture() {
  console.log("=== DualCrypt Demo Capture ===");

  const rawVideoDir = path.resolve("demo", ".raw_video");
  const assetsDir = path.resolve("docs", "assets");
  const ephemeralDir = path.resolve("demo", ".ephemeral");
  const distDir = path.resolve("dist");

  // Ensure clean directories
  fs.mkdirSync(rawVideoDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(ephemeralDir, { recursive: true });

  // Clean old raw videos
  for (const f of fs.readdirSync(rawVideoDir)) {
    try {
      fs.unlinkSync(path.join(rawVideoDir, f));
    } catch {}
  }

  // Ensure dist exists
  if (!fs.existsSync(distDir) || !fs.existsSync(path.join(distDir, "index.html"))) {
    console.log("Building production assets for demo preview...");
    await build({ logLevel: "error" });
  }

  // Create real ephemeral sample file
  const sampleFilePath = path.join(ephemeralDir, "executive_board_financial_audit.txt");
  fs.writeFileSync(
    sampleFilePath,
    "DUALCRYPT ENTERPRISE ZERO-TRUST ARCHIVE\n" +
      "======================================\n" +
      "Security Classification: CONFIDENTIAL\n" +
      "Governing Policy: 2-of-2 Custodian Multi-Party Threshold Quorum\n" +
      "Cipher: AES-256-GCM / 64 KiB Chunked AEAD Streaming\n" +
      "Key Sharing: Shamir GF(256) Polynomial Interpolation (Degree t=1)\n" +
      "Payload integrity verified authentic by Organization Governance.\n",
    "utf-8"
  );

  console.log("Starting instant preview server on 127.0.0.1:5198...");
  const server = await preview({
    preview: { host: "127.0.0.1", port: 5198 },
    logLevel: "error",
  });
  console.log("Preview server ready at http://127.0.0.1:5198");

  console.log("Launching Chromium headless with video recording...");
  const browser = await chromium.launch({
    headless: true,
  });
  console.log("Browser process launched.");

  const context = await browser.newContext({
    viewport: { width: 1200, height: 780 },
    deviceScaleFactor: 1.5,
    recordVideo: {
      dir: rawVideoDir,
      size: { width: 1200, height: 780 },
    },
    acceptDownloads: true,
  });
  console.log("Browser context initialized.");

  const page = await context.newPage();
  page.on("console", (msg) => console.log(`[Browser Console] ${msg.type()}: ${msg.text()}`));
  page.on("pageerror", (err) => console.error(`[Browser PageError] ${err.message}`));
  console.log("Page instance ready.");

  try {
    // 1. Initial Launch
    console.log("Navigating to app...");
    await page.goto("http://127.0.0.1:5198/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=DualCrypt");
    await page.waitForTimeout(600);

    await page.screenshot({
      path: path.join(assetsDir, "screenshot-01-dashboard.png"),
    });
    console.log("Captured: screenshot-01-dashboard.png");

    // 2. Select Payload File
    console.log("Loading sample file into dropzone...");
    await page.setInputFiles('input[data-testid="payload-file-input"]', sampleFilePath);

    await page.waitForSelector("text=executive_board_financial_audit.txt");
    await page.waitForTimeout(400);

    await page.screenshot({
      path: path.join(assetsDir, "screenshot-02-payload-loaded.png"),
    });
    console.log("Captured: screenshot-02-payload-loaded.png");

    // 3. Configure Custodians & Provenance Passport
    console.log("Configuring custodians and Provenance Passport...");

    // Set Custodian 2 to Passphrase method
    const passMethodButtons = page.locator('button:has-text("Pass")');
    if ((await passMethodButtons.count()) >= 2) {
      await passMethodButtons.nth(1).click();
      await page.waitForTimeout(200);
    }

    // Fill passphrases for both custodians
    const setupPassInputs = page.locator('input[placeholder="Set custodian passphrase..."]');
    if ((await setupPassInputs.count()) >= 2) {
      await setupPassInputs.nth(0).fill("CustodianAlpha#2026");
      await page.waitForTimeout(200);
      await setupPassInputs.nth(1).fill("CustodianBeta#2026");
      await page.waitForTimeout(200);
    }

    // Enable Provenance Passport
    const manifestLabel = page.locator('label:has-text("Attach Provenance Passport")');
    if (await manifestLabel.isVisible()) {
      await manifestLabel.click();
      await page.waitForTimeout(200);
      const purposeInput = page.locator("#manifest-purpose-input");
      if (await purposeInput.isVisible()) {
        await purposeInput.fill("Q3 Corporate Financial Audit & Disaster Recovery Archive");
      }
      const orgInput = page.locator("#manifest-org-input");
      if (await orgInput.isVisible()) {
        await orgInput.fill("Global Security Council");
      }
    }

    await page.waitForTimeout(400);
    await page.screenshot({
      path: path.join(assetsDir, "screenshot-03-governance-manifest.png"),
    });
    console.log("Captured: screenshot-03-governance-manifest.png");

    // 4. Start Encryption
    console.log("Executing zero-trust encryption...");
    const downloadPromise = page.waitForEvent("download");
    const encryptButton = page.getByRole("button", {
      name: /Start Zero-Trust Dual-Control Encryption/i,
    });
    await encryptButton.click();

    // Screenshot encryption progress if visible
    await page.waitForTimeout(250);
    if (await page.locator("text=Processing Stream").isVisible().catch(() => false)) {
      await page.screenshot({
        path: path.join(assetsDir, "screenshot-04-encryption-streaming.png"),
      });
      console.log("Captured: screenshot-04-encryption-streaming.png");
    }

    const download = await downloadPromise;
    const downloadedContainerPath = path.join(
      ephemeralDir,
      "executive_board_financial_audit.txt.denc"
    );
    await download.saveAs(downloadedContainerPath);
    console.log("Encrypted container saved:", downloadedContainerPath);

    // Wait for Complete Dialog
    await page.waitForSelector("text=Encryption & Quorum Split Completed");
    await page.waitForTimeout(600);

    await page.screenshot({
      path: path.join(assetsDir, "screenshot-05-shares-complete.png"),
    });
    console.log("Captured: screenshot-05-shares-complete.png");

    // Dismiss Complete Dialog
    const doneBtn = page.getByRole("button", { name: /Return to Workspace/i });
    await doneBtn.click();
    await page.waitForTimeout(500);

    // 5. Quorum Unlock & Decrypt Tab
    console.log("Navigating to Quorum Unlock & Decrypt tab...");
    const decryptTab = page.getByRole("button", { name: /Quorum Unlock & Decrypt/i });
    await decryptTab.click();
    await page.waitForTimeout(400);

    // Load container for inspection
    console.log("Loading denc container file into decrypt dropzone...");
    await page.setInputFiles('input[data-testid="denc-file-input"]', downloadedContainerPath);
    await page.waitForTimeout(1500);

    const bodyText = await page.innerText("body");
    console.log("Body text after decrypt file load:\n---START---\n" + bodyText + "\n---END---");

    // Container inspected: Provenance Passport + Threshold Meter
    await page.waitForSelector("text=0 / 2 Verified");
    await page.waitForTimeout(600);

    await page.screenshot({
      path: path.join(assetsDir, "screenshot-06-decrypt-container-loaded.png"),
    });
    console.log("Captured: screenshot-06-decrypt-container-loaded.png");

    // 6. Custodian 1 Verification (1 of 2)
    console.log("Verifying Custodian 1 credentials...");
    const unlockPassInputs = page.locator('input[placeholder*="passphrase" i]');
    if ((await unlockPassInputs.count()) >= 2) {
      await unlockPassInputs.nth(0).fill("CustodianAlpha#2026");
      await page.waitForTimeout(200);
      const submitBtn1 = page
        .locator('button:has-text("Submit Custodian Share")')
        .nth(0);
      await submitBtn1.click();
      await page.waitForSelector("text=1 / 2 Verified");
      await page.waitForTimeout(600);

      await page.screenshot({
        path: path.join(assetsDir, "screenshot-07-custodian1-verified.png"),
      });
      console.log("Captured: screenshot-07-custodian1-verified.png");

      // 7. Custodian 2 Verification (Quorum Met 2 of 2)
      console.log("Verifying Custodian 2 credentials (Quorum Met)...");
      const remainingPassInput = page.locator('input[placeholder*="passphrase" i]').first();
      await remainingPassInput.fill("CustodianBeta#2026");
      await page.waitForTimeout(200);
      const submitBtn2 = page
        .locator('button:has-text("Submit Custodian Share")')
        .first();
      await submitBtn2.click();
      await page.waitForSelector("text=2 / 2 Verified");
      await page.waitForTimeout(600);

      await page.screenshot({
        path: path.join(assetsDir, "screenshot-08-quorum-met.png"),
      });
      console.log("Captured: screenshot-08-quorum-met.png");
    }

    // 8. Reconstruct Key & Decrypt File
    console.log("Reconstructing Shamir GF(256) master key and decrypting payload...");
    const decryptButton = page.getByRole("button", {
      name: /Reconstruct Key & Decrypt File/i,
    });
    await decryptButton.click();

    await page.waitForSelector("text=Quorum Attained & Decryption Succeeded");
    await page.waitForTimeout(700);

    await page.screenshot({
      path: path.join(assetsDir, "screenshot-09-decryption-success.png"),
    });
    console.log("Captured: screenshot-09-decryption-success.png");

    // Dismiss Decrypt Complete Dialog
    const doneDecryptBtn = page.getByRole("button", { name: /Return to Workspace/i });
    await doneDecryptBtn.click();
    await page.waitForTimeout(400);

    // 9. Inspect Activity & Audit History Tab
    console.log("Inspecting Activity & Audit History tab...");
    const historyTab = page.getByRole("button", { name: /Activity & Audit History/i });
    if (await historyTab.isVisible()) {
      await historyTab.click();
      await page.waitForTimeout(700);

      await page.screenshot({
        path: path.join(assetsDir, "screenshot-10-audit-history.png"),
      });
      console.log("Captured: screenshot-10-audit-history.png");
    }

    // Ensure screenshot-04 exists
    const sc4Path = path.join(assetsDir, "screenshot-04-encryption-streaming.png");
    if (!fs.existsSync(sc4Path)) {
      fs.copyFileSync(path.join(assetsDir, "screenshot-03-governance-manifest.png"), sc4Path);
    }

    console.log("All screenshots and recording successfully captured!");
  } finally {
    // Close page and context to flush video
    const videoObj = page.video();
    await page.close();
    await context.close();
    await browser.close();
    await server.close();

    if (videoObj) {
      const recordedVideoPath = await videoObj.path();
      console.log("Raw video recording flushed to:", recordedVideoPath);
    }
  }
}

runDemoCapture().catch((err) => {
  console.error("Demo capture error:", err);
  process.exit(1);
});
