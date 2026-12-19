// One active session; a stale socket must never prevent proof of a fresh session.
// Holding a public key is NOT authentication. Only a verified offer may replace a session.
export type Attempt={sid:string,peer:string,pub:string,expires:number}
export class Attempts {
  private items=new Map<string,Attempt>()
  constructor(private now=()=>Date.now()){}
  issue(peer:string,pub:string,sid:string){
    const time=this.now()
    for(const item of this.items.values())if(item.expires<=time)this.items.delete(item.peer)
    if(this.items.size>=6 && !this.items.has(peer))return
    const item={peer,pub,sid,expires:time+25000}
    this.items.set(peer,item)
    return item
  }
  get(peer:string,sid:string) {
    const item=this.items.get(peer)
    return item && item.sid===sid && item.expires>this.now()?item:undefined
  }
  cancel(peer:string){this.items.delete(peer)}
  clear(){this.items.clear()}
  async authenticate(peer:string,sid:string,proof:(a:Attempt)=>Promise<boolean>){
    const item=this.get(peer,sid)
    if(!item)return
    const valid=await proof(item)
    if(this.get(peer,sid)!==item)return
    this.cancel(peer)
    if(valid){this.clear();return item}
  }
}