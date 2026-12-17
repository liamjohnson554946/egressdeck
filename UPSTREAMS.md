# 上游项目核对记录

此面板以链接、官方容器和通用协议配置方式集成上游功能，不复制上游脚本源码。部署的上游服务仍受其自身许可证、条款和安全边界约束。

## Argosbx

- GitHub: https://github.com/yonggekkk/argosbx
- 根目录许可证为 GPL-3.0；`container/nodejs/package.json` 标 MIT，复用其代码前应厘清范围。
- 支持环境变量预设后无交互运行，但没有稳定控制 API；容器脚本读取运行环境后启动 Bash。CDN/Argo 是入口传输配置，WARP 是出站配置，两者在部分协议可同时设置。
- 面板只提供独立 sing-box 出口、WARP 出口和 CF WebSocket 入口，不覆盖 Argosbx 的所有协议或 15 类 WARP 组合。
- 上游主脚本会把生成命令和 Argo 凭据写入本机文件，也会从活动分支下载执行脚本；面板不复制这些脚本。

## acme-yg

- GitHub: https://github.com/yonggekkk/acme-yg
- 许可证为 GPL-3.0。
- 脚本以菜单和 `read -p` 收集参数，没有面板可用的稳定 CLI。独立 HTTP 验证会对 80 端口监听进程执行 `kill -9`；失败时可能删除现有 ACME 状态；cron 清理逻辑可能删掉其他包含 `--cron` 的任务。
- 本面板使用 Certbot + Cloudflare DNS-01 管理域名证书，不执行 acme-yg 菜单，也不占用或杀死 80 端口服务。

## AimiliVPNGate

- GitHub: https://github.com/OpenMili/aimili-vpngate
- 许可证为 GPL-3.0。
- 面板运行官方 GHCR 镜像 `ghcr.io/openmili/aimili-vpngate:2.1`，使用 host network、TUN 设备、`NET_ADMIN` 和 `NET_RAW`；本机 SOCKS5 代理默认监听 7928。Aimili 管理 UI 绑定回环地址。
- 项目使用公开 VPNGate 志愿者节点，面板只将本机 SOCKS5 端点加入单独出口，不能确认节点是住宅 IP。

## Free-Residential-IP-Proxy-Controller

- GitHub: https://github.com/a6216abcd/Free-Residential-IP-Proxy-Controller
- 仓库未声明许可证；不能据此认定源码可复制或分发。
- Worker 源码审查发现 `/agent` 和 `/scripts/*` 脚本路由可能泄露控制面板或代理口令，且 Agent 安装脚本以 root 执行可变源代码。
- 面板只允许接入用户已有的 SOCKS5/HTTP 住宅代理端点，不以 root 执行 Worker 返回脚本。

## 凭据边界

- 首次登录账号使用 scrypt 哈希保存在运行面板的本机目录。
- SSH 私钥只读取本机 `~/.ssh`，面板不存储私钥内容或 SSH 密码。
- CF API Token 由本机 Node 进程短时持有、用于更新 DNS，并通过 SSH 写入 VPS 的 root-only Certbot 凭据文件以支持续期。
- 代理凭据写入 VPS 的 root-only sing-box 配置；订阅 YAML 只通过随机路径提供给 Nginx，并以 `no-store` 响应。
- 不要把运行时配置、`~/.proxy-egress-panel` 或目标服务器凭据加入公开仓库。
