// Shared, wire-compatible with CryptoKit P-256 raw signatures (r || s).
const enc = new TextEncoder()
const ec = { name: 'ECDSA', namedCurve: 'P-256' }
const signing = { name: 'ECDSA', hash: 'SHA-256' }
export type Identity = { pub: string, key: CryptoKey }
export type Invite = { v: 1, pub: string, token: string, name: string }
export const PAIR_LIFETIME = 120_000
export const LOCAL = 'http://127.0.0.1:8787'
export function service(raw: string) {
  const u = new URL(raw.trim())
  if (u.username || u.password || u.pathname !== '/' || u.search || u.hash ||
    (u.protocol !== 'https:' && u.origin !== LOCAL && u.origin !== 'http://localhost:8787'))
    throw Error('请填写 HTTPS 服务根地址，或选择本机联调。')
  return u.origin
}
export const wsUrl = (origin:string, id:string, role:'host'|'client') =>
  service(origin).replace(/^http/, 'ws') + '/v1/ws/' + id + '?role=' + role
export function b64(b: Uint8Array) {
  return btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
}
export function bytes(s: string) {
  if (typeof s!=='string' || !/^[\w-]{1,2048}$/.test(s)) throw Error('无效的设备凭据')
  const v = Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0))
  if (b64(v)!==s) throw Error('无效的编码')
  return v
}
export function random() { return b64(crypto.getRandomValues(new Uint8Array(32))) }
export async function identity(exportable=false): Promise<Identity> {
  const kp = await crypto.subtle.generateKey(ec, exportable, ['sign','verify']) as CryptoKeyPair
  return {pub:b64(new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))), key:kp.privateKey}
}
export async function hostId(pub: string) {
  return b64(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(pub))))
}
export async function importPub(pub: string) {
  return crypto.subtle.importKey('spki', bytes(pub), ec, false, ['verify'])
}
export async function sign(key:CryptoKey, message:string) {
  return b64(new Uint8Array(await crypto.subtle.sign(signing, key, enc.encode(message))))
}
export async function verify(pub:string, sig:string, message:string) {
  try { return await crypto.subtle.verify(signing, await importPub(pub), bytes(sig), enc.encode(message)) }
  catch { return false }
}
export function transcript(kind:'bound'|'challenge'|'offer'|'answer', host:string, client:string, sid:string, value='') {
  return JSON.stringify(['campusdesk-v1',kind,host,client,sid,value])
}
export async function pairing(host:string,client:string,token:string) {
  const k=await crypto.subtle.importKey('raw',bytes(token),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const a=new Uint8Array(await crypto.subtle.sign('HMAC',k,enc.encode(JSON.stringify(['pair-v1',host,client]))))
  return {proof:b64(a),code:String(new DataView(a.buffer).getUint32(0)%1_000_000).padStart(6,'0')}
}
export function inviteUrl(origin:string, invite:Invite) {
  return service(origin)+'/#pair='+b64(enc.encode(JSON.stringify(invite)))
}
export function decodeInvite(hash:string):Invite {
  if (!hash.startsWith('#pair=')) throw Error('配对链接格式不正确')
  const obj=JSON.parse(new TextDecoder().decode(bytes(hash.slice(6))))
  if (obj?.v!==1 || typeof obj.name!=='string' || obj.name.length>64 ||
      bytes(obj.pub).length!==91 || bytes(obj.token).length!==32) throw Error('请重新扫描宿主端二维码')
  return obj
}
export async function localSDP(pc:RTCPeerConnection, description:RTCSessionDescriptionInit) {
  await pc.setLocalDescription(description)
  if (pc.iceGatheringState!=='complete') await new Promise<void>(resolve=>{
    const finish=()=>{clearTimeout(timer);pc.removeEventListener('icegatheringstatechange',check);resolve()}
    const timer=setTimeout(finish,3000)
    function check(){ if(pc.iceGatheringState==='complete') finish() }
    pc.addEventListener('icegatheringstatechange',check);check()
  })
  const sdp=pc.localDescription?.sdp
  if (!sdp || !sdp.includes('a=candidate:')) throw Error('未找到可用网络地址，请检查本地网络权限及网络连接。')
  return sdp
}
export function preferH264(transceiver:RTCRtpTransceiver) {
  const codecs=RTCRtpReceiver.getCapabilities?.('video')?.codecs
  if (!codecs || !transceiver.setCodecPreferences) return
  const priority=(x:{mimeType:string})=>x.mimeType.toLowerCase()==='video/h264'?0:1
  try { transceiver.setCodecPreferences([...codecs].sort((a,b)=>priority(a)-priority(b))) } catch { /* use negotiated defaults */ }
}
export function inputLine(m:any):string|null {
  if (!m || typeof m!=='object') return null
  const good=(x:unknown)=>typeof x==='number' && x>=0 && x<=1
  const xy=()=>Math.round(m.x*65535)+' '+Math.round(m.y*65535)
  if (m.t==='reset') return 'reset'
  if (m.t==='move' && good(m.x) && good(m.y)) return 'move '+xy()
  if (m.t==='button' && [0,1,2].includes(m.b) && typeof m.down==='boolean' && good(m.x) && good(m.y))
    return 'button '+m.b+' '+Number(m.down)+' '+xy()
  if (m.t==='wheel' && Number.isFinite(m.dy)) return 'wheel '+Math.max(-4096,Math.min(4096,Math.round(m.dy)))
  if (m.t==='key' && typeof m.code==='string' && /^[A-Za-z0-9]{1,32}$/.test(m.code) && typeof m.down==='boolean')
    return 'key '+m.code+' '+Number(m.down)
  return null
}