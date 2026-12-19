import { createHmac, randomBytes } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { getIceServers } from '../../packages/protocol/ice'

export type RelayStatus = { relay: 'off'|'configured'|'invalid'; notice: string }
type Config = { urls: string[]; secret: string; ttlSeconds: number }
type Source = { iceServers: RTCIceServer[]; status: RelayStatus; config?: Config }

// Limit configuration to WebRTC-supported TURN URI forms with explicit ports.
// In particular no userinfo, fragments, path, extra query parameters or DTLS.
function validUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 300 || /\s/.test(value)) return false
  const match = /^(turns?):(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+):([1-9]\d{0,4})(?:\?transport=(tcp|udp))?$/.exec(value)
  if (!match || +match[3] > 65535 || (match[1] === 'turns' && match[4] === 'udp')) return false
  const host = match[2]
  if (host.startsWith('[')) return isIP(host.slice(1, -1)) === 6
  if (/^[\d.]+$/.test(host)) return isIP(host) === 4
  return host.length <= 253 && host.split('.').every(label =>
    /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label))
}

function readConfig(path: string): Config | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.size > 8192) throw Error('invalid configuration file')
  const json = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  const { urls, secret, ttlSeconds = 900 } = json
  if (!Array.isArray(urls) || urls.length < 1 || urls.length > 4 || !urls.every(validUrl) ||
      new Set(urls).size !== urls.length || typeof secret !== 'string' ||
      !/^[\x21-\x7e]{32,256}$/.test(secret) || !Number.isInteger(ttlSeconds) ||
      ttlSeconds < 300 || ttlSeconds > 3600 ||
      Object.keys(json).some(key => !['secret','urls','ttlSeconds'].includes(key))) {
    throw Error('invalid TURN settings')
  }
  return { urls, secret, ttlSeconds }
}

const invalid: RelayStatus = { relay: 'invalid', notice: '中继配置不可用，仅尝试直连。' }
function settings(origin: string, dataDir: string): Source {
  const iceServers = getIceServers(origin)
  if (!iceServers.length) return { iceServers, status: { relay: 'off', notice: '本机联调 · 不使用外部连接服务' } }
  try {
    const config = readConfig(join(dataDir, 'turn.json'))
    if (config) return { iceServers, config, status: { relay: 'configured', notice: '直连优先 · 已配置宿主侧备用中继' } }
    return { iceServers, status: { relay: 'off', notice: '仅直连 · 未配置备用中继' } }
  } catch {
    // Parser errors can include part of the secret; never propagate or log them.
    return { iceServers, status: invalid }
  }
}

export function getRelayStatus(origin: string, dataDir: string): RelayStatus {
  return { ...settings(origin, dataDir).status }
}

// Main process only. Call after authenticating the offer, pass the result solely
// to the trusted local renderer. No credential goes into the signaling protocol.
export function hostIce(origin: string, dataDir: string): RelayStatus & { iceServers: RTCIceServer[] } {
  const { iceServers, status, config } = settings(origin, dataDir)
  if (config) {
    try {
      const expiry = Math.floor(Date.now() / 1000) + config.ttlSeconds
      const username = String(expiry) + ':' + randomBytes(16).toString('hex')
      // coturn REST format, standard Base64 (not base64url).
      const credential = createHmac('sha1', config.secret).update(username).digest('base64')
      iceServers.push({ urls: config.urls, username, credential })
    } catch {
      return { ...invalid, iceServers }
    }
  }
  return { ...status, iceServers }
}