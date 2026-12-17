#!/usr/bin/env node
/**
 * Hearth Finance — Automated Full-Stack E2E Browser Verification
 *
 * Uses Node 22+ built-in WebSocket + headless Google Chrome over CDP
 * (zero external npm dependencies) against the real Rust + SQLCipher + SPA stack.
 *
 * Verifies:
 *   A) Demo Mode (HEARTH_DEMO_MODE=1 on port 18080):
 *      - Security headers & zero console errors / exceptions / external network calls
 *      - Desktop (1440x900): Demo Bar, Alex/Sam isolation, Dashboard Net Worth/Sankey/
 *        Connection Health/Price-Hike alerts, Triage Inbox keyboard navigation (J/K, V,
 *        C, S, Z, Cmd/Ctrl+K, P privacy blur), Spend Pulse baselines & Pace Adjusted,
 *        Monarch CSV import & deduplication, Rules dry-run, AI Q&A + PrivacyBadge,
 *        and Settings "What Left My Server" network_log.
 *      - Mobile (390x844): zero horizontal overflow (scrollWidth <= 390) & drawer open/close.
 *   B) Production Mode (HEARTH_DEMO_MODE=0 on port 18081):
 *      - Setup Wizard on fresh vault, Dashboard auth, manual account creation,
 *        Sign Out & Login, container restart persistence across same /data + master key,
 *        and SQLCipher raw ciphertext check on hearth.db.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const DEMO_PORT = Number(process.env.HEARTH_E2E_DEMO_PORT ?? 18080);
const PROD_PORT = Number(process.env.HEARTH_E2E_PROD_PORT ?? 18081);
const DOCKER_IMAGE = process.env.HEARTH_E2E_IMAGE ?? "hearth-finance:e2e";
const SERVER_BIN = process.env.HEARTH_E2E_BIN ? path.resolve(process.env.HEARTH_E2E_BIN) : null;
const SKIP_DOCKER_BUILD = process.env.HEARTH_E2E_SKIP_BUILD === "1";

const syncCleanups = new Set();
function registerCleanup(fn) {
  syncCleanups.add(fn);
  return () => syncCleanups.delete(fn);
}
function runAllSyncCleanups() {
  for (const fn of syncCleanups) {
    try {
      fn();
    } catch {
      // ignore cleanup errors
    }
  }
  syncCleanups.clear();
}
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    runAllSyncCleanups();
    process.exit(130);
  });
}

if (DEMO_PORT === 8080 || PROD_PORT === 8080 || DEMO_PORT === PROD_PORT) {
  throw new Error(
    `Refusing invalid ports (demo=${DEMO_PORT}, prod=${PROD_PORT}); must use distinct ephemeral ports and never 8080`,
  );
}

function resolveChromeBinary() {
  const candidates = [
    process.env.HEARTH_E2E_CHROME,
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);

  for (const cand of candidates) {
    if (fs.existsSync(cand)) {
      return cand;
    }
  }
  throw new Error(
    `Google Chrome binary not found. Set HEARTH_E2E_CHROME to a valid Chrome/Chromium executable.`,
  );
}

function logStep(label) {
  console.log(`\n==> ${label}`);
}

function logOk(detail) {
  console.log(`  [PASS] ${detail}`);
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForChildExit(child, timeoutMs = 5000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve();
    }, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function waitForHealthz(baseUrl, expectedDemoMode, label) {
  const deadline = Date.now() + 30_000;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.ok) {
        const body = await res.json();
        if (body.status === "ok" && body.demo_mode === expectedDemoMode) {
          logOk(`${label} /healthz healthy (demo_mode=${body.demo_mode})`);
          return body;
        }
        lastErr = new Error(`Unexpected /healthz payload: ${JSON.stringify(body)}`);
      } else {
        lastErr = new Error(`/healthz HTTP ${res.status}`);
      }
    } catch (err) {
      lastErr = err;
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${label} at ${baseUrl}/healthz: ${lastErr}`);
}

/**
 * Starts either `hearth-server` binary (if HEARTH_E2E_BIN is set) or a Docker container
 * from `DOCKER_IMAGE`, returning an async stop/cleanup handle.
 */
