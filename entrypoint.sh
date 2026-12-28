#!/bin/sh
# DSH Tavern 容器入口。
#
# 做四件事：
#   1. 首次启动：把镜像里预装好的 /opt/dsh-tavern-seed 复制到数据卷 /data，免去首次启动联网。
#   2. 镜像版本变化时：调用镜像自带的官方安装器更新 /data 里的程序，同时保留用户数据。
#   3. 把 DSH_TRUSTED_EXTRA_HOSTS 写入 tavern profile 的 connection.trustedHosts。
#   4. 启动 dsh-tavern（它会后台化），然后守住它的 PID，让容器保持运行。
set -eu

export DSH_TAVERN_HOST="${DSH_TAVERN_HOST:-cli}"
export DSH_TAVERN_CLI_HOME="${DSH_TAVERN_CLI_HOME:-/data}"
export DSH_TAVERN_NO_OPEN=1
export PATH="/root/.local/bin:${DSH_TAVERN_CLI_HOME}/tools/bin:${PATH}"

DATA="${DSH_TAVERN_CLI_HOME}"
SEED="/opt/dsh-tavern-seed"
STAMP_FILE="${DATA}/.image-release"
WANT_STAMP="${DSH_TAVERN_IMAGE_RELEASE:-dev}"
INSTALLER="/usr/local/share/dsh-tavern/install.sh"
PID_FILE="${DATA}/logs/tavern.pid.json"

log() { printf '[entrypoint] %s\n' "$*" >&2; }

if [ ! -f "${DATA}/.dsh-tavern-install-root" ]; then
  log "首次启动：把镜像内置的 DSH Tavern 复制到 ${DATA}（不需要联网）……"
  mkdir -p "${DATA}"
  cp -a "${SEED}/." "${DATA}/"
elif [ "$(cat "${STAMP_FILE}" 2>/dev/null || true)" != "${WANT_STAMP}" ]; then
  if [ "${DSH_TAVERN_AUTO_UPDATE:-1}" = "1" ]; then
    log "镜像版本已变化（$(cat "${STAMP_FILE}" 2>/dev/null || echo '无版本标记') → ${WANT_STAMP}），调用官方安装器更新 ${DATA}（保留数据）……"
    if ! DSH_TAVERN_HOST=cli \
         DSH_TAVERN_CLI_HOME="${DATA}" \
         DSH_TAVERN_DEFER_SERVICE_START=1 \
         DSH_TAVERN_NO_OPEN=1 \
         sh "${INSTALLER}"; then
      log "更新失败，现有数据没有被删除。可设置 DSH_TAVERN_AUTO_UPDATE=0 跳过更新并继续启动旧版本。"
      exit 1
    fi
    printf '%s\n' "${WANT_STAMP}" > "${STAMP_FILE}"
  else
    log "镜像版本(${WANT_STAMP})与数据目录版本不同；DSH_TAVERN_AUTO_UPDATE!=1，跳过更新，继续使用数据目录中的现有版本。"
  fi
else
  log "使用已有安装（${WANT_STAMP}）。"
fi

export DSH_TAVERN_PORT="${DSH_TAVERN_PORT:-3081}"

if [ -z "${DSH_TAVERN_BIND:-}" ]; then
  # DSH / DSH Tavern 都不接受 0.0.0.0，只接受具体网卡地址。
  # 绑定容器自己的 IPv4，由 Docker 的端口映射把宿主机端口转发进来。
  DSH_TAVERN_BIND="$(node -e '
    const os = require("node:os");
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.family === "IPv4" && !a.internal) {
          process.stdout.write(a.address);
          process.exit(0);
        }
      }
    }
    process.exit(1);
  ')"
  export DSH_TAVERN_BIND
fi

if [ -z "${DSH_TAVERN_BIND:-}" ]; then
  log "无法自动识别容器 IPv4，请设置 DSH_TAVERN_BIND。"
  exit 1
fi

log "监听 ${DSH_TAVERN_BIND}:${DSH_TAVERN_PORT}；额外信任的 Host: ${DSH_TRUSTED_EXTRA_HOSTS:-<空>}"
node /usr/local/bin/apply-trusted-hosts.mjs

log "启动 DSH Tavern……"
dsh-tavern start

PID="$(node -e '
  const fs = require("node:fs");
  try {
    const record = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    if (Number.isInteger(record.pid) && record.pid > 0) process.stdout.write(String(record.pid));
  } catch {}
' "${PID_FILE}")"

if [ -z "${PID}" ]; then
  log "未能在 ${PID_FILE} 中读到服务 PID，容器退出。"
  exit 1
fi

cleanup() {
  log "收到停止信号，正在停止 DSH Tavern（PID ${PID}）……"
  if [ -n "${PROXY_PID:-}" ]; then
    kill "${PROXY_PID}" 2>/dev/null || true
  fi
  dsh-tavern stop || true
  exit 0
}
trap cleanup TERM INT

