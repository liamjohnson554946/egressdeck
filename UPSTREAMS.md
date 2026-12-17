# 上游项目核对记录

本轮于 2026-12-17 只读复核三个上游的 `main` 文件。Argosbx 与 acme-yg 源文件通过只读 GitHub 内容代理取得，以下链接仍指向官方仓库；GitHub 匿名 API 当时被限流，因此 Argosbx 本轮未锁定 `main` 的提交 SHA。Aimili README、Compose、Release Notes 与发布 workflow 从官方内容镜像读取，并与先前记录的固定提交 `b285171a2649055d0c1306002c1e14dd6a8499d8` 的关键文件相符。本文按源代码所示描述功能和副作用，不代表已在 VPS 执行或验证。面板只采用稳定、公开的数据面或协议，不复制上游脚本。

## Argosbx

- 官方仓库：<https://github.com/yonggekkk/argosbx>；默认分支 `main`，许可证 GPL-3.0。本轮读取的 `argosbx.sh` 自报版本 `V26.11.20`（[版本输出](https://github.com/yonggekkk/argosbx/blob/main/argosbx.sh#L80-L85)）。官方[项目生成器](https://yonggekkk.github.io/argosbx/)展示多种协议、15 组 WARP 组合、订阅与 Argo 参数。生成器页面证明其会把配置转换为命令；主脚本包含服务器变更逻辑。
- 主脚本开头把参数环境变量拼成 `bash <(curl -Ls .../main/argosbx.sh)`，将完整生成命令写入 `$HOME/agsbx/sh.txt`，并在菜单中回显上次命令（[L4-L12](https://github.com/yonggekkk/argosbx/blob/main/argosbx.sh#L4-L12)、[L64-L74](https://github.com/yonggekkk/argosbx/blob/main/argosbx.sh#L64-L74)）。这是活动 `main` 的 Shell 命令入口，没有版本锁定或稳定 API。
- 安装依赖时会执行 `apt update` 并安装 `iptables`、`iptables-persistent`、`cron` 等包（[L95-L105](https://github.com/yonggekkk/argosbx/blob/main/argosbx.sh#L95-L105)）；下载 Xray 和 sing-box 架构二进制后写入 `$HOME/agsbx`（[L183-L190](https://github.com/yonggekkk/argosbx/blob/main/argosbx.sh#L183-L190)）。随后会写 Xray/sing-box 配置，创建并启用 systemd 或 OpenRC 服务；在无 systemd/OpenRC 的分支修改 crontab 和 shell 启动文件（[L955-L1084](https://github.com/yonggekkk/argosbx/blob/main/argosbx.sh#L955-L1084)、[L1173-L1220](https://github.com/yonggekkk/argosbx/blob/main/argosbx.sh#L1173-L1220)）。
- WARP WireGuard 配置会从外部地址取得，获取代码使用 `curl -k`，不可视作经过证书验证的固定供应源（[L115-L125](https://github.com/yonggekkk/argosbx/blob/main/argosbx.sh#L115-L125)）。Argo token 会落到 `$HOME/agsbx/sbargotoken.log`，与 Xray/sing-box JSON 一起保存在服务器（[L1114-L1153](https://github.com/yonggekkk/argosbx/blob/main/argosbx.sh#L1114-L1153)）。
- 脚本的清理路径会删除其服务和文件、清空 NAT `PREROUTING` 规则；另一个防火墙分支把 iptables 默认策略改为 ACCEPT 并执行 `iptables -F`，随后报告放开所有端口（[L2593-L2650](https://github.com/yonggekkk/argosbx/blob/main/argosbx.sh#L2593-L2650)、[L2737-L2743](https://github.com/yonggekkk/argosbx/blob/main/argosbx.sh#L2737-L2743)）。这些操作不是面板部署步骤。
- 面板以 sing-box 自己生成和校验的 JSON 实现有限的多出口；不执行 Argosbx 菜单，不替用户开放所有防火墙端口，也不覆盖其协议全集、Xray 或 Cloudflared-Argo 功能。

## acme-yg

- 官方 [README](https://github.com/yonggekkk/acme-yg/blob/main/README.md#L18-L46) 宣称支持 IP、域名、DNS API、nip.io、证书删除和指定域名续期；本轮脚本自报版本为 `V26.6.17`（[L525-L532](https://github.com/yonggekkk/acme-yg/blob/main/acme.sh#L525-L532)），仓库 LICENSE 为 GPL-3.0。
- 当前入口要求 root 并通过菜单交互（[L1-L2](https://github.com/yonggekkk/acme-yg/blob/main/acme.sh#L1-L2)）。80 端口模式对 `lsof -i :80` 列出的进程执行 `kill -9`（[L110-L117](https://github.com/yonggekkk/acme-yg/blob/main/acme.sh#L110-L117)）；README 也明示会强制释放 80 端口。README 提到 nip.io 自动拼接，但实际拼接代码已注释（[L282-L285](https://github.com/yonggekkk/acme-yg/blob/main/acme.sh#L282-L285)）。
- 每次开始 `acme3` 签发流程前，脚本先卸载 acme.sh、删除整个 `~/.acme.sh` 和当前目录下的 `acme.sh`，随后从 master 下载并安装（[L119-L140](https://github.com/yonggekkk/acme-yg/blob/main/acme.sh#L119-L140)）；失败分支再删除 `/root/ygkkkca`、`~/.acme.sh` 和续期 cron（[L172-L183](https://github.com/yonggekkk/acme-yg/blob/main/acme.sh#L172-L183)）。DNS API 菜单会交互收集 Cloudflare、DNSPod 或 Aliyun 凭据（[L325-L370](https://github.com/yonggekkk/acme-yg/blob/main/acme.sh#L325-L370)）；acme.sh 对应 DNS 插件会把续期凭据保存到账户配置，因此删除 `~/.acme.sh` 也会移除该状态。
- `uncronac` 会从当前 root crontab 删除每一条含 `--cron` 的行，再由脚本增加自己的每日全量续期（[L462-L473](https://github.com/yonggekkk/acme-yg/blob/main/acme.sh#L462-L473)）。README 声称的指定域名续期与证书撤销/删除流程在当前脚本中被注释；活跃的 `acmerenew` 路径使用 `--cron -f`（[L435-L499](https://github.com/yonggekkk/acme-yg/blob/main/acme.sh#L435-L499)）。
- 面板继续使用系统包提供的 Certbot Cloudflare DNS-01，不调用该菜单；Token 采用所选 Zone 的最小权限并写入 root-only 文件供续期使用，不会结束 80 端口进程或卸载服务器现有 ACME 状态。

## AimiliVPNGate

- 官方 [Release Notes](https://github.com/OpenMili/aimili-vpngate/blob/main/RELEASE_NOTES.md#L1-L17) 标示 `V2.1.10`，README 声明 GPL-3.0；公开容器为 `ghcr.io/openmili/aimili-vpngate:2.1`，本机代理默认 `127.0.0.1:7928`（[README L42-L60](https://github.com/OpenMili/aimili-vpngate/blob/main/README.md#L42-L60)）。`2.1` 是跟随 release workflow 更新的 minor 标签，不固定 patch/digest（[release.yml L115-L138](https://github.com/OpenMili/aimili-vpngate/blob/main/.github/workflows/release.yml#L115-L138)）。
- 官方 `compose.yaml` 使用 host 网络、丢弃全部 capabilities 后仅加 `NET_ADMIN`/`NET_RAW`、映射 `/dev/net/tun`、挂载 `/data`，并启用 `no-new-privileges`（[compose.yaml L9-L40](https://github.com/OpenMili/aimili-vpngate/blob/main/compose.yaml#L9-L40)）。管理 UI 默认绑定 `0.0.0.0:8787`；面板将其收敛到宿主回环 `127.0.0.1:18787`，代理仍绑定 `127.0.0.1:7928`。host 网络下端口直接由宿主监听，不经过 Docker `ports` 映射。
- Docker 首次登录信息位于 `/data/ui_bootstrap.json`，管理密码哈希位于 `ui_auth.json`（[README L159-L175](https://github.com/OpenMili/aimili-vpngate/blob/main/README.md#L159-L175)）。面板将宿主 `/opt/aimilivpn/data` bind mount 到 `/data`；备份或删除它会影响登录和应用状态。代理端点默认没有公网认证，不能公开映射 7928。
- 官方文档没有公布稳定管理 API 或兼容承诺。面板只依赖公开 SOCKS5/HTTP CONNECT 数据面和容器生命周期，不调用未承诺的内部 `/api/*` 路由。VPNGate 节点由志愿者运营，官方不拥有或审核，不能保证稳定、速度、安全、隐私或日志行为（[README L193-L244](https://github.com/OpenMili/aimili-vpngate/blob/main/README.md#L193-L244)、[L260-L271](https://github.com/OpenMili/aimili-vpngate/blob/main/README.md#L260-L271)）。
- 官方快照元数据本轮读取时显示 `generated_at_iso=2026-12-17T06:00:00Z`、`row_count=98`，来源是 VPNGate 官方 API。README 所称 Actions 每 15 分钟调度是计划频率，不能保证快照及时；查询时间为 2026-12-17 17:13 Asia/Shanghai 时，快照约滞后 3 小时 13 分。请以[实际元数据](https://openmili.github.io/aimili-vpngate/vpngate.meta.json)为准；本轮未逐节点探测连通性。

## 住宅出口边界

- [Free-Residential-IP-Proxy-Controller](https://github.com/a6216abcd/Free-Residential-IP-Proxy-Controller) 未声明许可证；既有只读审查发现 Worker 的 `/agent` 与 `/scripts/*` 可能泄露控制面板或代理凭据，Agent 安装脚本以 root 执行可变源码。
- 面板只允许用户接入已有且有权使用的 SOCKS5/HTTP 住宅代理端点，不执行其 root 安装脚本；VPNGate 的公共志愿者节点不能当作确定的住宅 IP。

## 凭据与部署边界

- 首次登录账号使用 scrypt 哈希保存在运行面板的本机目录；首次设置请求写入完成前不会标记账号已设置。
- SSH 私钥只从本机 `~/.ssh` 读取；面板不存储私钥内容或 SSH 密码。
- Cloudflare Token 由本机 Node 进程短时持有，用于部署后更新 DNS，并由远端 Certbot 保存 root-only 凭据文件以支持证书续期。
- 代理凭据写入远端 root-only sing-box 配置；订阅 YAML 通过随机路径提供给 Nginx，并设置 `no-store` 与关闭该 location 的访问日志。
- UFW 启用时，只有填写 IPv4/CIDR 来源白名单才为代理监听加入 TCP/UDP allow 规则；留空会跳过这些放行。启用 CF 时仍会按需放行 443/TCP，云安全组需另行设置。
- sing-box 配置先写临时文件并执行 `sing-box check`，通过后原子替换；服务重启失败会尝试恢复先前备份。
- Cloudflare DNS A 记录在远端服务部署后更新。如果 API 调用失败，远端服务可能已经部署；修正 Token 权限或 DNS 记录后可以重试。
- Aimili 容器使用可变 GHCR `:2.1` 标签，每次部署会重新拉取；未锁定镜像 digest。WARP APT 公钥从 HTTPS 下载用于仓库签名验证，但安装脚本没有单独校验预期指纹。
- 本轮没有在真实 Debian/Ubuntu VPS 验证 Docker、TUN、WARP 连接、Cloudflare 证书签发/续期、DNS 更新或出口连通性。