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
  const certRenewalPath = cf ? "/etc/letsencrypt/renewal/" + cf.domain + ".conf" : "";
  const certLivePath = cf ? "/etc/letsencrypt/live/" + cf.domain : "";
  const certArchivePath = cf ? "/etc/letsencrypt/archive/" + cf.domain : "";
  const transactionStart = [
    "command -v flock >/dev/null 2>&1 || { echo deploy-lock-unavailable >&2; exit 29; }",
    "install -d -m 0755 /run/lock",
    "LOCK_PATH=/run/lock/egressdeck-deploy.lock",
    "exec 9>\"$LOCK_PATH\"",
    "flock -n 9 || { echo deploy-lock-busy >&2; exit 29; }",
    "TX_DIR=$(mktemp -d /run/egressdeck-deploy.XXXXXX)",
    "trap 'rm -rf -- \"$TX_DIR\"' EXIT",
    "CONFIG_PATH=/etc/sing-box/config.json",
    "SUBSCRIPTION_DIR=/var/lib/proxy-egress-panel",
    "SUBSCRIPTION_PATH=\"$SUBSCRIPTION_DIR/subscription.yaml\"",
    "NGINX_SITE=/etc/nginx/sites-available/proxy-egress-panel",
    "NGINX_LINK=/etc/nginx/sites-enabled/proxy-egress-panel",
    "NGINX_MARKER=\"# EgressDeck managed: v1\"",
    "NGINX_SERVICE_PRESENT=0",
    "NGINX_WAS_ACTIVE=0",
    "NGINX_WAS_ENABLED=0",
    "DOCKER_SERVICE_PRESENT=0",
    "DOCKER_WAS_ACTIVE=0",
    "DOCKER_WAS_ENABLED=0",
    "SINGBOX_SERVICE_PRESENT=0",
    "SINGBOX_WAS_ACTIVE=0",
    "SINGBOX_WAS_ENABLED=0",
    "CF_TOKEN_PATH=/root/.secrets/egressdeck-cloudflare.ini",
    "CF_HOOK_PATH=/etc/letsencrypt/renewal-hooks/deploy/egressdeck-reload-nginx.sh",
    "CERT_RENEWAL_PATH=\"" + certRenewalPath + "\"",
    "CERT_LIVE_PATH=\"" + certLivePath + "\"",
    "CERT_ARCHIVE_PATH=\"" + certArchivePath + "\"",
    "CONFIG_TMP=\"$CONFIG_PATH.tmp.$$\"",
    "SUBSCRIPTION_TMP=\"$SUBSCRIPTION_PATH.tmp.$$\"",
    "WARP_SELECTED=" + (warp ? "1" : "0"),
    "VPNGATE_SELECTED=" + (vpngate ? "1" : "0"),
    "ROLLBACK_ACTIVE=0",
    "PREVIOUS_WARP_ENABLED=0",
    "WARP_SERVICE_PRESENT=0",
    "WARP_WAS_ACTIVE=0",
    "WARP_WAS_ENABLED=0",
    "WARP_WAS_CONNECTED=0",
    "WARP_STATUS_KNOWN=0",
    "WARP_STATUS_OUTPUT=\"\"",
    "WARP_PREVIOUS_PORT=\"\"",
    "VPNGATE_OLD_PRESENT=0",
    "VPNGATE_OLD_RUNNING=0",
    "VPNGATE_STOPPED=0",
    "VPNGATE_OLD_RENAMED=0",
    "VPNGATE_NEW_CREATED=0",
    "VPNGATE_NEW_ACTIVE=0",
    "VPNGATE_NEW_CONTAINER=\"aimilivpn-egress.new.$$\"",
    "VPNGATE_OLD_CONTAINER=\"aimilivpn-egress.rollback.$$\""
  ];
  const transactionHelpers = [
    "snapshot_path() {",
    "  local source=\"$1\" key=\"$2\";",
    "  if [ -e \"$source\" ] || [ -L \"$source\" ]; then cp -a -- \"$source\" \"$TX_DIR/$key\"; printf 1 > \"$TX_DIR/$key.exists\"; else printf 0 > \"$TX_DIR/$key.exists\"; fi",
    "}",
    "restore_path() {",
    "  local target=\"$1\" key=\"$2\"; rm -rf -- \"$target\" || true; if [ \"$(cat \"$TX_DIR/$key.exists\" 2>/dev/null || printf 0)\" = 1 ]; then mkdir -p -- \"$(dirname \"$target\")\" || true; cp -a -- \"$TX_DIR/$key\" \"$target\" || echo \"rollback failed: $target\" >&2; fi",
    "}",
    "nginx_site_owned() { [ -f \"$NGINX_SITE\" ] && [ ! -L \"$NGINX_SITE\" ] && grep -Fqx \"$NGINX_MARKER\" \"$NGINX_SITE\"; }",
    "nginx_link_owned() { [ -L \"$NGINX_LINK\" ] && [ \"$(readlink -f \"$NGINX_LINK\" 2>/dev/null || true)\" = \"$(readlink -f \"$NGINX_SITE\" 2>/dev/null || true)\" ]; }",
    "validate_nginx_target() { if [ \"$1\" = enable ]; then if [ -e \"$NGINX_SITE\" ] || [ -L \"$NGINX_SITE\" ]; then nginx_site_owned || { echo nginx-site-unmanaged >&2; return 30; }; fi; if [ -e \"$NGINX_LINK\" ] || [ -L \"$NGINX_LINK\" ]; then nginx_link_owned || { echo nginx-link-unmanaged >&2; return 30; }; fi; else if [ -e \"$NGINX_SITE\" ] || [ -L \"$NGINX_SITE\" ] || [ -e \"$NGINX_LINK\" ] || [ -L \"$NGINX_LINK\" ]; then nginx_site_owned && nginx_link_owned || { echo nginx-site-unmanaged >&2; return 30; }; fi; fi; }",
    "snapshot_path \"$CONFIG_PATH\" config",
    "snapshot_path \"$SUBSCRIPTION_DIR\" subscription-dir",
    "snapshot_path \"$SUBSCRIPTION_PATH\" subscription",
    "snapshot_path \"$NGINX_SITE\" nginx-site",
    "snapshot_path \"$NGINX_LINK\" nginx-link",
    "snapshot_path \"$CF_TOKEN_PATH\" cf-token",
    "snapshot_path \"$CF_HOOK_PATH\" cf-hook",
    "if command -v systemctl >/dev/null 2>&1 && systemctl cat nginx.service >/dev/null 2>&1; then NGINX_SERVICE_PRESENT=1; if systemctl is-active --quiet nginx; then NGINX_WAS_ACTIVE=1; fi; if systemctl is-enabled --quiet nginx; then NGINX_WAS_ENABLED=1; fi; fi",
    "if command -v systemctl >/dev/null 2>&1 && systemctl cat docker.service >/dev/null 2>&1; then DOCKER_SERVICE_PRESENT=1; if systemctl is-active --quiet docker; then DOCKER_WAS_ACTIVE=1; fi; if systemctl is-enabled --quiet docker; then DOCKER_WAS_ENABLED=1; fi; fi",
    "if [ -n \"$CERT_RENEWAL_PATH\" ]; then snapshot_path \"$CERT_RENEWAL_PATH\" cert-renewal; snapshot_path \"$CERT_LIVE_PATH\" cert-live; snapshot_path \"$CERT_ARCHIVE_PATH\" cert-archive; fi",
    "if [ -f \"$CONFIG_PATH\" ] && grep -Eq '\"tag\"[[:space:]]*:[[:space:]]*\"warp\"' \"$CONFIG_PATH\"; then PREVIOUS_WARP_ENABLED=1; fi",
    "if [ -f \"$CONFIG_PATH\" ] && [ \"$PREVIOUS_WARP_ENABLED\" -eq 1 ]; then WARP_PREVIOUS_PORT=$(sed -nE 's/.*\"tag\"[[:space:]]*:[[:space:]]*\"warp\"[^}]*\"server_port\"[[:space:]]*:[[:space:]]*([0-9]+).*/\\1/p' \"$CONFIG_PATH\" | head -n 1 || true); fi",
    "if command -v systemctl >/dev/null 2>&1 && systemctl cat warp-svc.service >/dev/null 2>&1; then WARP_SERVICE_PRESENT=1; if systemctl is-active --quiet warp-svc; then WARP_WAS_ACTIVE=1; fi; if systemctl is-enabled --quiet warp-svc; then WARP_WAS_ENABLED=1; fi; fi",
    "if [ -z \"$WARP_PREVIOUS_PORT\" ] && command -v warp-cli >/dev/null 2>&1; then WARP_PREVIOUS_PORT=$(warp-cli settings 2>/dev/null | sed -nE 's/^[[:space:]]*[Pp]roxy[[:space:]]+port[^0-9]*([0-9]+).*/\\1/p' | head -n 1 || true); fi",
    "if command -v warp-cli >/dev/null 2>&1; then WARP_STATUS_OUTPUT=$(warp-cli status 2>/dev/null || true); if printf '%s\\n' \"$WARP_STATUS_OUTPUT\" | grep -Eqi '(^|[^[:alpha:]])connected([^[:alpha:]]|$)'; then WARP_WAS_CONNECTED=1; WARP_STATUS_KNOWN=1; elif printf '%s\\n' \"$WARP_STATUS_OUTPUT\" | grep -Eqi '(^|[^[:alpha:]])disconnected([^[:alpha:]]|$)'; then WARP_STATUS_KNOWN=1; fi; fi",
    "if [ \"$WARP_SERVICE_PRESENT\" -eq 1 ] && { [ \"$PREVIOUS_WARP_ENABLED\" -eq 1 ] || [ \"$WARP_SELECTED\" -eq 1 ]; } && [ -z \"$WARP_PREVIOUS_PORT\" ]; then echo unmanaged-warp-state-unavailable >&2; exit 28; fi",
    "if [ \"$WARP_SERVICE_PRESENT\" -eq 1 ] && [ \"$WARP_WAS_ACTIVE\" -eq 1 ] && { [ \"$PREVIOUS_WARP_ENABLED\" -eq 1 ] || [ \"$WARP_SELECTED\" -eq 1 ]; } && [ \"$WARP_STATUS_KNOWN\" -eq 0 ]; then echo unmanaged-warp-status-unavailable >&2; exit 28; fi",
    "if command -v docker >/dev/null 2>&1 && docker inspect aimilivpn-egress >/dev/null 2>&1; then VPNGATE_OLD_PRESENT=1; if [ \"$(docker inspect -f '{{.State.Running}}' aimilivpn-egress 2>/dev/null || true)\" = true ]; then VPNGATE_OLD_RUNNING=1; fi; fi",
    "if command -v systemctl >/dev/null 2>&1 && systemctl cat sing-box.service >/dev/null 2>&1; then SINGBOX_SERVICE_PRESENT=1; if systemctl is-active --quiet sing-box; then SINGBOX_WAS_ACTIVE=1; fi; if systemctl is-enabled --quiet sing-box; then SINGBOX_WAS_ENABLED=1; fi; fi",
    "ROLLBACK_ACTIVE=1",
    "restore_warp_state() {",
    "  if [ \"$WARP_SERVICE_PRESENT\" -eq 1 ]; then",
    "    if [ \"$WARP_WAS_ENABLED\" -eq 1 ]; then systemctl enable warp-svc || echo 'WARP service enable rollback failed' >&2; else systemctl disable warp-svc || echo 'WARP service disable rollback failed' >&2; fi",
    "    if [ -n \"$WARP_PREVIOUS_PORT\" ] && command -v warp-cli >/dev/null 2>&1; then systemctl start warp-svc || echo 'WARP service start for port rollback failed' >&2; warp-cli mode proxy || echo 'WARP mode rollback failed' >&2; warp-cli proxy port \"$WARP_PREVIOUS_PORT\" || echo 'WARP port rollback failed' >&2; fi; if [ \"$WARP_WAS_ACTIVE\" -eq 1 ]; then systemctl start warp-svc || echo 'WARP service start rollback failed' >&2; if [ \"$WARP_WAS_CONNECTED\" -eq 1 ]; then warp-cli connect || echo 'WARP connection rollback failed' >&2; else warp-cli disconnect || true; fi; else if command -v warp-cli >/dev/null 2>&1; then warp-cli disconnect || true; fi; systemctl stop warp-svc || true; fi",
    "  elif [ \"$WARP_SELECTED\" -eq 1 ]; then systemctl disable --now warp-svc >/dev/null 2>&1 || true; fi",
    "}",
    "restore_nginx_state() {",
    "  if [ \"$NGINX_SERVICE_PRESENT\" -eq 1 ]; then if [ \"$NGINX_WAS_ENABLED\" -eq 1 ]; then systemctl enable nginx || echo 'Nginx enable rollback failed' >&2; else systemctl disable nginx || echo 'Nginx disable rollback failed' >&2; fi; if [ \"$NGINX_WAS_ACTIVE\" -eq 1 ]; then if nginx -t >/dev/null 2>&1; then if systemctl is-active --quiet nginx; then systemctl reload nginx || echo 'Nginx reload rollback failed' >&2; else systemctl start nginx || echo 'Nginx start rollback failed' >&2; fi; else echo 'Nginx config rollback validation failed' >&2; fi; else systemctl stop nginx || true; fi",
    "  else systemctl disable --now nginx >/dev/null 2>&1 || true; fi",
    "}",
    "restore_docker_state() {",
    "  if [ \"$DOCKER_SERVICE_PRESENT\" -eq 1 ]; then if [ \"$DOCKER_WAS_ENABLED\" -eq 1 ]; then systemctl enable docker || echo 'Docker enable rollback failed' >&2; else systemctl disable docker || echo 'Docker disable rollback failed' >&2; fi; if [ \"$DOCKER_WAS_ACTIVE\" -eq 1 ]; then systemctl start docker || echo 'Docker start rollback failed' >&2; else systemctl stop docker || true; fi",
    "  elif [ \"$VPNGATE_SELECTED\" -eq 1 ]; then systemctl disable --now docker >/dev/null 2>&1 || true; fi",
    "}",
    "restore_singbox_state() {",
    "  if [ \"$SINGBOX_SERVICE_PRESENT\" -eq 1 ]; then if [ \"$SINGBOX_WAS_ENABLED\" -eq 1 ]; then systemctl enable sing-box || echo 'sing-box enable rollback failed' >&2; else systemctl disable sing-box || echo 'sing-box disable rollback failed' >&2; fi; if [ \"$SINGBOX_WAS_ACTIVE\" -eq 1 ]; then systemctl restart sing-box || systemctl start sing-box || echo 'sing-box start rollback failed' >&2; else systemctl stop sing-box || true; fi",
    "  else systemctl disable --now sing-box >/dev/null 2>&1 || true; fi",
    "}",
    "rollback_deploy() {",
    "  status=$?; set +e; rm -f \"$CONFIG_TMP\" \"$SUBSCRIPTION_TMP\" || true",
    "  if [ \"$ROLLBACK_ACTIVE\" -eq 1 ]; then",
    "    restore_path \"$CONFIG_PATH\" config; restore_path \"$SUBSCRIPTION_DIR\" subscription-dir; restore_path \"$SUBSCRIPTION_PATH\" subscription; restore_path \"$NGINX_SITE\" nginx-site; restore_path \"$NGINX_LINK\" nginx-link; restore_path \"$CF_TOKEN_PATH\" cf-token; restore_path \"$CF_HOOK_PATH\" cf-hook",
    "    if [ -n \"$CERT_RENEWAL_PATH\" ]; then restore_path \"$CERT_RENEWAL_PATH\" cert-renewal; restore_path \"$CERT_LIVE_PATH\" cert-live; restore_path \"$CERT_ARCHIVE_PATH\" cert-archive; fi",
    "    restore_warp_state",
    "    if [ \"$VPNGATE_NEW_ACTIVE\" -eq 1 ]; then docker rm -f aimilivpn-egress >/dev/null 2>&1 || echo 'VPNGate new container rollback failed' >&2; fi",
    "    if [ \"$VPNGATE_NEW_CREATED\" -eq 1 ]; then docker rm -f \"$VPNGATE_NEW_CONTAINER\" >/dev/null 2>&1 || echo 'VPNGate staged container rollback failed' >&2; fi",
    "    if [ \"$VPNGATE_OLD_RENAMED\" -eq 1 ]; then docker rename \"$VPNGATE_OLD_CONTAINER\" aimilivpn-egress >/dev/null 2>&1 || echo 'VPNGate old container rename rollback failed' >&2; if [ \"$VPNGATE_OLD_RUNNING\" -eq 1 ]; then docker start aimilivpn-egress >/dev/null 2>&1 || echo 'VPNGate old container start rollback failed' >&2; fi; elif [ \"$VPNGATE_STOPPED\" -eq 1 ] && [ \"$VPNGATE_OLD_RUNNING\" -eq 1 ]; then docker start aimilivpn-egress >/dev/null 2>&1 || echo 'VPNGate old container start rollback failed' >&2; fi",
    "    restore_singbox_state",
    "    restore_nginx_state",
    "    restore_docker_state",
    "  fi",
    "  rm -rf -- \"$TX_DIR\" || true; return \"$status\"",
    "}",
    "trap rollback_deploy EXIT"
  ];
  const lines = ["set -Eeuo pipefail", "export DEBIAN_FRONTEND=noninteractive", "[ $(id -u) -eq 0 ] || { echo root-login-required >&2; exit 20; }", ". /etc/os-release", "case ${ID:-} in debian|ubuntu) ;; *) echo unsupported-os >&2; exit 21 ;; esac", "ARCH=$(dpkg --print-architecture)", "case $ARCH in amd64|arm64) ;; *) echo unsupported-architecture >&2; exit 22 ;; esac", "apt-get update", "apt-get install -y ca-certificates curl gnupg", "install -d -m 0755 /etc/apt/keyrings", "curl -fsSL https://sing-box.app/gpg.key -o /etc/apt/keyrings/sagernet.asc", "chmod a+r /etc/apt/keyrings/sagernet.asc", "printf \"deb [arch=%s signed-by=/etc/apt/keyrings/sagernet.asc] https://deb.sagernet.org/ * *\\n\" $ARCH > /etc/apt/sources.list.d/sagernet.list"];
  lines.splice(7, 0, ...transactionStart, ...transactionHelpers);
  if (warp) lines.push("curl -fsSL https://pkg.cloudflareclient.com/pubkey.gpg | gpg --dearmor --yes -o /usr/share/keyrings/cloudflare-warp-archive-keyring.gpg", "chmod a+r /usr/share/keyrings/cloudflare-warp-archive-keyring.gpg", "CODENAME=$(. /etc/os-release; printf %s ${VERSION_CODENAME:-})", "[ -n $CODENAME ] || { echo missing-os-codename >&2; exit 23; }", "printf \"deb [signed-by=/usr/share/keyrings/cloudflare-warp-archive-keyring.gpg] https://pkg.cloudflareclient.com/ %s main\\n\" $CODENAME > /etc/apt/sources.list.d/cloudflare-client.list");
  if (vpngate) lines.push("apt-get update", "apt-get install -y docker.io"); else lines.push("apt-get update");
  if (cf && warp) lines.push("apt-get install -y sing-box nginx certbot python3-certbot-dns-cloudflare cloudflare-warp"); else if (cf) lines.push("apt-get install -y sing-box nginx certbot python3-certbot-dns-cloudflare"); else if (warp) lines.push("apt-get install -y sing-box cloudflare-warp"); else lines.push("apt-get install -y sing-box");
  lines.push(
    "install -d -m 0750 /etc/sing-box /var/lib/proxy-egress-panel",
    "CONFIG_B64=" + cfg64,
    "printf %s \"$CONFIG_B64\" | base64 -d > \"$CONFIG_TMP\"",
    "unset CONFIG_B64",
    "chmod 0600 \"$CONFIG_TMP\"",
    "sing-box check -c \"$CONFIG_TMP\"",
    "SINGBOX_SUB_B64=" + sub64,
    "printf %s \"$SINGBOX_SUB_B64\" | base64 -d > \"$SUBSCRIPTION_TMP\"",
    "unset SINGBOX_SUB_B64",
    "chmod 0600 \"$SUBSCRIPTION_TMP\""
  );
  if (warp) lines.push("systemctl enable --now warp-svc", "warp-cli --accept-tos registration new >/dev/null 2>&1 || true", "warp-cli mode proxy", "warp-cli proxy port " + (d.config.outbounds.find((x) => x.tag === "warp")?.server_port ?? 40000), "warp-cli connect", "for n in $(seq 1 30); do warp-cli status 2>/dev/null | grep -Eqi '(^|[^[:alpha:]])connected([^[:alpha:]]|$)' && break; sleep 2; done", "warp-cli status | grep -Eqi '(^|[^[:alpha:]])connected([^[:alpha:]]|$)' || { echo warp-not-connected >&2; exit 24; }");
  else lines.push("if [ \"$PREVIOUS_WARP_ENABLED\" -eq 1 ] && [ \"$WARP_SERVICE_PRESENT\" -eq 1 ]; then systemctl disable --now warp-svc; fi");
  if (vpngate) lines.push("systemctl enable --now docker", "test -c /dev/net/tun || { echo tun-device-missing >&2; exit 25; }", "install -d -m 0700 /opt/aimilivpn/data", "docker pull ghcr.io/openmili/aimili-vpngate:2.1", "if docker inspect \"$VPNGATE_NEW_CONTAINER\" >/dev/null 2>&1 || docker inspect \"$VPNGATE_OLD_CONTAINER\" >/dev/null 2>&1; then echo vpngate-staging-name-collision >&2; exit 27; fi", "docker create --name \"$VPNGATE_NEW_CONTAINER\" --restart unless-stopped --network host --cap-drop ALL --cap-add NET_ADMIN --cap-add NET_RAW --security-opt no-new-privileges:true --device /dev/net/tun:/dev/net/tun -e DEPLOYMENT_MODE=docker -e VPNGATE_DATA_DIR=/data -e UI_HOST=127.0.0.1 -e UI_PORT=18787 -e LOCAL_PROXY_HOST=127.0.0.1 -e LOCAL_PROXY_PORT=7928 -v /opt/aimilivpn/data:/data ghcr.io/openmili/aimili-vpngate:2.1 >/dev/null", "VPNGATE_NEW_CREATED=1", "if [ \"$VPNGATE_OLD_PRESENT\" -eq 1 ]; then docker rename aimilivpn-egress \"$VPNGATE_OLD_CONTAINER\"; VPNGATE_OLD_RENAMED=1; if [ \"$VPNGATE_OLD_RUNNING\" -eq 1 ]; then VPNGATE_STOPPED=1; docker stop --time 5 \"$VPNGATE_OLD_CONTAINER\" >/dev/null; fi; fi", "docker rename \"$VPNGATE_NEW_CONTAINER\" aimilivpn-egress", "VPNGATE_NEW_CREATED=0", "VPNGATE_NEW_ACTIVE=1", "docker start aimilivpn-egress >/dev/null", "for n in $(seq 1 30); do [ \"$(docker inspect -f '{{.State.Running}}' aimilivpn-egress 2>/dev/null || true)\" = true ] && break; sleep 1; done", "[ \"$(docker inspect -f '{{.State.Running}}' aimilivpn-egress 2>/dev/null || true)\" = true ] || { echo vpngate-not-running >&2; exit 27; }");
  else lines.push("if [ \"$VPNGATE_OLD_PRESENT\" -eq 1 ] && [ \"$VPNGATE_OLD_RUNNING\" -eq 1 ]; then VPNGATE_STOPPED=1; docker stop --time 5 aimilivpn-egress >/dev/null; fi");
  if (cf) {
    const tokenFile64 = b64("dns_cloudflare_api_token = " + cf.apiToken + "\\n");
    const nginx = ["# EgressDeck managed: v1", "server {", "  listen 443 ssl;", "  server_name " + cf.domain + ";", "  ssl_certificate /etc/letsencrypt/live/" + cf.domain + "/fullchain.pem;", "  ssl_certificate_key /etc/letsencrypt/live/" + cf.domain + "/privkey.pem;", "  ssl_protocols TLSv1.2 TLSv1.3;", "  location = /sub/" + d.subscription.token + ".yaml {", "    alias /var/lib/proxy-egress-panel/subscription.yaml;", "    access_log off;", "    default_type application/yaml;", "    add_header Cache-Control no-store always;", "    add_header Cloudflare-CDN-Cache-Control no-store always;", "    add_header X-Content-Type-Options nosniff always;", "  }", "  location " + cf.wsPath + " {", "    proxy_pass http://127.0.0.1:10000;", "    proxy_http_version 1.1;", "    proxy_set_header Upgrade $http_upgrade;", "    proxy_set_header Connection upgrade;", "    proxy_set_header Host $host;", "    proxy_read_timeout 3600s;", "  }", "  location / { return 404; }", "}", ""];
    lines.push("validate_nginx_target enable", "TOKEN_FILE_B64=" + tokenFile64, "EMAIL_B64=" + b64(cf.email), "EMAIL=$(printf %s \"$EMAIL_B64\" | base64 -d)", "install -d -m 0700 /root/.secrets", "printf %s \"$TOKEN_FILE_B64\" | base64 -d > \"$CF_TOKEN_PATH\"", "chmod 0600 \"$CF_TOKEN_PATH\"", "certbot certonly --non-interactive --agree-tos --email \"$EMAIL\" --dns-cloudflare --dns-cloudflare-credentials \"$CF_TOKEN_PATH\" --dns-cloudflare-propagation-seconds 30 -d \"" + cf.domain + "\"", "unset TOKEN_FILE_B64 EMAIL_B64 EMAIL", "install -d -m 0755 /etc/nginx/sites-available \"$SUBSCRIPTION_DIR\" /etc/letsencrypt/renewal-hooks/deploy", "chown root:www-data \"$SUBSCRIPTION_DIR\" \"$SUBSCRIPTION_TMP\"", "chmod 0750 \"$SUBSCRIPTION_DIR\"", "chmod 0640 \"$SUBSCRIPTION_TMP\"", "printf %s IyEvYmluL3NoCnN5c3RlbWN0bCByZWxvYWQgbmdpbngK | base64 -d > \"$CF_HOOK_PATH\"", "chmod 0700 \"$CF_HOOK_PATH\"", "NGINX_B64=" + b64(nginx.join("\\n")), "printf %s \"$NGINX_B64\" | base64 -d > \"$NGINX_SITE\"", "ln -sfn \"$NGINX_SITE\" \"$NGINX_LINK\"", "nginx -t", "systemctl enable --now nginx", "systemctl reload nginx", "unset NGINX_B64");
  } else {
    lines.push("validate_nginx_target disable", "if [ -e \"$NGINX_LINK\" ] || [ -L \"$NGINX_LINK\" ] || [ -e \"$NGINX_SITE\" ] || [ -L \"$NGINX_SITE\" ]; then", "  rm -f -- \"$NGINX_LINK\" \"$NGINX_SITE\"", "  if command -v nginx >/dev/null 2>&1 && systemctl is-active --quiet nginx; then nginx -t; systemctl reload nginx; fi", "fi", "rm -f -- \"$CF_TOKEN_PATH\" \"$CF_HOOK_PATH\"", "echo 'Cloudflare disabled: EgressDeck Nginx site, app-specific token, and renewal hook removed; review old Certbot entries and remove old DNS records manually.' >&2");
  }
  lines.push(
    "mv -f \"$CONFIG_TMP\" \"$CONFIG_PATH\"",
    "mv -f \"$SUBSCRIPTION_TMP\" \"$SUBSCRIPTION_PATH\"",
    "systemctl enable sing-box",
    "if ! systemctl restart sing-box || ! systemctl is-active --quiet sing-box; then journalctl -u sing-box -n 40 --no-pager || true; exit 26; fi"
  );
  lines.push("if command -v ufw >/dev/null 2>&1; then", "  if ufw status | grep -q '^Status: active$'; then");
  for (const x of d.config.inbounds.filter((x) => x.listen !== "127.0.0.1")) { if (d.server.firewallSource) { lines.push("    ufw allow from " + d.server.firewallSource + " to any port " + x.listen_port + " proto tcp >/dev/null || echo 'UFW TCP rule failed; review firewall.' >&2"); lines.push("    ufw allow from " + d.server.firewallSource + " to any port " + x.listen_port + " proto udp >/dev/null || echo 'UFW UDP rule failed; review firewall.' >&2"); lines.push("    echo 'UFW source allow rules added for proxy port " + x.listen_port + "; check existing broad rules too.' >&2"); } else { lines.push("    echo 'UFW active: skipped public proxy port " + x.listen_port + "; listener still binds to all interfaces, review host/cloud firewall rules.' >&2"); } }
  if (cf) lines.push("    ufw allow 443/tcp >/dev/null || echo 'UFW HTTPS rule failed; review firewall.' >&2");
  lines.push("  else", "    echo 'UFW inactive: proxy listeners still bind to all interfaces; restrict them with a host/cloud firewall.' >&2", "  fi", "else", "  echo 'UFW unavailable: proxy listeners still bind to all interfaces; restrict them with a host/cloud firewall.' >&2", "fi", "ROLLBACK_ACTIVE=0");
  if (vpngate) lines.push("if [ \"$VPNGATE_OLD_RENAMED\" -eq 1 ]; then docker rm -f \"$VPNGATE_OLD_CONTAINER\" >/dev/null 2>&1 || echo 'VPNGate old container cleanup failed; remove the rollback container manually.' >&2; fi");
  else lines.push("if command -v docker >/dev/null 2>&1 && docker inspect aimilivpn-egress >/dev/null 2>&1; then docker rm -f aimilivpn-egress >/dev/null 2>&1 || echo 'VPNGate container cleanup failed; remove aimilivpn-egress manually.' >&2; fi");
  lines.push("echo deploy-complete", "systemctl --no-pager --plain status sing-box | head -n 6 || true");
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
  if (typeof repo !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(repo)) throw new Error("仓库标识无效");
  return ["set -Eeuo pipefail", "TMP=$(mktemp)", "trap 'rm -f \"$TMP\"' EXIT", "curl -fsSL --proto =https --tlsv1.2 \"https://raw.githubusercontent.com/" + repo + "/main/install-panel.sh\" -o \"$TMP\"", "bash \"$TMP\" \"" + repo + "\""].join("\n") + "\n";
}
export function probeScript() { return "set -eu\n[ $(id -u) -eq 0 ]\nprintf \"OS=%s\\nARCH=%s\\n\" $(. /etc/os-release; echo ${ID:-unknown}) $(dpkg --print-architecture 2>/dev/null || uname -m)\n"; }
