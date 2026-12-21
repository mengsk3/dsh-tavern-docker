import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { applyTrustedHosts } from '../apply-trusted-hosts.mjs'

const base = mkdtempSync(path.join(tmpdir(), 'tavern-trust-test-'))

function run(name, patchText, options = {}) {
  const home = path.join(base, name)
  const dir = path.join(home, 'profiles', 'tavern')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'cordis.patch.yml')
  writeFileSync(file, patchText)
  try {
    const hosts = applyTrustedHosts({
      home,
      port: '3081',
      bindHost: '172.18.0.5',
      extrasRaw: '',
      ...options,
    })
    return { error: null, hosts, file }
  } catch (error) {
    return { error, file }
  }
}

const template = '# 注释\n[]\n'

// 1. template -> block
let r = run('a', template, { extrasRaw: '192.168.1.100:18081' })
assert.equal(r.error, null, String(r.error))
assert.deepEqual(r.hosts, ['172.18.0.5:3081', '192.168.1.100:18081'])
let text = readFileSync(r.file, 'utf8')
assert.match(text, /# 注释/)
assert.doesNotMatch(text, /^\[\]$/m)
assert.match(text, /- "172\.18\.0\.5:3081"/)
assert.match(text, /- "192\.168\.1\.100:18081"/)
console.log('test 1 ok')

// 2. rerun with changed extras -> replace block, no duplication
r = run('a', text, { extrasRaw: 'tavern.example.com, 172.18.0.5:3081' })
assert.equal(r.error, null, String(r.error))
text = readFileSync(r.file, 'utf8')
assert.equal((text.match(/dsh-tavern-docker trusted hosts \(managed/g) ?? []).length, 1)
assert.match(text, /- "tavern\.example\.com"/)
assert.equal((text.match(/172\.18\.0\.5:3081/g) ?? []).length, 1, 'dedupe bind authority')
assert.doesNotMatch(text, /192\.168\.1\.100/)
console.log('test 2 ok')

// 3. existing user rows preserved
r = run('b', '- id: some-other-row\n  config:\n    foo: 1\n', { extrasRaw: 'tavern.example.com' })
assert.equal(r.error, null, String(r.error))
text = readFileSync(r.file, 'utf8')
assert.match(text, /id: some-other-row/)
assert.match(text, /id: connection/)
assert.match(text, /foo: 1/)
console.log('test 3 ok')

// 4. manual connection row -> fail
r = run('c', '- id: connection\n  config:\n    trustedHosts: []\n', { extrasRaw: 'tavern.example.com' })
assert.notEqual(r.error, null)
assert.match(r.error.message, /connection/)
console.log('test 4 ok')

// 5. invalid extras -> fail
for (const bad of ['http://192.168.1.10:18081', '192.168.1.10:99999', 'a b']) {
  r = run('bad' + Math.random().toString(36).slice(2), template, { extrasRaw: bad })
  assert.notEqual(r.error, null, bad)
}
console.log('test 5 ok')

// 6. ipv6 bind
r = run('d', template, { bindHost: 'fd00::5', extrasRaw: '[fd00::9]:18081' })
assert.equal(r.error, null, String(r.error))
assert.deepEqual(r.hosts, ['[fd00::5]:3081', '[fd00::9]:18081'])
text = readFileSync(r.file, 'utf8')
assert.match(text, /- "\[fd00::5\]:3081"/)
assert.match(text, /- "\[fd00::9\]:18081"/)
console.log('test 6 ok')

// 7. missing file -> fail
{
  const home = path.join(base, 'e')
  mkdirSync(path.join(home, 'profiles', 'tavern'), { recursive: true })
  assert.throws(
    () => applyTrustedHosts({ home, port: '3081', bindHost: '172.18.0.5', extrasRaw: '' }),
    /找不到 tavern profile 补丁文件/,
  )
}
console.log('test 7 ok')

rmSync(base, { recursive: true, force: true })
console.log('ALL OK')
