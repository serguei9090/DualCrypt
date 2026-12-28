import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright";
import { preview } from "vite";

const require = createRequire(import.meta.url);
const axeSourcePath = require.resolve("axe-core/axe.min.js");
const screenshotsDir = process.env.A11Y_SCREENSHOTS_DIR;

interface AxeViolation {
  id: string;
  impact?: string;
  help: string;
  nodes: Array<{ html: string; target: string[] }>;
}

interface AxeResults {
  violations: AxeViolation[];
}

async function runAxeAudit(page: Page, viewName: string): Promise<void> {
  await page.addScriptTag({ path: axeSourcePath });
  const results = (await page.evaluate(async () => {
    const axeGlobal = (
      window as unknown as {
        axe: {
          run: (
            context: Document,
            options: { runOnly: { type: string; values: string[] } },
          ) => Promise<AxeResults>;
        };
      }
    ).axe;
    return axeGlobal.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag21a", "wcag22a"],
      },
    });
  })) as AxeResults;

  const targetViolations = results.violations.filter(
    (v) => v.id === "label" || v.id === "button-name",
  );

  if (targetViolations.length > 0) {
    const details = targetViolations
      .map(
        (v) =>
          `  - [${v.id}] (${v.impact ?? "unknown"}): ${v.help}\n` +
          v.nodes.map((n) => `      * ${n.target.join(" ")} -> ${n.html}`).join("\n"),
      )
      .join("\n");
    throw new Error(`WCAG 2.2 Level A violations in "${viewName}":\n${details}`);
  }

  console.log(`  [PASS] ${viewName} (0 label / button-name violations)`);
}

async function maybeScreenshot(page: Page, filename: string): Promise<void> {
  if (!screenshotsDir) return;
  fs.mkdirSync(screenshotsDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotsDir, filename), fullPage: false });
}

async function auditDesktop(browser: Awaited<ReturnType<typeof chromium.launch>>): Promise<void> {
  const desktopDist = path.resolve("dist");
  if (!fs.existsSync(path.join(desktopDist, "index.html"))) {
    throw new Error('Desktop dist/ not found. Run "bun run build" first.');
  }

  const server = await preview({
    configFile: false,
    root: process.cwd(),
    build: { outDir: desktopDist },
    preview: { host: "127.0.0.1", port: 5196, strictPort: false },
    logLevel: "error",
  });

  const baseUrl = server.resolvedUrls?.local[0] ?? "http://127.0.0.1:5196/";
  const tmpFile = path.join(os.tmpdir(), "dualcrypt-a11y-sample.txt");
  fs.writeFileSync(tmpFile, "DualCrypt accessibility verification sample payload.\n", "utf-8");

  const context = await browser.newContext({ viewport: { width: 1280, height: 840 } });
  const page = await context.newPage();

  try {
    console.log(`\nAuditing Desktop Web UI at ${baseUrl}`);
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=DualCrypt");
    await page.waitForTimeout(300);

    await runAxeAudit(page, "Desktop - Encrypt (initial)");

    // Load payload file to expose CustodianCard setup, Provenance Passport, and ML-DSA signing forms
    await page.setInputFiles('input[data-testid="payload-file-input"]', tmpFile);
    await page.waitForSelector("text=dualcrypt-a11y-sample.txt");
    await page.waitForTimeout(300);

    // Verify dynamic Show/Hide passphrase toggle accessible name and decorative icon aria-hidden
    const showPassBtn = page.locator('button[aria-label="Show passphrase"]').first();
    await showPassBtn.waitFor({ state: "visible" });
    const iconHidden = await showPassBtn.locator("svg").first().getAttribute("aria-hidden");
    if (iconHidden !== "true") {
      throw new Error(`Expected aria-hidden="true" on Show passphrase icon, got ${iconHidden}`);
    }
    await showPassBtn.click();
    await page.locator('button[aria-label="Hide passphrase"]').first().waitFor({ state: "visible" });
    await page.locator('button[aria-label="Hide passphrase"]').first().click();

    // Expand Advanced Options disclosure, then Governance Manifest & Author Digital Signature sections
    await page.getByRole("button", { name: /Advanced Options \(Optional\)/i }).click();
    await page.getByLabel("Embed Governance & Compliance Manifest (Optional)").check();
    await page.getByLabel("Sign Container with Author Key").check();
    await page.waitForTimeout(200);

    await runAxeAudit(page, "Desktop - Encrypt (payload loaded + custodian setup + signing)");
    await maybeScreenshot(page, "desktop-encrypt-a11y.png");

    // Decrypt tab
    await page.getByRole("button", { name: /Decrypt/i }).first().click();
    await page.waitForTimeout(200);
    await runAxeAudit(page, "Desktop - Decrypt");

    // Key Escrow tab
    await page.getByRole("button", { name: /Key Escrow/i }).first().click();
    await page.waitForTimeout(200);
    await page.getByLabel("Protect Private Key with PIN").check();
    await page.waitForTimeout(150);
    await runAxeAudit(page, "Desktop - Key Escrow");

    // Audit History tab
    await page.getByRole("button", { name: /Audit History/i }).first().click();
    await page.waitForTimeout(200);
    await runAxeAudit(page, "Desktop - Audit History");

    // Settings tab (via Header IconButton)
    const settingsBtn = page.getByRole("button", { name: "Settings, SMTP & Defaults" });
    await settingsBtn.click();
    await page.waitForTimeout(200);
    await runAxeAudit(page, "Desktop - Settings (Email & SMTP Relay)");
    await maybeScreenshot(page, "desktop-settings-a11y.png");

    // Switch through remaining settings sub-panels
    for (const panel of [
      "Local Web Server",
      "Hardware & YubiKey",
      "Cryptographic Defaults",
      "About DualCrypt",
    ]) {
      const panelBtn = page.getByRole("button", { name: new RegExp(panel, "i") }).first();
      await panelBtn.waitFor({ state: "visible" });
      await panelBtn.click();
      await page.waitForTimeout(200);
      await runAxeAudit(page, `Desktop - Settings (${panel})`);
    }
  } finally {
    await context.close();
    server.httpServer.close();
    try {
      fs.unlinkSync(tmpFile);
    } catch {}
  }
}

