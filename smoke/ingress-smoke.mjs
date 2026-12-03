import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { INGRESS_PREFIX, PANEL_PREFIX, startIngressProxy } from "./ingress-proxy.mjs";

const distDir = resolve(process.argv[2] ?? "");
if (!process.argv[2]) {
  console.error("usage: node ingress-smoke.mjs <bb-app dist dir>");
  process.exit(2);
}

const BB_PORT = 17681;
const DAEMON_PORT = 17682;
const PROXY_PORT = 18123;
const HA = `http://127.0.0.1:${PROXY_PORT}`;
const DIRECT = `http://127.0.0.1:${BB_PORT}`;
const TIMEOUT = 30000;

const work = mkdtempSync(join(tmpdir(), "bb-ha-smoke-"));
const dataDir = join(work, "data");
const projectRoot = join(work, "project");
mkdirSync(projectRoot);

const baseEnv = { ...process.env };
for (const name of ["BB_THREAD_ID", "BB_PROJECT_ID", "BB_ENVIRONMENT_ID", "BB_SERVER_URL", "BB_DATA_DIR", "BB_HOST_DAEMON_PORT"]) {
  delete baseEnv[name];
}
const bbEnv = { ...baseEnv, BB_TRUST_INGRESS_PATH: "1", SQLITE_TMPDIR: work, BB_DATA_DIR: dataDir };
const cliEnv = { ...baseEnv, BB_SERVER_URL: DIRECT, BB_HOST_DAEMON_PORT: String(DAEMON_PORT), BB_DATA_DIR: dataDir };

const results = [];
let bb;
let proxy;
let browser;

