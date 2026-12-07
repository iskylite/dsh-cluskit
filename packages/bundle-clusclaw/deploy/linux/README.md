# DeepSeek OpeHarness Linux Web 部署

发布目录包含锁定的 DSH 和产品依赖闭包、浏览器资源、三个原生 Profile。选用与主机平台/架构一致的正式包，核对发布 SHA-256 后解包到例如 `/opt/clusclaw/releases/<版本>`，所有者为 root，服务用户只能读。将 `/opt/clusclaw/current` 指向该版本。运行机要有 Node 24.22.3 或同一主版本的更新版，以及 systemd、Nginx 1.19.3 或以上；运行阶段不执行 pnpm 安装或访问软件仓库。

1. 通过 `sudo useradd --system --home-dir /var/lib/clusclaw --shell /usr/sbin/nologin clusclaw` 创建独占账户，服务端数据目录 `/var/lib/clusclaw` 由 systemd 创建并限该账户读写（0700）。安装包、Nginx 配置与 TLS 私钥不得给服务账户写权限。
2. 将 `clusclaw-web.service` 安装至 `/etc/systemd/system/`；将 `clusclaw-web.env.example` 复制到 `/etc/clusclaw/clusclaw-web.env`，把域名改为实际浏览器访问的 HTTPS 源。必需的运行环境变量仅在此主机另行配给，环境文件按需由 root 限权，不写入发布包。
3. 安装 `nginx.conf` 至 Nginx 的 `http {}` 包含目录，例如 `/etc/nginx/conf.d/clusclaw.conf`。同步修改两处域名，证书 SAN 必须匹配。将可信的证书链及私钥分别配置为 `/etc/clusclaw/tls/fullchain.pem` 和 `privkey.pem`。使用 `htpasswd -c -B /etc/clusclaw/htpasswd <代理账号>` 交互设置代理密码（只在初始化用 `-c`）。密码文件仅 root 和 Nginx 服务组可读。可将外层 Basic Auth 换作组织已有鉴权，但不得把 DSH 的账号和 Cookie 替换或绕过。
4. 运行 `nginx -t`，随后通过系统服务启动 Nginx 和 Clusclaw：
   ```sh
   sudo systemctl daemon-reload
   sudo systemctl enable --now clusclaw-web.service
   sudo systemctl enable --now nginx
   sudo systemctl reload nginx
   sudo journalctl -u clusclaw-web.service -b
   ```
   登录使用日志打印的私有进程启动链接，先通过 Nginx 外层鉴权，随后完成 DSH 原生浏览器认证。链接在这个宿主进程存活期间可用于登录，不转发日志或复制链接到公共消息。反代不记录查询串，不转发外层密码；DSH 只在 `127.0.0.1:3080` 监听，不对外映射。浏览器与反代的 WebSocket/SSE 共用同一个 HTTPS 源。

浏览器关页或断线不应停止 Linux 后台任务。停止服务则不同：会收回同组进程，不能把停服务当成“继续运行”。重启应遵循原提供方/原请求键对账，不能出现再次提交。系统服务未退出时不能在线更换数据目录。

需要离线备份或恢复时，检查在途作业后主动停服务，以下命令从同一发行目录启动独立维护 Profile。备份路径须为新目录，恢复路径须为可信的 v3 备份目录，两者均在数据目录之外，服务账户须拥有相应权限：

```sh
sudo systemctl stop clusclaw-web.service
sudo -u clusclaw env DSH_HOME=/var/lib/clusclaw node /opt/clusclaw/current/deploy/linux/clusclaw-web.mjs backup /srv/private-backups/clusclaw-v3
# 恢复示例（替换此实例的受管数据，需人工核实），勿当作备份后自动执行：
# sudo -u clusclaw env DSH_HOME=/var/lib/clusclaw node /opt/clusclaw/current/deploy/linux/clusclaw-web.mjs restore /srv/private-backups/clusclaw-v3
sudo systemctl start clusclaw-web.service
```

`systemd` 会整组回收进程，因此 Web 设置中的离线命令用于手动交接，不依赖后台子进程脱离该服务。恢复后由本人核对输出、连接及留存作业再解除隔离；不会放掉未获退出证据的占用，不会恢复旧工具授权。
