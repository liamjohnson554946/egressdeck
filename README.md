# EgressDeck

EgressDeck 是一个仅监听本机回环地址的代理出口部署面板，支持两种运行方式：桌面模式通过本机 OpenSSH 和 root 密钥连接 Debian / Ubuntu VPS；VPS 安装模式在面板所在服务器本机以 root 执行部署。面板生成 sing-box 多出口配置；可选安装 Cloudflare WARP、AimiliVPN (VPNGate)、外接住宅 SOCKS5/HTTP 代理、链式代理，并用 Cloudflare CDN 发布 VLESS WebSocket 入口和 Clash/Mihomo 订阅链接。

> 用途限于合法的网络连接、隐私保护、开发与授权测试。请遵守所在地法律、Cloudflare 规则、VPS 服务商条款和上游节点要求。

## 功能

- 原生直连：服务器自身公网 IP 为出口。
- WARP：安装 Cloudflare WARP CLI 的 proxy 模式，sing-box 通过本机 SOCKS 代理使用 WARP 出口。
- VPNGate：安装官方 `ghcr.io/openmili/aimili-vpngate:2.1` 容器，sing-box 连接其 `127.0.0.1:7928` SOCKS5 出口。Aimili 管理界面仅绑定 `127.0.0.1:18787`。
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
4. 选择 CF 中转时，填已接入 Cloudflare 的主机名、Zone、服务器公网 IPv4 和 Cloudflare API Token。Token 只需 `Zone:DNS:Edit` 与 `Zone:Read`，并仅授予所需 Zone。部署会将 A 记录设置为橙云代理。
5. 点击“部署选中组件”并确认。面板按运行模式通过 SSH 或在本机安装 sing-box、所选组件和服务配置，校验 sing-box JSON 后重启服务。服务器启用 UFW 时会放行代理端口和 CF 的 443/TCP。
6. 同时在 VPS 提供商的安全组/云防火墙放行需要的 TCP 端口。建议只允许你自己的客户端 IP 访问 SOCKS 端口。CF 域名的 SSL/TLS 模式设为 `Full (strict)`，并确认 Cloudflare WebSockets 已启用。

部署支持 Debian/Ubuntu amd64、arm64。AimiliVPNGate 额外需要 Docker 和 `/dev/net/tun`。WARP 及 VPNGate 可能会被网络、服务商或所在地区限制；部署成功不代表目标出口始终可连通。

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
| WARP | WARP CLI 本地 SOCKS 端口 40000 | Cloudflare WARP 出口；WARP CLI 版本或地区限制可能导致安装失败。 |
| AimiliVPN / VPNGate | Docker 容器 `127.0.0.1:7928` | VPNGate 志愿者节点，不保证为住宅 IP，也不保证隐私、稳定或数据安全。 |
| 住宅代理 | 你提供的 SOCKS5/HTTP 上游 | 面板只接入已有服务，不会自动注册、购买或运行未经审核的住宅 Agent。 |
| 链式代理 | 你提供的 SOCKS5/HTTP 上游 | sing-box 将入站连接继续发往该上游。 |

Aimili 管理界面默认只监听 VPS 回环的 `18787`。如需打开，可从本机先建立隧道：`ssh -L 18787:127.0.0.1:18787 root@服务器IP`，再访问 `http://127.0.0.1:18787`。容器首次设置凭据保存在 `/opt/aimilivpn/data`，不要公开该目录。

## 上游项目与实现边界

- [Argosbx](https://github.com/yonggekkk/argosbx)：GPL-3.0，支持多种 sing-box/Xray 协议、CDN/Argo 入口和 WARP 出口。此面板不复制其脚本或整套协议菜单，使用 sing-box 重新实现本项目展示的多出口与 WebSocket/CDN 路径；不覆盖 Argosbx 的所有协议、15 类 WARP 组合或 Argo 功能。
- [acme-yg](https://github.com/yonggekkk/acme-yg)：GPL-3.0 且以交互式菜单为主；核查到独立 HTTP 验证会对 80 端口进程执行 `kill -9`，并存在清理既有 ACME 状态和 cron 的行为。面板使用 Certbot Cloudflare DNS-01，不自动执行该菜单，也不占用或杀死 80 端口服务。
- [AimiliVPNGate](https://github.com/OpenMili/aimili-vpngate)：GPL-3.0。面板通过官方 GHCR 2.1 容器提供本机 SOCKS5 出口，不在本仓库分发其源码。AimiliVPNGate 使用公开的 VPNGate 节点，不能把它描述为确定的住宅 IP。
- [Free-Residential-IP-Proxy-Controller](https://github.com/a6216abcd/Free-Residential-IP-Proxy-Controller)：可用 SOCKS5/HTTP 代理地址作为住宅出口上游。调研发现该仓库未声明许可证，且其 Worker 的 `/agent` 与 `/scripts/*` 有未认证脚本路由泄露凭据的问题，因此面板不自动部署或执行其 root 安装脚本。

## 远程安装所做更改

部署会向目标 Debian/Ubuntu 添加 sing-box APT 源；选择 WARP 时添加 Cloudflare WARP APT 源，选择 VPNGate 时安装 Docker。会写入 `/etc/sing-box/config.json`（重部署前备份现有文件）、服务端口规则、可选 Nginx/Certbot 配置，以及对应的 systemd 服务。Aimili 容器需要 `NET_ADMIN`、`NET_RAW` 和 TUN 设备，可能修改 VPS 网络路由。首次部署前请确保你有控制权并做好必要备份。

## 项目许可

本仓库原创代码使用 MIT License。上游项目及其容器各自按其原有许可证提供，详见 `UPSTREAMS.md`。
