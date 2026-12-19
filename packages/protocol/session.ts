// Additional messages on the authenticated, ordered control-v1 channel.
// No setting here can grant persistent permission, rebind a device or
// choose a new capture source. Unknown versions behave like a 0.4 peer.
export const qualityLabels = {
  native:'原画',reading:'阅读',sharp:'清晰',balanced:'均衡',smooth:'流畅'
} as const
export type Profile=keyof typeof qualityLabels
export function isProfile(value:unknown):value is Profile {
  return typeof value==='string' && Object.hasOwn(qualityLabels,value)
}
export type ShadePolicy='off'|'manual'|'auto'
export function isPolicy(value:unknown):value is ShadePolicy {
  return value==='off'||value==='manual'||value==='auto'
}
export type Shade='off'|'starting'|'on'|'stopping'
export const shadeErrors={
  none:'',
  hotkey:'恢复快捷键被占用，未开启隐私屏',
  timeout:'连接心跳中断，已恢复屏幕',
  display:'显示设置变化，已恢复屏幕',
  unavailable:'系统无法安全遮挡，未开启隐私屏',
  source:'兼容采集不支持隐私屏，电脑屏幕可见',
  link:'正在确认连接，请稍后重试',
} as const
export type ShadeIssue=keyof typeof shadeErrors
export type Surface={
  policy:ShadePolicy
  shade:Shade
  issue:ShadeIssue
  native:boolean
  cursor:boolean
}
export type ViewStatus=Surface & {
  t:'desk';v:1;quality:Profile;switching:boolean
}
export type ViewRequest=
  {t:'view',op:'privacy'|'cursor',value:boolean}|
  {t:'view',op:'quality',value:Profile}

export function viewRequest(m:unknown):m is ViewRequest{
  if(!m||typeof m!=='object'||Array.isArray(m))return false
  const a=m as Record<string,unknown>
  if(a.t!=='view'||Object.keys(a).length!==3)return false
  return a.op==='quality'?isProfile(a.value):
    (a.op==='privacy'||a.op==='cursor')&&typeof a.value==='boolean'
}
export function viewStatus(m:unknown):m is ViewStatus {
  if(!m||typeof m!=='object'||Array.isArray(m))return false
  const a=m as Record<string,unknown>
  return a.t==='desk'&&a.v===1&&isProfile(a.quality)&&typeof a.switching==='boolean'&&
    isPolicy(a.policy)&&typeof a.cursor==='boolean'&&typeof a.native==='boolean'&&
    typeof a.issue==='string'&&Object.hasOwn(shadeErrors,a.issue)&&
    (a.shade==='off'||a.shade==='starting'||a.shade==='on'||a.shade==='stopping')
}
export function shadeHint(s:Surface){
  if(s.shade==='on')return '隐私屏已开 · 断开自动恢复'
  if(s.shade==='starting')return '正在开启隐私屏…'
  if(s.shade==='stopping')return '正在恢复电脑屏幕…'
  if(s.issue!=='none')return shadeErrors[s.issue]
  if(s.policy==='off')return '请先在电脑上允许使用隐私屏'
  if(!s.native)return shadeErrors.source
  return '电脑屏幕可见'
}