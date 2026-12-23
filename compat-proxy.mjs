#!/usr/bin/env node
// 兼容代理（加固版）：监听容器端口 TAVERN_PROXY_PORT（默认 8080），转发到容器内的 DSH Tavern。
//
// 用途：
//   绿联 UGOS 远程访问的域名会变化（如 cn21 → cn34 → cn77），而 DSH 的信任列表只接受精确域名。
//   本代理先做校验，再把后端看到的 Host 和 Origin 统一改写为同一个回环 authority：
//       Host:   127.0.0.1:<DSH 内网端口>
//       Origin: http://127.0.0.1:<DSH 内网端口>
//   DSH 的 Host/Origin 校验和 Tavern 自己的同源校验都会通过；请求仍须携带有效的
//   会话 Cookie / 启动 token，代理本身不做身份认证。
//
// 加固：
//   1. TAVERN_PROXY_ALLOWED_HOSTS 白名单。支持：
//        *.ugdocker.link        任意子域名（任意端口）
//        192.168.1.100:36939    精确 host:port
//        192.168.1.100          精确 host，任意端口
//        localhost / 127.0.0.1  回环地址始终允许
//      不设置时只允许回环地址（局域网/远程会被 403）。
//   2. 浏览器带了 Origin 时，Origin 必须与传入的 Host 同源，否则直接 403；
//      这样不会把恶意网页的跨站请求改写成“同源”请求。Origin: null 保持原样交给后端判断。
//   3. WebSocket 升级请求走同样的 Host/Origin 校验与改写。

import http from 'node:http'
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'

const targetHost = process.env.DSH_TAVERN_BIND || '127.0.0.1'
const targetPort = Number(process.env.DSH_TAVERN_PORT || 3081)
const listenPort = Number(process.env.TAVERN_PROXY_PORT || 8080)
const rawAllowList = String(process.env.TAVERN_PROXY_ALLOWED_HOSTS || '').trim()
const autoLoginKey = String(process.env.TAVERN_AUTO_LOGIN_KEY || '')
const openLogin = process.env.TAVERN_OPEN_LOGIN === '1'
const tokenLogFile =
  process.env.TAVERN_TOKEN_LOG_FILE ||
  `${process.env.DSH_TAVERN_CLI_HOME || '/data'}/logs/tavern.log`

if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
  console.error(`[compat-proxy] 无效的 DSH_TAVERN_PORT: ${process.env.DSH_TAVERN_PORT}`)
  process.exit(1)
}
if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) {
  console.error(`[compat-proxy] 无效的 TAVERN_PROXY_PORT: ${process.env.TAVERN_PROXY_PORT}`)
  process.exit(1)
}

const internalAuthority = `127.0.0.1:${targetPort}`
const internalOrigin = `http://${internalAuthority}`

/** 把 host[:port] 或 [ipv6][:port] 拆开，统一小写。 */
function splitAuthority(authority) {
  const text = String(authority ?? '').trim().toLowerCase()
  if (!text) return null
  if (text.startsWith('[')) {
    const end = text.indexOf(']')
    if (end < 0) return null
    const hostname = text.slice(0, end + 1)
    const rest = text.slice(end + 1)
    if (rest && !/^:\d+$/.test(rest)) return null
    return { hostname, port: rest ? rest.slice(1) : null }
  }
  const colon = text.lastIndexOf(':')
  if (colon >= 0 && /^\d+$/.test(text.slice(colon + 1))) {
    return { hostname: text.slice(0, colon), port: text.slice(colon + 1) }
  }
  return { hostname: text, port: null }
}

function isLoopbackHostname(hostname) {
  const bare = hostname.replace(/^\[|\]$/g, '')
  return bare === 'localhost' || bare === '::1' || /^127(?:\.\d{1,3}){3}$/.test(bare)
}

