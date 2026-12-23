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
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'

const targetHost = process.env.DSH_TAVERN_BIND || '127.0.0.1'
const targetPort = Number(process.env.DSH_TAVERN_PORT || 3081)
const listenPort = Number(process.env.TAVERN_PROXY_PORT || 8080)
const rawAllowList = String(process.env.TAVERN_PROXY_ALLOWED_HOSTS || '').trim()
const autoLoginKey = String(process.env.TAVERN_AUTO_LOGIN_KEY || '')
const openLogin = process.env.TAVERN_OPEN_LOGIN === '1'
const loginUser = String(process.env.TAVERN_LOGIN_USER || 'admin')
const loginPassword = String(process.env.TAVERN_LOGIN_PASSWORD || '')
const loginEnabled = loginPassword.length > 0
const loginSecret =
  String(process.env.TAVERN_LOGIN_SECRET || '') ||
  (loginEnabled ? createHash('sha256').update(`tavern-login:${loginPassword}`).digest('hex') : '')
const loginDays = Math.max(1, Number(process.env.TAVERN_LOGIN_DAYS || 30) || 30)
const loginCookieSecure = process.env.TAVERN_LOGIN_COOKIE_SECURE === '1'
const loginCookieName = 'tavern_login'
const directLogin = openLogin || loginEnabled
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

function loginPageHtml(errorMessage) {
  const errorBlock = errorMessage ? `<div class="error">${errorMessage}</div>` : ''
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DSH Tavern 登录</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #f4f1ec; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans SC", "Microsoft YaHei", sans-serif; color: #2c2420; }
  .card { width: min(92vw, 380px); padding: 34px 30px 30px; background: #fff; border-radius: 18px; box-shadow: 0 18px 50px rgba(60, 40, 30, .14); }
  .brand { font-size: 26px; font-weight: 800; letter-spacing: -0.5px; margin-bottom: 4px; }
  .brand span { color: #d97979; }
  .subtitle { font-size: 13px; color: #8b7c72; margin-bottom: 24px; }
  label { display: block; font-size: 13px; font-weight: 600; margin: 14px 0 6px; color: #5b4d45; }
  input { width: 100%; height: 42px; padding: 0 12px; border: 1px solid #dcd3cb; border-radius: 10px; background: #fbf9f7; font-size: 15px; outline: none; }
  input:focus { border-color: #d97979; box-shadow: 0 0 0 3px rgba(217, 121, 121, .14); }
  button { width: 100%; height: 44px; margin-top: 22px; border: 0; border-radius: 10px; background: #b95f5f; color: #fff; font-size: 15px; font-weight: 700; cursor: pointer; }
  button:hover { background: #a85050; }
  .error { margin-top: 16px; padding: 10px 12px; border-radius: 9px; background: #fdecec; color: #b42318; font-size: 13px; }
  .hint { margin-top: 18px; font-size: 12px; color: #9a8d84; line-height: 1.6; }
</style>
</head>
<body>
  <form class="card" method="post" action="/__login">
    <div class="brand">DSH <span>Tavern</span></div>
    <div class="subtitle">酒馆 · 请输入登录凭据</div>
    <label for="username">用户名</label>
    <input id="username" name="username" type="text" autocomplete="username" autocapitalize="off" spellcheck="false" required autofocus>
    <label for="password">密码</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required>
    <button type="submit">进入酒馆</button>
    ${errorBlock}
    <div class="hint">登录状态会保存在本浏览器中；清除浏览器数据或退出后需要重新登录。</div>
  </form>
</body>
</html>`
}

function signLoginCookie(expiresAt) {
  const signature = createHmac('sha256', loginSecret).update(`${loginUser}\n${expiresAt}`).digest('base64url')
  return `${expiresAt}.${signature}`
}

function loginCookieHeader(value, maxAgeSeconds) {
  const expires = new Date(Date.now() + maxAgeSeconds * 1000).toUTCString()
  return `${loginCookieName}=${value}; Max-Age=${maxAgeSeconds}; Expires=${expires}; Path=/; HttpOnly; SameSite=Lax${loginCookieSecure ? '; Secure' : ''}`
}

function hasValidLogin(req) {
  if (!loginEnabled) return true
  const header = String(req.headers.cookie || '')
  let raw
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() === loginCookieName) {
      raw = part.slice(index + 1).trim()
      break
    }
  }
  if (!raw) return false
  const dot = raw.indexOf('.')
  if (dot <= 0) return false
  const expiresAt = Number(raw.slice(0, dot))
  const signature = raw.slice(dot + 1)
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false
  const expected = createHmac('sha256', loginSecret)
    .update(`${loginUser}\n${expiresAt}`)
    .digest('base64url')
  if (signature.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
}

function handleLogin(req, res) {
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (hasValidLogin(req)) {
      res.writeHead(303, { Location: '/', 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
    })
    res.end(req.method === 'HEAD' ? undefined : loginPageHtml(''))
    return
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'GET, HEAD, POST', 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('method not allowed')
    return
  }

  let body = ''
  let tooLarge = false
  req.setEncoding('utf8')
  req.on('data', (chunk) => {
    body += chunk
    if (body.length > 16384) {
      tooLarge = true
      req.destroy()
    }
  })
  req.on('end', () => {
    if (tooLarge) return
    const form = new URLSearchParams(body)
    const user = form.get('username') || ''
    const password = form.get('password') || ''
    if (keysEqual(user, loginUser) && keysEqual(password, loginPassword)) {
      const maxAgeSeconds = Math.floor(loginDays * 86400)
      const expiresAt = Date.now() + maxAgeSeconds * 1000
      res.writeHead(303, {
        Location: '/',
        'Set-Cookie': loginCookieHeader(signLoginCookie(expiresAt), maxAgeSeconds),
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      })
      res.end()
      return
    }
    res.writeHead(401, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
    })
    res.end(loginPageHtml('用户名或密码不正确'))
  })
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

  if (loginEnabled) {
    if (requestUrl.pathname === '/__login') {
      handleLogin(req, res)
      return
    }
    if (requestUrl.pathname === '/__logout') {
      res.writeHead(303, {
        Location: '/__login',
        'Set-Cookie': `${loginCookieName}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${loginCookieSecure ? '; Secure' : ''}`,
        'Cache-Control': 'no-store',
      })
      res.end()
      return
    }
    if (!hasValidLogin(req)) {
      if ((req.method === 'GET' || req.method === 'HEAD') && !requestUrl.pathname.startsWith('/api/')) {
        res.writeHead(303, { Location: '/__login', 'Cache-Control': 'no-store' })
        res.end()
      } else {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end('login required')
      }
      return
    }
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
      directLogin &&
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
  if (loginEnabled && !hasValidLogin(req)) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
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
      `无需 token 直接打开: ${directLogin ? '开启' : '关闭'}；` +
      `独立登录页: ${loginEnabled ? `开启（用户 ${loginUser}）` : '关闭'}`,
  )
})
