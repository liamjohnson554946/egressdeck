# EgressDeck

EgressDeck 是一个仅监听本机回环地址的代理出口部署面板，支持两种运行方式：桌面模式通过本机 OpenSSH 和 root 密钥连接 Debian / Ubuntu VPS；VPS 安装模式在面板所在服务器本机以 root 执行部署。面板生成 sing-box 多出口配置；可选安装 Cloudflare WARP、AimiliVPN (VPNGate)、外接住宅 SOCKS5/HTTP 代理、链式代理，并用 Cloudflare CDN 发布 VLESS WebSocket 入口和 Clash/Mihomo 订阅链接。

> 用途限于合法的网络连接、隐私保护、开发与授权测试。请遵守所在地法律、Cloudflare 规则、VPS 服务商条款和上游节点要求。

## 功能

- 原生直连：服务器自身公网 IP 为出口。
- WARP：安装 Cloudflare WARP CLI 的 proxy 模式，sing-box 通过本机 SOCKS 代理使用 WARP 出口。
- VPNGate：安装官方 `ghcr.io/openmili/aimili-vpngate:2.1` 容器，sing-box 连接其 `127.0.0.1:7928` SOCKS5 出口。容器需要 TUN、`NET_ADMIN` 和 `NET_RAW`，并启用 `no-new-privileges`；它可能修改服务器路由；Aimili 管理界面仅绑定 `127.0.0.1:18787`。GHCR 的 `2.1` 是可变标签，每次部署都会拉取当时的镜像。
- 住宅出口：连接你已有并有权使用的 SOCKS5 或 HTTP CONNECT 住宅代理端点。面板不自动安装第三方住宅 Agent。
- 链式出口：连接你提供的 SOCKS5 或 HTTP CONNECT 上游。
- 每种启用的出口都创建独立的 SOCKS5 监听端口和客户端认证。CF 入口也能选择其中一个出口。
- Cloudflare CDN：使用橙云 A 记录、Let's Encrypt DNS-01 证书、Nginx WebSocket 反向代理，生成受随机路径保护的 HTTPS Clash/Mihomo YAML 订阅。
- 首次访问时设置面板用户名和密码；之后使用同一账号登录。面板将 scrypt 密码哈希写入本机数据目录（桌面模式为 `~/.proxy-egress-panel/auth.json`，VPS 安装模式为 `/var/lib/egressdeck/auth.json`）。SSH key、代理凭据和 Cloudflare Token 不写入面板持久化数据。

## 本机运行

需要 Node.js 20+ 和 OpenSSH Client。Windows 可在“可选功能”中安装 OpenSSH Client。先从可信渠道确认服务器 SSH 主机指纹，并用本机 SSH 客户端连接一次，让已核验的主机密钥写入 `known_hosts`。面板强制 `StrictHostKeyChecking=yes`。

```sh
cd proxy-egress-panel
npm start
```

打开 `http://127.0.0.1:8780`。第一次会让你创建面板账号；该账号保存在当前运行此面板的电脑上，之后重启仍可登录。需要重置账号时，停止面板后删除本机 `~/.proxy-egress-panel/auth.json`。

面板只绑定 `127.0.0.1`，不可把端口转发或反向代理到公网。远程服务器需要 root SSH key 登录；面板不支持 SSH 密码。自定义私钥必须放在本机 `~/.ssh` 目录。

## 安装到 VPS

公开 GitHub 仓库准备完成后，在目标 Debian / Ubuntu VPS 上以 root 执行安装器（将 `OWNER/REPOSITORY` 替换成公开仓库地址）：

```sh
curl -fsSL --proto =https --tlsv1.2 https://raw.githubusercontent.com/OWNER/REPOSITORY/main/install-panel.sh -o /tmp/install-panel.sh
bash /tmp/install-panel.sh OWNER/REPOSITORY
```

安装器配置 root systemd 服务，服务只绑定 `127.0.0.1:8780`。在自己的电脑建立 SSH 隧道后打开面板：

```sh
ssh -N -L 8780:127.0.0.1:8780 root@VPS_IP
```

然后访问 `http://127.0.0.1:8780` 并首次创建面板账号。VPS 模式在本机以 root 安装所选服务，表单中的 VPS 公网地址用于客户端节点信息；SSH 端口、用户和私钥字段会隐藏。账号哈希写入 `/var/lib/egressdeck/auth.json`。

## 一键部署步骤

1. 桌面模式填写服务器公网 IP、SSH 端口、root 用户及本机私钥路径；VPS 模式填写当前 VPS 的公网地址，用于生成节点信息。
2. 选择出口并设置每个外部端口的客户端用户名和至少 12 位密码。住宅/链式上游凭据只在本次请求内存中使用。
3. 可先点“测试 SSH”或“测试本机环境”。
4. 选择 CF 中转时，填已接入 Cloudflare 的主机名、Zone、服务器公网 IPv4 和 Cloudflare API Token。Token 只需 `Zone:DNS:Edit` 与 `Zone:Read`，并仅授予所需 Zone。远端服务部署成功后，面板再将 A 记录设置为橙云代理。
5. 点击“部署选中组件”并确认。面板按运行模式通过 SSH 或在本机安装 sing-box、所选组件和服务配置，先校验临时 sing-box 配置，再原子替换配置并重启服务。
6. UFW 来源白名单可填写 IPv4 或 IPv4/CIDR；填写后只允许该来源访问代理端口。留空时面板不会添加代理端口的 UFW 放行规则。启用 CF 时会放行 443/TCP。你仍需检查 VPS 提供商的安全组/云防火墙。CF 域名的 SSL/TLS 模式设为 `Full (strict)`，并确认 Cloudflare WebSockets 已启用。