function parseAllowList(raw) {
  const entries = raw
    .split(/[,\r\n]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  const patterns = []
  for (const entry of entries) {
    if (entry === '*') {
      patterns.push({ hostname: '*', port: null })
      continue
    }
    if (entry.includes('://') || entry.includes('/') || /\s/.test(entry)) {
      throw new Error(`TAVERN_PROXY_ALLOWED_HOSTS 条目应为 host 或 host:port，不带协议和路径：${entry}`)
    }
    const parsed = splitAuthority(entry)
    if (!parsed || !parsed.hostname) {
      throw new Error(`TAVERN_PROXY_ALLOWED_HOSTS 条目无效：${entry}`)
    }
    if (parsed.port !== null && (Number(parsed.port) < 1 || Number(parsed.port) > 65535)) {
      throw new Error(`TAVERN_PROXY_ALLOWED_HOSTS 条目端口无效：${entry}`)
    }
    if (parsed.hostname.startsWith('*.') && parsed.hostname.length <= 2) {
      throw new Error(`TAVERN_PROXY_ALLOWED_HOSTS 通配条目不完整：${entry}`)
    }
    patterns.push(parsed)
  }
  return patterns
}

let allowedPatterns
try {
  allowedPatterns = parseAllowList(rawAllowList)
} catch (error) {
  console.error(`[compat-proxy] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

function isAllowedHost(authority) {
  const parsed = splitAuthority(authority)
  if (!parsed || !parsed.hostname) return false
  if (isLoopbackHostname(parsed.hostname)) return true
  if (allowedPatterns.length === 0) return false
  return allowedPatterns.some((pattern) => {
    if (pattern.hostname === '*') return true
    if (pattern.port !== null && pattern.port !== parsed.port) return false
    if (pattern.hostname.startsWith('*.')) {
      const suffix = pattern.hostname.slice(1)
      return parsed.hostname.endsWith(suffix) && parsed.hostname.length > suffix.length
    }
    return parsed.hostname === pattern.hostname
  })
}

function isAllowedOrigin(origin, host) {
  if (origin === undefined) return true
  if (origin === 'null') return true
  let originUrl
  try {
    originUrl = new URL(origin)
  } catch {
    return false
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false
  let hostUrl
  try {
    hostUrl = new URL(`${originUrl.protocol}//${host}`)
  } catch {
    return false
  }
  return originUrl.host.toLowerCase() === hostUrl.host.toLowerCase()
}

function isAllowedRequest(headers) {
  if (!isAllowedHost(headers.host)) return false
  return isAllowedOrigin(headers.origin, headers.host)
}

function keysEqual(left, right) {
  const leftHash = createHash('sha256').update(left).digest()
  const rightHash = createHash('sha256').update(right).digest()
  return timingSafeEqual(leftHash, rightHash)
}

/** 从 tavern.log 里取最后一次出现的 token（服务重启/更新后日志会追加新的 token）。 */
function readCurrentToken() {
  let text
  try {
    text = readFileSync(tokenLogFile, 'utf8')
  } catch {
    return null
  }
  const pattern = /[?&]token=([A-Za-z0-9_-]+)/g
  let match
  let last = null
  while ((match = pattern.exec(text)) !== null) last = match[1]
  return last
}

function handleAutoLogin(req, res, requestUrl) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('method not allowed')
    return
  }
  const provided = requestUrl.searchParams.get('key') || ''
  if (!provided || !keysEqual(provided, autoLoginKey)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end('compat-proxy: invalid auto-login key')
    return
  }
  const token = readCurrentToken()
  if (!token) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end('compat-proxy: cannot read current launch token from tavern log yet')
    return
  }
  res.writeHead(303, {
    Location: `/?token=${encodeURIComponent(token)}`,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  })
  res.end()
}

function rewriteRequestHeaders(source) {
  const headers = { ...source }
  headers.host = internalAuthority
  // 'null' 是不透明来源（沙箱 iframe），保留它，不把沙箱内容变成“同源”。
  if (typeof headers.origin === 'string' && headers.origin !== 'null') {
    headers.origin = internalOrigin
  }
  return headers
}

function rewriteResponseHeaders(source) {
  const headers = { ...source }
  if (typeof headers.location === 'string' && headers.location.startsWith(internalOrigin)) {
    const rest = headers.location.slice(internalOrigin.length)
    headers.location = rest.startsWith('/') ? rest : `/${rest}`
  }
  return headers
}

