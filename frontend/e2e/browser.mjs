// Real-browser check against the running Docker stack. Uses the installed Chrome,
// never a downloaded browser. Reads secrets from the repo .env and never prints them.
import assert from "node:assert/strict";
import { readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const shots = join(repo, "docs", "screenshots");
mkdirSync(shots, { recursive: true });

const env = Object.fromEntries(
  readFileSync(join(repo, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((line) => /^[A-Z_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
);
const operatorToken = env.OPERATOR_TOKEN;
const gatewayToken = env.GATEWAY_CONTROL_TOKEN;
assert.ok(operatorToken && gatewayToken, "OPERATOR_TOKEN and GATEWAY_CONTROL_TOKEN must be set in .env");

const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const chrome = process.env.CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const name = `browser-e2e-${Date.now().toString(36)}`;

const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(15000);

async function enterToken() {
  await page.getByRole("button", { name: "Enter operator token" }).first().click();
  await page.getByPlaceholder("X-Operator-Token value").fill(operatorToken);
  await page.getByRole("button", { name: "Save token" }).click();
}

try {
  await page.goto(`${base}/sandbox`, { waitUntil: "networkidle" });
  await page.getByText("3/3").waitFor();
  await page.screenshot({ path: join(shots, "drop-test-e2e-overview.png"), fullPage: true });

  await page.getByRole("button", { name: /Set operator token/ }).click();
  await page.getByPlaceholder("X-Operator-Token value").fill(operatorToken);
  await page.getByRole("button", { name: "Save token" }).click();
  await page.getByText("Operator token set").waitFor();

  await page.getByRole("link", { name: "Create experiment" }).first().click();
  await page.locator("#experiment-name").fill(name);
  const numbers = page.locator('input[type="number"]');
  await numbers.last().fill("15");
  await page.screenshot({ path: join(shots, "drop-test-e2e-create.png"), fullPage: true });
  await page.getByRole("button", { name: "Start experiment" }).click();

  await page.waitForURL(/\/experiments\/exp_/);
  await page.getByText(/Fault ends in \d+s/).waitFor({ timeout: 90000 });
  await page.locator(".recharts-line").first().waitFor();
  const countdown = await page.getByText(/Fault ends in \d+s/).innerText();
  assert.match(countdown, /Fault ends in \d+s/);
  await page.screenshot({ path: join(shots, "drop-test-e2e-live.png"), fullPage: true });

  await page.waitForTimeout(4000);
  await page.getByRole("button", { name: "Stop experiment" }).click();
  await page.getByRole("button", { name: "Confirm stop" }).click();
  await page.getByText("Experiment stopped manually").waitFor({ timeout: 60000 });
  await page.screenshot({ path: join(shots, "drop-test-e2e-stopped.png"), fullPage: true });

  // Refresh loses the in-memory token by design; the experiment state must be recoverable.
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Enter operator token" }).first().waitFor();
  await enterToken();
  await page.getByRole("heading", { name }).waitFor();
  await page.getByText("Experiment stopped manually").waitFor();

  await page.getByRole("link", { name: "History", exact: true }).first().click();
  await page.getByRole("cell", { name }).click();
  await page.getByText("Median latency").waitFor();
  await page.getByText("During fault").first().waitFor();
  await page.screenshot({ path: join(shots, "drop-test-e2e-history.png"), fullPage: true });

  const stored = await page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
    html: document.documentElement.outerHTML,
  }));
  assert.deepEqual(stored.local, [], "operator token must not be in localStorage");
  assert.deepEqual(stored.session, [], "operator token must not be in sessionStorage");
  assert.ok(!stored.html.includes(operatorToken), "operator token must not be in the DOM");
  assert.ok(!stored.html.includes(gatewayToken), "gateway control token must never reach the browser");

  console.log(`E2E OK: ${name} created, observed, stopped, recovered after refresh, report readable.`);
} finally {
  await browser.close();
}
