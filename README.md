# DSH Tavern Docker 镜像（NAS / Linux 无头部署）

基于 [flizzywine/dsh-tavern](https://github.com/flizzywine/dsh-tavern) 的**命令行版**制作：酒馆运行在容器里，浏览器访问它的 Web 界面，不需要 VNC 或图形桌面。镜像由 GitHub Actions 构建并推送到 Docker Hub，NAS 只负责拉取和运行。

> 社区自建镜像，不是 DSH Tavern 或绿联 NAS 的官方产物。DSH Tavern 采用 AGPL-3.0 许可，公开分发镜像时请遵守其许可要求。DSH Tavern 迭代较快，本仓库不保证所有版本、所有 NAS 环境开箱即用，请以容器日志为准。

## 工作方式

- 镜像构建时执行 DSH Tavern 官方安装脚本，做出一份完整的初始安装（`DSH_TAVERN_HOST=cli`、`DSH_TAVERN_CLI_HOME=/data`），然后保存到 `/opt/dsh-tavern-seed`。
- 容器首次启动时把种子复制到持久化的 `/data`，**首次启动不需要联网下载程序**；之后的设置、API Key、人物卡、存档、日志、备份都在 `/data`。
- 拉起镜像的新版本后，entrypoint 发现版本标记变化时会调用镜像里的官方安装器更新 `/data` 中的程序，同时保留用户数据。设置 `DSH_TAVERN_AUTO_UPDATE=0` 可以跳过这一步、继续用 `/data` 里的旧版本。
- 容器内启动 `dsh-tavern start` 后，服务在后台运行并打印带 token 的访问链接；entrypoint 守住服务进程，`docker stop` 时会调用 `dsh-tavern stop`。
- 入口脚本会把 `DSH_TAVERN_BIND:3081` 和 `DSH_TRUSTED_EXTRA_HOSTS` 写进 `/data/profiles/tavern/cordis.patch.yml` 的 `connection.trustedHosts`，用来通过 DSH 的 Host/Origin 信任栅栏。

## 一、在 GitHub 上构建并推送到 Docker Hub

1. 在 GitHub 新建一个**空的**仓库（例如 `dsh-tavern-image`），把本目录的全部文件推上去。不要复用之前的 `dsh-nas`、`dsh-docker` 仓库。
2. 在 Docker Hub 创建仓库 `dsh-tavern`（公开或私有均可）。如果改名字，同步修改 `.github/workflows/publish.yml` 顶部的 `IMAGE_NAME`。
3. 在新的 GitHub 仓库中打开 **Settings → Secrets and variables → Actions**，添加两个 Repository secret：
   - `DOCKERHUB_USERNAME`：Docker Hub 用户名
   - `DOCKERHUB_TOKEN`：Docker Hub 的 Personal Access Token，权限选 **Read & Write**
4. 打开新仓库的 **Actions** 页面，选择 **Build and publish DSH Tavern image**，点 **Run workflow**。之后工作流也会每 6 小时自动检查一次新版本。
5. 构建成功后，Docker Hub 上会有 `docker.io/<用户名>/dsh-tavern:latest` 和一个版本标签，例如 `v3.7.0-a1b2c3d`。

工作流默认构建 `linux/amd64` 和 `linux/arm64` 两种架构。确定 NAS 是 x86_64 时，可以把 `publish.yml` 里的 `platforms` 改成只保留 `linux/amd64`，构建更快也更可靠。ARM 构建通过 QEMU 模拟，首次构建耗时较长属于正常现象。

## 二、在 NAS（Docker Compose）上运行

把 `docker-compose.yml` 和 `.env.example` 放到 NAS 的同一个目录，把 `.env.example` 复制为 `.env` 并修改：

```dotenv
DOCKERHUB_USER=你的DockerHub用户名
DSH_TAVERN_TAG=latest
TAVERN_PORT=18081
# 浏览器访问用的地址：NAS的局域网IP:上面的端口（端口是宿主机端口，不是3081）
DSH_TRUSTED_EXTRA_HOSTS=192.168.1.100:18081
TAVERN_DATA_DIR=./dsh-tavern-data
```

然后执行：

```sh
docker compose pull
docker compose up -d
docker logs dsh-tavern
```

在日志里找到类似下面的一行（每次启动 token 可能变化）：

```text
打开网页（请复制完整地址）：http://172.18.0.5:3081/?token=xxxxxxxx
```

把其中的 `172.18.0.5:3081` 换成 **NAS 的局域网 IP 和 `TAVERN_PORT`**，保留路径与 `?token=...`，例如：

```text
http://192.168.1.100:18081/?token=xxxxxxxx
```

完整链接包含访问凭证，请只在可信局域网内使用，不要发给别人。

在 NAS 的 Docker 图形界面里手工建容器时，对应关系是：

| 项目 | 填写 |
| --- | --- |
| 镜像 | `docker.io/<用户名>/dsh-tavern:latest` |
| 端口映射 | `<TAVERN_PORT>` → 容器端口 `3081`（TCP） |
| 存储映射 | NAS 上的数据目录 → `/data`（读写） |
| 环境变量 | `DSH_TAVERN_PORT=3081`、`DSH_TRUSTED_EXTRA_HOSTS=<NAS IP>:<TAVERN_PORT>` |

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DSH_TRUSTED_EXTRA_HOSTS` | 空 | 浏览器访问时使用的额外 authority，逗号或换行分隔。如 `192.168.1.100:18081`、`tavern.example.com`、`tavern.example.com:8443`。**不要带 `http://`、路径或查询串**。不带端口表示该主机的任意端口都接受。直连 NAS 时必须填 `<局域网IP>:<宿主机发布端口>`，否则界面能打开但 API 会返回 403。 |
| `TAVERN_PORT` | `18081` | 宿主机发布端口（compose 用），只在 Compose 中生效。 |
| `TAVERN_DATA_DIR` | `./dsh-tavern-data` | 宿主机上的 `/data` 数据目录。 |
| `DSH_TAVERN_BIND` | 自动识别 | 容器内监听的网卡 IP；一般不用设置。只能填具体 IP，不能填 `0.0.0.0`。 |
| `DSH_TAVERN_PORT` | `3081` | 容器内监听端口；改了它也要同步修改 compose 的端口映射和信任列表中的端口。 |
| `DSH_TAVERN_AUTO_UPDATE` | `1` | `1`：镜像版本变化时调用官方安装器更新 `/data`；`0`：跳过，继续使用 `/data` 中的旧版本。 |
| `DSH_TAVERN_NPM_REGISTRY` | `https://registry.npmmirror.com` | 运行时更新所用的 npm 源；可改为 `https://registry.npmjs.org`。 |
| `DSH_TAVERN_TAG` | `latest` | 拉取/构建时使用的镜像标签（只在 Compose/本地使用）。 |
| `TZ` | `Asia/Shanghai` | 时区。 |

### 关于 `DSH_TRUSTED_EXTRA_HOSTS`

DSH 的 Web 服务有 Host/Origin 信任栅栏：只接受回环地址、监听器绑定地址和配置里的 `trustedHosts`。DSH Tavern 命令行版启动时只把 `DSH_TAVERN_BIND` 放进 `--trusted-host`，所以从 NAS 的局域网 IP（或反向代理域名）访问时，浏览器发来的 `Host: 192.168.1.100:18081` 不在信任范围内，API 会返回 403。

本镜像的 entrypoint 每次启动都会执行 `apply-trusted-hosts.mjs`，把以下两个来源合并写入 `/data/profiles/tavern/cordis.patch.yml`：

1. 自动生成的容器内绑定地址 `DSH_TAVERN_BIND:DSH_TAVERN_PORT`；
2. `DSH_TRUSTED_EXTRA_HOSTS` 里列出的条目。

写入内容被 `# >>> dsh-tavern-docker trusted hosts ...` 和 `# <<< ... <<<` 两条注释包住，重复启动不会重复追加。修改 `.env` 后执行 `docker compose up -d` 重建容器即可刷新。若手工改过这个 profile 的 `connection` 行，脚本会报错提示，而不是覆盖你的配置。

如果通过反向代理访问，请把代理对外的域名（以及非默认端口，如有）加入 `DSH_TRUSTED_EXTRA_HOSTS`；反向代理需要保留 `Host`，转发 WebSocket 升级请求，并对公网入口加 HTTPS 与登录认证。

## 更新与维护

- 拉取新镜像并重建容器：`docker compose pull && docker compose up -d`。首次使用新镜像启动时，entrypoint 会检测版本标记并调用官方安装器更新 `/data`（需要容器能访问 GitHub 与 npm；这不会删除用户数据）。如果不需要自动更新，在 `.env` 里设置 `DSH_TAVERN_AUTO_UPDATE=0`。
- 也可以在容器内更新：`docker exec -it dsh-tavern dsh-tavern update`（或酒馆界面里的检查更新）。更新后的程序同样保存在 `/data`，删容器不丢。
- 查看状态：`docker exec -it dsh-tavern dsh-tavern status`。
- 重置全部数据：停止容器后删除 `TAVERN_DATA_DIR` 对应目录，再重新启动（会重新从镜像种子初始化）。
- 用户数据、API Key 等全部在 `/data`；升级镜像前建议备份该目录。

## 安全提示

- 酒馆是一个可以调用模型、执行工具的服务，访问链接中的 token 就是凭证。不要把 `TAVERN_PORT` 直接暴露到公网；远程访问请走 VPN，或在前面加 HTTPS 反向代理和认证。
- 容器默认以 root 运行（与多数 NAS 镜像一致），`/data` 通常是宿主机上的可写目录。不要给容器挂载 Docker socket、宿主根目录等不必要的高权限路径。
- `DSH_TRUSTED_EXTRA_HOSTS` 只填你实际使用的访问地址，不要为了省事写成宿主机的裸 IP（不带端口）去放行该主机的所有端口。
