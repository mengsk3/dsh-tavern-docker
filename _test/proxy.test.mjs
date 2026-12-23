import http from 'node:http'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// 上游假服务：记录看到的 Host / Origin，并原样返回。
let seen = null
let upstreamHits = 0
const upstream = http.createServer((req, res) => {
  upstreamHits += 1
  if (req.url === '/' && !String(req.headers.cookie || '').includes('dsh-auth-')) {
    res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('dsh web authentication required; reopen the URL printed by dsh web.')
    return
  }
  if (req.url === '/redirect') {
    const port = upstream.address().port
    res.writeHead(302, { location: `http://127.0.0.1:${port}/after-login` })
    res.end()
    return
  }
  seen = { host: req.headers.host, origin: req.headers.origin, url: req.url }
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(seen))
})

await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
const upstreamPort = upstream.address().port
const proxyPort = upstreamPort + 1

process.env.DSH_TAVERN_BIND = '127.0.0.1'
process.env.DSH_TAVERN_PORT = String(upstreamPort)
process.env.TAVERN_PROXY_PORT = String(proxyPort)
process.env.TAVERN_PROXY_ALLOWED_HOSTS = '*.ugdocker.link,192.168.1.100:36939'
const tokenLog = path.join(tmpdir(), `tavern-proxy-test-${process.pid}.log`)
writeFileSync(tokenLog, '打开网页：http://172.18.0.5:3081/?token=OLDTOKEN\n打开网页：http://172.18.0.5:3081/?token=NEWTOKEN\n')
process.env.TAVERN_TOKEN_LOG_FILE = tokenLog
process.env.TAVERN_AUTO_LOGIN_KEY = 'test-auto-login-secret'
process.env.TAVERN_OPEN_LOGIN = '1'

await import('../compat-proxy.mjs')
await new Promise((resolve) => setTimeout(resolve, 200))

function request(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const method = path === '/' || path === '/redirect' || path.startsWith('/__tavern_login') ? 'GET' : 'POST'
    const req = http.request(
      { host: '127.0.0.1', port: proxyPort, path, method, headers },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
      },
    )
    req.on('error', reject)
    req.end(method === 'POST' ? '{}' : undefined)
  })
}

// 1. UGOS 动态域名（cnXX）匹配 *.ugdocker.link；同源 Origin 通过，上游看到回环 Host/Origin。
const remoteHost = 'app-36936-403-forbidden.cn34.ugdocker.link'
let res = await request('/api/example', { Host: remoteHost, Origin: `https://${remoteHost}`, 'Content-Type': 'application/json' })
assert.equal(res.status, 200, res.body)
let body = JSON.parse(res.body)
assert.equal(body.host, `127.0.0.1:${upstreamPort}`)
assert.equal(body.origin, `http://127.0.0.1:${upstreamPort}`)
assert.equal(body.url, '/api/example')
console.log('1 allowed dynamic UGOS host + rewritten origin ok')

// 2. 局域网精确 host:port 允许。
res = await request('/api/example', { Host: '192.168.1.100:36939', Origin: 'http://192.168.1.100:36939' })
assert.equal(res.status, 200, res.body)
console.log('2 allowed LAN host:port ok')

// 3. 未在白名单的 Host 被拒绝，不会到达上游。
const hitsBefore = upstreamHits
res = await request('/api/example', { Host: 'evil.example', Origin: 'https://evil.example' })
assert.equal(res.status, 403, res.body)
assert.equal(upstreamHits, hitsBefore)
console.log('3 unknown Host rejected ok')

// 4. Host 在白名单但 Origin 跨站：拒绝，避免把恶意跨站请求改写成同源。
res = await request('/api/example', { Host: remoteHost, Origin: 'https://evil.example' })
assert.equal(res.status, 403, res.body)
assert.equal(upstreamHits, hitsBefore)
console.log('4 cross-origin Origin rejected ok')

// 5. 沙箱 iframe 的 Origin: null 保持原样，不被改写成可信 Origin。
res = await request('/sandbox', { Host: remoteHost, Origin: 'null' })
assert.equal(res.status, 200, res.body)
assert.equal(JSON.parse(res.body).origin, 'null')
console.log('5 null origin preserved ok')

// 6. 回环 localhost 不配置白名单也允许。
res = await request('/loopback', { Host: `localhost:${proxyPort}`, Origin: `http://localhost:${proxyPort}` })
assert.equal(res.status, 200, res.body)
console.log('6 loopback host ok')

// 7. 后端返回的绝对 Location 改回相对路径，避免把浏览器带到 127.0.0.1。
res = await request('/redirect', { Host: remoteHost, Origin: `https://${remoteHost}` })
assert.equal(res.status, 302)
assert.equal(res.headers.location, '/after-login')
console.log('7 Location rewrite ok')

// 8. 自动登录书签：错误 key 拒绝。
res = await request('/__tavern_login?key=wrong', { Host: `192.168.1.100:36939` })
assert.equal(res.status, 403, res.body)
console.log('8 auto-login wrong key rejected ok')

// 9. 自动登录书签：正确 key 303 到日志里最新的 token。
res = await request('/__tavern_login?key=test-auto-login-secret', { Host: `192.168.1.100:36939` })
assert.equal(res.status, 303, res.body)
assert.equal(res.headers.location, '/?token=NEWTOKEN')
assert.equal(res.headers['cache-control'], 'no-store')
console.log('9 auto-login bookmark redirects to latest token ok')

// 10. TAVERN_OPEN_LOGIN=1：不带 token 直接打开根地址，被后端 401 后自动 303 到当前 token。
res = await request('/', { Host: '192.168.1.100:36939' })
assert.equal(res.status, 303, res.body)
assert.equal(res.headers.location, '/?token=NEWTOKEN')
console.log('10 open-login redirects bare root to current token ok')

// 11. 已带 Cookie 的根请求直接返回页面，不重复跳转。
res = await request('/', { Host: '192.168.1.100:36939', Cookie: 'dsh-auth-example=value' })
assert.equal(res.status, 200, res.body)
console.log('11 open-login leaves valid cookie request alone ok')

upstream.close()
process.exit(0)
