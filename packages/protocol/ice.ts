import { service } from './index'

// Contains public STUN settings only; never import host relay secrets into a web bundle.
export function getIceServers(origin: string): RTCIceServer[] {
  const url = new URL(service(origin))
  const name = url.hostname.replace(/\.$/, '')
  if (url.protocol !== 'https:' || name === 'localhost' || name.endsWith('.localhost') ||
      /^127\./.test(name) || name === '[::1]' || /^\[::ffff:7f[0-9a-f]{2}:/.test(name)) return []
  return [{ urls: 'stun:stun.cloudflare.com:3478' }]
}