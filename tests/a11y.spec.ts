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

const ENFORCED_AXE_RULES = new Set([
  "label",
  "button-name",
  "heading-order",
  "page-has-heading-one",
  "region",
  "aria-valid-attr-value",
]);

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
        values: ["wcag2a", "wcag21a", "wcag22a", "best-practice"],
      },
    });
  })) as AxeResults;

  const targetViolations = results.violations.filter((v) => ENFORCED_AXE_RULES.has(v.id));

  if (targetViolations.length > 0) {
    const details = targetViolations
      .map(
        (v) =>
          `  - [${v.id}] (${v.impact ?? "unknown"}): ${v.help}\n` +
          v.nodes.map((n) => `      * ${n.target.join(" ")} -> ${n.html}`).join("\n"),
      )
      .join("\n");
    throw new Error(`Accessibility violations in "${viewName}":\n${details}`);
  }

  // Verify zero raw LaTeX delimiters in rendered DOM text
  const rawLatex = await page.evaluate(() => {
    const text = document.body.innerText || "";
    return text.includes("\\(") || text.includes("\\)");
  });
  if (rawLatex) {
    throw new Error(`Raw LaTeX delimiters (\\( or \\)) found in rendered text of "${viewName}"`);
  }

  console.log(
    `  [PASS] ${viewName} (0 label/button-name/heading-order/page-has-heading-one/region/aria-valid-attr-value violations)`,
  );
}

async function maybeScreenshot(page: Page, filename: string): Promise<void> {
  if (!screenshotsDir) return;
  fs.mkdirSync(screenshotsDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotsDir, filename), fullPage: false });
}

