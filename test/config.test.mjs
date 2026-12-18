import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { normalize } from "../src/config.mjs";
import { buildPanelBootstrap, buildScript } from "../src/remote.mjs";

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

test("rejects an IPv6 public server address while listeners are IPv4-only", () => {
  const i = input(); i.server.host = "2001:db8::10";
  assert.throws(() => normalize(i), /暂不支持 IPv6/);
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

test("rejects listener collisions with reserved local ports", () => {
  const warp = input(); warp.exits.warp.enabled = true; warp.exits.direct.listenPort = 40000;
  assert.throws(() => normalize(warp), /冲突/);
  const vpngate = input(); vpngate.exits.vpngate.enabled = true; vpngate.exits.direct.listenPort = 7928;
  assert.throws(() => normalize(vpngate), /冲突/);
  const cf = input({ cloudflare: { enabled: true, domain: "edge.example.com", zone: "example.com", originIp: "203.0.113.10", email: "admin@example.com", apiToken: "cf-test-token-abcdefghijklmnop", egress: "direct" } }); cf.exits.direct.listenPort = 10000;
  assert.throws(() => normalize(cf), /冲突/);
  const aimiliUi = input(); aimiliUi.exits.vpngate.enabled = true; aimiliUi.exits.direct.listenPort = 18787;
  assert.throws(() => normalize(aimiliUi), /冲突/);
  const panel = input(); panel.exits.direct.listenPort = 8780;
  assert.throws(() => normalize(panel, [[8780, "面板本机控制端口"]]), /不能重复/);
  const ssh = input(); ssh.server.port = 1080;
  assert.throws(() => normalize(ssh), /不能重复/);
  const cfWarp = input({ cloudflare: { enabled: true, domain: "edge.example.com", zone: "example.com", originIp: "203.0.113.10", email: "admin@example.com", apiToken: "cf-test-token-abcdefghijklmnop", egress: "warp" } }); cfWarp.exits.warp.enabled = true; cfWarp.exits.warp.localPort = 443;
  assert.throws(() => normalize(cfWarp), /冲突/);
});

test("uses the selected WARP proxy port in deployment and rejects malformed CIDR", () => {
  const i = input(); i.exits.warp.enabled = true; i.exits.warp.localPort = 41000;
  const script = buildScript(normalize(i));
  assert.ok(script.includes("warp-cli proxy port 41000"));
  assert.ok(!script.includes("warp-cli proxy port 40000"));
  const bad = input(); bad.server.firewallSource = "198.51.100.1/24/1";
  assert.throws(() => normalize(bad), /IPv4\/CIDR/);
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

test("rejects a root WebSocket path and unknown CF egress values", () => {
  const base = { enabled: true, domain: "edge.example.com", zone: "example.com", originIp: "203.0.113.10", email: "admin@example.com", apiToken: "cf-test-token-abcdefghijklmnop", egress: "direct" };
  assert.throws(() => normalize(input({ cloudflare: { ...base, wsPath: "/" } })), /根路径/);
  assert.throws(() => normalize(input({ cloudflare: { ...base, egress: "unknown" } })), /出口无效/);
});

test("deployment script uses CF email without exposing API token or email literally", () => {
  const email = "admin@example.com"; const token = "cf-test-token-abcdefghijklmnop";
  const d = normalize(input({ cloudflare: { enabled: true, domain: "edge.example.com", zone: "example.com", originIp: "203.0.113.10", email, apiToken: token, egress: "direct", wsPath: "/ws-test" } }));
  const script = buildScript(d);
  assert.match(script, /--email \"\$EMAIL\"/);
  assert.ok(!script.includes(email)); assert.ok(!script.includes(token));
  assert.ok(script.includes('chmod 0600 "$CONFIG_TMP"'));
  assert.ok(script.includes("sing-box check -c \"$CONFIG_TMP\""));
  assert.ok(script.includes("CONFIG_TMP=\"$CONFIG_PATH.tmp.$\$\""));
  assert.ok(script.includes("SUBSCRIPTION_TMP=\"$SUBSCRIPTION_PATH.tmp.$\$\""));
  assert.ok(script.includes("mv -f \"$CONFIG_TMP\" \"$CONFIG_PATH\""));
  assert.ok(script.includes("mv -f \"$SUBSCRIPTION_TMP\" \"$SUBSCRIPTION_PATH\""));
  assert.ok(script.includes('snapshot_path "$CONFIG_PATH" config'));
  assert.ok(script.includes('restore_path "$CONFIG_PATH" config'));
  assert.ok(script.includes('snapshot_path "$SUBSCRIPTION_PATH" subscription'));
  assert.ok(script.includes('snapshot_path "$SUBSCRIPTION_DIR" subscription-dir'));
  assert.ok(script.includes("restore_nginx_state"));
  assert.ok(script.includes("restore_docker_state"));
  assert.ok(script.includes("WARP_WAS_CONNECTED=0"));
  assert.ok(script.includes("WARP_STATUS_KNOWN=0"));
  assert.ok(script.includes("unmanaged-warp-state-unavailable"));
  assert.ok(script.includes("unmanaged-warp-status-unavailable"));
  assert.ok(script.includes("trap rollback_deploy EXIT"));
  assert.ok(script.includes("restore_singbox_state"));
  assert.ok(script.includes("SINGBOX_SERVICE_PRESENT=0"));
  const tempTrap = script.indexOf("trap 'rm -rf -- \"$TX_DIR\"' EXIT");
  const configSnapshot = script.indexOf('snapshot_path "$CONFIG_PATH" config');
  const certSnapshot = script.indexOf('snapshot_path "$CERT_RENEWAL_PATH" cert-renewal');
  const warpGuard = script.indexOf("unmanaged-warp-state-unavailable");
  const activeMarker = script.indexOf("ROLLBACK_ACTIVE=1");
  const rollbackTrap = script.indexOf("trap rollback_deploy EXIT");
  assert.ok(tempTrap >= 0 && configSnapshot >= 0 && tempTrap < configSnapshot);
  assert.ok(certSnapshot >= 0 && warpGuard >= 0 && activeMarker > certSnapshot && activeMarker > warpGuard && activeMarker < rollbackTrap);
  assert.ok(script.includes("flock -n 9"));
  assert.ok(script.includes("/root/.secrets/egressdeck-cloudflare.ini"));
  assert.ok(script.includes("/etc/letsencrypt/renewal-hooks/deploy/egressdeck-reload-nginx.sh"));
  assert.ok(script.includes('NGINX_MARKER="# EgressDeck managed: v1"'));
  assert.ok(script.includes("nginx_site_owned()"));
  assert.ok(script.includes("nginx_link_owned()"));
  assert.ok(script.includes("validate_nginx_target enable"));
  assert.ok(!script.includes("/root/.secrets/cloudflare.ini"));
  assert.ok(!script.includes("/etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh"));
  assert.ok(script.includes("systemctl --no-pager --plain status sing-box | head -n 6 || true"));
  const lock = script.indexOf("flock -n 9"); const apt = script.indexOf("apt-get update");
  assert.ok(lock >= 0 && lock < apt);
  const nginxMatch = script.match(/NGINX_B64=([A-Za-z0-9+/=]+)/);
  assert.ok(nginxMatch);
  const nginxText = Buffer.from(nginxMatch[1], "base64").toString("utf8");
  assert.match(nginxText, /access_log off;/);
  assert.match(nginxText, /# EgressDeck managed: v1/);
  assert.ok(script.indexOf("validate_nginx_target enable") < script.indexOf("certbot certonly"));
  const aimili = input(); aimili.exits.vpngate.enabled = true;
  const aimiliScript = buildScript(normalize(aimili));
  assert.ok(aimiliScript.includes("install -d -m 0700 /opt/aimilivpn/data"));
  assert.ok(aimiliScript.includes("--cap-drop ALL --cap-add NET_ADMIN --cap-add NET_RAW"));
  assert.ok(aimiliScript.includes("--security-opt no-new-privileges:true"));
  assert.ok(aimiliScript.includes('docker create --name "$VPNGATE_NEW_CONTAINER"'));
  assert.ok(aimiliScript.includes('docker rename "$VPNGATE_OLD_CONTAINER" aimilivpn-egress'));
});

test("WARP connectivity check requires a whole connected status word", () => {
  const i = input(); i.exits.warp.enabled = true;
  const script = buildScript(normalize(i));
  assert.ok(script.includes("grep -Eqi '(^|[^[:alpha:]])connected([^[:alpha:]]|$)'"));
  assert.ok(script.includes("grep -Eqi '(^|[^[:alpha:]])disconnected([^[:alpha:]]|$)'"));
  assert.ok(script.includes("WARP_WAS_CONNECTED=1"));
  assert.ok(script.includes("WARP_STATUS_KNOWN=1"));
  assert.ok(script.includes("unmanaged-warp-status-unavailable"));
  assert.ok(script.includes("warp-cli disconnect || true"));
  assert.ok(!script.includes("grep -qi connected"));
});

test("validates and quotes the panel bootstrap repository", () => {
  assert.throws(() => buildPanelBootstrap("owner/repo;touch /tmp/pwn"), /仓库标识无效/);
  const script = buildPanelBootstrap("owner/repo");
  assert.ok(script.includes('curl -fsSL --proto =https --tlsv1.2 "https://raw.githubusercontent.com/owner/repo/main/install-panel.sh"'));
  assert.ok(script.includes('bash "$TMP" "owner/repo"'));
});

test("limits UFW proxy rules to an explicit source allowlist", () => {
  const restricted = input(); restricted.server.firewallSource = "198.51.100.24/32";
  const restrictedScript = buildScript(normalize(restricted));
  assert.ok(restrictedScript.includes("ufw allow from 198.51.100.24/32 to any port 1080 proto tcp >/dev/null || echo 'UFW TCP rule failed; review firewall.' >&2"));
  const defaultScript = buildScript(normalize(input()));
  assert.ok(defaultScript.includes("UFW active: skipped public proxy port 1080"));
  assert.ok(defaultScript.includes("UFW inactive: proxy listeners still bind to all interfaces"));
  assert.ok(defaultScript.includes("UFW unavailable: proxy listeners still bind to all interfaces"));
  assert.ok(!defaultScript.includes("ufw allow 1080"));
});

test("removes stale Cloudflare subscription routes before transactional YAML commit", () => {
  const disabled = buildScript(normalize(input()));
  const routeRemoval = disabled.indexOf('rm -f -- "$NGINX_LINK" "$NGINX_SITE"');
  const subscriptionCommit = disabled.indexOf('mv -f "$SUBSCRIPTION_TMP" "$SUBSCRIPTION_PATH"');
  assert.ok(routeRemoval >= 0 && subscriptionCommit >= 0 && routeRemoval < subscriptionCommit);
  assert.ok(disabled.includes('rm -f -- "$CF_TOKEN_PATH" "$CF_HOOK_PATH"'));
  const disableGuard = disabled.indexOf("validate_nginx_target disable");
  assert.ok(disableGuard >= 0 && routeRemoval >= 0 && disableGuard < routeRemoval);
  assert.ok(disabled.includes("/root/.secrets/egressdeck-cloudflare.ini"));
  assert.ok(disabled.includes("egressdeck-reload-nginx.sh"));
  assert.ok(!disabled.includes("/root/.secrets/cloudflare.ini"));
  assert.ok(disabled.includes("old DNS records manually"));
  const cfInput = input({ cloudflare: { enabled: true, domain: "edge.example.com", zone: "example.com", originIp: "203.0.113.10", email: "admin@example.com", apiToken: "cf-test-token-abcdefghijklmnop", egress: "direct" } });
  const enabled = buildScript(normalize(cfInput));
  assert.ok(enabled.lastIndexOf("systemctl reload nginx") >= 0 && enabled.lastIndexOf("systemctl reload nginx") < enabled.indexOf('mv -f "$SUBSCRIPTION_TMP" "$SUBSCRIPTION_PATH"'), "reload revokes the old route before the new subscription commit");
});

test("stops legacy WARP and stages VPNGate before switching outbounds", () => {
  const script = buildScript(normalize(input()));
  const commit = script.indexOf("mv -f \"$CONFIG_TMP\" \"$CONFIG_PATH\"");
  const warpStop = script.indexOf("systemctl disable --now warp-svc");
  const dockerStop = script.indexOf("docker stop --time 5 aimilivpn-egress");
  assert.ok(warpStop >= 0 && warpStop < commit);
  assert.ok(dockerStop >= 0 && dockerStop < commit);
  assert.ok(script.includes("systemctl start warp-svc"));
  assert.ok(script.includes("WARP_WAS_CONNECTED"));
  assert.ok(script.includes("warp-cli disconnect || true"));
  assert.ok(script.includes("docker start aimilivpn-egress"));
  const committed = script.lastIndexOf("ROLLBACK_ACTIVE=0"); const newContainerCleanup = script.lastIndexOf("docker rm -f aimilivpn-egress");
  assert.ok(committed >= 0 && newContainerCleanup >= 0 && newContainerCleanup > committed);
  const selected = input(); selected.exits.vpngate.enabled = true;
  const selectedScript = buildScript(normalize(selected));
  assert.ok(selectedScript.includes('docker create --name "$VPNGATE_NEW_CONTAINER"'));
  assert.ok(selectedScript.includes('docker rename "$VPNGATE_NEW_CONTAINER" aimilivpn-egress'));
  assert.ok(selectedScript.includes('docker rename "$VPNGATE_OLD_CONTAINER" aimilivpn-egress'));
  assert.ok(selectedScript.indexOf('docker create --name "$VPNGATE_NEW_CONTAINER"') < selectedScript.indexOf("mv -f \"$CONFIG_TMP\" \"$CONFIG_PATH\""));
  const selectedCommitMarker = selectedScript.lastIndexOf("ROLLBACK_ACTIVE=0"); const oldContainerCleanup = selectedScript.lastIndexOf('docker rm -f "$VPNGATE_OLD_CONTAINER"');
  assert.ok(selectedCommitMarker >= 0 && oldContainerCleanup >= 0 && oldContainerCleanup > selectedCommitMarker);
});
