// The Playwright predicate in waitForFunction must be synchronous. An
// IPC Promise is truthy even when its eventual value is false. Poll the
// resolved boolean explicitly; never send profile material into test logs.
export async function waitHostState(page,predicate,arg,{timeout=10000}={}){
  const deadline=performance.now()+timeout
  do{
    if(await page.evaluate(predicate,arg)===true)return
    await page.waitForTimeout(35)
  }while(performance.now()<deadline)
  const field=Array.isArray(arg)&&/^[a-zA-Z]+$/.test(arg[0])?arg[0]:'session'
  throw new Error('Timed out waiting for resolved host state: '+field)
}
