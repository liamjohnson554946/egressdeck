import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function startServer(port, dataDir) {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], {
    env: { ...process.env, PORT: String(port), PANEL_DATA_DIR: dataDir, PANEL_LOCAL_DEPLOY: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk) => { output += chunk.toString(); });
  return { child, get output() { return output; } };
}

async function waitReady(proc, url) {
  for (let i = 0; i < 100; i++) {
    if (proc.child.exitCode !== null) throw new Error("panel exited early: " + proc.output);
    try {
      const response = await fetch(url + "/api/setup-status");
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error("panel did not start: " + proc.output);
}

async function stopServer(proc) {
  if (proc.child.exitCode !== null) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { proc.child.kill("SIGKILL"); reject(new Error("panel did not stop")); }, 5000);
    proc.child.once("exit", () => { clearTimeout(timer); resolve(); });
    proc.child.kill("SIGTERM");
  });
}

async function request(url, pathname, body, cookie = "") {
  const response = await fetch(url + pathname, {
    method: "POST",
    headers: { "content-type": "application/json", origin: url, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  return { response, result, cookie: (response.headers.get("set-cookie") || "").split(";")[0] };
}

test("panel account remains usable after server restart", { timeout: 20000 }, async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "egressdeck-test-"));
  const port = await freePort();
  const url = "http://127.0.0.1:" + port;
  let proc;
  try {
    proc = startServer(port, dataDir);
    await waitReady(proc, url);
    const setup = await request(url, "/api/setup", { username: "panel-user", password: "long-test-password-12345" });
    assert.equal(setup.response.status, 200);
    assert.ok(setup.cookie.startsWith("panel_session="));
    const me1 = await fetch(url + "/api/me", { headers: { cookie: setup.cookie } });
    assert.deepEqual(await me1.json(), { username: "panel-user", deploymentMode: "ssh" });
    await stopServer(proc); proc = null;
    proc = startServer(port, dataDir);
    await waitReady(proc, url);
    const status = await fetch(url + "/api/setup-status");
    assert.deepEqual(await status.json(), { configured: true });
    const login = await request(url, "/api/login", { username: "panel-user", password: "long-test-password-12345" });
    assert.equal(login.response.status, 200);
    const me2 = await fetch(url + "/api/me", { headers: { cookie: login.cookie } });
    assert.deepEqual(await me2.json(), { username: "panel-user", deploymentMode: "ssh" });
  } finally {
    if (proc) await stopServer(proc).catch(() => proc.child.kill("SIGKILL"));
    await rm(dataDir, { recursive: true, force: true });
  }
});
