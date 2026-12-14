# DeepSeek OPS-HARNESS Linux Web 部署

发布目录包含锁定的 DSH 和产品依赖闭包、浏览器资源、三个原生 Profile。选用与主机平台/架构一致的正式包，核对发布 SHA-256 后解包到例如 `/opt/cluskit/releases/<版本>`，所有者为 root，服务用户只能读。将 `/opt/cluskit/current` 指向该版本。包内自带 Node 24.22.3。正式部署需要 systemd、Nginx 1.19.3 或以上；运行阶段不执行 pnpm 安装或访问软件仓库。

临时试运行时，以非 root 用户在解包目录执行 `./deploy/linux/start-web.sh`。默认数据目录为 `$HOME/.cluskit-web`，可用 `DSH_HOME` 指定当前用户独占的绝对路径（0700）。服务只监听 `127.0.0.1:3080`，远程浏览器可先通过 SSH 将本机 3080 转发到服务器回环地址的 3080，再打开终端打印的私有登录链接。按 Ctrl+C 停止。

## systemd 部署

1. 通过 `sudo useradd --system --home-dir /var/lib/cluskit --shell /usr/sbin/nologin cluskit` 创建独占账户，服务端数据目录 `/var/lib/cluskit` 由 systemd 创建并限该账户读写（0700）。安装包、Nginx 配置与 TLS 私钥不得给服务账户写权限。
2. 将 `cluskit-web.service` 安装至 `/etc/systemd/system/`；将 `cluskit-web.env.example` 复制到 `/etc/cluskit/cluskit-web.env`，把域名改为实际浏览器访问的 HTTPS 源。必需的运行环境变量仅在此主机另行配给，环境文件按需由 root 限权，不写入发布包。
3. 安装 `nginx.conf` 至 Nginx 的 `http {}` 包含目录，例如 `/etc/nginx/conf.d/cluskit.conf`。同步修改两处域名，证书 SAN 必须匹配。将可信的证书链及私钥分别配置为 `/etc/cluskit/tls/fullchain.pem` 和 `privkey.pem`。使用 `htpasswd -c -B /etc/cluskit/htpasswd <代理账号>` 交互设置代理密码（只在初始化用 `-c`）。密码文件仅 root 和 Nginx 服务组可读。可将外层 Basic Auth 换作组织已有鉴权，但不得把 DSH 的账号和 Cookie 替换或绕过。
4. 运行 `nginx -t`，随后通过系统服务启动 Nginx 和 Cluskit：
   ```sh
   sudo systemctl daemon-reload
   sudo systemctl enable --now cluskit-web.service
   sudo systemctl enable --now nginx
   sudo systemctl reload nginx
   sudo journalctl -u cluskit-web.service -b
   ```
   登录使用日志打印的私有进程启动链接，先通过 Nginx 外层鉴权，随后完成 DSH 原生浏览器认证。链接在这个宿主进程存活期间可用于登录，不转发日志或复制链接到公共消息。反代不记录查询串，不转发外层密码；DSH 只在 `127.0.0.1:3080` 监听，不对外映射。浏览器与反代的 WebSocket/SSE 共用同一个 HTTPS 源。

浏览器关页或断线不应停止 Linux 后台任务。停止服务则不同：会收回同组进程，不能把停服务当成“继续运行”。重启应遵循原提供方/原请求键对账，不能出现再次提交。系统服务未退出时不能在线更换数据目录。

## 可选：将任务推进与 Web 分离

默认只启动 Web，未配置分离模式时由 Web 内嵌推进任务。分离模式只适用于同机、同账户、同一份本地 `/var/lib/cluskit`（属主 cluskit，0700）。三个 unit 不互相启动、停止或接管；解包不会安装或启用服务。

1. 切换前先核对在途操作并正常停止使用该目录的旧服务。按发行包内 `packages/bundle-cluskit/CONTROL-PLANE.md` 准备 `/var/lib/cluskit/cluskit-control-plane.json`（属主 cluskit，0600，单链接普通文件）。最小内容为 `{"version":1}`；不会配置模型或基准执行端。缺文件时控制面拒绝启动，不能单凭文件名通过校验。格式、权限或活动同伴配置不符时先纠正问题，不能删锁重试。分离运行期间严禁移走配置，否则 Web 下次启动会尝试内嵌模式。
2. 仅在需要时将同目录的 `cluskit-control-plane.service` 和独立诊断用 `cluskit-watchdog.service` 安装到 `/etc/systemd/system/`。先对三个 unit 运行 `systemd-analyze verify`，再 `systemctl daemon-reload`。先启动控制面，核对日志中 `state=ready`、`role=daemon` 和 home，再启动 Web，最后按需启动观察器。就绪不是模型或提供方可用的证明。控制面不读取 Web 的环境文件；需要凭证时应分别在主机上配给同一来源，不写入 unit 或发布包。
3. 观察器只读业务健康摘要和现有认知锁，写入独立的 `/var/lib/cluskit-watchdog`（0700），不启动模型或接管任务。控制面停止时 Web 不接管调度；恢复推进仍由原键对账，不能把观察器告警当作退出证明。

## 离线维护

需要离线备份或恢复时，检查在途作业后主动停服务。分离模式还须停下观察器（如已启用）及控制面，确认旧实例已停写，不能凭本机 unit 状态推断其他主机已停写。以下命令以默认 Web 模式为例，从同一发行目录启动独立维护 Profile。备份路径须为新目录，恢复路径须为可信的 v3 备份目录，两者均在数据目录之外，服务账户须拥有相应权限：

```sh
sudo systemctl stop cluskit-web.service
sudo -u cluskit env DSH_HOME=/var/lib/cluskit /opt/cluskit/current/bin/node /opt/cluskit/current/deploy/linux/cluskit-web.mjs backup /srv/private-backups/cluskit-v3
# 恢复示例（替换此实例的受管数据，需人工核实），勿当作备份后自动执行：
# sudo -u cluskit env DSH_HOME=/var/lib/cluskit /opt/cluskit/current/bin/node /opt/cluskit/current/deploy/linux/cluskit-web.mjs restore /srv/private-backups/cluskit-v3
sudo systemctl start cluskit-web.service
```

`systemd` 会整组回收进程，因此 Web 设置中的离线命令用于手动交接，不依赖后台子进程脱离该服务。恢复后由本人核对输出、连接及留存作业再解除隔离；不会放掉未获退出证据的占用，不会恢复旧工具授权。

## 可选的本地 AI 转发

Web 发行包内含五个安装器。首次点击模型选择器旁的「本地转发」会自动下载匹配版本，在浏览器所在电脑打开文件并确认安装，再点开关启动。旧部署需同步 nginx.conf 中精确匹配 /ops-ai-relay/v1 的 WebSocket 配置并验证后重载。独立程序没有浏览器的 Basic Auth 和 Cookie，该专用路径由应用校验一次性票据，其他路径认证保持原样。外层网关同样需要允许此路径的 Upgrade 并透传 X-Ops-Relay-Ticket，禁止记录该头。Web 服务通过全局 fetch 发起的公网 HTTP/HTTPS 请求正文和凭据会经过本地电脑，仅在允许的设备和网络上使用。关闭开关恢复直连。
