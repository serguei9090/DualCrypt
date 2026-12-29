import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright";
import { createServer, preview } from "vite";

const screenshotsDir = process.env.UI_SCREENSHOTS_DIR;

const FORBIDDEN_COPY_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "raw LaTeX \\( delimiter", regex: /\\\(/ },
  { label: "raw LaTeX \\) delimiter", regex: /\\\)/ },
  { label: "raw LaTeX $GF(256)$", regex: /\$GF\(256\)\$/ },
  { label: "raw LaTeX $k$-of-$n$", regex: /\$k\$-of-\$n\$/ },
  { label: "literal backtick .dkey", regex: /`\.dkey`/ },
  { label: "literal backtick .pqc", regex: /`\.pqc`/ },
  { label: "literal backtick .pqc.pub", regex: /`\.pqc\.pub`/ },
  { label: "ZeroizeOnDrop internal Rust trait", regex: /ZeroizeOnDrop/ },
  { label: "STREAM cipher jargon", regex: /STREAM cipher/ },
  { label: "duplicated telemetry typo", regex: /telemetry or telemetry/i },
  { label: "inaccurate Tamper-Resistant claim", regex: /Tamper-Resistant/i },
];

async function assertCleanCopy(page: Page, viewName: string): Promise<void> {
  const bodyText = await page.locator("body").innerText();
  for (const { label, regex } of FORBIDDEN_COPY_PATTERNS) {
    assert.ok(
      !regex.test(bodyText),
      `Found forbidden copy (${label}) in "${viewName}"`,
    );
  }
  console.log(`  [PASS] Clean copy verified in "${viewName}"`);
}

async function maybeScreenshot(page: Page, filename: string): Promise<void> {
  if (!screenshotsDir) return;
  fs.mkdirSync(screenshotsDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotsDir, filename), fullPage: false });
}