function cli(...args) {
  return JSON.parse(execFileSync(process.execPath, [join(distDir, "bb.js"), ...args, "--json"], { env: cliEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
}

function request(url, { method = "GET", headers = {} } = {}) {
  return new Promise((done, fail) => {
    const req = http.request(url, { method, headers }, (res) => {
      res.resume();
      res.on("end", () => done(res.statusCode));
    });
    req.on("error", fail);
    req.end();
  });
}

async function waitForServer() {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      if ((await request(`${DIRECT}/`)) === 200) return;
    } catch {}
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error("bb did not start");
}

async function retry(fn) {
  const deadline = Date.now() + 60000;
  for (;;) {
    try {
      return fn();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((done) => setTimeout(done, 1000));
    }
  }
}

const artifacts = process.env.SMOKE_ARTIFACTS;
let activePages = [];
const pageErrors = [];

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`ok   ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    if (artifacts) {
      mkdirSync(artifacts, { recursive: true });
      for (const [index, shot] of activePages.entries()) {
        await shot.screenshot({ path: join(artifacts, `${name.replaceAll(" ", "-")}-${index}.png` ) }).catch(() => {});
      }
    }
    console.log(`FAIL ${name}: ${error instanceof Error ? error.message : error}`);
    for (const line of pageErrors.splice(0, 10)) console.log(`     page: ${line}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function panelFrame(page) {
  const frame = page.frames().find((candidate) => candidate.url().includes(INGRESS_PREFIX));
  assert(frame, "ingress iframe not found");
  return frame;
}

async function waitForPath(getUrl, expected) {
  const deadline = Date.now() + TIMEOUT;
  let last = "";
  while (Date.now() < deadline) {
    last = new URL(getUrl()).pathname;
    if (last === expected) return;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`expected path ${expected}, got ${last}`);
}

try {
  bb = spawn(
    process.execPath,
    [join(distDir, "bb-app.js"), "--no-in-app-updates", "--data-dir", dataDir, "--server-port", String(BB_PORT), "--host-daemon-port", String(DAEMON_PORT)],
    { env: bbEnv, stdio: ["ignore", "ignore", "inherit"] },
  );
  await waitForServer();
  const project = await retry(() => cli("project", "create", "--name", "Smoke", "--root", projectRoot));
  const thread = cli("thread", "spawn", "--project", project.id, "--provider", "claude-code", "--model", "smoke-model", "--prompt", "smoke-thread-prompt", "--send-at", "2099-01-01T00:00:00Z");
  const config = await (await fetch(`${DIRECT}/api/v1/system/config`)).json();
  const settings = await fetch(`${DIRECT}/api/v1/settings/general`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...config.generalSettings, onboardingCompletedAt: new Date().toISOString() }),
  });
  assert(settings.ok, `completing onboarding returned ${settings.status}`);
  const threadPath = `/projects/${project.id}/threads/${thread.id}`;

  proxy = await startIngressProxy({ listenPort: PROXY_PORT, upstreamPort: BB_PORT });
  browser = await chromium.launch({ executablePath: process.env.SMOKE_CHROMIUM || undefined });
  const context = await browser.newContext();
  context.on("weberror", (error) => pageErrors.push(`error ${error.error().message}`));
  context.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(`console ${message.text()}`);
  });
  const page = await context.newPage();
  activePages = [page];
  const sockets = [];
  const assetResponses = [];
  page.on("websocket", (socket) => sockets.push(socket));
  page.on("response", (response) => {
    if (/\/api\/v1\/(plugins\/[^/]+\/assets|plugin-app-assets)\//u.test(response.url())) {
      assetResponses.push({ url: response.url(), status: response.status() });
    }
  });

  await check("app renders under prefix", async () => {
    await page.goto(`${HA}${PANEL_PREFIX}`);
    await page.frameLocator("iframe").getByText("Smoke").first().waitFor({ timeout: TIMEOUT });
    const frame = panelFrame(page);
    assert((await frame.evaluate(() => window.__BB_BASE_PATH__)) === INGRESS_PREFIX, "base path not injected");
  });

  await check("websocket connects under prefix", async () => {
    assert(sockets.length > 0, "no websocket opened");
    for (const socket of sockets) {
      assert(new URL(socket.url()).pathname.startsWith(`${INGRESS_PREFIX}/`), `websocket outside prefix: ${socket.url()}`);
      assert(!socket.isClosed(), `websocket closed: ${socket.url()}`);
    }
  });

  await check("opening a thread updates HA url", async () => {
    await page.frameLocator("iframe").getByText("smoke-thread-prompt").first().click({ timeout: TIMEOUT });
    await waitForPath(() => page.url(), `${PANEL_PREFIX}${threadPath}`);
    await waitForPath(() => panelFrame(page).url(), `${INGRESS_PREFIX}${threadPath}`);
  });

  await check("deep reload lands in thread", async () => {
    await page.reload();
    await waitForPath(() => panelFrame(page).url(), `${INGRESS_PREFIX}${threadPath}`);
    await page.frameLocator("iframe").getByText("smoke-thread-prompt").first().waitFor({ timeout: TIMEOUT });
    assert(new URL(page.url()).pathname === `${PANEL_PREFIX}${threadPath}`, `HA url changed to ${page.url()}`);
  });

  await check("plugin assets load under prefix", async () => {
    assert(assetResponses.length > 0, "no plugin assets requested");
    for (const { url, status } of assetResponses) {
      assert(new URL(url).pathname.startsWith(`${INGRESS_PREFIX}/`), `plugin asset outside prefix: ${url}`);
      assert(status === 200 || status === 304, `plugin asset ${url} returned ${status}`);
    }
  });

  await check("no requests leak outside the prefix", async () => {
    assert(proxy.leaks.length === 0, proxy.leaks.join(", "));
  });

  await check("root mode unchanged", async () => {
    const direct = await context.newPage();
    activePages = [direct];
    await direct.goto(`${DIRECT}${threadPath}`);
    await direct.getByText("smoke-thread-prompt").first().waitFor({ timeout: TIMEOUT });
    assert((await direct.evaluate(() => window.__BB_BASE_PATH__)) === undefined, "base path injected without ingress header");
    assert(new URL(direct.url()).pathname === threadPath, `direct url changed to ${direct.url()}`);
    await direct.close();
  });

  await check("foreign origin rejected", async () => {
    const url = `${HA}${INGRESS_PREFIX}/api/v1/__smoke`;
    const evil = await request(url, { method: "POST", headers: { origin: "http://evil.example" } });
    assert(evil === 403, `foreign origin got ${evil}`);
    const own = await request(url, { method: "POST", headers: { origin: HA } });
    assert(own !== 403, "own origin got 403");
  });
} catch (error) {
  console.log(`FAIL setup: ${error instanceof Error ? error.stack : error}`);
  results.push({ name: "setup", ok: false });
} finally {
  await browser?.close();
  proxy?.closeAll();
  await proxy?.close();
  bb?.kill("SIGTERM");
  await new Promise((done) => setTimeout(done, 1000));
  rmSync(work, { recursive: true, force: true });
}

const failed = results.filter((result) => !result.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 && results.length > 0 ? 0 : 1);