Cloudflare DNS API 更新若失败，任务会报告失败，但远端代理服务可能已经部署完成。修正 Token 权限或 DNS 记录后，可用相同配置重试。部署支持 Debian/Ubuntu amd64、arm64。WARP 及 VPNGate 可能会被网络、服务商或所在地区限制；部署成功不代表目标出口始终可连通。VPNGate 使用公开志愿者节点，不能保证是住宅 IP，也不保证节点安全或稳定。

## Cloudflare 订阅和入口

部署 CF 模式会创建：

- `https://你的域名/sub/<随机令牌>.yaml`：通过 Cloudflare CDN 发布的 Clash/Mihomo 订阅；随机路径相当于访问口令，请勿转发。响应设置为 `no-store`。
- `vless://...`：Cloudflare 代理的 VLESS over WebSocket 节点。Nginx 在 VPS 本地终止 Let's Encrypt TLS，再把 WebSocket 转到本机 sing-box。
- `~/.secrets/cloudflare.ini`：限制为 root 可读，供 Certbot 自动续期使用。API Token 会保存在 VPS，不会被面板保存；请使用仅针对一个 Zone 的最小权限 Token。
- `/etc/letsencrypt/renewal-hooks/deploy/reload-nginx`：证书续期后 reload Nginx。

订阅中还包含各 SOCKS5 监听端口的节点，因此这些非 443 端口仍需客户端能直连服务器；Cloudflare CDN 只中转 VLESS WebSocket 和订阅链接，不会自动代理任意 SOCKS 端口。

## 出口说明

| 面板出口 | VPS 侧连接 | 说明 |
| --- | --- | --- |
| 原生 IP | sing-box direct | 使用部署 VPS 的直接出口。 |
| WARP | WARP CLI 本地 SOCKS 端口（默认 40000，可配置） | 部署会把所选端口传给 WARP CLI 并检查连接状态；CLI 版本或地区限制可能导致安装失败。 |
| AimiliVPN / VPNGate | Docker 容器 `127.0.0.1:7928` | VPNGate 志愿者节点，不保证为住宅 IP，也不保证隐私、稳定或数据安全。 |
| 住宅代理 | 你提供的 SOCKS5/HTTP 上游 | 面板只接入已有服务，不会自动注册、购买或运行未经审核的住宅 Agent。 |
| 链式代理 | 你提供的 SOCKS5/HTTP 上游 | sing-box 将入站连接继续发往该上游。 |

Aimili 管理界面默认只监听 VPS 回环的 `18787`。如需打开，可从本机先建立隧道：`ssh -L 18787:127.0.0.1:18787 root@服务器IP`，再访问 `http://127.0.0.1:18787`。容器首次设置凭据保存在 `/opt/aimilivpn/data`，不要公开该目录。

## 上游项目与实现边界

- [Argosbx](https://github.com/yonggekkk/argosbx)：官方 `main` 脚本自报 `V26.11.20`，许可证 GPL-3.0。它保存生成命令和 Argo token、管理自己的 systemd/OpenRC/cron，并包含清除 NAT 规则和放开所有 iptables 端口的操作。此面板不执行其活动分支脚本，也不覆盖 Xray、协议全集或 Cloudflared-Argo 功能。
- [acme-yg](https://github.com/yonggekkk/acme-yg)：脚本自报 `V26.6.17`，许可证 GPL-3.0。80 验证会强制结束占用进程；签发前重装会删除 `~/.acme.sh` 账户与证书状态，失败清理也会移除续期状态；cron 操作会删除所有含 `--cron` 的任务行。README 宣称的 nip.io 自动拼接、指定域名续期和证书撤销在当前代码中被注释。此面板继续使用 Certbot DNS-01，不运行该菜单。
- [AimiliVPNGate](https://github.com/OpenMili/aimili-vpngate)：Release Notes 标示 `V2.1.10`，许可证 GPL-3.0。面板通过可变 GHCR `:2.1` 标签提供回环 SOCKS5 出口，不在本仓库分发其源码；VPNGate 志愿节点不保证是住宅 IP、安全或稳定。
- [Free-Residential-IP-Proxy-Controller](https://github.com/a6216abcd/Free-Residential-IP-Proxy-Controller)：可用 SOCKS5/HTTP 代理地址作为住宅出口上游。调研发现该仓库未声明许可证，且其 Worker 的 `/agent` 与 `/scripts/*` 有未认证脚本路由泄露凭据的问题，因此面板不自动部署或执行其 root 安装脚本。

## 远程安装所做更改

部署会向目标 Debian/Ubuntu 添加 sing-box APT 源；选择 WARP 时添加 Cloudflare WARP APT 源，选择 VPNGate 时安装 Docker。会写入 `/etc/sing-box/config.json`（重部署前备份现有文件）、服务端口规则、可选 Nginx/Certbot 配置，以及对应的 systemd 服务。Aimili 容器需要 `NET_ADMIN`、`NET_RAW` 和 TUN 设备，可能修改 VPS 网络路由。首次部署前请确保你有控制权并做好必要备份。

## 项目许可

本仓库原创代码使用 MIT License。上游项目及其容器各自按其原有许可证提供，详见 `UPSTREAMS.md`。
