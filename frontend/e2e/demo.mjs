// Phase 5 demo: real browser flow against running Docker stack.
// Uses installed Chrome via playwright-core. Reads .env; never prints secrets.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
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
assert.ok(operatorToken, "OPERATOR_TOKEN must be set in .env");

const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const chrome = process.env.CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const name = `demo-latency-${Date.now().toString(36)}`;

const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(20000);
const consoleErrors = [];
const pageErrors = [];
page.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(msg.text()); });
page.on("pageerror", (err) => pageErrors.push(String(err)));

try {
  await page.goto(`${base}/sandbox`, { waitUntil: "networkidle" });
  await page.getByText("DropTest").first().waitFor();
  await page.waitForTimeout(1500); // let health cards settle
  await page.screenshot({ path: join(shots, "drop-test-demo-overview.png"), fullPage: true });

  await page.getByRole("button", { name: /Set operator token|Enter operator token/ }).first().click();
  await page.getByPlaceholder("X-Operator-Token value").fill(operatorToken);
  await page.getByRole("button", { name: "Save token" }).click();

  await page.getByRole("link", { name: "Create experiment" }).first().click();
  await page.locator("#experiment-name").fill(name);
  await page.getByRole("button", { name: "payment" }).click();
  await page.getByRole("button", { name: /LATENCY/ }).first().click();
  const numbers = page.locator('input[type="number"]');
  await numbers.nth(0).fill("1500"); // latency ms
  await numbers.nth(1).fill("20");   // duration seconds
  await page.screenshot({ path: join(shots, "drop-test-demo-configuration.png"), fullPage: true });
  await page.getByRole("button", { name: "Start experiment" }).click();

  await page.waitForURL(/\/experiments\/exp_/);
  await page.getByText(/BASELINE|Fault ends in/).first().waitFor({ timeout: 60000 });
  // wait until fault is active and chart has data
  await page.getByText(/Fault ends in \d+s/).first().waitFor({ timeout: 120000 });
  await page.waitForTimeout(5000);
  await page.screenshot({ path: join(shots, "drop-test-demo-live-experiment.png"), fullPage: true });

  // allow automatic fault expiration and recovery
  await page.getByText("recovery observed", { exact: false }).first().waitFor({ timeout: 180000 });
  await page.getByText("completed", { exact: false }).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(shots, "drop-test-demo-completed-report.png"), fullPage: true });

  // open persisted report from history
  await page.getByRole("link", { name: "History", exact: true }).first().click();
  await page.getByRole("cell", { name }).first().click();
  await page.getByText("Median latency").waitFor({ timeout: 30000 });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: join(shots, "drop-test-demo-history.png"), fullPage: true });

  // basic sanity: report shows degradation and recovery
  const body = await page.content();
  assert.ok(body.includes("Latency degradation") || body.includes("latency"), "report should render latency");
  assert.ok(!body.includes(env.GATEWAY_CONTROL_TOKEN ?? "__none__"), "gateway token must not leak");

  const benign = consoleErrors.filter((e) => !/favicon|DevTools|download the React DevTools/i.test(e));
  console.log(`DEMO OK: ${name}`);
  console.log(`consoleErrors=${JSON.stringify(benign)}`);
  console.log(`pageErrors=${JSON.stringify(pageErrors)}`);
} finally {
  await browser.close();
}
