import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";

const serverFile = fileURLToPath(new URL("../server.mjs", import.meta.url));
async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}
function startPanel(port, dataDir, shim, capture, secret, extraEnv = {}) {
  const preload = "--import=" + pathToFileURL(shim).href;
  const child = spawn(process.execPath, [serverFile], {
    env: { ...process.env, PORT: String(port), PANEL_DATA_DIR: dataDir, PANEL_LOCAL_DEPLOY: "0", NODE_OPTIONS: preload, EGRESSDECK_CAPTURE: capture, EGRESSDECK_TEST_SECRET: secret, ...extraEnv },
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
    try { const response = await fetch(url + "/api/setup-status"); if (response.ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error("panel did not start: " + proc.output);
}
async function stopPanel(proc) {
  if (!proc || proc.child.exitCode !== null) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { proc.child.kill("SIGKILL"); reject(new Error("panel did not stop")); }, 5000);
    proc.child.once("exit", () => { clearTimeout(timer); resolve(); });
    proc.child.kill("SIGTERM");
  });
}
async function call(url, pathname, { method = "GET", body, cookie, origin = url } = {}) {
  const headers = {};
  if (origin !== null) headers.origin = origin;
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(url + pathname, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  let result; try { result = JSON.parse(text); } catch { result = text; }
  return { response, result };
}
async function chunkedCall(url, pathname, text, cookie = "") {
  const bytes = Buffer.from(text);
  const stream = new ReadableStream({ start(controller) { for (let offset = 0; offset < bytes.length; offset += 64 * 1024) controller.enqueue(bytes.subarray(offset, offset + 64 * 1024)); controller.close(); } });
  const response = await fetch(url + pathname, { method: "POST", headers: { origin: url, cookie, "content-type": "application/json" }, body: stream, duplex: "half" });
  const bodyText = await response.text(); let result; try { result = JSON.parse(bodyText); } catch { result = bodyText; }
  return { response, result };
}
function slowPost(url, pathname, body, cookie) {
  const bytes = Buffer.from(JSON.stringify(body));
  const stream = new ReadableStream({ start(controller) { controller.enqueue(bytes.subarray(0, 16)); setTimeout(() => { controller.enqueue(bytes.subarray(16)); controller.close(); }, 100); } });
  return fetch(url + pathname, { method: "POST", headers: { origin: url, cookie, "content-type": "application/json" }, body: stream, duplex: "half" }).then(async (response) => ({ response, result: await response.json() }));
}
test("panel API simulates a successful SSH deployment without network access", { timeout: 30000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "egressdeck-api-simulation-"));
  const dataDir = path.join(root, "data");
  const shim = path.join(root, "ssh-mock.mjs");
  const capture = path.join(root, "captured-ssh.json");
  const panelPort = await freePort();
  const url = "http://127.0.0.1:" + panelPort;
  const password = "simulated-client-password-123";
  const username = "simulated-client";
  const mock = [
    "import cp from 'node:child_process';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "import { EventEmitter } from 'node:events';",
    "import { PassThrough, Writable } from 'node:stream';",
    "import { appendFileSync } from 'node:fs';",
    "const realSpawn = cp.spawn;",
    "cp.spawn = (command, args, options) => {",
    "  if (command !== 'ssh') return realSpawn.call(cp, command, args, options);",
    "  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();",
    "  let script = '';",
    "  child.stdin = new Writable({ write(chunk, encoding, callback) { script += chunk.toString(); callback(); }, final(callback) {",
    "    if (!script.startsWith('set -eu\\n[ $(id -u)')) appendFileSync(process.env.EGRESSDECK_CAPTURE, JSON.stringify({ args, script }) + '\\n');",
    "    if (process.env.EGRESSDECK_HANG === '1' && !script.startsWith('set -eu\\n[ $(id -u)')) { callback(); return; } callback();",
    "    const probe = script.startsWith('set -eu\\n[ $(id -u)'); const failing = args.includes('root@failure.invalid'); const output = process.env.EGRESSDECK_NOISY === '1' ? 'x'.repeat(70000) : failing ? 'simulated remote failure' : probe ? 'mock probe complete' : 'mock remote output: ' + process.env.EGRESSDECK_TEST_SECRET;",
    "    setTimeout(() => child.stdout.end(process.env.EGRESSDECK_NOISY === '1' ? output : output + '\\n', () => child.stderr.end(() => child.emit('close', failing ? 7 : 0, null))), 250);",
    "  } });",
    "  child.kill = (signal) => { if (process.env.EGRESSDECK_KILLS) appendFileSync(process.env.EGRESSDECK_KILLS, String(signal) + '\\n'); if (process.env.EGRESSDECK_HANG === '1') queueMicrotask(() => child.emit('close', null, signal)); return true; }; return child;",
    "}; syncBuiltinESMExports();",
    "const realFetch = globalThis.fetch;",
    "globalThis.fetch = (url, options) => process.env.EGRESSDECK_CF_FAIL === '1' && String(url).startsWith('https://api.cloudflare.com/') ? Promise.resolve(new Response(JSON.stringify({ success: false, result: [] }), { status: 403, headers: { 'content-type': 'application/json' } })) : realFetch(url, options);",
  ].join("\n");
  await writeFile(shim, mock);
  let proc;
  try {
    proc = startPanel(panelPort, dataDir, shim, capture, password);
    await waitReady(proc, url);
    const page = await fetch(url + "/");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.match(await page.text(), /EgressDeck/);
    assert.deepEqual((await call(url, "/api/setup-status")).result, { configured: false });
    const oversizedJson = JSON.stringify({ username: "panel-user", password: "local-panel-password-123", padding: "界".repeat(350000) });
    const oversized = await chunkedCall(url, "/api/setup", oversizedJson);
    assert.equal(oversized.response.status, 413);
    assert.deepEqual((await call(url, "/api/setup-status")).result, { configured: false }, "oversized first-run body must not create auth");
    assert.equal((await call(url, "/api/me")).response.status, 401);
    assert.equal((await call(url, "/api/setup", { method: "POST", origin: "http://attacker.invalid", body: { username: "panel-user", password: "too-short" } })).response.status, 403);
    assert.equal((await call(url, "/api/setup", { method: "POST", body: { username: "panel-user", password: "thirteen-char" } })).response.status, 400);
    const setup = await call(url, "/api/setup", { method: "POST", body: { username: "panel-user", password: "local-panel-password-123" } });
    assert.equal(setup.response.status, 200);
    const cookie = (setup.response.headers.get("set-cookie") || "").split(";")[0];
    assert.match(setup.response.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
    assert.match(cookie, /^panel_session=[a-f0-9]{64}$/);
    const authFile = JSON.parse(await readFile(path.join(dataDir, "auth.json"), "utf8"));
    assert.equal(authFile.username, "panel-user");
    assert.equal(authFile.salt.length, 32);
    assert.equal(authFile.hash.length, 128);
    assert.ok(!JSON.stringify(authFile).includes("local-panel-password-123"));
    assert.deepEqual((await call(url, "/api/me", { cookie })).result, { username: "panel-user", deploymentMode: "ssh" });
    assert.equal((await call(url, "/api/test", { method: "POST", origin: "http://attacker.invalid", cookie, body: {} })).response.status, 403);
    assert.equal((await call(url, "/api/deploy", { method: "POST", cookie, body: {} })).response.status, 400);
    const body = { confirm: "DEPLOY", server: { host: "simulation.invalid", port: 2222, user: "root", keyPath: "" }, exits: { direct: { listenPort: 1080, username, password } }, cloudflare: { enabled: false } };
    const cfBody = { ...body, cloudflare: { enabled: true, domain: "edge.example.com", zone: "example.com", originIp: "203.0.113.10", email: "admin@example.com", apiToken: "cf-test-token-abcdefghijklmnop", egress: "direct" } };
    const testStart = await call(url, "/api/test", { method: "POST", cookie, body });
    assert.equal(testStart.response.status, 202);
    let testJob;
    for (let i = 0; i < 100; i++) {
      const result = await call(url, "/api/jobs/" + testStart.result.id, { cookie });
      testJob = result.result;
      if (testJob.state !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (i === 99) assert.fail("simulated SSH probe did not finish");
    }
    assert.equal(testJob.state, "completed");
    assert.ok(testJob.lines.some((line) => line.includes("mock probe complete")));
    const started = await call(url, "/api/deploy", { method: "POST", cookie, body });
    assert.equal(started.response.status, 202);
    assert.deepEqual(started.result.enabled, ["direct"]);
    assert.equal(started.result.subscriptionUrl, "");
    let job;
    for (let i = 0; i < 100; i++) {
      const result = await call(url, "/api/jobs/" + started.result.id, { cookie });
      assert.equal(result.response.status, 200); job = result.result;
      if (job.state !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(job.state, "completed", JSON.stringify(job.lines));
    assert.match(job.subscriptionYaml, /simulated-client/);
    assert.match(job.subscriptionYaml, /simulated-client-password-123/);
    assert.ok(job.lines.some((line) => line.includes("mock remote output: [已隐藏]")));
    assert.ok(!job.lines.join("\n").includes(password));
    assert.ok(!job.lines.join("\n").includes(username));
    const captured = (await readFile(capture, "utf8")).trim().split("\n");
    const sent = JSON.parse(captured[0]);
    assert.deepEqual(sent.args.slice(-2), ["root@simulation.invalid", "bash -s"]);
    assert.match(sent.script, /sing-box check -c "\$CONFIG_TMP"/);
    assert.match(sent.script, /mv -f "\$CONFIG_TMP" "\$CONFIG_PATH"/);
    assert.ok(!sent.script.includes(password));
    assert.ok(!sent.script.includes(username));
    const competing = await Promise.all([slowPost(url, "/api/deploy", body, cookie), slowPost(url, "/api/deploy", body, cookie)]);
    assert.deepEqual(competing.map((item) => item.response.status).sort(), [202, 409]);
    for (const item of competing) {
      if (item.response.status !== 202) continue;
      for (let i = 0; i < 100; i++) {
        const result = await call(url, "/api/jobs/" + item.result.id, { cookie });
        if (result.result.state !== "running") { assert.equal(result.result.state, "completed"); break; }
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (i === 99) assert.fail("concurrent deployment did not finish");
      }
    }
    assert.equal((await readFile(capture, "utf8")).trim().split("\n").length, 2, "only one of the competing deployment scripts should run");
    const failureBody = { ...body, server: { ...body.server, host: "failure.invalid" } };
    const failureStart = await call(url, "/api/deploy", { method: "POST", cookie, body: failureBody });
    assert.equal(failureStart.response.status, 202);
    let failedJob;
    for (let i = 0; i < 100; i++) {
      const result = await call(url, "/api/jobs/" + failureStart.result.id, { cookie });
      failedJob = result.result;
      if (failedJob.state !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (i === 99) assert.fail("simulated failing deployment did not finish");
    }
    assert.equal(failedJob.state, "failed");
    assert.ok(failedJob.lines.some((line) => line.includes("exit=7")));
    const retry = await call(url, "/api/deploy", { method: "POST", cookie, body });
    assert.equal(retry.response.status, 202, "a failed deployment must release the single-job lock");
    let retriedJob;
    for (let i = 0; i < 100; i++) {
      const result = await call(url, "/api/jobs/" + retry.result.id, { cookie });
      retriedJob = result.result;
      if (retriedJob.state !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (i === 99) assert.fail("retry deployment did not finish");
    }
    assert.equal(retriedJob.state, "completed");
    assert.equal((await readFile(capture, "utf8")).trim().split("\n").length, 4);
    await stopPanel(proc); proc = null;
    proc = startPanel(panelPort, dataDir, shim, capture, password, { EGRESSDECK_CF_FAIL: "1" });
    await waitReady(proc, url);
    const partialLogin = await call(url, "/api/login", { method: "POST", body: { username: "panel-user", password: "local-panel-password-123" } });
    assert.equal(partialLogin.response.status, 200);
    const partialCookie = (partialLogin.response.headers.get("set-cookie") || "").split(";")[0];
    const partialStart = await call(url, "/api/deploy", { method: "POST", cookie: partialCookie, body: cfBody });
    assert.equal(partialStart.response.status, 202);
    let partialJob;
    for (let i = 0; i < 100; i++) {
      partialJob = (await call(url, "/api/jobs/" + partialStart.result.id, { cookie: partialCookie })).result;
      if (partialJob.state !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (i === 99) assert.fail("partial Cloudflare deployment did not finish");
    }
    assert.equal(partialJob.state, "partial");
    assert.ok(partialJob.lines.some((line) => line.includes("远端已部署")));
    assert.ok(partialJob.lines.some((line) => line.includes("Cloudflare DNS 更新失败")));
    const kills = path.join(root, "kills.log");
    await stopPanel(proc); proc = null;
    proc = startPanel(panelPort, dataDir, shim, capture, password, { PANEL_JOB_TIMEOUT_MS: "1000", EGRESSDECK_HANG: "1", EGRESSDECK_NOISY: "1", EGRESSDECK_KILLS: kills });
    await waitReady(proc, url);
    const timeoutLogin = await call(url, "/api/login", { method: "POST", body: { username: "panel-user", password: "local-panel-password-123" } });
    assert.equal(timeoutLogin.response.status, 200);
    const timeoutCookie = (timeoutLogin.response.headers.get("set-cookie") || "").split(";")[0];
    const noisyProbeStart = await call(url, "/api/test", { method: "POST", cookie: timeoutCookie, body });
    assert.equal(noisyProbeStart.response.status, 202);
    let noisyProbeJob;
    for (let i = 0; i < 100; i++) {
      noisyProbeJob = (await call(url, "/api/jobs/" + noisyProbeStart.result.id, { cookie: timeoutCookie })).result;
      if (noisyProbeJob.state !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (i === 99) assert.fail("noisy probe did not finish");
    }
    assert.equal(noisyProbeJob.state, "completed");
    assert.ok(noisyProbeJob.lines.some((line) => line.includes("远程输出单行过长")));
    assert.ok(noisyProbeJob.lines.every((line) => line.length <= 4_000));
    assert.ok(Buffer.byteLength(noisyProbeJob.lines.join("\n")) <= 256 * 1024);
    const timeoutStart = await call(url, "/api/deploy", { method: "POST", cookie: timeoutCookie, body });
    assert.equal(timeoutStart.response.status, 202);
    let timeoutJob;
    for (let i = 0; i < 100; i++) {
      const result = await call(url, "/api/jobs/" + timeoutStart.result.id, { cookie: timeoutCookie });
      timeoutJob = result.result;
      if (timeoutJob.state !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (i === 99) assert.fail("timed out deployment did not finish");
    }
    assert.equal(timeoutJob.state, "failed");
    assert.ok(timeoutJob.lines.some((line) => line.includes("任务执行超时")));
    assert.match(await readFile(kills, "utf8"), /SIGTERM/);
    const afterTimeout = await call(url, "/api/deploy", { method: "POST", cookie: timeoutCookie, body });
    assert.equal(afterTimeout.response.status, 202, "timeout must release the single-job lock");
    assert.equal((await call(url, "/api/jobs/" + started.result.id)).response.status, 401);
    const logout = await call(url, "/api/logout", { method: "POST", cookie, body: {} });
    assert.equal(logout.response.status, 200);
    assert.equal((await call(url, "/api/me", { cookie })).response.status, 401);
  } finally {
    await stopPanel(proc).catch(() => proc?.child.kill("SIGKILL"));
    await rm(root, { recursive: true, force: true });
  }
});
