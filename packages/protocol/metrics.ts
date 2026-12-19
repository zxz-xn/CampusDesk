// Per-connection deltas: lifetime averages hide spikes after a network change.
type Sample={time:number,bytes?:number,frames?:number,delay?:number,count?:number,decode?:number}
const previous=new WeakMap<RTCPeerConnection,Sample>()
const present=(n:unknown):n is number=>typeof n==='number' && Number.isFinite(n)
function delta(a?:number,b?:number){
  return present(a)&&present(b)&&a>=b?a-b:undefined
}
export function describePath(r:RTCStatsReport) {
  let pair:any, fallback:any
  r.forEach((s:any)=>{
    if(s.type==='transport'&&s.selectedCandidatePairId)pair=r.get(s.selectedCandidatePairId)??pair
    if(s.type==='candidate-pair'&&s.state==='succeeded'&&(s.selected||s.nominated))fallback=s
  })
  const selected=pair??fallback
  const a=r.get(selected?.localCandidateId),b=r.get(selected?.remoteCandidateId)
  const type=[a?.candidateType,b?.candidateType].includes('relay')?'中继':
    a?.candidateType&&b?.candidateType?'直连':'链路未知'
  const proto=a?.relayProtocol||b?.relayProtocol||a?.protocol||b?.protocol||''
  const rtt=present(selected?.currentRoundTripTime)?Math.round(1000*selected.currentRoundTripTime)+' ms':'未知'
  return [type,proto.toUpperCase(),'RTT '+rtt].filter(Boolean).join(' · ')
}
export async function streamReport(pc:RTCPeerConnection,sending=false) {
  const r=await pc.getStats()
  let v:any
  r.forEach((s:any)=>{
    if(s.type===(sending?'outbound-rtp':'inbound-rtp')&&(s.kind==='video'||s.mediaType==='video')&&!s.isRemote)v=s
  })
  const path=describePath(r)
  const current:Sample={time:v?.timestamp,bytes:sending?v?.bytesSent:v?.bytesReceived,frames:sending?v?.framesEncoded:v?.framesDecoded,
    delay:v?.jitterBufferDelay,count:v?.jitterBufferEmittedCount,decode:sending?v?.totalEncodeTime:v?.totalDecodeTime}
  const last=previous.get(pc)
  if(v)previous.set(pc,current)
  const dt=delta(current.time,last?.time),size=delta(current.bytes,last?.bytes)
  const frames=delta(current.frames,last?.frames),delay=delta(current.delay,last?.delay),count=delta(current.count,last?.count)
  const processing=delta(current.decode,last?.decode)
  const codec=r.get(v?.codecId)?.mimeType?.split('/')[1]
  const rate=present(v?.framesPerSecond)?v.framesPerSecond:dt&&present(frames)?Math.round(1000*frames/dt):undefined
  const reason:Record<string,string>={cpu:'编码受限',bandwidth:'带宽受限'}
  const numbers=[v?.frameWidth&&v?.frameHeight?v.frameWidth+'×'+v.frameHeight:'',present(rate)?rate+' fps':'',codec,
    dt&&present(size)?(size*8/dt/1000).toFixed(1)+' Mbps':'',
    frames&&present(processing)?(sending?'编码 ':'解码 ')+(processing*1000/frames).toFixed(1)+' ms':'',
    count&&present(delay)?'缓冲 '+Math.round(delay*1000/count)+' ms':'',
    present(v?.framesDropped)?'累计丢帧 '+v.framesDropped:'',
    present(v?.packetsLost)?'累计丢包 '+v.packetsLost:'',reason[v?.qualityLimitationReason]].filter(Boolean).join(' · ')
  return {path,numbers}
}
export async function stats(pc:RTCPeerConnection) {
  const {path,numbers}=await streamReport(pc)
  return [path,numbers].filter(Boolean).join(' · ')
}