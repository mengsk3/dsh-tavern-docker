# DSH Tavern Docker 镜像

基于 [flizzywine/dsh-tavern](https://github.com/flizzywine/dsh-tavern) **命令行版** 制作的 Docker 镜像：DSH Tavern 运行在容器里，用浏览器访问界面，不需要 VNC、Xvfb 或 Electron 桌面，适合 NAS 和长期开机的 Linux 主机。

- **Docker Hub**：[mengsk3/dsh-tavern](https://hub.docker.com/r/mengsk3/dsh-tavern)
- **支持架构**：`linux/amd64`、`linux/arm64`
- **标签**：`latest`，以及 `v<DSH Tavern 源码版本>-<运行时短提交>` 形式的版本标签
- **上游项目**：[flizzywine/dsh-tavern](https://github.com/flizzywine/dsh-tavern) · [Wiki](https://github.com/flizzywine/dsh-tavern/wiki)

> 非官方社区镜像，与 DSH Tavern、DeepSeek Harness 或任何 NAS 厂商没有隶属或背书关系。DSH Tavern 使用 AGPL-3.0 许可，公开分发镜像时请遵守其许可要求。

## 特性

- **浏览器访问，无需桌面**：运行的是 DSH Tavern 命令行版，不是桌面版。
- **首次启动免下载**：镜像内置安装好的 DSH Tavern 种子，第一次启动时复制到持久化目录 `/data`，不需要在 NAS 上联网安装。
- **支持局域网和远程访问**：通过 `DSH_TRUSTED_EXTRA_HOSTS` 把 NAS 局域网 `IP:端口`、VPN/反代域名等加入 DSH 的 Host/Origin 信任列表。
- **数据完全持久化**：程序、模型配置、API Key、人物卡、存档、日志、备份都在 `/data`，删除容器不丢失。
- **可更新**：拉取新镜像并重建容器后，若镜像版本标记变化，会自动调用官方安装器更新 `/data` 中的程序并保留用户数据；也可关闭自动更新。
- **进程守护**：正确转发停止信号，`docker stop` 时会停止酒馆服务。

## 快速开始

### 方式一：Docker Compose（推荐）

把仓库里的 `docker-compose.yml` 和 `.env.example` 放在 NAS 的同一个目录，在 `.env.example` 基础上创建 `.env`：

```dotenv
DOCKERHUB_USER=mengsk3
DSH_TAVERN_TAG=latest
TAVERN_PORT=18081
DSH_TRUSTED_EXTRA_HOSTS=192.168.1.100:18081
TAVERN_DATA_DIR=./dsh-tavern-data
DSH_TAVERN_AUTO_UPDATE=1
DSH_TAVERN_NPM_REGISTRY=https://registry.npmmirror.com
TAVERN_PROXY_ALLOWED_HOSTS=*.ugdocker.link,192.168.1.100:18081
TZ=Asia/Shanghai
```

然后执行：

```sh
docker compose pull
docker compose up -d
docker compose logs --tail=100 dsh-tavern
```

说明：

- `DSH_TRUSTED_EXTRA_HOSTS` 填浏览器实际访问的 `NAS局域网IP:宿主机端口`，**不是容器内的 3081 或 8080**。
- 用 `docker compose` 而不是旧版 `docker-compose`。
- 如果 NAS 上 `./dsh-tavern-data` 不可用，把 `TAVERN_DATA_DIR` 改成 NAS 上的绝对路径。

### 方式二：docker run

```sh
docker run -d \
  --name dsh-tavern \
  --restart unless-stopped \
  -p 18081:8080 \
  -e DSH_TRUSTED_EXTRA_HOSTS=192.168.1.100:18081 \
  -e TZ=Asia/Shanghai \
  -v /path/to/dsh-tavern-data:/data \
  docker.io/mengsk3/dsh-tavern:latest
```

按实际环境修改端口、数据目录和 `DSH_TRUSTED_EXTRA_HOSTS`。

### 方式三：绿联 UGOS 图形界面

在 UGOS 的 Docker 界面创建容器，按下面填写：

| 项目 | 填写 |
| --- | --- |
| 镜像 | `docker.io/mengsk3/dsh-tavern:latest` |
| 容器名称 | `dsh-tavern` |
| 自动重启 | 开启（unless-stopped / always） |
| 网络模式 | `bridge` |
| 特权模式 | 关闭 |
| 端口映射 | 宿主机端口例如 `18081` → 容器端口 `8080`（兼容代理），TCP |
| 存储映射 | NAS 上的数据文件夹 → `/data`，读写 |
| 环境变量 | `DSH_TRUSTED_EXTRA_HOSTS=<NAS局域网IP>:<宿主机端口>` |
| 兼容代理白名单 | `TAVERN_PROXY_ALLOWED_HOSTS=*.ugdocker.link,<NAS局域网IP>:<宿主机端口>` |
| 可选环境变量 | `TZ=Asia/Shanghai` |

数据文件夹只需要一个，例如 `共享文件夹/docker/DSH-Tavren/data`。`workspace` 文件夹在这套镜像里用不到，也不需要映射。

镜像自带的 `PATH`、`DSH_TAVERN_HOST`、`DSH_TAVERN_CLI_HOME`、`DSH_TAVERN_NO_OPEN`、`DSH_TAVERN_IMAGE_RELEASE`、`DSH_TAVERN_NPM_REGISTRY` 等默认环境变量请保留；`PUID`、`UID`、`GID` 等 NAS 注入的变量不影响本镜像。

> **关于容器端口 8080 与 3081**：DSH Tavern 本身监听容器内的 `3081`；镜像内置了一个“兼容代理”监听 `8080`。代理先检查传入的 `Host` 是否在 `TAVERN_PROXY_ALLOWED_HOSTS` 白名单中（支持 `*.ugdocker.link`，所以 `cnXX` 节点变化不需要改配置，`XX` 是随机数字），并检查浏览器的 `Origin` 是否与传入的 `Host` 同源；只有校验通过才把 Host/Origin 改写为回环 authority 转给 `3081`。没有配置白名单时只允许 `localhost/127.0.0.1`。**绿联 UGOS 远程访问请把宿主机端口映射到容器的 `8080`**。直接把宿主机端口映射到 `3081` 仍然可用（直连 DSH），但不经过兼容代理。若不需要兼容代理，可设置 `TAVERN_COMPAT_PROXY=0`。

## 获取访问地址（带 token）

容器启动后，打开容器日志，找到类似这一行（每次容器/服务重启都会变化）：

```text
打开网页（请复制完整地址）：http://172.17.0.2:3081/?token=xxxxxxxx
```

把前面的 `172.17.0.2:3081` 换成 **NAS 的局域网 IP 和宿主机端口**，`?token=...` 原样保留：

```text
http://192.168.1.100:18081/?token=xxxxxxxx
```

也可以直接打开局域网地址重新取链接：

```sh
docker exec -it dsh-tavern dsh-tavern open
```

如果打开的是不带 token 的根地址，会看到：

```text
dsh web authentication required; reopen the URL printed by dsh web.
```

这是正常提示，必须使用带 `?token=...` 的完整链接。token 是访问凭证，不要发给别人。

DSH 在首次用 token 登录后会写入一个按浏览器来源区分、默认有效 30 天的 HttpOnly Cookie；只要一直使用同一个地址（同一协议、主机和端口）且浏览器不清除 Cookie，后续直接打开根地址即可，不需要再复制 token。若仍经常被要求登录，通常是换了来源（如 IP 和远程域名是不同来源）、用了无痕窗口或浏览器清理了 Cookie。

### 不想每次复制 token：自动登录书签（可选）

如果希望有一个固定书签，在任何容器重启或自行更新后都能直接进入，可以设置 `TAVERN_AUTO_LOGIN_KEY`：

1. 生成一串足够长的随机密钥（建议 32 位以上，只包含字母、数字、`-`、`_`）。
2. 在容器环境变量中增加：

   ```text
   TAVERN_AUTO_LOGIN_KEY=<你的随机密钥>
   ```

3. 重启/重建容器后，把下面地址保存为书签：

   ```text
   局域网：http://<NAS局域网IP>:<宿主机端口>/__tavern_login?key=<你的随机密钥>
   UGOS 远程：https://<当前UGOS远程域名>/__tavern_login?key=<你的随机密钥>
   ```

兼容代理收到该请求后，会从 `/data/logs/tavern.log` 读取**当前最新的 token**，然后 303 跳转到 `/?token=...`。所以容器重启、token 变化、甚至 UGOS `cnXX` 节点变化，书签都不需要改。该地址包含固定登录密钥，等同于持久凭据，请勿分享；密钥泄露后改掉环境变量并重启容器即可作废。不需要自动登录时不要设置 `TAVERN_AUTO_LOGIN_KEY`。

如果想像原版酒馆一样“直接打开地址就能进，连书签密钥都不要”，可以设置：

```text
TAVERN_OPEN_LOGIN=1
```

此时直接打开 `http://<NAS局域网IP>:<宿主机端口>/` 或 UGOS 远程根地址，兼容代理发现未登录的根页面返回 401，会自动读取当前 token 并 303 跳转登录。**这相当于关闭了酒馆自身的 token 门槛**，安全性只靠网络边界（局域网 / UGOS 远程门户登录）和 `TAVERN_PROXY_ALLOWED_HOSTS` 白名单；同网段任何人都能直接进入酒馆，所以只在完全可信的内网使用，不要公网暴露。默认 `0` 关闭。

### 独立登录页（可选，推荐给多人/远程使用）

如果希望在进入酒馆之前先经过自己的用户名密码登录页，而不是直接放行或靠固定书签，可以设置：

```text
TAVERN_LOGIN_USER=admin
TAVERN_LOGIN_PASSWORD=<一串足够长的随机密码>
```

设置后：

- 访问根地址会先跳转到 `/__login`，显示独立的“DSH Tavern 登录”页面；
- 输入正确的用户名和密码后，代理签发一个带 HMAC 签名的 `HttpOnly; SameSite=Lax` 登录 Cookie（默认 30 天，可用 `TAVERN_LOGIN_DAYS` 调整）；
- 登录成功后会自动完成 DSH token 登录，用户不需要接触 token，也不需要 `TAVERN_OPEN_LOGIN`；
- 访问 `/__logout` 可清除代理登录 Cookie 并回到登录页。

可选变量：`TAVERN_LOGIN_SECRET`（Cookie 签名密钥；不填会从密码派生，改密码即失效）、`TAVERN_LOGIN_DAYS`（默认 30）、`TAVERN_LOGIN_COOKIE_SECURE=1`（访问始终为 HTTPS 时给 Cookie 加 Secure；局域网 HTTP 访问时不要开启）。设置 `TAVERN_LOGIN_PASSWORD` 后，请使用登录页，不要再依赖 `TAVERN_AUTO_LOGIN_KEY` 或 `TAVERN_OPEN_LOGIN`。密码以环境变量明文保存，请使用强密码并保护好 NAS 的 Docker 配置。

## 局域网、远程访问与信任地址

DSH 的 Web 服务有 Host/Origin 信任栅栏。DSH Tavern 命令行版启动时只会把容器内绑定地址加入信任列表，所以从 NAS 的局域网 IP 或远程域名访问时，必须通过 `DSH_TRUSTED_EXTRA_HOSTS` 放行浏览器地址栏里的 authority。

格式：英文逗号分隔，每项写 `主机名` 或 `主机名:端口`，**不要带 `http://`、路径或末尾斜杠**。

| 访问方式 | `DSH_TRUSTED_EXTRA_HOSTS` 应包含 |
| --- | --- |
| 局域网直连 `http://192.168.1.100:18081/...` | `192.168.1.100:18081` |
| 反向代理/远程域名 `https://tavern.example.com/...` | `tavern.example.com`（HTTPS 默认 443，不写端口） |
| 非默认端口 `https://tavern.example.com:8443/...` | `tavern.example.com:8443` |
| VPN 分配的地址 `http://100.x.x.x:18081/...` | `100.x.x.x:18081` |

多个地址写在一起：

```text
DSH_TRUSTED_EXTRA_HOSTS=192.168.1.100:18081,tavern.example.com
```

改完环境变量后，需要**重启/重建容器**才会生效。启动日志里应该出现：

```text
[trusted-hosts] connection.trustedHosts = ["172.17.0.2:3081","192.168.1.100:18081","tavern.example.com"]
```

### 通过绿联 UGOS 远程访问

UGOS 的远程访问会提供一个形如 `https://app-<...>.cnXX.ugdocker.link/` 的域名，其中 `cnXX` 的 `XX` 是随机数字（例如 `cn21`、`cn34`、`cn77`，会变化）。它前面有一层 UGOS 门户，使用要点：

1. 把该远程域名（**不带** `https://`、**不带**末尾 `/`，HTTPS 默认 443 不用写端口）加入 `DSH_TRUSTED_EXTRA_HOSTS`，例如：

   ```text
   DSH_TRUSTED_EXTRA_HOSTS=192.168.1.100:18081,app-xxxxx-xxxx-xxxxxx.cnXX.ugdocker.link
   ```

   以你 UGOS 远程访问页面当前显示的域名为准；重新配置容器后域名可能会变，要同步修改。

2. 第一次在浏览器打开远程地址时，会先跳转到 UGOS 远程门户登录页。**登录完成后，地址栏可能不再带 `?token=...`**，这时 DSH 会提示 `dsh web authentication required; reopen the URL printed by dsh web.` 这不是容器故障。

   正确操作顺序：

   - 先打开远程域名完成 UGOS 登录；
   - 在同一个浏览器里，重新打开带最新 token 的完整地址：

     ```text
     https://<你的UGOS远程域名>/?token=<日志里最新的token>
     ```

   - 如果登录后仍然只看到 `authentication required`，换无痕窗口重复上面两步，或先在同一局域网用 `http://<NAS_IP>:<端口>/?token=<同一个token>` 验证 token 本身是否有效。

3. 如果页面能显示但一直加载、聊天无响应或提示连接断开，说明 UGOS 远程中转没有正确转发 WebSocket。这种情况请改用 VPN 或自建反向代理。

### VPN 或自建反向代理

- **VPN（推荐）**：先在手机/电脑连上 NAS 或路由器提供的 VPN，再把 VPN 下浏览器访问的地址加入 `DSH_TRUSTED_EXTRA_HOSTS`。例如通过 Tailscale 访问 `http://100.x.x.x:18081/...`，就把 `100.x.x.x:18081` 加进去。
- **反向代理**：对外域名加入 `DSH_TRUSTED_EXTRA_HOSTS`；代理需保留 `Host`、转发 WebSocket 升级请求，并在公网入口启用 HTTPS 与登录认证。
- 不要把 `18081` 端口直接映射到公网。酒馆可以调用模型并执行工具，带 token 的链接就是凭证。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DSH_TRUSTED_EXTRA_HOSTS` | 空 | 额外受信任的 authority。局域网/远程访问必须设置；多个用英文逗号分隔；格式见上一节。 |
| `DSH_TAVERN_PORT` | `3081` | DSH Tavern 在容器内监听的端口，通常不用改。浏览器访问的宿主机端口是另一个值。 |
| `TAVERN_PROXY_PORT` | `8080` | 兼容代理在容器内监听的端口，应作为 UGOS/Compose 的端口映射目标。设为 `0` 或 `TAVERN_COMPAT_PROXY=0` 可关闭兼容代理。 |
| `TAVERN_COMPAT_PROXY` | `1` | `1`：启用兼容代理（8080→3081）；`0`：关闭。 |
| `TAVERN_PROXY_ALLOWED_HOSTS` | 空（仅回环） | 兼容代理允许的浏览器 Host，英文逗号分隔；支持 `*.ugdocker.link` 与 `host:port`。走 8080 访问时必须把实际访问地址列进去，否则代理返回 403。 |
| `TAVERN_AUTO_LOGIN_KEY` | 空（不启用） | 自动登录书签的固定密钥。设置后访问 `/__tavern_login?key=<密钥>` 会自动读取当前 token 并登录；不设置则该入口关闭。 |
| `TAVERN_OPEN_LOGIN` | `0` | `1`：直接打开根地址就自动用当前 token 登录（类似原版酒馆），无需 token/书签；会降低安全性，仅建议可信内网使用。 |
| `TAVERN_LOGIN_USER` | `admin` | 独立登录页的用户名（启用 `TAVERN_LOGIN_PASSWORD` 后生效）。 |
| `TAVERN_LOGIN_PASSWORD` | 空（不启用） | 设置后启用独立登录页；进入前必须输入该密码。 |
| `TAVERN_LOGIN_SECRET` | 从密码派生 | 登录 Cookie 的 HMAC 签名密钥，可选。 |
| `TAVERN_LOGIN_DAYS` | `30` | 登录 Cookie 有效天数。 |
| `TAVERN_LOGIN_COOKIE_SECURE` | `0` | `1` 时给登录 Cookie 加 `Secure`；仅当访问始终是 HTTPS 时开启。 |
| `DSH_TAVERN_BIND` | 自动识别 | 容器内监听的网卡 IP，一般不用设置；不能填 `0.0.0.0`。 |
| `DSH_TAVERN_AUTO_UPDATE` | `1` | `1`：镜像版本标记变化时调用官方安装器更新 `/data`（保留数据）；`0`：跳过更新，继续使用数据目录里的版本。 |
| `DSH_TAVERN_NPM_REGISTRY` | `https://registry.npmmirror.com` | 运行时更新使用的 npm 源；可改为 `https://registry.npmjs.org`。 |
| `DSH_TAVERN_CLI_HOME` | `/data` | DSH Tavern 数据根目录；一般不用改。 |
| `TZ` | 未设置（UTC） | 时区，例如 `Asia/Shanghai`；Compose 配置里默认设置。 |

以下变量只用于 `docker-compose.yml` / `.env`：`DOCKERHUB_USER`（Docker Hub 用户名，`.env.example` 中为 `mengsk3`）、`DSH_TAVERN_TAG`（拉取标签，默认 `latest`）、`TAVERN_PORT`（宿主机端口，默认 `18081`）、`TAVERN_DATA_DIR`（宿主机数据目录，默认 `./dsh-tavern-data`）。

> **注意变量名**：本镜像不使用 `DSH_PUBLIC_URL`、`DSH_TRUSTED_HOST`、`DSH_TRUSTED_EXTRA`，这些是另一个 `dsh-nas` 镜像的变量。本镜像只认 `DSH_TRUSTED_EXTRA_HOSTS`。

### 关于 trusted hosts 的写入方式

入口脚本每次启动都会执行 `apply-trusted-hosts.mjs`，把下面两项合并写入 `/data/profiles/tavern/cordis.patch.yml` 的 `connection.trustedHosts`：

1. 自动识别的容器内绑定地址 `DSH_TAVERN_BIND:DSH_TAVERN_PORT`；
2. `DSH_TRUSTED_EXTRA_HOSTS` 中列出的条目。

写入内容夹在两条 `# >>> dsh-tavern-docker trusted hosts ...` 标记之间，重复启动不会重复追加；修改环境变量后重启容器就会刷新。若你手工在这个 profile 补丁里写过 `connection` 行，脚本会报错提示，而不会覆盖你的配置。

## 数据、备份与更新

- `/data` 保存全部数据：程序、`.credentials.yaml` 等模型配置/API Key、人物卡、存档、日志、备份。升级前建议先备份整个目录。
- **首次启动**：入口脚本把镜像内置的 `/opt/dsh-tavern-seed` 复制到 `/data`，不联网。
- **镜像更新**：拉取新镜像并用同一个 `/data` 重建/重启容器。入口脚本发现 `/data/.image-release` 与镜像版本标记不同，会调用镜像内的官方安装器更新 `/data` 中的程序（需要容器能访问 GitHub 与 npm）。更新失败不会删除现有数据，容器会退出；可设置 `DSH_TAVERN_AUTO_UPDATE=0` 跳过更新并继续使用旧版本。
- **容器内更新**：`docker exec -it dsh-tavern dsh-tavern update`（或酒馆界面里的检查更新）。
- 在酒馆页面里自行更新时，安装器会先停止旧服务并安装依赖，再拉起新服务；期间页面可能短暂报 `服务请求失败（HTTP 500）` 或更新状态错误，这是正常的。新版 entrypoint 在检测到 `/data/.tavern-install.lock` 时会等待更新完成（最长 5 分钟）并接管新 PID，不会退出容器。如果日志提示 `INSTALLATION_BUSY` 且确认没有更新在跑，停止容器后删除 `/data/.tavern-install.lock` 再启动。
- **查看状态**：`docker exec -it dsh-tavern dsh-tavern status`。
- **重置全部数据**：停止并删除容器后清空 `/data` 对应的宿主机目录，再重新启动；入口脚本会重新从镜像种子初始化。
- 升级前务必确认 `/data` 已正确挂载到 NAS 目录，否则重建容器会丢数据。

## 常见问题与排查

### 1. `dsh web authentication required; reopen the URL printed by dsh web.`

说明访问请求没有带有效 token。处理：

- 确认 URL 末尾带 `?token=<最新日志里的token>`；
- 重启容器后 token 会变化，重新查看日志；
- 如果用了 UGOS 远程访问，先完成 UGOS 门户登录，再重新打开带 token 的完整地址（见上文）。

### 2. 页面能打开，但 API 返回 403 或界面一直报错

`DSH_TRUSTED_EXTRA_HOSTS` 与浏览器地址栏不一致。检查：

- 变量名是 `DSH_TRUSTED_EXTRA_HOSTS`；
- 值不带 `http://`、路径、末尾 `/`；
- 端口写的是浏览器地址栏里的**宿主机端口**，例如 `192.168.1.100:36939`，不是 `3081`/`8080`；
- 改完环境变量后已重启/重建容器；
- 日志 `[trusted-hosts] connection.trustedHosts = [...]` 里能看到你的地址。

### 3. 绿联远程地址提示 `authentication required`

UGOS 远程门户首次打开会跳转登录并丢掉 `?token=...`。先登录 UGOS 远程门户，再在同一浏览器重新打开带 token 的完整远程地址。

### 4. 远程页面能打开，但聊天没响应/连接断开

UGOS 远程中转可能没有正确转发 WebSocket。改用 VPN，或在 NAS 上自建保留 `Host` 并支持 WebSocket 的 HTTPS 反向代理。

### 5. 启动失败或更新后起不来

查看容器日志：

```sh
docker logs --tail=200 dsh-tavern
```

- 如果日志停在自动更新阶段，多是容器访问不了 GitHub/npm；可临时设置 `DSH_TAVERN_AUTO_UPDATE=0` 跳过更新启动旧版本。
- 如果日志提示找不到 profile 或 `/data` 权限问题，检查存储映射是否为 `data → /data` 读写、目录是否可写。
- 首次启动会复制内置种子，磁盘较慢时需要等待一段时间。

### 6. 端口被占用或打不开

确认容器端口映射是 `宿主机端口 → 8080`（兼容代理，推荐；或 `→ 3081` 直连），并同步修改 `DSH_TRUSTED_EXTRA_HOSTS` 里的端口。UGOS 中随机分配的宿主机端口（例如 `36939`）可以直接使用，但环境变量必须写成 `<NAS局域网IP>:36939`。如果远程访问仍有 API 403，确认映射到的是 `8080` 而不是 `3081`。

## 安全提示

- 酒馆可以调用模型、执行工具，带 token 的访问链接就是凭证。只在可信局域网、VPN 或带认证的 HTTPS 反向代理后使用。
- 兼容代理 8080 有独立的 Host 白名单和 Origin 同源校验，但流量到这里后 DSH 看到的是回环同源请求；不要把 8080 暴露到公网，只允许实际使用的 UGOS 域名/局域网地址。不要设置 `TAVERN_PROXY_ALLOWED_HOSTS=*`。
- `DSH_TRUSTED_EXTRA_HOSTS` 只填写实际使用的访问地址，不要放行不必要的 authority。
- 容器默认以 root 运行（与多数 NAS 镜像一致），`/data` 通常是宿主机上的可写目录。不要挂载 Docker socket、宿主根目录等不必要的高权限路径。
- 不要把包含真实凭据的 `.env`、日志或带 token 的链接提交到 Git 仓库或发给别人。
- 公开推送镜像时请遵守上游 AGPL-3.0 许可，并保留来源说明。

## 仓库结构与自行构建

```text
.
├── Dockerfile                    # 镜像构建：基于 node:26.14.0-bookworm-slim，安装 DSH Tavern CLI
├── entrypoint.sh                 # 首次初始化、自动更新、trusted hosts 注入、启动与守护
├── apply-trusted-hosts.mjs       # 写入 connection.trustedHosts 的脚本
├── compat-proxy.mjs              # 兼容代理（8080→3081，重写 Host/Origin）
├── docker-compose.yml / .env.example
├── _test/                        # trusted hosts 与兼容代理的单元测试
└── .github/workflows/publish.yml # 构建 amd64/arm64 并推送 Docker Hub
```

本地构建（不需要 GitHub Actions）：

```sh
docker build -t dsh-tavern:local --build-arg IMAGE_RELEASE=dev .
docker run -d --name dsh-tavern-test -p 18081:8080 \
  -e DSH_TRUSTED_EXTRA_HOSTS=192.168.1.100:18081 \
  -v /path/to/test-data:/data dsh-tavern:local
```

运行 trusted hosts 脚本测试（Node.js 环境）：

```sh
node _test/apply.test.mjs
node _test/proxy.test.mjs
```

GitHub Actions 自动构建说明：

- `Actions → Build and publish DSH Tavern image → Run workflow` 为手动触发；同时每 6 小时检查一次新版本。
- 需要 Repository secrets：`DOCKERHUB_USERNAME`（Docker Hub 用户名）和 `DOCKERHUB_TOKEN`（Docker Hub Personal Access Token，Read & Write）。
- 镜像名为 `docker.io/<DOCKERHUB_USERNAME>/dsh-tavern`，默认构建 `linux/amd64` 和 `linux/arm64`；如果 NAS 确定是 x86_64，可以在 `publish.yml` 里只保留 `linux/amd64` 加快构建。
- 更详细的 Docker Hub 描述见 [DOCKERHUB.md](DOCKERHUB.md)。
