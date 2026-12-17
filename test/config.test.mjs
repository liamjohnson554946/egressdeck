import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { normalize } from "../src/config.mjs";
import { buildScript } from "../src/remote.mjs";

function input(overrides = {}) {
  return {
    server: { host: "203.0.113.10", port: 22, user: "root", keyPath: "" },
    exits: {
      direct: { listenPort: 1080, username: "direct", password: "direct-password-123" },
      warp: { enabled: false, listenPort: 1081, localPort: 40000, username: "warp", password: "warp-password-123" },
      vpngate: { enabled: false, listenPort: 1084, username: "vpngate", password: "vpngate-password-123" },
      residential: { enabled: false, protocol: "socks", host: "res.example.net", port: 1080, listenPort: 1082, username: "residential", password: "residential-password-123" },
      chain: { enabled: false, protocol: "socks", host: "proxy.example.net", port: 1080, listenPort: 1083, username: "chain", password: "chain-password-123" },
    },
    cloudflare: { enabled: false },
    ...overrides,
  };
}

test("defaults allow standard SSH port 22 and produce direct SOCKS ingress", () => {
  const d = normalize(input());
  assert.equal(d.server.port, 22);
  assert.deepEqual(d.enabled, ["direct"]);
  assert.equal(d.config.inbounds[0].listen_port, 1080);
});

test("rejects SSH usernames that resemble command-line options", () => {
  const i = input(); i.server.user = "-oProxyCommand=unsafe";
  assert.throws(() => normalize(i), /不能以连字符开头/);
});

test("embedded browser script parses as JavaScript", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, "expected an inline application script");
  assert.doesNotThrow(() => new Script(match[1]));
});

test("enables WARP, VPNGate, residential and chained outbounds", () => {
  const i = input();
  i.exits.warp.enabled = true; i.exits.vpngate.enabled = true;
  i.exits.residential.enabled = true; i.exits.residential.protocol = "http"; i.exits.residential.port = 443;
  i.exits.chain.enabled = true; i.exits.chain.protocol = "socks"; i.exits.chain.port = 443;
  const d = normalize(i);
  assert.deepEqual(d.enabled, ["direct", "warp", "vpngate", "residential", "chain"]);
  assert.equal(d.config.outbounds.find((o) => o.tag === "residential").type, "http");
  assert.equal(d.config.outbounds.find((o) => o.tag === "chain").server_port, 443);
});

test("rejects duplicate and privileged public listener ports", () => {
  const i = input(); i.exits.warp.enabled = true; i.exits.warp.listenPort = 1080;
  assert.throws(() => normalize(i), /不能重复/);
  const j = input(); j.exits.direct.listenPort = 443;
  assert.throws(() => normalize(j), /1024/);
});

test("builds Cloudflare VLESS, certificate metadata and Mihomo subscription", () => {
  const i = input({ cloudflare: { enabled: true, domain: "edge.example.com", zone: "example.com", originIp: "203.0.113.10", email: "admin@example.com", apiToken: "cf-test-token-abcdefghijklmnop", egress: "direct", wsPath: "/ws-test" } });
  const d = normalize(i);
  assert.equal(d.certificate.domain, "edge.example.com");
  assert.ok(d.client.startsWith("vless://"));
  assert.match(d.subscription.yaml, /proxy-groups:/);
  assert.match(d.subscription.yaml, /edge\.example\.com/);
  assert.ok(d.subscription.url.startsWith("https://edge.example.com/sub/"));
});

test("rejects unconfigured CF egress, invalid certificate email and expired port ranges", () => {
  const i = input(); i.cloudflare = { enabled: true, domain: "edge.example.com", zone: "example.com", originIp: "203.0.113.10", email: "bad-email", apiToken: "cf-test-token-abcdefghijklmnop", egress: "warp" };
  assert.throws(() => normalize(i), /证书邮箱/);
  i.cloudflare.email = "admin@example.com"; assert.throws(() => normalize(i), /尚未启用/);
  i.server.port = 65536; assert.throws(() => normalize(i), /SSH 端口/);
});

test("deployment script uses CF email without exposing API token or email literally", () => {
  const email = "admin@example.com"; const token = "cf-test-token-abcdefghijklmnop";
  const d = normalize(input({ cloudflare: { enabled: true, domain: "edge.example.com", zone: "example.com", originIp: "203.0.113.10", email, apiToken: token, egress: "direct", wsPath: "/ws-test" } }));
  const script = buildScript(d);
  assert.match(script, /--email \"\$EMAIL\"/);
  assert.ok(!script.includes(email)); assert.ok(!script.includes(token));
  assert.ok(script.includes("chmod 0600 /etc/sing-box/config.json"));
  assert.ok(script.includes("sing-box check -c /etc/sing-box/config.json"));
});