function targetRequestOptions(req, headers) {
  return {
    host: targetHost,
    port: targetPort,
    method: req.method,
    path: req.url,
    headers,
  }
}

const server = http.createServer((req, res) => {
  if (!isAllowedRequest(req.headers)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('compat-proxy: host/origin not allowed')
    return
  }

  let requestUrl
  try {
    requestUrl = new URL(req.url || '/', 'http://localhost')
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('compat-proxy: invalid URL')
    return
  }
  if (autoLoginKey && requestUrl.pathname === '/__tavern_login') {
    handleAutoLogin(req, res, requestUrl)
    return
  }

  let upstream
  try {
    upstream = http.request(targetRequestOptions(req, rewriteRequestHeaders(req.headers)))
  } catch (error) {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(`compat-proxy: ${error.message}`)
    return
  }

  upstream.on('response', (upstreamRes) => {
    // 可选“原版酒馆式”直接进入：未登录的根页面返回 401 时，自动用日志里的当前 token 跳转登录。
    if (
      openLogin &&
      upstreamRes.statusCode === 401 &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      requestUrl.pathname === '/' &&
      !requestUrl.searchParams.has('token')
    ) {
      const token = readCurrentToken()
      if (token) {
        upstreamRes.resume()
        res.writeHead(303, {
          Location: `/?token=${encodeURIComponent(token)}`,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        })
        res.end()
        return
      }
    }
    try {
      res.writeHead(upstreamRes.statusCode || 502, rewriteResponseHeaders(upstreamRes.headers))
    } catch (error) {
      upstreamRes.resume()
      res.destroy(error)
      return
    }
    upstreamRes.pipe(res)
    upstreamRes.on('error', () => res.destroy())
  })

  upstream.on('error', (error) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(`compat-proxy: 无法连接 DSH Tavern (${error.code || error.message})`)
    } else {
      res.destroy()
    }
  })

  req.on('aborted', () => upstream.destroy())
  req.pipe(upstream)
})

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {})
  if (!isAllowedRequest(req.headers)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    return
  }

  let upstream
  try {
    upstream = http.request(targetRequestOptions(req, rewriteRequestHeaders(req.headers)))
  } catch {
    socket.destroy()
    return
  }

  upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
    const lines = [`HTTP/1.1 ${upstreamRes.statusCode || 101} ${upstreamRes.statusMessage || ''}`]
    for (let index = 0; index < upstreamRes.rawHeaders.length; index += 2) {
      lines.push(`${upstreamRes.rawHeaders[index]}: ${upstreamRes.rawHeaders[index + 1]}`)
    }
    socket.write(`${lines.join('\r\n')}\r\n\r\n`)
    if (upstreamHead?.length) socket.write(upstreamHead)
    if (head?.length) upstreamSocket.write(head)
    upstreamSocket.pipe(socket)
    socket.pipe(upstreamSocket)
    upstreamSocket.on('error', () => socket.destroy())
    socket.on('close', () => upstreamSocket.destroy())
  })

  upstream.on('response', (upstreamRes) => {
    const lines = [`HTTP/1.1 ${upstreamRes.statusCode || 502} ${upstreamRes.statusMessage || ''}`]
    for (let index = 0; index < upstreamRes.rawHeaders.length; index += 2) {
      lines.push(`${upstreamRes.rawHeaders[index]}: ${upstreamRes.rawHeaders[index + 1]}`)
    }
    socket.write(`${lines.join('\r\n')}\r\n\r\n`)
    upstreamRes.pipe(socket)
  })

  upstream.on('error', () => socket.destroy())
  socket.on('close', () => upstream.destroy())
  upstream.end()
})

server.on('clientError', (_error, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
})

server.listen(listenPort, '0.0.0.0', () => {
  console.log(
    `[compat-proxy] 监听 0.0.0.0:${listenPort} -> ${targetHost}:${targetPort}；` +
      `后端 Host/Origin 统一改写为 ${internalAuthority}；允许的 Host: ${rawAllowList || '(仅回环地址)'}；` +
      `自动登录入口: ${autoLoginKey ? '/__tavern_login?key=***' : '未启用'}；` +
      `无需 token 直接打开: ${openLogin ? '开启' : '关闭'}`,
  )
})