async function verifyCollisionModalInBrowser(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
): Promise<void> {
  console.log("\nVerifying CollisionResolutionModal in Playwright (single-file + Escape)");
  const virtualId = "/__collision-test-harness.tsx";
  const resolvedVirtualId = `\0${virtualId}`;

  const viteServer = await createServer({
    root: process.cwd(),
    server: { host: "127.0.0.1", port: 5199, strictPort: false },
    logLevel: "error",
    plugins: [
      {
        name: "collision-modal-test-harness",
        resolveId(id) {
          if (id === virtualId) return resolvedVirtualId;
          return null;
        },
        load(id) {
          if (id !== resolvedVirtualId) return null;
          return `
            import React from "react";
            import { createRoot } from "react-dom/client";
            import { CollisionResolutionModal } from "/src/components/dialogs/CollisionResolutionModal.tsx";

            const container = document.createElement("div");
            container.id = "collision-test-root";
            document.body.appendChild(container);
            const root = createRoot(container);
            const actions = [];

            function renderModal(isDirectory, isOpen = true) {
              root.render(
                React.createElement(CollisionResolutionModal, {
                  isOpen,
                  targetPath: isDirectory ? "/tmp/vault-folder" : "/tmp/report.pdf",
                  suggestedPath: isDirectory ? "/tmp/vault-folder (1)" : "/tmp/report (1).pdf",
                  isDirectory,
                  onSelectAction: (action) => {
                    actions.push(action);
                    if (action === "cancel") {
                      renderModal(isDirectory, false);
                    }
                  },
                }),
              );
            }

            window.__collisionTest = {
              actions,
              renderFile: () => renderModal(false, true),
              renderDirectory: () => renderModal(true, true),
              cleanup: () => {
                root.unmount();
                container.remove();
              },
            };

            renderModal(false, true);
          `;
        },
      },
    ],
  });
  await viteServer.listen();
  const baseUrl = viteServer.resolvedUrls?.local[0] ?? "http://127.0.0.1:5199/";

  const context = await browser.newContext({ viewport: { width: 1280, height: 840 } });
  const page = await context.newPage();

  try {
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=DualCrypt");

    await page.addScriptTag({ type: "module", url: virtualId });
    const dialog = page.locator('[role="dialog"]');
    await dialog.waitFor({ state: "visible" });
    await page.waitForTimeout(150);

    const fileAriaModal = await dialog.getAttribute("aria-modal");
    const fileDialogText = await dialog.innerText();

    assert.equal(fileAriaModal, "true", "Collision modal should have aria-modal='true'");
    assert.ok(
      fileDialogText.includes("Destination File Already Exists"),
      "Single-file collision should show file title",
    );
    assert.ok(
      fileDialogText.includes('Save as "report (1).pdf" (Recommended)'),
      "Single-file collision should show file auto-version label",
    );
    assert.ok(
      fileDialogText.includes("Overwrite Existing File"),
      "Single-file collision should show file overwrite label",
    );
    assert.ok(
      fileDialogText.includes("Select Another Save Location"),
      "Single-file collision should show file save location label",
    );
    assert.ok(
      !fileDialogText.includes("Overwrite & Merge In-Place"),
      "Single-file collision should NOT show folder merge copy",
    );
    assert.ok(
      !fileDialogText.includes("Select Another Destination Directory"),
      "Single-file collision should NOT show folder picker copy",
    );
    await maybeScreenshot(page, "verify-collision-single-file.png");
    console.log("  [PASS] CollisionResolutionModal single-file copy verified");

    // 2. Press Escape and verify onSelectAction("cancel") is triggered and dialog closes
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const actionsAfterEscape = await page.evaluate(() => {
      const testObj = (window as unknown as Record<string, { actions: string[] }>).__collisionTest;
      return testObj.actions;
    });
    assert.ok(
      actionsAfterEscape.includes("cancel"),
      "Escape should trigger onSelectAction('cancel')",
    );
    console.log("  [PASS] CollisionResolutionModal Escape dismissal verified");

    // 3. Verify directory mode still shows directory copy
    await page.evaluate(() => {
      const testObj = (window as unknown as Record<string, { renderDirectory: () => void }>)
        .__collisionTest;
      testObj.renderDirectory();
    });
    await dialog.waitFor({ state: "visible" });
    const dirDialogText = await dialog.innerText();
    assert.ok(
      dirDialogText.includes("Destination Directory Already Exists"),
      "Directory collision should show directory title",
    );
    assert.ok(
      dirDialogText.includes("Overwrite & Merge In-Place"),
      "Directory collision should show overwrite & merge label",
    );
    assert.ok(
      dirDialogText.includes("Select Another Destination Directory"),
      "Directory collision should show destination directory label",
    );
    console.log("  [PASS] CollisionResolutionModal directory copy verified");

    await page.evaluate(() => {
      const testObj = (window as unknown as Record<string, { cleanup: () => void }>).__collisionTest;
      testObj.cleanup();
    });
  } finally {
    await context.close();
    await viteServer.close();
  }
}

