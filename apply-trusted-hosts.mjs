#!/usr/bin/env node
// 把 DSH_TRUSTED_EXTRA_HOSTS 写进 tavern profile 的 connection.trustedHosts。
//
// 背景：
//   dsh-tavern CLI 启动时只会把 DSH_TAVERN_BIND 的地址作为 --trusted-host 传给 DSH；
//   浏览器通过 NAS 的局域网 IP/域名和宿主机端口访问时，Host 不在信任列表里，
//   DSH 的 Host/Origin 栅栏会返回 403。这里在 profile 的用户补丁
//   （profiles/tavern/cordis.patch.yml）里覆盖 connection 行的 config，
//   把绑定地址和 DSH_TRUSTED_EXTRA_HOSTS 一起写进 trustedHosts。
//
// 写入的内容在两条标记注释之间，entrypoint 每次启动都会幂等地刷新它。
// 格式：逗号或换行分隔的 authority 列表，例如
//   192.168.1.100:18081,tavern.example.com
// 端口必须是浏览器地址栏里看到的端口（宿主机发布端口或反代端口），不是容器内的 3081。

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const BEGIN = '# >>> dsh-tavern-docker trusted hosts (managed; do not edit) >>>'
const END = '# <<< dsh-tavern-docker trusted hosts <<<'

function isValidAuthority(value) {
  const match = /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?)(?::(\d{1,5}))?$/.exec(value)
  if (!match) return false
  if (match[1] !== undefined) {
    const number = Number(match[1])
    if (number < 1 || number > 65535) return false
  }
  return true
}

/**
 * 刷新 tavern profile 的 connection.trustedHosts。
 * 返回最终写入的 authority 列表（绑定地址在第一位）。
 */
export function applyTrustedHosts({ home, port, bindHost, extrasRaw = '' }) {
  const profileDir = path.join(home, 'profiles', 'tavern')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const portText = String(port ?? '3081').trim()
  const bindText = String(bindHost ?? '').trim()

  if (!bindText) throw new Error('DSH_TAVERN_BIND 为空，无法生成 trustedHosts。')
  if (!/^\d{1,5}$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
    throw new Error(`DSH_TAVERN_PORT 不是合法端口：${portText}`)
  }

  const bindAuthority = `${bindText.includes(':') ? `[${bindText}]` : bindText}:${portText}`
  if (!isValidAuthority(bindAuthority)) throw new Error(`自动生成的绑定地址不合法：${bindAuthority}`)

  const extras = String(extrasRaw ?? '')
    .split(/[,\r\n]+/)
    .map((item) => item.trim())
    .filter(Boolean)

  for (const item of extras) {
    if (!isValidAuthority(item)) {
      throw new Error(
        `DSH_TRUSTED_EXTRA_HOSTS 中的条目不合法：${JSON.stringify(item)}。` +
          '请填写不带 http:// 的 host 或 host:port，例如 192.168.1.100:18081 或 tavern.example.com。',
      )
    }
  }

  const hosts = [...new Set([bindAuthority, ...extras])]
  const block = [
    BEGIN,
    '- id: connection',
    '  config:',
    '    trustedHosts:',
    ...hosts.map((host) => `      - ${JSON.stringify(host)}`),
    END,
  ].join('\n')

  if (!existsSync(patchPath)) {
    throw new Error(`找不到 tavern profile 补丁文件：${patchPath}（DSH Tavern 是否安装完整？）`)
  }

  const original = readFileSync(patchPath, 'utf8').replace(/\r\n/g, '\n')
  let next

  const beginAt = original.indexOf(BEGIN)
  const endAt = original.indexOf(END)

  if (beginAt >= 0 || endAt >= 0) {
    if (beginAt < 0 || endAt < 0 || endAt < beginAt) {
      throw new Error(`profile 补丁中的托管标记不完整，请检查 ${patchPath}。`)
    }
    next = original.slice(0, beginAt) + block + original.slice(endAt + END.length)
  } else {
    const meaningful = original
      .split('\n')
      .filter((line) => {
        const trimmed = line.trim()
        return trimmed !== '' && !trimmed.startsWith('#')
      })

    const isTemplate = meaningful.length === 0 || (meaningful.length === 1 && meaningful[0].trim() === '[]')

    if (isTemplate) {
      const kept = original.split('\n').filter((line) => line.trim() !== '[]')
      const head = kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()
      next = `${head ? `${head}\n` : ''}${block}\n`
    } else {
      if (/^\s*-\s+id:\s*['"]?connection['"]?\s*$/m.test(original)) {
        throw new Error(
          `profile 补丁 ${patchPath} 里已经有一份手写的 connection 行，` +
            '请先删除它或改用 DSH_TRUSTED_EXTRA_HOSTS 管理，避免重复覆盖。',
        )
      }
      next = `${original.trimEnd()}\n${block}\n`
    }
  }

  if (next !== original) {
    const temporary = `${patchPath}.tmp-${process.pid}`
    writeFileSync(temporary, next, 'utf8')
    renameSync(temporary, patchPath)
  }

  return hosts
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isEntrypoint) {
  try {
    const hosts = applyTrustedHosts({
      home: process.env.DSH_TAVERN_CLI_HOME || '/data',
      port: process.env.DSH_TAVERN_PORT || '3081',
      bindHost: process.env.DSH_TAVERN_BIND || '',
      extrasRaw: process.env.DSH_TRUSTED_EXTRA_HOSTS || '',
    })
    console.log(`[trusted-hosts] connection.trustedHosts = ${JSON.stringify(hosts)}`)
  } catch (error) {
    console.error(`[trusted-hosts] 错误：${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