async function verifyOptionGroup(
  page: Page,
  groupLabel: string,
  expectedRadioCount: number,
  options?: { testArrowKey?: boolean },
): Promise<void> {
  const group = page.getByRole("radiogroup", { name: groupLabel });
  await group.waitFor({ state: "visible" });
  const radios = group.getByRole("radio");
  const count = await radios.count();
  if (count !== expectedRadioCount) {
    throw new Error(
      `Expected ${expectedRadioCount} radios in "${groupLabel}", found ${count}`,
    );
  }

  const checkedRadios = group.locator('[role="radio"][aria-checked="true"]');
  const checkedCount = await checkedRadios.count();
  if (checkedCount < 1) {
    throw new Error(`Expected an active radio with aria-checked="true" in "${groupLabel}"`);
  }

  // Verify non-color active indicator inside the checked option
  const indicatorCount = await checkedRadios
    .first()
    .locator('[data-testid="option-active-indicator"]')
    .count();
  if (indicatorCount < 1) {
    throw new Error(`Expected non-color active indicator in "${groupLabel}"`);
  }

  if (options?.testArrowKey && count > 1) {
    const firstChecked = checkedRadios.first();
    const initialValue = await firstChecked.getAttribute("data-option-value");
    await firstChecked.focus();
    await page.keyboard.press("ArrowRight");
    const nextValue = await group
      .locator('[role="radio"][aria-checked="true"]')
      .first()
      .getAttribute("data-option-value");
    if (nextValue === initialValue) {
      throw new Error(`ArrowRight did not change selection in option group "${groupLabel}"`);
    }
    // Restore original selection
    await page.keyboard.press("ArrowLeft");
  }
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

    // 1. Verify Skip Link as first Tab stop and focus move to <main id="main-content">
    await page.keyboard.press("Tab");
    const skipLink = page.getByRole("link", { name: "Skip to main content" });
    await skipLink.waitFor({ state: "visible" });
    const isSkipFocused = await skipLink.evaluate((el) => el === document.activeElement);
    if (!isSkipFocused) {
      throw new Error("Expected first Tab stop to focus the Skip to main content link");
    }
    await maybeScreenshot(page, "desktop-skip-link-focus.png");
    await page.keyboard.press("Enter");
    const mainFocused = await page.evaluate(
      () => document.activeElement?.id === "main-content" && document.activeElement?.tagName === "MAIN",
    );
    if (!mainFocused) {
      throw new Error('Expected activating Skip to main content to focus <main id="main-content">');
    }
    console.log("  [PASS] Desktop skip link reveals on Tab and focuses <main id='main-content'>");

    // 2. Verify Primary TabNav ARIA tablist + Arrow/Home/End keyboard navigation
    const primaryNav = page.locator('nav[aria-label="Primary navigation"]');
    await primaryNav.waitFor({ state: "visible" });
    const primaryTablist = primaryNav.getByRole("tablist");
    await primaryTablist.waitFor({ state: "visible" });
    const encryptTab = primaryTablist.getByRole("tab", { name: /Encrypt & Split/i });
    await encryptTab.focus();
    await page.keyboard.press("ArrowRight");
    const decryptSelected = await primaryTablist
      .getByRole("tab", { name: /Quorum Unlock & Decrypt/i })
      .getAttribute("aria-selected");
    if (decryptSelected !== "true") {
      throw new Error("ArrowRight in Primary TabNav did not activate Decrypt tab");
    }
    await page.keyboard.press("End");
    const historySelected = await primaryTablist
      .getByRole("tab", { name: /Activity & Audit History/i })
      .getAttribute("aria-selected");
    if (historySelected !== "true") {
      throw new Error("End key in Primary TabNav did not activate last tab");
    }
    await page.keyboard.press("Home");
    const encryptReselected = await encryptTab.getAttribute("aria-selected");
    if (encryptReselected !== "true") {
      throw new Error("Home key in Primary TabNav did not return to Encrypt tab");
    }
    console.log("  [PASS] Primary TabNav exposes tablist/tab/tabpanel and Arrow/Home/End navigation");

    await runAxeAudit(page, "Desktop - Encrypt (initial)");

    // Load payload file to expose QuorumConfigurator, CustodianCard setup, Provenance Passport, and ML-DSA signing forms
    await page.setInputFiles('input[data-testid="payload-file-input"]', tmpFile);
    await page.waitForSelector("text=dualcrypt-a11y-sample.txt");
    await page.waitForTimeout(300);

    // Verify OptionGroups in Encrypt view (Quorum presets, AEAD cipher, Custodian auth method, PQC mode, Classification)
    await verifyOptionGroup(page, "Quorum policy presets", 3, { testArrowKey: true });
    await verifyOptionGroup(page, "Symmetric AEAD Cipher Engine", 2, { testArrowKey: true });
    await verifyOptionGroup(page, "Custodian 1 authentication method", 4, { testArrowKey: true });

    // Switch Custodian 1 to PQC KEM to verify PQC mode OptionGroup
    await page
      .getByRole("radiogroup", { name: "Custodian 1 authentication method" })
      .getByRole("radio", { name: /PQC KEM/i })
      .click();
    await verifyOptionGroup(page, "Custodian 1 post-quantum key mode", 2, { testArrowKey: true });
    // Switch back to Passphrase
    await page
      .getByRole("radiogroup", { name: "Custodian 1 authentication method" })
      .getByRole("radio", { name: /Pass/i })
      .click();

    // Expand Advanced Options disclosure, then Governance Manifest & Author Digital Signature sections
    await page.getByRole("button", { name: /Advanced Options \(Optional\)/i }).click();
    await page.getByLabel("Embed Governance & Compliance Manifest (Optional)").check();
    await page.getByLabel("Sign Container with Author Key").check();
    await page.waitForTimeout(200);

    await verifyOptionGroup(page, "Security Classification Level", 5, { testArrowKey: true });
    // Verify color-circle emojis inside Security Classification Level have aria-hidden="true"
    const hiddenEmojiCount = await page
      .getByRole("radiogroup", { name: "Security Classification Level" })
      .locator('span[aria-hidden="true"]')
      .count();
    if (hiddenEmojiCount < 5) {
      throw new Error(
        `Expected 5 aria-hidden color-circle emojis in Security Classification Level, found ${hiddenEmojiCount}`,
      );
    }

    await runAxeAudit(page, "Desktop - Encrypt (payload loaded + custodian setup + signing)");
    await maybeScreenshot(page, "desktop-encrypt-a11y.png");

    // Decrypt tab
    await primaryTablist.getByRole("tab", { name: /Decrypt/i }).click();
    await page.waitForTimeout(200);
    await runAxeAudit(page, "Desktop - Decrypt");

    // Key Escrow tab
    await primaryTablist.getByRole("tab", { name: /Key Escrow/i }).click();
    await page.waitForTimeout(200);
    await verifyOptionGroup(page, "Post-quantum key algorithm", 2, { testArrowKey: true });
    await page.getByLabel("Protect Private Key with PIN").check();
    await page.waitForTimeout(150);
    await runAxeAudit(page, "Desktop - Key Escrow");
    await maybeScreenshot(page, "desktop-key-escrow-a11y.png");

    // Seed an audit history entry so the table renders for full table markup verification
    await page.evaluate(() => {
      const sampleEvents = [
        {
          id: "evt-a11y-1",
          timestamp: new Date().toISOString(),
          action: "encrypt",
          filename: "board-audit-q4.pdf.denc",
          fileSizeFormatted: "1.4 MB",
          thresholdK: 2,
          custodianCount: 3,
          cipherSuite: "XChaCha20-Poly1305",
          authorSigned: true,
          authorLabel: "Alice - CSO",
          classification: "CONFIDENTIAL",
          status: "completed",
        },
      ];
      localStorage.setItem("dualcrypt_audit_log_v1", JSON.stringify(sampleEvents));
    });

    // Audit History tab
    await primaryTablist.getByRole("tab", { name: /Audit History/i }).click();
    await page.waitForTimeout(250);
    await verifyOptionGroup(page, "Filter audit history by action", 3, { testArrowKey: true });

    // Verify table caption, 6 th[scope="col"], and keyboard-scrollable region wrapper
    const tableWrapper = page.locator('div[role="region"][aria-label="Audit history table"][tabindex="0"]');
    await tableWrapper.waitFor({ state: "visible" });
    const captionCount = await tableWrapper.locator("table > caption").count();
    const colHeaderCount = await tableWrapper.locator('table thead th[scope="col"]').count();
    if (captionCount !== 1 || colHeaderCount !== 6) {
      throw new Error(
        `Audit table markup invalid: captionCount=${captionCount}, colHeaderCount=${colHeaderCount}`,
      );
    }
    console.log("  [PASS] Audit History table exposes <caption>, 6 th[scope='col'], and scrollable region");
    await runAxeAudit(page, "Desktop - Audit History");
    await maybeScreenshot(page, "desktop-audit-history-a11y.png");

    // Settings tab (via Header Settings button)
    const settingsBtn = page.getByRole("button", { name: "Settings, SMTP & Defaults" });
    await settingsBtn.click();
    await page.waitForTimeout(200);

    // Verify vertical SettingsTab nav + tablist + ArrowDown/End/Home navigation
    const settingsNav = page.locator('nav[aria-label="Settings sections"]');
    await settingsNav.waitFor({ state: "visible" });
    const settingsTablist = settingsNav.getByRole("tablist");
    const orientation = await settingsTablist.getAttribute("aria-orientation");
    if (orientation !== "vertical") {
      throw new Error(`Expected vertical orientation on Settings tablist, got ${orientation}`);
    }
    const firstSettingsTab = settingsTablist.getByRole("tab", { name: /Email & SMTP Relay/i });
    await firstSettingsTab.focus();
    await page.keyboard.press("ArrowDown");
    const webServerSelected = await settingsTablist
      .getByRole("tab", { name: /Local Web Server/i })
      .getAttribute("aria-selected");
    if (webServerSelected !== "true") {
      throw new Error("ArrowDown in SettingsTab did not activate Local Web Server tab");
    }
    await page.keyboard.press("Home");
    console.log("  [PASS] SettingsTab exposes vertical tablist and ArrowDown/Home navigation");

    await runAxeAudit(page, "Desktop - Settings (Email & SMTP Relay)");
    await maybeScreenshot(page, "desktop-settings-a11y.png");

    // Switch through remaining settings sub-panels
    for (const panel of [
      "Local Web Server",
      "Hardware & YubiKey",
      "Cryptographic Defaults",
      "About DualCrypt",
    ]) {
      const panelTab = settingsTablist.getByRole("tab", { name: new RegExp(panel, "i") });
      await panelTab.waitFor({ state: "visible" });
      await panelTab.click();
      await page.waitForTimeout(200);

      if (panel === "Local Web Server") {
        await verifyOptionGroup(page, "Network Binding & Access Mode", 2);
      } else if (panel === "Cryptographic Defaults") {
        await verifyOptionGroup(page, "Default Symmetric AEAD Cipher", 2, { testArrowKey: true });
      }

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
    const h1Count = await page.locator("h1").count();
    if (h1Count !== 1) {
      throw new Error(`Expected exactly 1 <h1> on Mobile Setup screen, found ${h1Count}`);
    }
    await runAxeAudit(page, "Mobile - BiometricGate (Setup)");
    await maybeScreenshot(page, "mobile-setup-a11y.png");

    // 2. Open Air-Gap Info modal and verify ARIA tablist + ArrowRight navigation + 0 region violations
    await page.getByRole("button", { name: "Air-Gap Security & Architecture Info" }).click();
    await page.waitForTimeout(200);
    const closeBtn = page.getByRole("button", { name: "Close dialog" });
    await closeBtn.waitFor({ state: "visible" });

    const mobileTablist = page.getByRole("tablist", { name: "Authenticator information sections" });
    await mobileTablist.waitFor({ state: "visible" });
    const aboutTab = mobileTablist.getByRole("tab", { name: "About & Support" });
    await aboutTab.focus();
    await page.keyboard.press("ArrowRight");
    const airgapSelected = await mobileTablist
      .getByRole("tab", { name: "Air-Gap Specs" })
      .getAttribute("aria-selected");
    if (airgapSelected !== "true") {
      throw new Error("ArrowRight in Mobile Info Modal did not activate Air-Gap Specs tab");
    }
    await page.keyboard.press("ArrowLeft");
    console.log("  [PASS] Mobile Info Modal exposes tablist/tab/tabpanel and Arrow navigation");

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
    console.log("\nAll desktop and mobile accessibility & keyboard navigation checks passed!");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("\nAccessibility regression test failed:", err);
  process.exit(1);
});
