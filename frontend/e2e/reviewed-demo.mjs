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
assert.ok(operatorToken, "OPERATOR_TOKEN must be configured locally");
const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const chromePath = process.env.CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath: chromePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
page.setDefaultTimeout(20000);
const consoleErrors = [];
const pageErrors = [];
page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
page.on("pageerror", (error) => pageErrors.push(error.message));

async function setOperatorToken() {
  const prompt = page.getByRole("button", { name: /set operator token to continue|enter operator token|operator token/i }).first();
  if (await prompt.count()) {
    await prompt.click();
    await page.getByPlaceholder("X-Operator-Token value").fill(operatorToken);
    await page.getByRole("button", { name: "Save token" }).click();
  }
  await page.getByText("Operator token set").waitFor();
}

async function runRevision(revision) {
  await page.goto(`${base}/demo`, { waitUntil: "networkidle" });
  await setOperatorToken();
  if (revision !== "commit-a") await page.getByRole("button", { name: /commit-b/ }).click();
  await page.getByRole("button", { name: /import reviewed revision/i }).click();
  await page.getByText(/Source tree SHA-1/i).waitFor({ timeout: 15000 });
  await page.screenshot({ path: join(shots, `drop-test-reviewed-${revision}-import.png`), fullPage: true });
  await page.getByRole("button", { name: /run imported revision/i }).click();
  await page.waitForURL(/\/experiments\/exp_/);
  await page.getByRole("heading", { name: "Execution pipeline" }).waitFor();
  await page.getByText(/35s baseline|20s baseline/i).first().waitFor({ timeout: 45000 });
  await page.screenshot({ path: join(shots, `drop-test-reviewed-${revision}-baseline.png`), fullPage: true });
  await page.getByText(/Fault ends in \d+s/).waitFor({ timeout: 90000 });
  await page.screenshot({ path: join(shots, `drop-test-reviewed-${revision}-fault.png`), fullPage: true });
  await page.getByText("completed", { exact: true }).first().waitFor({ timeout: 90000 });
  const experimentId = page.url().split("/").at(-1);
  assert.ok(experimentId?.startsWith("exp_"));
  await page.screenshot({ path: join(shots, `drop-test-reviewed-${revision}-report.png`), fullPage: true });
  return experimentId;
}

try {
  await page.goto(`${base}/`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /your code works.*will it survive failure/i }).waitFor();
  await page.getByRole("link", { name: /try reviewed demo/i }).click();
  await page.getByRole("heading", { name: "Reviewed resilience fixture" }).waitFor();

  const baselineId = await runRevision("commit-a");
  const candidateId = await runRevision("commit-b");
  await page.goto(`${base}/compare`, { waitUntil: "networkidle" });
  await setOperatorToken();
  await page.getByLabel("Baseline run").selectOption(baselineId);
  await page.getByLabel("Candidate run").selectOption(candidateId);
  await page.getByRole("button", { name: /compare revisions/i }).click();
  await page.getByText(/^(Improved|Regressed|Unchanged|Insufficient data)$/).first().waitFor({ timeout: 15000 });
  const result = await page.getByText(/^(Improved|Regressed|Unchanged|Insufficient data)$/).first().innerText();
  await page.screenshot({ path: join(shots, "drop-test-reviewed-comparison.png"), fullPage: true });
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(pageErrors, []);
  console.log(`REVIEWED DEMO E2E OK: commit-a=${baselineId}, commit-b=${candidateId}, classification=${result}`);
} finally {
  await browser.close();
}