async function verifyDesktopWebApp(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
): Promise<void> {
  const desktopDist = path.resolve("dist");
  if (!fs.existsSync(path.join(desktopDist, "index.html"))) {
    throw new Error('Desktop dist/ not found. Run "bun run build" first.');
  }

  const server = await preview({
    configFile: false,
    root: process.cwd(),
    build: { outDir: desktopDist },
    preview: { host: "127.0.0.1", port: 5198, strictPort: false },
    logLevel: "error",
  });

  const baseUrl = server.resolvedUrls?.local[0] ?? "http://127.0.0.1:5198/";
  const tmpPayloadFile = path.join(os.tmpdir(), "dualcrypt-hygiene-sample.txt");
  const tmpBadDencFile = path.join(os.tmpdir(), "dualcrypt-invalid.denc");
  fs.writeFileSync(tmpPayloadFile, "DualCrypt UI hygiene verification payload.\n", "utf-8");
  fs.writeFileSync(tmpBadDencFile, "NOT_A_VALID_DENC_HEADER", "utf-8");

  const context = await browser.newContext({ viewport: { width: 1280, height: 840 } });
  const page = await context.newPage();

  try {
    console.log(`\nVerifying Desktop Web UI at ${baseUrl}`);
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=DualCrypt");
    await page.waitForTimeout(400);

    // 1. Verify web-mode header badges (no desktop-only badges)
    const headerText = await page.locator("header").innerText();
    assert.ok(
      headerText.includes("WASM Rust Core") || headerText.includes("WASM Core Unavailable"),
      `Expected browser WASM badge in header, got: ${headerText}`,
    );
    assert.ok(
      headerText.includes("Browser Sandbox"),
      `Expected "Browser Sandbox" badge in header, got: ${headerText}`,
    );
    assert.ok(
      !headerText.includes("Rust GF(256) Core"),
      "Desktop-only 'Rust GF(256) Core' badge must not render in browser mode",
    );
    assert.ok(
      !headerText.includes("Memory Locked"),
      "Desktop-only 'Memory Locked' badge must not render in browser mode",
    );
    console.log("  [PASS] Web-mode header badges accurately reflect browser runtime");

    // 2. Load payload file to expose ThresholdMeter, CustodianCard, and ML-DSA signing input
    await page.setInputFiles('input[data-testid="payload-file-input"]', tmpPayloadFile);
    await page.waitForSelector("text=dualcrypt-hygiene-sample.txt");
    await page.waitForTimeout(250);

    // Check CustodianCard passphrase autofill guards & reveal button aria-label
    const primaryPassInput = page.locator("#passphrase-input-1");
    assert.equal(await primaryPassInput.getAttribute("autocomplete"), "new-password");
    assert.equal(await primaryPassInput.getAttribute("data-lpignore"), "true");

    const confirmPassInput = page.locator("#passphrase-confirm-1");
    assert.equal(await confirmPassInput.getAttribute("autocomplete"), "new-password");
    assert.equal(await confirmPassInput.getAttribute("data-lpignore"), "true");

    const showPassBtn = page.locator('button[aria-label="Show passphrase"]').first();
    await showPassBtn.waitFor({ state: "visible" });
    await showPassBtn.click();
    await page.locator('button[aria-label="Hide passphrase"]').first().waitFor({ state: "visible" });
    await page.locator('button[aria-label="Hide passphrase"]').first().click();

    // Expand ML-DSA signing input and verify autofill guards
    await page.getByLabel("Digitally Sign Container (NIST FIPS 204 ML-DSA-65)").check();
    const signingKeyInput = page.locator("#author-signing-key-input");
    await signingKeyInput.waitFor({ state: "visible" });
    assert.equal(await signingKeyInput.getAttribute("autocomplete"), "new-password");
    assert.equal(await signingKeyInput.getAttribute("data-lpignore"), "true");
    console.log("  [PASS] Autofill guards and passphrase visibility aria-label verified");

    await assertCleanCopy(page, "Encrypt (payload loaded)");
    await maybeScreenshot(page, "verify-encrypt.png");

    // 3. Decrypt tab: drop invalid .denc file to verify role="alert" on error banner
    await page.getByRole("button", { name: /Decrypt/i }).first().click();
    await page.waitForTimeout(200);
    await page.setInputFiles('input[data-testid="denc-file-input"]', tmpBadDencFile);
    const alertBanner = page.locator('[role="alert"]').first();
    await alertBanner.waitFor({ state: "visible", timeout: 5000 });
    const alertText = await alertBanner.innerText();
    assert.ok(
      alertText.includes("Failed to parse .denc header"),
      `Expected header parse error inside role="alert", got: ${alertText}`,
    );
    console.log('  [PASS] Error banner exposes role="alert"');
    await maybeScreenshot(page, "verify-decrypt-alert.png");

    // 4. Key Escrow tab: verify clean copy and PIN autofill guards
    await page.getByRole("button", { name: /Key Escrow/i }).first().click();
    await page.waitForTimeout(200);
    await page.getByLabel("Protect Private Key with PIN").check();
    const escrowPinInput = page.locator('input[placeholder*="PIN or passphrase"]');
    await escrowPinInput.waitFor({ state: "visible" });
    assert.equal(await escrowPinInput.getAttribute("autocomplete"), "new-password");
    assert.equal(await escrowPinInput.getAttribute("data-lpignore"), "true");
    await assertCleanCopy(page, "Key Escrow");
    await maybeScreenshot(page, "verify-escrow.png");

    // 5. Audit History tab: seed 1 record, verify accurate labels + Escape modal dismissal
    await page.evaluate(() => {
      localStorage.setItem(
        "dualcrypt_audit_log_v1",
        JSON.stringify([
          {
            id: "audit_test_1",
            action: "encrypt",
            filename: "sample.pdf",
            fileSizeFormatted: "12 KB",
            custodianCount: 2,
            thresholdK: 2,
            cipherSuite: "aes-256-gcm",
            authorSigned: false,
            status: "completed",
            timestamp: new Date().toISOString(),
          },
        ]),
      );
    });
    await page.getByRole("button", { name: /Audit History/i }).first().click();
    await page.waitForTimeout(250);
    await assertCleanCopy(page, "Audit History");
    const auditText = await page.locator("main").innerText();
    assert.ok(auditText.includes("Local Activity Log"), "Expected 'Local Activity Log' badge");
    assert.ok(
      auditText.includes("Local Browser Audit Log"),
      "Expected 'Local Browser Audit Log' card title",
    );
    await maybeScreenshot(page, "verify-audit.png");

    // Open Clear Ledger dialog and verify Escape key dismissal
    await page.getByRole("button", { name: /Clear Ledger/i }).click();
    const clearDialog = page.locator('[role="dialog"]');
    await clearDialog.waitFor({ state: "visible" });
    assert.equal(await clearDialog.getAttribute("aria-modal"), "true");
    await page.keyboard.press("Escape");
    await clearDialog.waitFor({ state: "hidden" });
    console.log("  [PASS] Audit History labels and Escape modal dismissal verified");

    // 6. Settings tab: sidebar copy, Crypto Defaults, About DualCrypt
    await page.getByRole("button", { name: "Open Settings" }).click();
    await page.waitForTimeout(200);
    await assertCleanCopy(page, "Settings (Sidebar & SMTP)");
    const settingsText = await page.locator("main").innerText();
    assert.ok(
      settingsText.includes("No telemetry or credentials are transmitted"),
      "Expected corrected telemetry notice in Settings sidebar",
    );

    await page.getByRole("button", { name: /Cryptographic Defaults/i }).click();
    await page.waitForTimeout(200);
    await assertCleanCopy(page, "Settings - Cryptographic Defaults");
    await maybeScreenshot(page, "verify-settings-crypto.png");

    await page.getByRole("button", { name: /About DualCrypt/i }).click();
    await page.waitForTimeout(200);
    await assertCleanCopy(page, "Settings - About DualCrypt");
    const aboutText = await page.locator("main").innerText();
    assert.ok(
      aboutText.includes("GF(256)") && aboutText.includes("k-of-n"),
      "Expected plain-text GF(256) and k-of-n in About panel",
    );
    await maybeScreenshot(page, "verify-settings-about.png");
  } finally {
    await context.close();
    server.httpServer.close();
    for (const f of [tmpPayloadFile, tmpBadDencFile]) {
      try {
        fs.unlinkSync(f);
      } catch {}
    }
  }
}

async function main(): Promise<void> {
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    (fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined);

  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox"],
  });

  try {
    await verifyDesktopWebApp(browser);
    await verifyCollisionModalInBrowser(browser);
    console.log("\nAll UI copy, badge, memory hygiene, and modal accessibility checks passed!");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("\nUI hygiene verification failed:", err);
  process.exit(1);
});
