# syntax=docker/dockerfile:1
#
# DSH Tavern（命令行版）Docker 镜像，供 NAS / Linux Docker 主机使用。
#
# 上游项目：https://github.com/flizzywine/dsh-tavern
# DSH Tavern 的安装脚本会安装它自己的 DSH 运行时；本镜像只在构建时执行一次安装，
# 把安装好的目录作为“种子”放进镜像。容器首次启动时会把种子复制到数据卷 /data，
# 之后启动直接使用 /data，不依赖首次启动时联网。

FROM node:26.14.0-bookworm-slim

# 由 GitHub Actions 传入，用于判断数据目录里的版本是否落后于镜像版本。
ARG IMAGE_RELEASE=dev
# 构建期间使用的 npm 源；运行时可在 .env 里用 DSH_TAVERN_NPM_REGISTRY 覆盖。
ARG NPM_REGISTRY=https://registry.npmjs.org
# 安装脚本地址；上游的 runtime-archive-main 分支由 CI 持续更新。
ARG TAVERN_INSTALL_URL=https://raw.githubusercontent.com/flizzywine/dsh-tavern/runtime-archive-main/install.sh

ENV DEBIAN_FRONTEND=noninteractive \
    DSH_TAVERN_HOST=cli \
    DSH_TAVERN_CLI_HOME=/data \
    DSH_TAVERN_NO_OPEN=1 \
    DSH_TAVERN_IMAGE_RELEASE=${IMAGE_RELEASE} \
    DSH_TAVERN_NPM_REGISTRY=https://registry.npmmirror.com \
    PATH="/root/.local/bin:/data/tools/bin:${PATH}"

# ripgrep / git 供 Agent 使用；procps 是 dsh-tavern 识别自己进程所必需的工具；
# bubblewrap 是 DSH 的 Linux 沙箱后端之一（不可用时 DSH 会自行降级）；tini 负责回收进程和转发信号。
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bubblewrap ca-certificates curl git procps ripgrep tar tini \
 && rm -rf /var/lib/apt/lists/*

RUN install -d /usr/local/share/dsh-tavern \
 && curl -fsSL "${TAVERN_INSTALL_URL}" -o /usr/local/share/dsh-tavern/install.sh \
 && echo "[build] DSH Tavern release stamp: ${DSH_TAVERN_IMAGE_RELEASE}" \
 && DSH_TAVERN_DEFER_SERVICE_START=1 DSH_TAVERN_NPM_REGISTRY="${NPM_REGISTRY}" sh /usr/local/share/dsh-tavern/install.sh \
 && test -f /data/apps/dsh-tavern/bin/dsh-tavern.mjs \
 && printf '%s\n' "${DSH_TAVERN_IMAGE_RELEASE}" > /data/.image-release \
 && mv /data /opt/dsh-tavern-seed \
 && rm -rf /root/.npm /root/.cache /tmp/dsh-tavern-install.* \
 && printf '%s\n' '#!/bin/sh' 'exec node "/data/apps/dsh-tavern/bin/dsh-tavern.mjs" "$@"' > /usr/local/bin/dsh-tavern \
 && chmod 755 /usr/local/bin/dsh-tavern

COPY entrypoint.sh /usr/local/bin/dsh-tavern-entrypoint.sh
COPY apply-trusted-hosts.mjs /usr/local/bin/apply-trusted-hosts.mjs
COPY compat-proxy.mjs /usr/local/bin/compat-proxy.mjs
RUN chmod 755 /usr/local/bin/dsh-tavern-entrypoint.sh /usr/local/bin/apply-trusted-hosts.mjs /usr/local/bin/compat-proxy.mjs

# 运行时的数据目录由 entrypoint.sh 在卷内初始化。
WORKDIR /data
EXPOSE 3081 8080

ENTRYPOINT ["tini", "--", "/usr/local/bin/dsh-tavern-entrypoint.sh"]