async function startServerInstance({ name, port, demoMode, dbPathHost, secretsDirHost }) {
  const baseUrl = `http://127.0.0.1:${port}`;

  if (SERVER_BIN) {
    const env = {
      ...process.env,
      HEARTH_HOST: "127.0.0.1",
      HEARTH_PORT: String(port),
      HEARTH_DEMO_MODE: demoMode ? "1" : "0",
      HEARTH_STATIC_DIR: path.join(ROOT_DIR, "dist"),
      HEARTH_COOKIE_SECURE: "false",
    };
    if (dbPathHost) {
      env.HEARTH_DB_PATH = dbPathHost;
    } else {
      delete env.HEARTH_DB_PATH;
    }
    if (secretsDirHost) {
      env.HEARTH_MASTER_KEY_FILE = path.join(secretsDirHost, "master.key");
    } else {
      delete env.HEARTH_MASTER_KEY_FILE;
      delete env.HEARTH_MASTER_KEY;
    }

    const logs = [];
    const child = spawn(SERVER_BIN, [], { cwd: ROOT_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
    const unreg = registerCleanup(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    });
    child.stdout.on("data", (d) => logs.push(d.toString()));
    child.stderr.on("data", (d) => logs.push(d.toString()));

    try {
      await waitForHealthz(baseUrl, demoMode, name);
    } catch (err) {
      unreg();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await waitForChildExit(child, 3000);
      }
      throw new Error(`${err.message}\nServer logs:\n${logs.join("")}`);
    }

    return {
      baseUrl,
      stop: async () => {
        unreg();
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGTERM");
          await waitForChildExit(child, 5000);
        }
      },
    };
  }

  const containerName = `hearth-e2e-${name}-${process.pid}-${Date.now()}`;
  const args = [
    "run",
    "-d",
    "--name",
    containerName,
    "-p",
    `127.0.0.1:${port}:8080`,
    "-e",
    `HEARTH_DEMO_MODE=${demoMode ? "1" : "0"}`,
    "-e",
    "HEARTH_COOKIE_SECURE=false",
  ];

  if (dbPathHost) {
    args.push("-v", `${path.dirname(dbPathHost)}:/data`);
    args.push("-e", `HEARTH_DB_PATH=/data/${path.basename(dbPathHost)}`);
  }
  if (secretsDirHost) {
    args.push("-v", `${secretsDirHost}:/run/secrets:ro`);
    args.push("-e", "HEARTH_MASTER_KEY_FILE=/run/secrets/master.key");
  }
  args.push(DOCKER_IMAGE);

  const runRes = spawnSync("docker", args, { encoding: "utf8" });
  if (runRes.status !== 0) {
    throw new Error(`Failed to start Docker container ${containerName}: ${runRes.stderr || runRes.stdout}`);
  }
  const containerId = runRes.stdout.trim();
  const unreg = registerCleanup(() => {
    spawnSync("docker", ["rm", "-f", containerId], { stdio: "ignore" });
  });

  try {
    await waitForHealthz(baseUrl, demoMode, `${name} (${containerName})`);
  } catch (err) {
    unreg();
    const logs = spawnSync("docker", ["logs", containerId], { encoding: "utf8" });
    spawnSync("docker", ["rm", "-f", containerId], { stdio: "ignore" });
    throw new Error(`${err.message}\nContainer logs:\n${logs.stdout}\n${logs.stderr}`);
  }

  return {
    baseUrl,
    containerId,
    stop: async () => {
      unreg();
      spawnSync("docker", ["rm", "-f", containerId], { stdio: "ignore" });
    },
  };
}