PROXY_PID=""
PROXY_PORT="${TAVERN_PROXY_PORT:-8080}"
if [ "${TAVERN_COMPAT_PROXY:-1}" = "1" ] && [ "${PROXY_PORT}" != "0" ]; then
  log "启动兼容代理：容器端口 ${PROXY_PORT} → ${DSH_TAVERN_BIND}:${DSH_TAVERN_PORT}（后端 Host/Origin 改写为 127.0.0.1:${DSH_TAVERN_PORT}）"
  TAVERN_PROXY_PORT="${PROXY_PORT}" node /usr/local/bin/compat-proxy.mjs &
  PROXY_PID=$!
  sleep 1
  if ! kill -0 "${PROXY_PID}" 2>/dev/null; then
    log "兼容代理启动失败（端口 ${PROXY_PORT} 可能被占用，可设置 TAVERN_COMPAT_PROXY=0 关闭代理）。"
    dsh-tavern stop || true
    exit 1
  fi
fi

log "DSH Tavern 正在运行：PID ${PID}。从上方日志里复制带 token 的完整地址，把主机:端口换成 NAS 的局域网 IP 与宿主机端口后再打开。"
if [ -n "${PROXY_PID}" ]; then
  log "推荐把宿主机端口映射到容器的 ${PROXY_PORT}（兼容代理），这样局域网、UGOS 远程入口等都可用；直连 3081 仍然可用。"
fi

read_pid() {
  node -e '
    const fs = require("node:fs");
    try {
      const record = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (Number.isInteger(record.pid) && record.pid > 0) process.stdout.write(String(record.pid));
    } catch {}
  ' "${PID_FILE}"
}

# dsh-tavern start 会 fork 并立即返回，这里守住服务进程，避免容器直接退出。
# 酒馆界面/CLI 自己更新或“重启服务”时，旧进程退出后由更新器拉起新 PID，
# 所以旧 PID 消失时先看 PID 记录有没有换成新进程，不能直接退出容器。
while :; do
  if [ -n "${PROXY_PID}" ] && ! kill -0 "${PROXY_PID}" 2>/dev/null; then
    log "兼容代理进程已退出，容器退出。"
    exit 1
  fi

  if ! kill -0 "${PID}" 2>/dev/null; then
    NEW_PID="$(read_pid)"
    if [ -n "${NEW_PID}" ] && [ "${NEW_PID}" != "${PID}" ] && kill -0 "${NEW_PID}" 2>/dev/null; then
      log "DSH Tavern 已由更新/重启拉起新进程：PID ${PID} → ${NEW_PID}，容器继续运行。"
      PID="${NEW_PID}"
      continue
    fi

    # 页面内自行更新时，安装器会先停掉旧服务，再下载/安装依赖，最后才启动新服务；
    # 这一步在 NAS 上可能持续几分钟。存在安装锁时最多等 5 分钟，不能过早重启或退出。
    INSTALL_LOCK="${DATA}/.tavern-install.lock"
    WAIT=0
    LOCK_SEEN=0
    ABSENT=0
    while [ "${WAIT}" -lt 150 ]; do
      NEW_PID="$(read_pid)"
      if [ -n "${NEW_PID}" ] && [ "${NEW_PID}" != "${PID}" ] && kill -0 "${NEW_PID}" 2>/dev/null; then
        break
      fi
      if [ -e "${INSTALL_LOCK}" ]; then
        if [ "${LOCK_SEEN}" -eq 0 ]; then
          log "检测到酒馆正在自行更新/安装（存在 .tavern-install.lock），等待更新完成并拉起新服务（最长 5 分钟）……"
        fi
        LOCK_SEEN=1
        ABSENT=0
      else
        ABSENT=$((ABSENT + 1))
        if [ "${ABSENT}" -ge 8 ]; then
          break
        fi
      fi
      sleep 2
      WAIT=$((WAIT + 1))
    done

    if [ -n "${NEW_PID}" ] && [ "${NEW_PID}" != "${PID}" ] && kill -0 "${NEW_PID}" 2>/dev/null; then
      log "DSH Tavern 已由更新/重启拉起新进程：PID ${PID} → ${NEW_PID}，容器继续运行。"
      PID="${NEW_PID}"
      continue
    fi

    log "DSH Tavern 进程已退出且等待后仍没有新进程，尝试重新启动服务……"
    if dsh-tavern start; then
      NEW_PID="$(read_pid)"
      if [ -n "${NEW_PID}" ] && kill -0 "${NEW_PID}" 2>/dev/null; then
        PID="${NEW_PID}"
        log "DSH Tavern 已重新启动：PID ${PID}。"
        continue
      fi
    fi

    log "DSH Tavern 重新启动失败，容器退出（由 restart 策略决定是否重启）。"
    exit 1
  fi

  sleep 2
done
