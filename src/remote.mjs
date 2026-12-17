import { spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
export function collectSecretValues(value) {
  const values = new Set(); const secretKey = /(?:password|token|secret|private.?key)/i;
  const visit = (item, key = "") => {
    if (Array.isArray(item)) { for (const child of item) visit(child, key); return; }
    if (item && typeof item === "object") { for (const [childKey, child] of Object.entries(item)) visit(child, childKey); return; }
    if (typeof item === "string" && item && (secretKey.test(key) || (/username/i.test(key) && item.length >= 3))) values.add(item);
  };
  visit(value); return [...values].sort((a, b) => b.length - a.length);
}
export function redactSecrets(line, secrets = []) {
  return [...new Set(secrets.filter((value) => typeof value === "string" && value))].sort((a, b) => b.length - a.length).reduce((text, secret) => text.split(secret).join("[已隐藏]"), line);
}
const b64 = (value) => Buffer.from(value, "utf8").toString("base64");
export function buildScript(d) {
  const cfg64 = b64(JSON.stringify(d.config)); const sub64 = b64(d.subscription.yaml); const cf = d.certificate; const warp = d.enabled.includes("warp"); const vpngate = d.enabled.includes("vpngate");
  const lines = ["set -Eeuo pipefail", "export DEBIAN_FRONTEND=noninteractive", "[ $(id -u) -eq 0 ] || { echo root-login-required >&2; exit 20; }", ". /etc/os-release", "case ${ID:-} in debian|ubuntu) ;; *) echo unsupported-os >&2; exit 21 ;; esac", "ARCH=$(dpkg --print-architecture)", "case $ARCH in amd64|arm64) ;; *) echo unsupported-architecture >&2; exit 22 ;; esac", "apt-get update", "apt-get install -y ca-certificates curl gnupg", "install -d -m 0755 /etc/apt/keyrings", "curl -fsSL https://sing-box.app/gpg.key -o /etc/apt/keyrings/sagernet.asc", "chmod a+r /etc/apt/keyrings/sagernet.asc", "printf \"deb [arch=%s signed-by=/etc/apt/keyrings/sagernet.asc] https://deb.sagernet.org/ * *\\n\" $ARCH > /etc/apt/sources.list.d/sagernet.list"];
  if (warp) lines.push("curl -fsSL https://pkg.cloudflareclient.com/pubkey.gpg | gpg --dearmor --yes -o /usr/share/keyrings/cloudflare-warp-archive-keyring.gpg", "chmod a+r /usr/share/keyrings/cloudflare-warp-archive-keyring.gpg", "CODENAME=$(. /etc/os-release; printf %s ${VERSION_CODENAME:-})", "[ -n $CODENAME ] || { echo missing-os-codename >&2; exit 23; }", "printf \"deb [signed-by=/usr/share/keyrings/cloudflare-warp-archive-keyring.gpg] https://pkg.cloudflareclient.com/ %s main\\n\" $CODENAME > /etc/apt/sources.list.d/cloudflare-client.list");
  if (vpngate) lines.push("apt-get update", "apt-get install -y docker.io"); else lines.push("apt-get update");
  if (cf && warp) lines.push("apt-get install -y sing-box nginx certbot python3-certbot-dns-cloudflare cloudflare-warp"); else if (cf) lines.push("apt-get install -y sing-box nginx certbot python3-certbot-dns-cloudflare"); else if (warp) lines.push("apt-get install -y sing-box cloudflare-warp"); else lines.push("apt-get install -y sing-box");
  if (warp) { const warpPort = d.config.outbounds.find((x) => x.tag === "warp")?.server_port ?? 40000; lines.push("systemctl enable --now warp-svc", "warp-cli --accept-tos registration new >/dev/null 2>&1 || true", "warp-cli mode proxy", "warp-cli proxy port " + warpPort, "warp-cli connect", "for n in $(seq 1 30); do warp-cli status 2>/dev/null | grep -Eqi '(^|[^[:alpha:]])connected([^[:alpha:]]|$)' && break; sleep 2; done", "warp-cli status | grep -Eqi '(^|[^[:alpha:]])connected([^[:alpha:]]|$)' || { echo warp-not-connected >&2; exit 24; }"); }
  if (vpngate) lines.push("systemctl enable --now docker", "test -c /dev/net/tun || { echo tun-device-missing >&2; exit 25; }", "install -d -m 0700 /opt/aimilivpn/data", "docker pull ghcr.io/openmili/aimili-vpngate:2.1", "docker rm -f aimilivpn-egress >/dev/null 2>&1 || true", "docker run -d --name aimilivpn-egress --restart unless-stopped --network host --cap-drop ALL --cap-add NET_ADMIN --cap-add NET_RAW --security-opt no-new-privileges:true --device /dev/net/tun:/dev/net/tun -e DEPLOYMENT_MODE=docker -e VPNGATE_DATA_DIR=/data -e UI_HOST=127.0.0.1 -e UI_PORT=18787 -e LOCAL_PROXY_HOST=127.0.0.1 -e LOCAL_PROXY_PORT=7928 -v /opt/aimilivpn/data:/data ghcr.io/openmili/aimili-vpngate:2.1");
  if (cf) {
    const tokenFile64 = b64("dns_cloudflare_api_token = " + cf.apiToken + "\n");
    const nginx = ["server {", "  listen 443 ssl;", "  server_name " + cf.domain + ";", "  ssl_certificate /etc/letsencrypt/live/" + cf.domain + "/fullchain.pem;", "  ssl_certificate_key /etc/letsencrypt/live/" + cf.domain + "/privkey.pem;", "  ssl_protocols TLSv1.2 TLSv1.3;", "  location = /sub/" + d.subscription.token + ".yaml {", "    alias /var/lib/proxy-egress-panel/subscription.yaml;", "    access_log off;", "    default_type application/yaml;", "    add_header Cache-Control no-store always;", "    add_header Cloudflare-CDN-Cache-Control no-store always;", "    add_header X-Content-Type-Options nosniff always;", "  }", "  location " + cf.wsPath + " {", "    proxy_pass http://127.0.0.1:10000;", "    proxy_http_version 1.1;", "    proxy_set_header Upgrade $http_upgrade;", "    proxy_set_header Connection upgrade;", "    proxy_set_header Host $host;", "    proxy_read_timeout 3600s;", "  }", "  location / { return 404; }", "}", ""];
    lines.push("TOKEN_FILE_B64=" + tokenFile64, "EMAIL_B64=" + b64(cf.email), "EMAIL=$(printf %s \"$EMAIL_B64\" | base64 -d)", "install -d -m 0700 /root/.secrets", "printf %s $TOKEN_FILE_B64 | base64 -d > /root/.secrets/cloudflare.ini", "chmod 0600 /root/.secrets/cloudflare.ini", "certbot certonly --non-interactive --agree-tos --email \"$EMAIL\" --dns-cloudflare --dns-cloudflare-credentials /root/.secrets/cloudflare.ini --dns-cloudflare-propagation-seconds 30 -d " + cf.domain, "unset TOKEN_FILE_B64 EMAIL_B64 EMAIL", "install -d -m 0755 /etc/nginx/sites-available /var/lib/proxy-egress-panel", "NGINX_B64=" + b64(nginx.join("\n")), "printf %s $NGINX_B64 | base64 -d > /etc/nginx/sites-available/proxy-egress-panel", "ln -sfn /etc/nginx/sites-available/proxy-egress-panel /etc/nginx/sites-enabled/proxy-egress-panel", "nginx -t", "systemctl enable --now nginx");
  }
  lines.push("install -d -m 0750 /etc/sing-box /var/lib/proxy-egress-panel", "CONFIG_PATH=/etc/sing-box/config.json", "CONFIG_TMP=\"$CONFIG_PATH.tmp.$$\"", "CONFIG_BACKUP=\"\"", "if [ -f $CONFIG_PATH ]; then CONFIG_BACKUP=\"$CONFIG_PATH.backup.$(date +%s)\"; cp -a $CONFIG_PATH $CONFIG_BACKUP; fi", "CONFIG_B64=" + cfg64, "printf %s $CONFIG_B64 | base64 -d > $CONFIG_TMP", "unset CONFIG_B64", "chmod 0600 $CONFIG_TMP", "sing-box check -c $CONFIG_TMP", "mv -f $CONFIG_TMP $CONFIG_PATH", "SINGBOX_SUB_B64=" + sub64, "printf %s $SINGBOX_SUB_B64 | base64 -d > /var/lib/proxy-egress-panel/subscription.yaml", "unset SINGBOX_SUB_B64", "chmod 0600 /var/lib/proxy-egress-panel/subscription.yaml", "systemctl enable sing-box", "if ! systemctl restart sing-box || ! systemctl is-active --quiet sing-box; then journalctl -u sing-box -n 40 --no-pager; if [ -n $CONFIG_BACKUP ] && [ -f $CONFIG_BACKUP ]; then cp -f $CONFIG_BACKUP $CONFIG_PATH; systemctl restart sing-box || true; fi; exit 26; fi");
  if (cf) lines.push("chown root:www-data /var/lib/proxy-egress-panel /var/lib/proxy-egress-panel/subscription.yaml", "chmod 0750 /var/lib/proxy-egress-panel", "chmod 0640 /var/lib/proxy-egress-panel/subscription.yaml", "install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy", "printf %s IyEvYmluL3NoCnN5c3RlbWN0bCByZWxvYWQgbmdpbngK | base64 -d > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh", "chmod 0700 /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh", "systemctl reload nginx");
  lines.push("if command -v ufw >/dev/null 2>&1 && ufw status | grep -q '^Status: active$'; then");
  for (const x of d.config.inbounds.filter((x) => x.listen !== "127.0.0.1")) { if (d.server.firewallSource) { lines.push("  ufw allow from " + d.server.firewallSource + " to any port " + x.listen_port + " proto tcp >/dev/null"); lines.push("  ufw allow from " + d.server.firewallSource + " to any port " + x.listen_port + " proto udp >/dev/null"); } else { lines.push("  echo 'UFW active: skipped public proxy port " + x.listen_port + "; set a firewall source allowlist before exposing it.' >&2"); } }
  if (cf) lines.push("  ufw allow 443/tcp >/dev/null");
  lines.push("fi", "echo deploy-complete", "systemctl --no-pager --plain status sing-box | head -n 6");
  return lines.join("\n") + "\n";
}
export async function sshArgs(server) {
  const args = ["-T", "-p", String(server.port), "-o", "BatchMode=yes", "-o", "ConnectTimeout=12", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2", "-o", "StrictHostKeyChecking=yes"];
  if (server.keyPath) { const dir = await realpath(path.join(os.homedir(), ".ssh")).catch(() => null); if (!dir) throw new Error("本机未找到 ~/.ssh 目录"); const candidate = server.keyPath.startsWith("~/") ? path.join(os.homedir(), server.keyPath.slice(2)) : server.keyPath; const key = await realpath(candidate).catch(() => null); if (!key || !(key === dir || key.startsWith(dir + path.sep))) throw new Error("SSH 私钥只能位于本机 ~/.ssh 目录内"); if (!(await stat(key)).isFile()) throw new Error("私钥路径须为普通文件"); args.push("-i", key, "-o", "IdentitiesOnly=yes"); }
  args.push(server.user + "@" + server.host, "bash -s"); return args;
}
export function startSsh(server, script, secrets, onLine) {
  return new Promise(async (resolve, reject) => { let args; try { args = await sshArgs(server); } catch (e) { reject(e); return; } const child = spawn("ssh", args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }); let buffer = "";
    const redact = (line) => redactSecrets(line, secrets);
    const emit = (chunk) => { buffer += chunk.toString("utf8"); const rows = buffer.split(/\r?\n/); buffer = rows.pop() || ""; for (const line of rows) onLine(redact(line)); };
    child.stdout.on("data", emit); child.stderr.on("data", emit); child.on("error", (e) => { onLine("SSH 错误：" + e.message); reject(e); });
    child.on("close", (code, signal) => { if (buffer) onLine(redact(buffer)); if (code === 0) resolve(); else reject(new Error("SSH 命令结束：exit=" + code + " signal=" + (signal || "none"))); }); child.stdin.end(script);
  });
}
export function startLocal(script, secrets, onLine) {
  if (process.platform === "win32") return Promise.reject(new Error("本机部署模式只支持 Linux VPS"));
  return new Promise((resolve, reject) => {
    const child = spawn("bash", ["-s"], { stdio: ["pipe", "pipe", "pipe"] }); let buffer = "";
    const redact = (line) => redactSecrets(line, secrets);
    const emit = (chunk) => { buffer += chunk.toString("utf8"); const rows = buffer.split(/\r?\n/); buffer = rows.pop() || ""; for (const line of rows) onLine(redact(line)); };
    child.stdout.on("data", emit); child.stderr.on("data", emit); child.on("error", (e) => { onLine("本机执行错误：" + e.message); reject(e); });
    child.on("close", (code, signal) => { if (buffer) onLine(redact(buffer)); if (code === 0) resolve(); else reject(new Error("本机部署命令结束：exit=" + code + " signal=" + (signal || "none"))); }); child.stdin.end(script);
  });
}
export function buildPanelBootstrap(repo) {
  return ["set -Eeuo pipefail", "TMP=$(mktemp)", "trap 'rm -f \"$TMP\"' EXIT", "curl -fsSL --proto =https --tlsv1.2 https://raw.githubusercontent.com/" + repo + "/main/install-panel.sh -o \"$TMP\"", "bash \"$TMP\" " + repo].join("\n") + "\n";
}
export function probeScript() { return "set -eu\n[ $(id -u) -eq 0 ]\nprintf \"OS=%s\\nARCH=%s\\n\" $(. /etc/os-release; echo ${ID:-unknown}) $(dpkg --print-architecture 2>/dev/null || uname -m)\n"; }