async function auditMobile(browser: Awaited<ReturnType<typeof chromium.launch>>): Promise<void> {
  const mobileRoot = path.resolve("apps/mobile-android");
  const mobileDist = path.join(mobileRoot, "dist");
  if (!fs.existsSync(path.join(mobileDist, "index.html"))) {
    throw new Error('Mobile dist/ not found. Run "bun run mobile:build" first.');
  }

  const server = await preview({
    configFile: false,
    root: mobileRoot,
    build: { outDir: mobileDist },
    preview: { host: "127.0.0.1", port: 5197, strictPort: false },
    logLevel: "error",
  });

  const baseUrl = server.resolvedUrls?.local[0] ?? "http://127.0.0.1:5197/";
  const context = await browser.newContext({ viewport: { width: 412, height: 915 } });
  const page = await context.newPage();

  try {
    console.log(`\nAuditing Mobile Authenticator UI at ${baseUrl}`);
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=DUALCRYPT AUTHENTICATOR");
    await page.waitForTimeout(300);

    // 1. Setup screen
    await runAxeAudit(page, "Mobile - BiometricGate (Setup)");
    await maybeScreenshot(page, "mobile-setup-a11y.png");

    // 2. Open Air-Gap Info modal via IconButton and verify Close dialog button
    await page.getByRole("button", { name: "Air-Gap Security & Architecture Info" }).click();
    await page.waitForTimeout(200);
    const closeBtn = page.getByRole("button", { name: "Close dialog" });
    await closeBtn.waitFor({ state: "visible" });
    await runAxeAudit(page, "Mobile - Air-Gap Info Modal");
    await maybeScreenshot(page, "mobile-info-modal-a11y.png");
    await closeBtn.click();
    await page.waitForTimeout(150);

    // 3. Complete PIN setup to enter VaultView
    await page.getByLabel("Create 4-8 Digit Master PIN").fill("2468");
    await page.getByLabel("Confirm Master PIN").fill("2468");
    await page.getByRole("button", { name: /Save Security Profile/i }).click();
    await page.waitForSelector("text=Stored Custodian Keys");
    await page.waitForTimeout(250);
    await runAxeAudit(page, "Mobile - VaultView (Unlocked)");
    await maybeScreenshot(page, "mobile-vault-a11y.png");

    // 4. Lock authenticator and audit BiometricGate unlock screen (Master PIN input)
    await page.getByRole("button", { name: "Lock Authenticator" }).click();
    await page.waitForSelector("text=DualCrypt Authenticator Locked");
    await page.waitForTimeout(200);
    await page.getByLabel("Master PIN").waitFor({ state: "visible" });
    await runAxeAudit(page, "Mobile - BiometricGate (Locked / Master PIN)");
  } finally {
    await context.close();
    server.httpServer.close();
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
    await auditDesktop(browser);
    await auditMobile(browser);
    console.log("\nAll desktop and mobile WCAG 2.2 Level A accessibility checks passed!");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("\nAccessibility regression test failed:", err);
  process.exit(1);
});
