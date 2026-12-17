import { isIP } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
const fail = (message) => { throw new Error(message); };
function text(value, label, max = 256, min = 1) { if (typeof value !== "string" || value.length < min || value.length > max || value.includes("\n") || value.includes("\r") || value.includes("\0")) fail(label + "无效"); return value; }
function port(value, label, min = 1024) { const n = Number(value); if (!Number.isInteger(n) || n < min || n > 65535) fail(label + "须为 " + min + "–65535"); return n; }
function host(value, label) { text(value, label, 253); if (isIP(value)) return value; const parts = value.split("."); if (parts.some((p) => !p || p.length > 63 || p.startsWith("-") || p.endsWith("-") || !Array.from(p).every((c) => /[A-Za-z0-9-]/.test(c)))) fail(label + "不是有效 IP 或主机名"); return value; }
function username(value, label) { text(value, label, 64); if (value.startsWith("-") || !Array.from(value).every((c) => /[A-Za-z0-9_.-]/.test(c))) fail(label + "只允许字母、数字、点、下划线、连字符且不能以连字符开头"); return value; }
function inbound(tag, listenPort, u, p) { return { type: "socks", tag, listen: "0.0.0.0", listen_port: listenPort, users: [{ username: u, password: p }] }; }
function outbound(tag, type, server, serverPort, u = "", p = "") { const o = { type, tag, server, server_port: serverPort }; if (type === "socks") o.version = "5"; if (u) o.username = u; if (p) o.password = p; return o; }
function access(e, label, defaultPort, used) { const listenPort = port(e.listenPort ?? defaultPort, label + "监听端口", 1024); if (used.has(listenPort)) fail("各出口监听端口不能重复"); used.add(listenPort); return { listenPort, username: username(e.username, label + "用户名"), password: text(e.password, label + "密码", 512, 12) }; }
function yaml(value) { return JSON.stringify(String(value)); }
export function normalize(input) {
  if (!input || typeof input !== "object") fail("部署参数无效");
  const s = input.server || {}; const server = { host: host(s.host, "服务器地址"), port: port(s.port ?? 22, "SSH 端口", 1), user: username(s.user, "SSH 用户名"), keyPath: typeof s.keyPath === "string" ? s.keyPath.trim() : "" };
  const e = input.exits || {}; const used = new Set(); const ins = []; const outs = [{ type: "direct", tag: "direct" }]; const rules = []; const enabled = ["direct"]; const nodes = [];
  const add = (tag, name, type, entry, defaultPort, upstreamHost, upstreamPort, upUser = "", upPass = "") => { const a = access(entry, name + "连接", defaultPort, used); outs.push(outbound(tag, type, upstreamHost, upstreamPort, upUser, upPass)); ins.push(inbound(tag + "-in", a.listenPort, a.username, a.password)); rules.push({ inbound: [tag + "-in"], outbound: tag }); enabled.push(tag); nodes.push({ name, type: "socks5", server: server.host, ...a }); };
  const direct = access(e.direct || {}, "原生出口连接", 1080, used); ins.push(inbound("direct-in", direct.listenPort, direct.username, direct.password)); rules.push({ inbound: ["direct-in"], outbound: "direct" }); nodes.push({ name: "原生出口", type: "socks5", server: server.host, ...direct });
  if (e.warp?.enabled) add("warp", "WARP出口", "socks", e.warp, 1081, "127.0.0.1", port(e.warp.localPort ?? 40000, "WARP 本地代理端口", 1));
  if (e.vpngate?.enabled) add("vpngate", "VPNGate出口", "socks", e.vpngate, 1084, "127.0.0.1", 7928);
  if (e.residential?.enabled) { const kind = e.residential.protocol === "http" ? "http" : "socks"; const h = host(e.residential.host, "住宅代理地址"); const p = port(e.residential.port, "住宅代理端口", 1); const u = e.residential.upstreamUsername ? text(e.residential.upstreamUsername, "住宅上游用户名", 128) : ""; const pw = e.residential.upstreamPassword ? text(e.residential.upstreamPassword, "住宅上游密码", 512) : ""; if (Boolean(u) !== Boolean(pw)) fail("住宅上游用户名和密码需同时填写"); add("residential", "住宅出口", kind, e.residential, 1082, h, p, u, pw); }
  if (e.chain?.enabled) { const kind = e.chain.protocol === "http" ? "http" : "socks"; const u = e.chain.upstreamUsername ? text(e.chain.upstreamUsername, "链式代理用户名", 128) : ""; const pw = e.chain.upstreamPassword ? text(e.chain.upstreamPassword, "链式代理密码", 512) : ""; if (Boolean(u) !== Boolean(pw)) fail("链式代理用户名和密码需同时填写"); add("chain", "链式出口", kind, e.chain, 1083, host(e.chain.host, "链式代理地址"), port(e.chain.port, "链式代理端口", 1), u, pw); }
  let certificate = null; let client = null; let cfMeta = null; const cf = input.cloudflare || {};
  if (cf.enabled) {
    const domain = host(cf.domain, "CF 中转域名"); const zone = host(cf.zone, "Cloudflare Zone 域名"); if (!domain.includes(".") || isIP(domain) || !(domain === zone || domain.endsWith("." + zone))) fail("CF 中转域名必须属于所填 Zone");
    const email = text(cf.email, "证书邮箱", 254); if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/.test(email)) fail("证书邮箱格式无效"); const apiToken = text(cf.apiToken, "Cloudflare API Token", 512, 20); const originIp = host(cf.originIp, "源站 IPv4"); if (isIP(originIp) !== 4) fail("源站需要 IPv4 地址");
    const egress = ["direct", "warp", "vpngate", "residential", "chain"].includes(cf.egress) ? cf.egress : "direct"; if (!outs.some((o) => o.tag === egress)) fail("CF 中转出口尚未启用");
    const uuid = cf.uuid || randomUUID(); const chunks = uuid.split("-"); if (chunks.length !== 5 || chunks.map((x) => x.length).join("-") !== "8-4-4-4-12" || !chunks.every((x) => /^[a-f0-9]+$/i.test(x))) fail("VLESS UUID 格式无效");
    const wsPath = cf.wsPath || "/ws-" + randomUUID(); if (!wsPath.startsWith("/") || wsPath.includes("..") || !Array.from(wsPath).every((c) => /[A-Za-z0-9/_-]/.test(c))) fail("WebSocket 路径格式无效");
    ins.push({ type: "vless", tag: "cf-in", listen: "127.0.0.1", listen_port: 10000, users: [{ uuid }], transport: { type: "ws", path: wsPath } }); rules.unshift({ inbound: ["cf-in"], outbound: egress });
    certificate = { domain, zone, email, apiToken, originIp, wsPath }; cfMeta = { domain, uuid, wsPath, egress }; client = "vless://" + uuid + "@" + domain + ":443?encryption=none&security=tls&sni=" + domain + "&type=ws&host=" + domain + "&path=" + encodeURIComponent(wsPath) + "#CF-" + egress;
  }
  const token = randomBytes(24).toString("hex"); const proxies = nodes.map((n) => ({ name: n.name, type: "socks5", server: n.server, port: n.listenPort, username: n.username, password: n.password }));
  if (cfMeta) proxies.push({ name: "CF中转-" + cfMeta.egress, type: "vless", server: cfMeta.domain, port: 443, uuid: cfMeta.uuid, tls: true, servername: cfMeta.domain, network: "ws", wsPath: cfMeta.wsPath, host: cfMeta.domain });
  const subLines = ["mixed-port: 7890", "allow-lan: false", "mode: rule", "log-level: info", "proxies:"];
  for (const p of proxies) { subLines.push("  - name: " + yaml(p.name), "    type: " + p.type, "    server: " + yaml(p.server), "    port: " + p.port); if (p.type === "socks5") { subLines.push("    username: " + yaml(p.username), "    password: " + yaml(p.password), "    udp: true"); } else { subLines.push("    uuid: " + yaml(p.uuid), "    tls: true", "    servername: " + yaml(p.servername), "    network: ws", "    ws-opts:", "      path: " + yaml(p.wsPath), "      headers:", "        Host: " + yaml(p.host)); } }
  const groupNames = proxies.map((p) => p.name); subLines.push("proxy-groups:", "  - name: " + yaml("选择出口"), "    type: select", "    proxies:", ...groupNames.map((name) => "      - " + yaml(name)), "rules:", "  - MATCH,选择出口");
  const subscription = { token, yaml: subLines.join("\n") + "\n", url: cfMeta ? "https://" + cfMeta.domain + "/sub/" + token + ".yaml" : "" };
  return { server, config: { log: { level: "info", timestamp: true }, inbounds: ins, outbounds: outs, route: { rules, final: "direct" } }, certificate, cfMeta, client, subscription, enabled };
}
