import type {Identity} from '../../packages/protocol'

// Keep the original database and key: an upgrade must not imply a new device.
// A candidate is persisted before sending any proof. It is NOT a grant: the
// host must still approve the pair and sign a fresh challenge and answer.
export type Saved={host:string,name:string,me:Identity,provisional?:true}

export function mayCommit(old:Saved|undefined,next:Saved){
  if(!old)return !!next.provisional
  return !!old.provisional && !next.provisional && old.host===next.host && old.me.pub===next.me.pub
}

export async function storage(change?:Saved|null):Promise<Saved|undefined> {
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const q=indexedDB.open('campusdesk-v1',1)
    let expired=false
    const limit=window.setTimeout(()=>{
      expired=true
      reject(Error('本机存储暂时没有响应。请关掉旧窗口后重试，不要清除网站数据。'))
    },9000)
    q.onupgradeneeded=()=>q.result.createObjectStore('devices')
    q.onsuccess=()=>{
      clearTimeout(limit)
      if(expired){q.result.close();return}
      q.result.onversionchange=()=>q.result.close()
      resolve(q.result)
    }
    q.onerror=()=>{clearTimeout(limit);reject(q.error)}
    q.onblocked=()=>{expired=true;clearTimeout(limit);reject(Error('请关闭旧的 CampusDesk 页面后重试。'))}
  })
  try {
    return await new Promise<Saved|undefined>((resolve,reject)=>{
      const tx=db.transaction('devices',change===undefined?'readonly':'readwrite')
      const store=tx.objectStore('devices')
      // Compare and commit in one transaction, also when another tab is pairing.
      const old=store.get('host')
      old.onsuccess=()=>{
        if(change===null)store.delete('host')
        else if(change){
          if(!mayCommit(old.result,change)){tx.abort();return}
          try{store.put(change,'host')}catch{tx.abort()}
        }
      }
      tx.oncomplete=()=>resolve(change===undefined?old.result:undefined)
      tx.onabort=()=>reject(tx.error??Error('绑定记录已变化，请重新打开首页。'))
    })
  } finally { db.close() }
}

// Best effort only. Never export a key to survive an OS data purge.
export function askToKeepDevice(){
  try{void navigator.storage?.persist?.().catch(()=>{})}catch{}
}