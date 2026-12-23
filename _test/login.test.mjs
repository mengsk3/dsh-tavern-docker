import http from 'node:http'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const upstream = http.createServer((req, res) => {
  if (req.url === '/') {
    if (!String(req.headers.cookie || '').includes('dsh-auth-')) {
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('dsh web authentication required')
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<h1>HOME</h1>')
    return
  }
  if (req.url.startsWith('/?token=')) {
    res.writeHead(303, { Location: './', 'Set-Cookie': 'dsh-auth-test=1; Path=/; HttpOnly; SameSite=Strict' })
    res.end()
    return
  }
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ ok: true, url: req.url, origin: req.headers.origin }))
})

await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
const upstreamPort = upstream.address().port
const proxyPort = upstreamPort + 1
const tokenLog = path.join(tmpdir(), `tavern-login-test-${process.pid}.log`)
writeFileSync(tokenLog, '/?token=LOGINTOKEN123\n')

process.env.DSH_TAVERN_BIND = '127.0.0.1'
process.env.DSH_TAVERN_PORT = String(upstreamPort)
process.env.TAVERN_PROXY_PORT = String(proxyPort)
process.env.TAVERN_PROXY_ALLOWED_HOSTS = '*.ugdocker.link,192.168.1.100:36939'
process.env.TAVERN_TOKEN_LOG_FILE = tokenLog
process.env.TAVERN_LOGIN_USER = 'admin'
process.env.TAVERN_LOGIN_PASSWORD = 'correct-password'
process.env.TAVERN_LOGIN_SECRET = 'unit-test-secret'
process.env.TAVERN_LOGIN_DAYS = '7'

await import('../compat-proxy.mjs')
await new Promise((resolve) => setTimeout(resolve, 200))

const HOST = '192.168.1.100:36939'
function request(pathname, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, path: pathname, method, headers }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

// 1. 未登录访问根地址被送到独立登录页。
let res = await request('/', { headers: { Host: HOST } })
assert.equal(res.status, 303)
assert.equal(res.headers.location, '/__login')
console.log('1 unauthenticated root redirects to /__login ok')

// 2. API 未登录返回 401，不是 303。
res = await request('/api/example', { headers: { Host: HOST } })
assert.equal(res.status, 401)
console.log('2 unauthenticated API gets 401 ok')

// 3. 登录页正常显示。
res = await request('/__login', { headers: { Host: HOST } })
assert.equal(res.status, 200)
assert.match(res.body, /DSH Tavern 登录/)
assert.match(res.body, /action="\/__login"/)
console.log('3 login page renders ok')

// 4. 错误密码返回 401。
res = await request('/__login', {
  method: 'POST',
  headers: { Host: HOST, Origin: `http://${HOST}`, 'Content-Type': 'application/x-www-form-urlencoded' },
  body: 'username=admin&password=wrong',
})
assert.equal(res.status, 401)
assert.match(res.body, /用户名或密码不正确/)
console.log('4 wrong password rejected ok')

// 5. 正确密码设置签名 Cookie 并跳转根地址。
res = await request('/__login', {
  method: 'POST',
  headers: { Host: HOST, Origin: `http://${HOST}`, 'Content-Type': 'application/x-www-form-urlencoded' },
  body: 'username=admin&password=correct-password',
})
assert.equal(res.status, 303)
assert.equal(res.headers.location, '/')
const setCookie = String(res.headers['set-cookie'] || '')
assert.match(setCookie, /tavern_login=\d+\.[A-Za-z0-9_-]+; Max-Age=604800;.*HttpOnly; SameSite=Lax/)
const loginCookie = setCookie.split(';')[0]
console.log('5 correct password sets signed cookie ok')

// 6. 带登录 Cookie 访问根地址：后端 401 后自动 303 到当前 DSH token（因为登录页模式下 directLogin 开启）。
res = await request('/', { headers: { Host: HOST, Cookie: loginCookie } })
assert.equal(res.status, 303)
assert.equal(res.headers.location, '/?token=LOGINTOKEN123')
console.log('6 logged-in root auto-redirects to current DSH token ok')

// 7. 带登录 Cookie 的 API 请求正常转发，并保持 Origin 同源改写可用。
res = await request('/api/example', {
  method: 'POST',
  headers: { Host: HOST, Origin: `http://${HOST}`, Cookie: loginCookie, 'Content-Type': 'application/json' },
  body: '{}',
})
assert.equal(res.status, 200)
assert.match(res.body, /"ok":true/)
console.log('7 logged-in API forwarded ok')

// 8. 伪造 Cookie 被拒绝。
res = await request('/api/example', {
  method: 'POST',
  headers: { Host: HOST, Origin: `http://${HOST}`, Cookie: 'tavern_login=9999999999999.forged', 'Content-Type': 'application/json' },
  body: '{}',
})
assert.equal(res.status, 401)
console.log('8 forged cookie rejected ok')

// 9. 退出清除 Cookie 并回登录页。
res = await request('/__logout', { headers: { Host: HOST, Cookie: loginCookie } })
assert.equal(res.status, 303)
assert.equal(res.headers.location, '/__login')
assert.match(String(res.headers['set-cookie'] || ''), /tavern_login=; Max-Age=0/)
console.log('9 logout clears cookie ok')

upstream.close()
process.exit(0)
