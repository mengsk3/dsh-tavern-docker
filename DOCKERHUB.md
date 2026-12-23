# DSH Tavern Docker 镜像

基于 [flizzywine/dsh-tavern](https://github.com/flizzywine/dsh-tavern) **命令行版** 制作的 Docker 镜像。DSH Tavern 运行在容器内，用浏览器访问界面，不需要 VNC、Xvfb 或桌面环境，适合 NAS 和长期开机的 Linux 主机。

- **完整文档 / 源码**：[mengsk3/dsh-tavern-docker](https://github.com/mengsk3/dsh-tavern-docker)
- **上游项目**：[flizzywine/dsh-tavern](https://github.com/flizzywine/dsh-tavern) · [Wiki](https://github.com/flizzywine/dsh-tavern/wiki)
- **架构**：`linux/amd64`、`linux/arm64`
- **标签**：`latest`，以及 `v<源码版本>-<运行时短提交>`（例如 `v3.7.0-24553fb`）；完整标签见本仓库 **Tags** 页

> 非官方社区镜像，与 DSH Tavern、DeepSeek Harness 或任何 NAS 厂商没有隶属或背书关系。DSH Tavern 使用 AGPL-3.0 许可。

## 特性

- **浏览器访问，无需桌面**：运行的是 DSH Tavern 命令行版，不是 Electron 桌面版。
- **首次启动免下载**：镜像内置安装好的 DSH Tavern 种子，第一次启动时复制到持久化目录 `/data`，不需要在 NAS 上联网安装。
- **支持局域网和远程访问**：通过 `DSH_TRUSTED_EXTRA_HOSTS` 放行 NAS 局域网 `IP:端口`、VPN 或反向代理/UGOS 远程域名。
- **数据完全持久化**：程序、模型配置、API Key、人物卡、存档、日志、备份都在 `/data`，删除容器不丢失。
- **可更新**：拉取新镜像并重建容器后，若镜像版本标记变化，会自动调用官方安装器更新 `/data` 中的程序并保留用户数据；也可以设置 `DSH_TAVERN_AUTO_UPDATE=0` 跳过。
- **进程守护**：`docker stop` 时会正确停止酒馆服务。

## 快速开始（docker run）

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

按实际环境修改：

- `18081`：宿主机端口，可自行更换；
- `/path/to/dsh-tavern-data`：NAS 或 Linux 主机上的数据目录；
- `192.168.1.100:18081`：浏览器实际访问的 `NAS局域网IP:宿主机端口`，**端口不是容器内的 `3081` 或 `8080`**。

也可以复制 GitHub 仓库里的 `docker-compose.yml` 和 `.env.example` 到 NAS 同一目录，先生成 `.env` 并填写：

```dotenv
DOCKERHUB_USER=mengsk3
DSH_TAVERN_TAG=latest
TAVERN_PORT=18081
DSH_TRUSTED_EXTRA_HOSTS=192.168.1.100:18081
TAVERN_DATA_DIR=./dsh-tavern-data
TAVERN_PROXY_ALLOWED_HOSTS=*.ugdocker.link,192.168.1.100:18081
TZ=Asia/Shanghai
```

然后执行：

```sh
docker compose pull
docker compose up -d
docker compose logs --tail=100 dsh-tavern
```

### 绿联 UGOS 图形界面

| 项目 | 填写 |
| --- | --- |
| 镜像 | `docker.io/mengsk3/dsh-tavern:latest` |
| 容器名称 | `dsh-tavern` |
| 自动重启 | 开启（unless-stopped / always） |
| 网络模式 | `bridge`；特权模式关闭 |
| 端口映射 | 宿主机端口例如 `18081` → 容器端口 `8080`（兼容代理），TCP |
| 存储映射 | NAS 上的 `data` 文件夹 → `/data`，读写 |
| 环境变量 | `DSH_TRUSTED_EXTRA_HOSTS=<NAS局域网IP>:<宿主机端口>` |
| 兼容代理白名单 | `TAVERN_PROXY_ALLOWED_HOSTS=*.ugdocker.link,<NAS局域网IP>:<宿主机端口>` |
| 可选环境变量 | `TZ=Asia/Shanghai` |

镜像自带的 `PATH`、`DSH_TAVERN_HOST`、`DSH_TAVERN_CLI_HOME`、`DSH_TAVERN_NO_OPEN`、`DSH_TAVERN_IMAGE_RELEASE`、`DSH_TAVERN_NPM_REGISTRY` 请保留；`PUID`、`UID`、`GID` 等 NAS 注入的变量不影响本镜像。只需要映射 `data → /data`，不需要 `workspace`。

> **端口 8080 与 3081**：DSH Tavern 本身监听容器内的 `3081`；镜像还内置兼容代理监听 `8080`。代理先检查传入的 `Host` 是否在 `TAVERN_PROXY_ALLOWED_HOSTS` 白名单中（支持 `*.ugdocker.link`，`cnXX` 节点变化无需改配置，`XX` 是随机数字），并检查 `Origin` 是否与传入的 `Host` 同源；通过后才把 Host/Origin 改写为回环 authority 转给 `3081`。白名单留空时只允许 `localhost/127.0.0.1`。**绿联 UGOS 远程访问请将宿主机端口映射到容器 `8080`**；直连 `3081` 仍然可用，但不会经过兼容代理。设置 `TAVERN_COMPAT_PROXY=0` 可关闭兼容代理。

## 获取访问地址（必须带 token）

容器启动后查看日志：

```sh
docker logs dsh-tavern
```

日志会输出类似：

```text
打开网页（请复制完整地址）：http://172.17.0.2:3081/?token=xxxxxxxx
```

把 `172.17.0.2:3081` 换成 `NAS局域网IP:宿主机端口`，保留 `?token=...`：

```text
http://192.168.1.100:18081/?token=xxxxxxxx
```

每次容器/服务重启 token 都会变化，重新查看日志即可。直接打开不带 token 的地址会看到 `dsh web authentication required; reopen the URL printed by dsh web.`，这是正常的。token 是访问凭证，请勿分享。

DSH 登录成功后会写入一个按浏览器来源区分、默认有效 30 天的 Cookie；一直使用同一地址且不清浏览器 Cookie 时，后续可直接打开根地址，不必重复复制 token。

### 免复制 token 的自动登录书签（可选）

设置环境变量：

```text
TAVERN_AUTO_LOGIN_KEY=<32位以上随机密钥>
```

然后把下面的地址保存为书签：

```text
http://<NAS局域网IP>:<宿主机端口>/__tavern_login?key=<你的随机密钥>
https://<当前UGOS远程域名>/__tavern_login?key=<你的随机密钥>
```

兼容代理会从 `/data/logs/tavern.log` 读取当前最新 token 并自动 303 跳转登录，重启或更新后仍然有效，不需要再复制日志。该地址包含固定登录密钥，等同于持久凭据，请妥善保管；不设置 `TAVERN_AUTO_LOGIN_KEY` 时不启用该入口。

如果想像原版酒馆一样直接打开地址就进，可设置 `TAVERN_OPEN_LOGIN=1`：未登录的根页面会自动用当前 token 登录，无需书签。该选项会关闭酒馆自身的 token 门槛，仅建议在可信内网使用，不要暴露公网。

如果希望先经过自己的登录页再进入，可设置 `TAVERN_LOGIN_USER`（默认 `admin`）和 `TAVERN_LOGIN_PASSWORD`：访问根地址会先跳转到 `/__login`，输入正确用户名密码后代理签发带 HMAC 签名的 HttpOnly 登录 Cookie（默认 30 天，可用 `TAVERN_LOGIN_DAYS` 调整），并自动完成 DSH token 登录，用户不需要接触 token。访问 `/__logout` 可退出。可选 `TAVERN_LOGIN_SECRET` 作为 Cookie 签名密钥；访问始终为 HTTPS 时可用 `TAVERN_LOGIN_COOKIE_SECURE=1`。密码请使用长随机字符串。

## 局域网、远程访问与 `DSH_TRUSTED_EXTRA_HOSTS`

DSH 的 Web 服务有 Host/Origin 信任栅栏。DSH Tavern 命令行版启动时只信任容器内绑定地址，因此通过 NAS 局域网 IP 或远程域名访问时，必须把浏览器地址栏里的 authority 加入 `DSH_TRUSTED_EXTRA_HOSTS`。

格式：英文逗号分隔，每项写 `主机名` 或 `主机名:端口`；**不要带 `http://`、路径或末尾斜杠**。

| 访问方式 | 应包含 |
| --- | --- |
| 局域网 `http://192.168.1.100:18081/...` | `192.168.1.100:18081` |
| 反向代理/域名 `https://tavern.example.com/...` | `tavern.example.com`（HTTPS 默认 443，不写端口） |
| 非默认端口 `https://tavern.example.com:8443/...` | `tavern.example.com:8443` |
| VPN 地址 `http://100.x.x.x:18081/...` | `100.x.x.x:18081` |

多地址示例：

```text
DSH_TRUSTED_EXTRA_HOSTS=192.168.1.100:18081,tavern.example.com
```

修改环境变量后需要重启/重建容器。启动日志里应出现：

```text
[trusted-hosts] connection.trustedHosts = ["172.17.0.2:3081","192.168.1.100:18081","tavern.example.com"]
```

### 绿联 UGOS 远程访问注意事项

UGOS 远程访问会提供形如 `https://app-<...>.cnXX.ugdocker.link/` 的域名，其中 `cnXX` 的 `XX` 是随机数字（如 `cn21`、`cn34`、`cn77`，会变化）：

1. 把该域名（不带 `https://` 和末尾 `/`；HTTPS 默认 443 不用写端口）加入 `DSH_TRUSTED_EXTRA_HOSTS`。以 UGOS 远程访问页面当前显示的域名为准；重新配置容器后域名可能变化。
2. 第一次打开远程地址时，浏览器会先跳到 **UGOS 远程门户登录页**，登录完成后地址栏可能已经不带 `?token=...`，随后 DSH 显示 `dsh web authentication required`。这不是容器故障。
3. 正确顺序：先打开远程域名完成 UGOS 登录；在同一个浏览器里，再打开带最新 token 的完整地址：

   ```text
   https://<你的UGOS远程域名>/?token=<日志里最新的token>
   ```

4. 如果页面能显示但一直加载、聊天无响应或提示连接断开，说明 UGOS 远程中转没有正确转发 WebSocket。请改用 VPN 或自建 HTTPS 反向代理。

### VPN 或反向代理

- **VPN（推荐）**：连接 NAS/路由器提供的 VPN 后，把浏览器访问的 `IP:端口` 或域名加入 `DSH_TRUSTED_EXTRA_HOSTS`。
- **反向代理**：把对外域名加入 `DSH_TRUSTED_EXTRA_HOSTS`；代理需保留 `Host`、转发 WebSocket 升级请求，并在公网入口启用 HTTPS 与登录认证。
- 不建议把端口直接暴露到公网。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DSH_TRUSTED_EXTRA_HOSTS` | 空 | 额外受信任的 authority，用逗号分隔。局域网/远程访问必须设置；格式见上文。 |
| `DSH_TAVERN_PORT` | `3081` | DSH Tavern 在容器内监听的端口，通常不用改。 |
| `TAVERN_PROXY_PORT` | `8080` | 兼容代理的容器内监听端口，也是推荐的端口映射目标。 |
| `TAVERN_COMPAT_PROXY` | `1` | `1` 启用兼容代理，`0` 关闭。 |
| `TAVERN_PROXY_ALLOWED_HOSTS` | 空（仅回环） | 兼容代理允许的浏览器 Host，逗号分隔；支持 `*.ugdocker.link` 与 `host:port`。通过 8080 访问时必须列出实际访问地址。 |
| `TAVERN_AUTO_LOGIN_KEY` | 空（不启用） | 自动登录书签的固定密钥；设置后访问 `/__tavern_login?key=<密钥>` 会自动读取最新 token 并登录。 |
| `TAVERN_OPEN_LOGIN` | `0` | `1`：直接打开根地址自动用当前 token 登录；会降低安全性，仅建议可信内网使用。 |
| `TAVERN_LOGIN_USER` | `admin` | 独立登录页用户名。 |
| `TAVERN_LOGIN_PASSWORD` | 空（不启用） | 设置后启用独立登录页，进入酒馆前必须先登录。 |
| `TAVERN_LOGIN_SECRET` | 从密码派生 | 登录 Cookie 的 HMAC 签名密钥（可选）。 |
| `TAVERN_LOGIN_DAYS` | `30` | 登录 Cookie 有效天数。 |
| `TAVERN_LOGIN_COOKIE_SECURE` | `0` | `1` 时给登录 Cookie 加 `Secure`，仅限始终 HTTPS 访问时开启。 |
| `DSH_TAVERN_BIND` | 自动识别 | 容器内监听的网卡 IP；一般不用设置，不能填 `0.0.0.0`。 |
| `DSH_TAVERN_AUTO_UPDATE` | `1` | `1`：镜像版本变化时自动调用官方安装器更新 `/data`；`0`：跳过更新。 |
| `DSH_TAVERN_NPM_REGISTRY` | `https://registry.npmmirror.com` | 运行时更新使用的 npm 源；可改为 `https://registry.npmjs.org`。 |
| `DSH_TAVERN_CLI_HOME` | `/data` | 数据根目录；一般不用改。 |
| `TZ` | 未设置（UTC） | 时区，例如 `Asia/Shanghai`；Compose 配置默认设置。 |

Compose/`.env` 专用变量：`DOCKERHUB_USER`、`DSH_TAVERN_TAG`、`TAVERN_PORT`、`TAVERN_DATA_DIR`。

> **注意**：`DSH_PUBLIC_URL`、`DSH_TRUSTED_HOST`、`DSH_TRUSTED_EXTRA` 是另一个 `dsh-nas` 镜像的变量，**本镜像不读取它们**；本镜像只认 `DSH_TRUSTED_EXTRA_HOSTS`。

入口脚本每次启动都会把 `DSH_TAVERN_BIND:DSH_TAVERN_PORT` 和 `DSH_TRUSTED_EXTRA_HOSTS` 合并写入 `/data/profiles/tavern/cordis.patch.yml` 的 `connection.trustedHosts`。写入内容带托管标记，重复启动不会重复追加；如果你手工写过该 profile 的 `connection` 行，脚本会报错提示而不会覆盖。

## 数据、备份与更新

- `/data` 保存全部数据：程序、模型配置/API Key、人物卡、存档、日志、备份。升级前建议先备份该目录。
- 首次启动：入口脚本把镜像内置的 `/opt/dsh-tavern-seed` 复制到 `/data`，不联网。
- 镜像更新：拉取新镜像并用同一个 `/data` 重建容器；入口脚本发现 `/data/.image-release` 与镜像版本标记不同时，会调用镜像内的官方安装器更新 `/data` 中的程序（需要容器能访问 GitHub 与 npm）。更新失败不会删除现有数据，容器会退出；可设置 `DSH_TAVERN_AUTO_UPDATE=0` 跳过更新并继续使用旧版本。
- 容器内更新：`docker exec -it dsh-tavern dsh-tavern update`。
- 查看状态：`docker exec -it dsh-tavern dsh-tavern status`。
- 重置全部数据：停止并删除容器后清空 `/data` 对应的宿主机目录，再重新启动；入口脚本会重新从镜像种子初始化。

## 常见问题

**`dsh web authentication required; reopen the URL printed by dsh web.`**

没有带有效 token。确认 URL 末尾有 `?token=<最新日志里的token>`；重启容器后要重新取 token。使用 UGOS 远程访问时，先完成 UGOS 门户登录，再重新打开带 token 的完整地址。

**页面能打开，但 API 返回 403 或界面报错**

检查 `DSH_TRUSTED_EXTRA_HOSTS` 是否与浏览器地址栏完全一致：变量名带 `_HOSTS`，不带 `http://` 和路径，端口填浏览器看到的宿主机端口而不是 `3081`/`8080`；改完重启/重建容器；查看日志里 `[trusted-hosts]` 那行是否包含你的地址。如果用了会改写 Host 的远程中转，确认端口映射到的是兼容代理 `8080`。

**远程页面能打开，但聊天没响应/连接断开**

远程中转没有正确转发 WebSocket。改用 VPN 或保留 `Host` 并支持 WebSocket 的 HTTPS 反向代理。

**启动失败或更新后起不来**

`docker logs --tail=200 dsh-tavern` 查看日志。更新阶段失败多是容器访问不了 GitHub/npm，可尝试 `DSH_TAVERN_AUTO_UPDATE=0`。若提示找不到 profile 或 `/data` 权限问题，检查存储映射是否 `data → /data` 读写、目录是否可写。

**端口被占用或打不开**

确认端口映射是 `宿主机端口 → 8080`（兼容代理，推荐；或 `→ 3081` 直连），并同步修改 `DSH_TRUSTED_EXTRA_HOSTS` 里的端口。例如 UGOS 分配宿主机端口 `36939`，环境变量就要写 `<NAS局域网IP>:36939`。

## 安全提示

- 酒馆可以调用模型、执行工具，带 token 的访问链接就是凭证。只在可信局域网、VPN 或带认证的 HTTPS 反向代理后使用。
- 兼容代理 8080 自带 Host 白名单与 Origin 同源校验，但后端看到的是回环同源请求；不要把 8080 暴露到公网，只允许实际使用的 UGOS 域名和局域网地址，不要设置 `TAVERN_PROXY_ALLOWED_HOSTS=*`。
- `DSH_TRUSTED_EXTRA_HOSTS` 只填写实际使用的访问地址，不要放行不必要的 authority。
- 容器默认以 root 运行，`/data` 通常是宿主机上的可写目录。不要挂载 Docker socket、宿主根目录等不必要的高权限路径。
- 不要把包含真实凭据的 `.env`、日志或带 token 的链接提交到 Git 仓库或发给别人。
- 公开分发镜像时请遵守上游 AGPL-3.0 许可并保留来源说明。

## 链接

- [GitHub 仓库：完整部署说明与自行构建](https://github.com/mengsk3/dsh-tavern-docker)
- [上游项目：flizzywine/dsh-tavern](https://github.com/flizzywine/dsh-tavern)
- [上游 Wiki](https://github.com/flizzywine/dsh-tavern/wiki)
