// Fixed presets define a bounding box, not a request to stretch or change the
// desktop. 16:10 needs 1600 rows to retain all 2560 source columns as well.
export const profiles={
  native:{width:2560,height:1600,fps:60,bitrate:48_000_000,hint:'detail',degrade:'maintain-resolution'},
  reading:{width:2560,height:1600,fps:30,bitrate:32_000_000,hint:'detail',degrade:'maintain-resolution'},
  smooth:{width:1280,height:720,fps:60,bitrate:7_000_000,hint:'motion',degrade:'maintain-framerate'},
  balanced:{width:1920,height:1080,fps:60,bitrate:14_000_000,hint:'detail',degrade:'balanced'},
  sharp:{width:2560,height:1440,fps:60,bitrate:26_000_000,hint:'detail',degrade:'maintain-resolution'}
} as const
export {isProfile,type Profile} from '../../packages/protocol/session'
import {isProfile,type Profile} from '../../packages/protocol/session'
// V1 saved the default as 'balanced' even when the user never touched it.
export const QUALITY_SCHEMA=2
export function initialProfile(previous:unknown,schema:unknown):Profile{
  if(previous==='smooth')return previous
  if(schema===QUALITY_SCHEMA && isProfile(previous))return previous
  return 'native'
}
export function canStandby(s:{automatic:boolean, bound:boolean, endpoint:string,locked:boolean,suspended:boolean,packaged:boolean}) {
  return s.automatic && s.bound && s.endpoint.startsWith('https://') && !s.locked && !s.suspended && s.packaged
}
export function captureLimits(name:Profile,portrait=false) {
  const p=profiles[name]
  return { maxWidth:portrait?p.height:p.width, maxHeight:portrait?p.width:p.height, maxFrameRate:p.fps }
}
export function senderLimits(parameters:RTCRtpSendParameters,mode:Profile) {
  const profile=profiles[mode]
  if(!parameters.encodings?.length)return
  parameters.encodings[0].maxBitrate=profile.bitrate
  parameters.encodings[0].maxFramerate=profile.fps
  if(mode==='native'||mode==='reading')parameters.encodings[0].scaleResolutionDownBy=1
  parameters.degradationPreference=profile.degrade
  return parameters
}