class CdpSession {
  constructor(wsUrl, allowedOrigins) {
    this.wsUrl = wsUrl;
    this.allowedOriginSet = new Set(allowedOrigins.map((u) => new URL(u).origin));
    this.nextId = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageExceptions = [];
    this.disallowedRequests = [];
    this.ws = null;
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        this.ws.removeEventListener("error", onErr);
        resolve();
      };
      const onErr = (ev) => {
        reject(new Error(`CDP WebSocket error: ${ev?.message ?? "connection failed"}`));
      };
      this.ws.addEventListener("open", onOpen, { once: true });
      this.ws.addEventListener("error", onErr, { once: true });
    });

    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString());
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method} error: ${JSON.stringify(msg.error)}`));
          } else {
            entry.resolve(msg.result);
          }
        }
        return;
      }

      if (msg.method === "Runtime.consoleAPICalled") {
        if (msg.params?.type === "error") {
          const text = (msg.params.args ?? [])
            .map((a) => a.value ?? a.description ?? a.type)
            .join(" ");
          this.consoleErrors.push(text);
        }
      } else if (msg.method === "Runtime.exceptionThrown") {
        const details = msg.params?.exceptionDetails;
        const text =
          details?.exception?.description ?? details?.text ?? JSON.stringify(details ?? {});
        this.pageExceptions.push(text);
      } else if (msg.method === "Network.requestWillBeSent") {
        const reqUrl = msg.params?.request?.url ?? "";
        let allowed =
          reqUrl === "about:blank" || reqUrl.startsWith("data:") || reqUrl.startsWith("blob:");
        if (!allowed) {
          try {
            allowed = this.allowedOriginSet.has(new URL(reqUrl).origin);
          } catch {
            allowed = false;
          }
        }
        if (!allowed) {
          this.disallowedRequests.push(reqUrl);
        }
      }
    });

    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.send("Network.enable");
    await this.send("Network.setCacheDisabled", { cacheDisabled: true });
  }

  send(method, params = {}, timeoutMs = 15_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async setViewport(width, height, mobile = false) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: mobile ? 2 : 1,
      mobile,
    });
  }

  async navigate(url) {
    const loadPromise = new Promise((resolve) => {
      const handler = (ev) => {
        const msg = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString());
        if (msg.method === "Page.loadEventFired") {
          this.ws.removeEventListener("message", handler);
          resolve();
        }
      };
      this.ws.addEventListener("message", handler);
    });
    await this.send("Page.navigate", { url });
    await Promise.race([
      loadPromise,
      sleep(10_000).then(() => {
        throw new Error(`Timed out waiting for Page.loadEventFired on ${url}`);
      }),
    ]);
  }

  async reload() {
    const loadPromise = new Promise((resolve) => {
      const handler = (ev) => {
        const msg = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString());
        if (msg.method === "Page.loadEventFired") {
          this.ws.removeEventListener("message", handler);
          resolve();
        }
      };
      this.ws.addEventListener("message", handler);
    });
    await this.send("Page.reload", { ignoreCache: true });
    await Promise.race([
      loadPromise,
      sleep(10_000).then(() => {
        throw new Error("Timed out waiting for Page.loadEventFired on reload");
      }),
    ]);
  }

  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ??
        res.exceptionDetails.text ??
        JSON.stringify(res.exceptionDetails);
      throw new Error(`Page JS evaluation failed: ${desc}\nExpr: ${expression}`);
    }
    return res.result?.value;
  }

  async waitFor(predicateExpr, desc, timeoutMs = 15_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const val = await this.eval(predicateExpr);
      if (val) return val;
      await sleep(60);
    }
    const snippet = await this.eval(`document.body?.innerText?.slice(0, 600) ?? ""`).catch(() => "");
    throw new Error(`Timed out waiting for: ${desc}\nVisible body text:\n${snippet}`);
  }

  async clickSelector(selector, desc = selector) {
    await this.waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, `element ${desc}`);
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.scrollIntoView({ block: "center", inline: "nearest" });
      el.click();
      return true;
    })()`);
    assert.equal(ok, true, `Failed to click ${desc}`);
  }

  async clickButtonByText(patternStr, containerSelector = "body") {
    const clicked = await this.waitFor(
      `(() => {
        const root = document.querySelector(${JSON.stringify(containerSelector)});
        if (!root) return false;
        const rx = new RegExp(${JSON.stringify(patternStr)}, "i");
        const btns = Array.from(root.querySelectorAll("button"));
        const match = btns.find((b) => !b.disabled && rx.test((b.textContent || "").trim()));
        if (!match) return false;
        match.scrollIntoView({ block: "center", inline: "nearest" });
        match.click();
        return true;
      })()`,
      `clickable button /${patternStr}/ inside ${containerSelector}`,
    );
    assert.equal(clicked, true);
  }

  async focusAndType(selector, text) {
    await this.waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, `input ${selector}`);
    await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      el.focus();
      if (typeof el.select === "function") el.select();
    })()`);
    // Clear via Backspace in case select() left content on empty/non-selectable controls
    await this.pressKey("Backspace");
    await this.send("Input.insertText", { text });
  }

  async pressKey(key, modifiers = 0) {
    const keyDefs = {
      Escape: { code: "Escape", vk: 27 },
      Enter: { code: "Enter", vk: 13 },
      Backspace: { code: "Backspace", vk: 8 },
      j: { code: "KeyJ", vk: 74 },
      k: { code: "KeyK", vk: 75 },
      v: { code: "KeyV", vk: 86 },
      c: { code: "KeyC", vk: 67 },
      s: { code: "KeyS", vk: 83 },
      z: { code: "KeyZ", vk: 90 },
      p: { code: "KeyP", vk: 80 },
    };
    const def = keyDefs[key] ?? {
      code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      vk: key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0,
    };

    await this.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key,
      code: def.code,
      modifiers,
      windowsVirtualKeyCode: def.vk,
      nativeVirtualKeyCode: def.vk,
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code: def.code,
      modifiers,
      windowsVirtualKeyCode: def.vk,
      nativeVirtualKeyCode: def.vk,
    });
  }

  assertCleanTelemetry(phase) {
    assert.deepEqual(
      this.consoleErrors,
      [],
      `[${phase}] Unexpected browser console.error(s): ${this.consoleErrors.join(" | ")}`,
    );
    assert.deepEqual(
      this.pageExceptions,
      [],
      `[${phase}] Unexpected uncaught page exception(s): ${this.pageExceptions.join(" | ")}`,
    );
    assert.deepEqual(
      this.disallowedRequests,
      [],
      `[${phase}] Disallowed external network request(s): ${this.disallowedRequests.join(", ")}`,
    );
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function launchChromePage(chromeBin, allowedOrigins) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-e2e-chrome-"));
  const chrome = spawn(
    chromeBin,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-default-apps",
      "--disable-extensions",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const unreg = registerCleanup(() => {
    try {
      chrome.kill("SIGKILL");
    } catch {
      // ignore
    }
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  let stderrBuf = "";
  const browserWsUrl = await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Timed out launching Chrome CDP.\nStderr:\n${stderrBuf}`));
      }
    }, 15_000);

    chrome.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString();
      if (settled) return;
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        settled = true;
        clearTimeout(timer);
        resolve(match[1]);
      }
    });

    chrome.once("exit", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Chrome exited prematurely (${code}).\nStderr:\n${stderrBuf}`));
      }
    });
  });

  const debugPort = new URL(browserWsUrl).port;
  const targetsRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  const targets = await targetsRes.json();
  const pageTarget = targets.find((t) => t.type === "page");
  if (!pageTarget?.webSocketDebuggerUrl) {
    await waitForChildExit(chrome, 2000);
    fs.rmSync(userDataDir, { recursive: true, force: true });
    throw new Error(`No CDP page target found: ${JSON.stringify(targets)}`);
  }

  const cdp = new CdpSession(pageTarget.webSocketDebuggerUrl, allowedOrigins);
  await cdp.connect();

  return {
    cdp,
    close: async () => {
      unreg();
      cdp.close();
      if (chrome.exitCode === null && chrome.signalCode === null) {
        chrome.kill("SIGTERM");
        await waitForChildExit(chrome, 5000);
      }
      fs.rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

async function verifySecurityHeaders(baseUrl) {
  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200, `Expected GET / to return 200, got ${res.status}`);
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'self'/, `Missing strict CSP header: ${csp}`);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  logOk("Strict CSP, X-Content-Type-Options, X-Frame-Options, and Referrer-Policy headers verified");
}

async function runDemoE2E(chromeBin) {
  logStep(`Phase A: Demo Mode E2E Verification (HEARTH_DEMO_MODE=1 on port ${DEMO_PORT})`);
  const server = await startServerInstance({
    name: "demo",
    port: DEMO_PORT,
    demoMode: true,
  });

  const allowedOrigins = [
    `http://127.0.0.1:${DEMO_PORT}`,
    `http://localhost:${DEMO_PORT}`,
  ];
  let browser = null;

  try {
    await verifySecurityHeaders(server.baseUrl);

    const authStatus = await (await fetch(`${server.baseUrl}/api/v1/auth/status`)).json();
    assert.equal(authStatus.demo_mode, true);
    assert.equal(authStatus.setup_required, false);
    assert.equal(authStatus.current_user?.id, "user-alex");

    browser = await launchChromePage(chromeBin, allowedOrigins);
    const { cdp } = browser;

    // -----------------------------------------------------------------------
    // Desktop 1440x900
    // -----------------------------------------------------------------------
    await cdp.setViewport(1440, 900, false);
    await cdp.navigate(`${server.baseUrl}/`);

    // 1. Demo Bar + Dashboard assertions
    await cdp.waitFor(
      `document.querySelector(".demo-bar")?.textContent?.includes("Demo Mode") &&
       document.querySelector(".hero-figure")?.textContent?.includes("$")`,
      "Demo Bar and Net Worth hero figure",
    );

    const dashChecks = await cdp.eval(`(() => {
      const text = document.body.textContent ?? "";
      const hero = document.querySelector(".hero-figure")?.textContent?.trim() ?? "";
      const sankey = document.querySelector('svg[aria-label="Monthly Cash Flow Sankey diagram"]');
      const sankeyPaths = sankey ? sankey.querySelectorAll("path").length : 0;
      const sankeyRects = sankey ? sankey.querySelectorAll("rect").length : 0;
      const priceHike = document.querySelector(".variance-spike")?.textContent?.trim() ?? "";
      return {
        hasDemoBar: Boolean(document.querySelector(".demo-bar")),
        hero,
        sankeyPaths,
        sankeyRects,
        hasConnHealth: text.includes("Connection Health") && text.includes("SimpleFIN Bridge"),
        hasUpcomingBills: text.includes("Upcoming Bills & Alerts") && text.includes("StreamFlix"),
        priceHike,
      };
    })()`);

    assert.equal(dashChecks.hasDemoBar, true, "Demo Bar must be visible");
    assert.match(dashChecks.hero, /^-?\$[\d,]+\.\d{2}$/, `Expected formatted Net Worth figure, got ${dashChecks.hero}`);
    assert.ok(dashChecks.sankeyPaths >= 2 && dashChecks.sankeyRects >= 3, "Sankey SVG must render flows and nodes");
    assert.equal(dashChecks.hasConnHealth, true, "Connection Health card must render");
    assert.equal(dashChecks.hasUpcomingBills, true, "Upcoming Bills card must render StreamFlix");
    assert.ok(dashChecks.priceHike.includes("%"), `Expected price-hike alert pill, got '${dashChecks.priceHike}'`);
    logOk(`Desktop Dashboard verified (Net Worth ${dashChecks.hero}, Sankey ${dashChecks.sankeyPaths} ribbons, StreamFlix ${dashChecks.priceHike})`);

    // 2. Household User Switch (Alex -> Sam -> Alex) & Private Account Isolation
    await cdp.clickButtonByText("^Accounts$", ".sidebar-nav");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Alex Personal Card") && (document.body.textContent ?? "").includes("Joint Checking")`,
      "Alex's accounts including private Alex Personal Card",
    );
    logOk("Accounts page as Alex shows Alex Personal Card + shared accounts");

    await cdp.clickButtonByText("^Sam$", ".demo-bar-actions");
    await cdp.waitFor(
      `document.querySelector(".sidebar-footer")?.textContent?.includes("Sam") &&
       (document.body.textContent ?? "").includes("Joint Checking") &&
       !(document.body.textContent ?? "").includes("Alex Personal Card")`,
      "Sam view hiding Alex Personal Card",
    );
    logOk("Switched to Sam: Alex Personal Card hidden (household private isolation verified)");

    await cdp.clickButtonByText("^Alex$", ".demo-bar-actions");
    await cdp.waitFor(
      `document.querySelector(".sidebar-footer")?.textContent?.includes("Alex") &&
       (document.body.textContent ?? "").includes("Alex Personal Card")`,
      "Alex view restoring Alex Personal Card",
    );
    logOk("Switched back to Alex: Alex Personal Card restored");

    // 3. Triage Inbox keyboard navigation (J/K, V, C, S, Z, Cmd/Ctrl+K, P privacy blur)
    await cdp.clickButtonByText("^Triage & Ledger", ".sidebar-nav");
    await cdp.waitFor(
      `document.querySelector('[data-testid="tx-row-0"]')?.getAttribute("data-focused") === "true"`,
      "Triage Inbox initial focused row 0",
    );

    const initialTriage = await cdp.eval(`(() => ({
      count: document.querySelectorAll('[data-testid^="tx-row-"]').length,
      row0Text: document.querySelector('[data-testid="tx-row-0"]')?.textContent ?? "",
      row1Text: document.querySelector('[data-testid="tx-row-1"]')?.textContent ?? "",
    }))()`);
    assert.equal(initialTriage.count, 12, `Expected 12 unreviewed triage rows, got ${initialTriage.count}`);

    // J -> move focus down to row 1
    await cdp.pressKey("j");
    await cdp.waitFor(
      `document.querySelector('[data-testid="tx-row-1"]')?.getAttribute("data-focused") === "true"`,
      "J key moves focus to row 1",
    );

    // K -> move focus back to row 0
    await cdp.pressKey("k");
    await cdp.waitFor(
      `document.querySelector('[data-testid="tx-row-0"]')?.getAttribute("data-focused") === "true"`,
      "K key moves focus back to row 0",
    );

    // V -> mark row 0 reviewed (count drops to 11)
    await cdp.pressKey("v");
    await cdp.waitFor(
      `document.querySelectorAll('[data-testid^="tx-row-"]').length === 11`,
      "V key marks row 0 reviewed",
    );

    // Z -> undo review (count returns to 12)
    await cdp.pressKey("z");
    await cdp.waitFor(
      `document.querySelectorAll('[data-testid^="tx-row-"]').length === 12`,
      "Z key undoes review and restores 12 rows",
    );

    // C -> inline category picker opens, assign category, then Z undo
    await cdp.pressKey("c");
    await cdp.waitFor(
      `document.querySelector(".triage-inspector")?.textContent?.includes("Assign Category")`,
      "C key opens inline Category Picker",
    );
    await cdp.clickButtonByText("Groceries", ".triage-inspector");
    await cdp.waitFor(
      `!document.querySelector(".triage-inspector")?.textContent?.includes("Assign Category")`,
      "Inline category assignment closes picker",
    );
    await cdp.pressKey("z");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Undid:")`,
      "Z key undoes inline categorization",
    );

    // S -> split modal open & close
    await cdp.pressKey("s");
    await cdp.waitFor(
      `Boolean(document.querySelector('[role="dialog"][aria-label="Split Transaction"]'))`,
      "S key opens Split Transaction modal",
    );
    await cdp.pressKey("Escape");
    await cdp.waitFor(
      `!document.querySelector('[role="dialog"][aria-label="Split Transaction"]')`,
      "Escape closes Split Transaction modal",
    );

    // Command Palette (Ctrl+K and Cmd+K)
    for (const [label, mod] of [
      ["Control+K", 2],
      ["Meta+K", 4],
    ]) {
      await cdp.pressKey("k", mod);
      await cdp.waitFor(
        `Boolean(document.querySelector('[role="dialog"][aria-label="Command Palette"]'))`,
        `${label} opens Command Palette`,
      );
      await cdp.pressKey("Escape");
      await cdp.waitFor(
        `!document.querySelector('[role="dialog"][aria-label="Command Palette"]')`,
        `Escape closes Command Palette (${label})`,
      );
    }

    // P -> Privacy Blur toggles .privacy-blur on MoneyCells
    const blurBefore = await cdp.eval(
      `document.querySelector('[data-testid="money-cell"]')?.classList.contains("privacy-blur")`,
    );
    assert.equal(blurBefore, false, "MoneyCell must not be blurred initially");
    await cdp.pressKey("p");
    await cdp.waitFor(
      `document.querySelectorAll('[data-testid="money-cell"].privacy-blur').length > 0`,
      "P key enables .privacy-blur on MoneyCells",
    );
    await cdp.pressKey("p");
    await cdp.waitFor(
      `document.querySelectorAll('[data-testid="money-cell"].privacy-blur').length === 0`,
      "P key disables .privacy-blur on MoneyCells",
    );
    logOk("Triage Inbox keyboard flows verified (J/K, V, C, S, Z, Cmd/Ctrl+K, P privacy blur)");

    // 4. Spend Pulse baselines & Pace Adjusted toggle
    await cdp.clickButtonByText("^Spend Pulse$", ".sidebar-nav");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Category Consumption & Variance")`,
      "Spend Pulse page load",
    );

    for (const label of ["vs Last Month", "vs 3-Mo Avg", "vs 6-Mo Avg", "vs Last Year"]) {
      await cdp.clickButtonByText(`^${label}$`, '[role="tablist"][aria-label="Spend Pulse baseline"]');
      await cdp.waitFor(
        `(document.body.textContent ?? "").includes(${JSON.stringify(`Baseline (${label})`)})`,
        `Spend Pulse baseline ${label}`,
      );
    }

    // Toggle Pace Adjusted off and back on
    await cdp.clickSelector('main input[type="checkbox"]', "Pace Adjusted checkbox");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Full-month rolling baseline")`,
      "Pace Adjusted toggled OFF",
    );
    await cdp.clickSelector('main input[type="checkbox"]', "Pace Adjusted checkbox");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Matched through day")`,
      "Pace Adjusted toggled ON",
    );
    logOk("Spend Pulse 4 baselines + Pace Adjusted toggle verified");

    // 5. Import & Monarch (sample load, new + duplicate preview, commit new rows)
    await cdp.clickButtonByText("^Import & Monarch$", ".sidebar-nav");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Monarch Money Migration Wizard")`,
      "Import & Monarch page load",
    );

    await cdp.clickButtonByText("Load Sample Monarch Export", "main");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Import Preview") && (document.body.textContent ?? "").includes("REI Co-op")`,
      "Sample Monarch preview rendered",
    );
    await cdp.clickButtonByText("Commit \\d+ New Rows", "main");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Import Committed")`,
      "Sample Monarch commit completed",
    );

    // Verify duplicate detection + mixed new/duplicate commit on re-import
    const mixedCsv = [
      "Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags",
      "2026-12-14,Whole Foods Market,Groceries,Household Sapphire Reserve,WHOLEFDS MKT #10421,Weekly groceries,-142.85,",
      "2026-12-15,Patagonia,Shopping,Household Sapphire Reserve,PATAGONIA SEATTLE,Rain shell,-129.00,",
    ].join("\n");
    await cdp.focusAndType("main textarea", mixedCsv);
    await cdp.clickButtonByText("Preview & Check Duplicates", "main");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("1 New") &&
       (document.body.textContent ?? "").includes("1 Duplicates Detected") &&
       (document.body.textContent ?? "").includes("Duplicate (Skipped)")`,
      "Mixed Monarch preview showing 1 New + 1 Duplicate",
    );
    await cdp.clickButtonByText("Commit 1 New Rows", "main");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Imported 1 new transactions and skipped 1 duplicates")`,
      "Mixed Monarch commit inserted only the 1 new row",
    );
    logOk("Monarch CSV import verified (sample export + duplicate detection + new-only commit)");

    // 6. Rules & AI dry-run preview
    await cdp.clickButtonByText("^Rules & AI$", ".sidebar-nav");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Live Dry-Run Preview")`,
      "Rules & AI page load",
    );
    // Change "If Merchant Contains" input located by label
    await cdp.eval(`(() => {
      const label = Array.from(document.querySelectorAll("main label")).find((l) =>
        (l.textContent ?? "").includes("If Merchant Contains"),
      );
      const merchInput = label?.querySelector("input");
      if (!merchInput) throw new Error("Missing If Merchant Contains input");
      merchInput.focus();
      merchInput.select();
    })()`);
    await cdp.pressKey("Backspace");
    await cdp.send("Input.insertText", { text: "Osteria" });
    await cdp.waitFor(
      `(() => {
        const badge = Array.from(document.querySelectorAll("main .badge")).find((b) => /\\d+ matches/.test(b.textContent ?? ""));
        if (!badge) return false;
        const n = parseInt(badge.textContent ?? "0", 10);
        return n > 0 && (document.body.textContent ?? "").includes("Osteria Bella");
      })()`,
      "Live Dry-Run Preview updating with Osteria matches",
    );
    logOk("Rules & AI live Dry-Run preview verified");

    // 7. Dashboard AI Q&A + PrivacyBadge
    await cdp.clickButtonByText("^Dashboard$", ".sidebar-nav");
    await cdp.waitFor(
      `Boolean(document.querySelector('main input[placeholder*="Ask Hearth"]'))`,
      "Dashboard Ask Hearth bar",
    );
    await cdp.focusAndType('main input[placeholder*="Ask Hearth"]', "How much did we spend on dining?");
    const hasPrivacyBadgeOnAsk = await cdp.eval(
      `Boolean(document.querySelector('main form [data-privacy-scope]'))`,
    );
    assert.equal(hasPrivacyBadgeOnAsk, true, "PrivacyBadge must render on Ask Hearth bar");
    await cdp.clickButtonByText("^Ask Hearth$", "main");
    await cdp.waitFor(
      `(() => {
        const text = document.body.textContent ?? "";
        return text.includes("mock-insights") && text.includes("ms") && text.includes("$") && /dining/i.test(text);
      })()`,
      "Grounded Ask Hearth response rendered",
    );
    logOk("Dashboard Ask Hearth AI Q&A + PrivacyBadge verified");

    // 8. Settings -> What Left My Server (network_log)
    await cdp.clickButtonByText("^Privacy & Settings$", ".sidebar-nav");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("What Left My Server")`,
      "Settings What Left My Server section",
    );
    const netLogInfo = await cdp.waitFor(
      `(() => {
        const cards = Array.from(document.querySelectorAll("main .card"));
        const card = cards.find((c) => (c.textContent ?? "").includes("What Left My Server"));
        if (!card) return null;
        const rows = card.querySelectorAll("tbody tr");
        if (rows.length === 0) return null;
        const text = card.textContent ?? "";
        if (text.includes("No outbound network entries")) return null;
        return { rowCount: rows.length, hasLocalScope: Boolean(card.querySelector('[data-privacy-scope]')) };
      })()`,
      "What Left My Server network_log rows",
    );
    assert.ok(netLogInfo.rowCount >= 5, `Expected >= 5 network_log rows, got ${netLogInfo.rowCount}`);
    assert.equal(netLogInfo.hasLocalScope, true, "network_log rows must render PrivacyBadge");
    logOk(`Settings What Left My Server verified (${netLogInfo.rowCount} network_log rows)`);

    // -----------------------------------------------------------------------
    // Mobile 390x844
    // -----------------------------------------------------------------------
    await cdp.setViewport(390, 844, true);
    await cdp.clickButtonByText("^Dashboard$", ".sidebar-nav");
    await cdp.waitFor(
      `document.querySelector('button[aria-label="Open navigation"]')?.offsetParent !== null`,
      "Mobile navigation button visible at 390px",
    );

    // Check drawer open & close
    await cdp.clickSelector('button[aria-label="Open navigation"]', "Open navigation button");
    await cdp.waitFor(
      `document.querySelector("aside.sidebar")?.classList.contains("open") &&
       document.querySelector(".drawer-backdrop")?.classList.contains("open")`,
      "Mobile drawer opens cleanly",
    );
    await cdp.clickSelector('button[aria-label="Close navigation"]', "Close navigation button");
    await cdp.waitFor(
      `!document.querySelector("aside.sidebar")?.classList.contains("open")`,
      "Mobile drawer closes cleanly",
    );

    // Check horizontal overflow across all routes at 390x844
    const mobileRoutes = [
      "Dashboard",
      "Triage & Ledger",
      "Spend Pulse",
      "Accounts",
      "Rules & AI",
      "Recurring",
      "Reports",
      "Import & Monarch",
      "Privacy & Settings",
    ];
    for (const label of mobileRoutes) {
      await cdp.clickSelector('button[aria-label="Open navigation"]', "Open navigation button");
      await cdp.waitFor(
        `document.querySelector("aside.sidebar")?.classList.contains("open")`,
        "Drawer open for route switch",
      );
      await cdp.clickButtonByText(`^${label}`, ".sidebar-nav");
      await cdp.waitFor(
        `!document.querySelector("aside.sidebar")?.classList.contains("open")`,
        `Drawer auto-closed after clicking ${label}`,
      );
      await sleep(250);
      const metrics = await cdp.eval(`({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      })`);
      assert.ok(
        metrics.scrollWidth <= 390,
        `Mobile horizontal overflow on "${label}" at 390px: scrollWidth=${metrics.scrollWidth}`,
      );
    }
    logOk(`Mobile 390x844 drawer open/close & zero horizontal overflow verified across all ${mobileRoutes.length} routes`);

    cdp.assertCleanTelemetry("Demo Mode");
    logOk("Zero console errors, zero uncaught exceptions, zero external network requests in Demo Mode");
  } finally {
    if (browser) await browser.close();
    await server.stop();
  }
}

async function runProductionE2E(chromeBin) {
  logStep(`Phase B: Production Mode E2E Verification (HEARTH_DEMO_MODE=0 on port ${PROD_PORT})`);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-e2e-prod-"));
  const unregTmp = registerCleanup(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
  const dataDir = path.join(tmpRoot, "data");
  const secretsDir = path.join(tmpRoot, "secrets");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(secretsDir, { recursive: true });
  // On Linux Docker without UID mapping, container UID 10001 needs write on /data & read on key.
  // Parent tmpRoot remains 0700 owned by current user.
  fs.chmodSync(dataDir, process.platform === "darwin" ? 0o700 : 0o777);
  fs.chmodSync(secretsDir, process.platform === "darwin" ? 0o700 : 0o755);

  const keyFile = path.join(secretsDir, "master.key");
  // Write 64 hex chars directly without printing or logging key material.
  fs.writeFileSync(keyFile, `${crypto.randomBytes(32).toString("hex")}\n`, {
    mode: process.platform === "darwin" ? 0o600 : 0o644,
  });

  const dbHostPath = path.join(dataDir, "hearth.db");
  const allowedOrigins = [
    `http://127.0.0.1:${PROD_PORT}`,
    `http://localhost:${PROD_PORT}`,
  ];

  let server = null;
  let browser = null;

  try {
    server = await startServerInstance({
      name: "prod-1",
      port: PROD_PORT,
      demoMode: false,
      dbPathHost: dbHostPath,
      secretsDirHost: secretsDir,
    });

    await verifySecurityHeaders(server.baseUrl);
    const initialAuth = await (await fetch(`${server.baseUrl}/api/v1/auth/status`)).json();
    assert.equal(initialAuth.setup_required, true);
    assert.equal(initialAuth.demo_mode, false);
    assert.equal(initialAuth.current_user, null);
    logOk("Fresh Production boot reports setup_required=true, demo_mode=false");

    browser = await launchChromePage(chromeBin, allowedOrigins);
    const { cdp } = browser;
    await cdp.setViewport(1440, 900, false);
    await cdp.navigate(`${server.baseUrl}/`);

    // 1. Setup Wizard (zero Demo Bar)
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Initialize Household Vault") &&
       !document.querySelector(".demo-bar")`,
      "Setup Wizard rendered without Demo Bar",
    );

    const adminEmail = "jordan@hearth.local";
    const adminPass = "hearth-e2e-pass-2026";
    const accountName = "Emergency Cash Reserve";

    await cdp.focusAndType("#auth-display-name", "Jordan Admin");
    await cdp.focusAndType("#auth-email", adminEmail);
    await cdp.focusAndType("#auth-password", adminPass);
    await cdp.clickButtonByText("^Create Admin Account$");

    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Household Net Worth") &&
       !document.querySelector(".demo-bar") &&
       (document.body.textContent ?? "").includes("Sign Out")`,
      "Authenticated Production Dashboard loaded",
    );
    logOk("Completed Setup Wizard and loaded authenticated Production Dashboard");

    // 2. Create a manual account via authenticated browser session + verify in Accounts UI
    const createdAccount = await cdp.eval(`(async () => {
      const res = await fetch("/api/v1/accounts", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: ${JSON.stringify(accountName)},
          institution_name: "Local Credit Union",
          account_type: "savings",
          visibility: "shared",
          current_balance_cents: 1250000,
          is_manual: true
        })
      });
      if (!res.ok) throw new Error("Create account failed: " + res.status);
      return await res.json();
    })()`);
    assert.equal(createdAccount.name, accountName);

    await cdp.clickButtonByText("^Accounts$", ".sidebar-nav");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes(${JSON.stringify(accountName)}) &&
       (document.body.textContent ?? "").includes("$12,500.00")`,
      "Manual account visible in Accounts UI",
    );
    logOk(`Created manual account "${accountName}" ($12,500.00) and verified in Accounts UI`);

    // 3. Sign Out & Log back in
    await cdp.clickButtonByText("Sign Out", ".sidebar-footer");
    await cdp.waitFor(
      `document.querySelector("h1")?.textContent?.includes("Sign In") &&
       !(document.body.textContent ?? "").includes("Initialize Household Vault")`,
      "Sign Out returned to Login screen",
    );

    await cdp.focusAndType("#auth-email", adminEmail);
    await cdp.focusAndType("#auth-password", adminPass);
    await cdp.clickButtonByText("^Sign In$");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Sign Out") &&
       Boolean(document.querySelector(".sidebar-nav"))`,
      "Logged back in to authenticated app shell",
    );
    await cdp.clickButtonByText("^Dashboard$", ".sidebar-nav");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Household Net Worth")`,
      "Dashboard rendered after re-login",
    );
    await cdp.clickButtonByText("^Accounts$", ".sidebar-nav");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes(${JSON.stringify(accountName)})`,
      "Manual account visible after re-login",
    );
    logOk("Sign Out & Sign In verified cleanly");

    // Sign out before restarting so reload exercises Login -> Dashboard persistence cleanly
    await cdp.clickButtonByText("Sign Out", ".sidebar-footer");
    await cdp.waitFor(
      `document.querySelector("h1")?.textContent?.includes("Sign In")`,
      "Signed out cleanly prior to container restart",
    );

    // 4. Restart container pointing at the same /data + HEARTH_MASTER_KEY_FILE
    await server.stop();
    server = null;

    server = await startServerInstance({
      name: "prod-2",
      port: PROD_PORT,
      demoMode: false,
      dbPathHost: dbHostPath,
      secretsDirHost: secretsDir,
    });

    const restartAuth = await (await fetch(`${server.baseUrl}/api/v1/auth/status`)).json();
    assert.equal(restartAuth.setup_required, false, "Restarted DB must preserve initialized admin");
    assert.equal(restartAuth.demo_mode, false);

    await cdp.reload();
    await cdp.waitFor(
      `document.querySelector("h1")?.textContent?.includes("Sign In") &&
       !(document.body.textContent ?? "").includes("Initialize Household Vault")`,
      "Reloaded page shows Sign In screen after restart",
    );

    await cdp.focusAndType("#auth-email", adminEmail);
    await cdp.focusAndType("#auth-password", adminPass);
    await cdp.clickButtonByText("^Sign In$");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes("Household Net Worth")`,
      "Logged back in to Dashboard after restart",
    );
    await cdp.clickButtonByText("^Accounts$", ".sidebar-nav");
    await cdp.waitFor(
      `(document.body.textContent ?? "").includes(${JSON.stringify(accountName)}) &&
       (document.body.textContent ?? "").includes("$12,500.00")`,
      "Created account persisted across container restart",
    );
    logOk(`Persisted account "${accountName}" ($12,500.00) verified after container restart`);

    // 5. Verify raw hearth.db on disk is SQLCipher-encrypted
    await server.stop();
    server = null;

    assert.ok(fs.existsSync(dbHostPath), `Expected SQLCipher DB file at ${dbHostPath}`);
    const dbBytes = fs.readFileSync(dbHostPath);
    assert.ok(dbBytes.length >= 4096, `Expected non-empty SQLCipher DB file, got ${dbBytes.length} bytes`);
    const sqlitePlaintextHeader = Buffer.from("SQLite format 3\0", "utf8");
    assert.equal(
      dbBytes.subarray(0, 16).equals(sqlitePlaintextHeader),
      false,
      "hearth.db header must NOT match plaintext SQLite format 3\\0",
    );
    assert.equal(
      dbBytes.includes(Buffer.from(accountName, "utf8")),
      false,
      "hearth.db on disk must not contain plaintext account name",
    );
    assert.equal(
      dbBytes.includes(Buffer.from(adminEmail, "utf8")),
      false,
      "hearth.db on disk must not contain plaintext user email",
    );
    logOk(
      `Raw hearth.db (${dbBytes.length} bytes) verified SQLCipher-encrypted (header != "SQLite format 3\\0", zero plaintext strings)`,
    );

    cdp.assertCleanTelemetry("Production Mode");
    logOk("Zero console errors, zero uncaught exceptions, zero external network requests in Production Mode");
  } finally {
    unregTmp();
    if (browser) await browser.close();
    if (server) await server.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function main() {
  const chromeBin = resolveChromeBinary();
  console.log(`Hearth Finance E2E Verification`);
  console.log(`  Chrome : ${chromeBin}`);
  console.log(`  Target : ${SERVER_BIN ? `binary (${SERVER_BIN})` : `docker (${DOCKER_IMAGE})`}`);
  console.log(`  Ports  : demo=${DEMO_PORT}, prod=${PROD_PORT}`);

  if (!SERVER_BIN && !SKIP_DOCKER_BUILD) {
    logStep(`Building Docker image ${DOCKER_IMAGE}`);
    const buildRes = spawnSync("docker", ["build", "-t", DOCKER_IMAGE, "."], {
      cwd: ROOT_DIR,
      stdio: "inherit",
    });
    if (buildRes.status !== 0) {
      throw new Error(`docker build failed with exit code ${buildRes.status}`);
    }
    logOk(`Built ${DOCKER_IMAGE}`);
  }

  await runDemoE2E(chromeBin);
  await runProductionE2E(chromeBin);

  console.log("\nALL E2E CHECKS PASSED.");
}

main().catch((err) => {
  console.error("\nE2E VERIFICATION FAILED:", err);
  process.exit(1);
});
