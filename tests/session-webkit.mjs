// Use the production ui.ts + stylesheet with just the WebRTC peer replaced
// by a tiny fixture. No desktop, device identity, credential or account.
import {resolve} from 'node:path'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
const cache=resolve('.tools/cache/browsers')
process.env.PLAYWRIGHT_BROWSERS_PATH=cache
const {webkit}=await import('playwright-core')
if(!webkit.executablePath().startsWith(cache+'\\'))throw Error('Use the project-local engine only.')
const code=await build({entryPoints:['apps/ipad-web/ui.ts'],bundle:true,write:false,platform:'browser',
  target:'safari16',plugins:[{name:'synthetic-no-rtc',setup(b){
    b.onResolve({filter:/^\.\/client$/},()=>({path:'stream',namespace:'local'}))
    b.onLoad({filter:/.*/,namespace:'local'},()=>({contents:[
      'export function createClient(video,render){',
      'const display={t:"desk",v:1,native:true,policy:"manual",cursor:false,shade:"off",issue:"none",quality:"native",switching:false}',
      'window.sent=[];window.sessionFixture=(options={},old=false)=>render({phase:"streaming",stats:"直连 · UDP · 2560×1600",name:"测试",display:old?undefined:{...Object.assign(display,options)}})',
      'Object.defineProperty(video,"videoWidth",{get:()=>2560});Object.defineProperty(video,"videoHeight",{get:()=>1600})',
      'return {start:()=>window.sessionFixture(),disconnect:()=>render({phase:"online",name:"测试"}),input:m=>{window.sent.push(m);if(m.t==="view"){if(m.op==="privacy")display.shade=m.value?"on":"off";else display[m.op]=m.value;window.sessionFixture()}}}}'
    ].join('\n')}))
  }}]})
const pageHTML=(await readFile('dist/web/index.html','utf8')).replace('<link rel="stylesheet" href="./style.css">',
  '<style>'+await readFile('dist/web/style.css','utf8')+'</style>').replace('<script src="./ui.js" defer></script>','')
const browser=await webkit.launch({headless:true,timeout:25000})
try{
  const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:1024,height:768}})
  const failures=[]
  page.on('pageerror',e=>failures.push(e.name))
  await page.route('**/*',r=>r.abort())
  await page.setContent(pageHTML)
  await page.addScriptTag({content:code.outputFiles[0].text})
  page.setDefaultTimeout(5000)
  assert.ok(await page.isHidden('#tools'))
  assert.ok(await page.isVisible('#disconnect'))
  assert.equal(await page.getAttribute('#toolbar','data-dock'),'right')
  assert.equal(await page.getAttribute('#screen','data-fit'),'fill')
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('#screen')).objectFit),'fill')
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('#screen')).cursor),'none')
  const videoBox=await page.locator('#screen').boundingBox()
  assert.deepEqual(videoBox,{x:0,y:0,width:1024,height:768})
  await page.touchscreen.tap(153,24)
  const click=await page.evaluate(()=>window.sent.find(m=>m.t==='button'&&m.down))
  assert.ok(click&&Math.abs(click.x-153/1024)<.01&&Math.abs(click.y-24/768)<.01)
  await page.click('#toggleBar')
  await page.click('#settingsButton')
  await page.selectOption('#displayFit','contain')
  await page.click('#panelClose')
  await page.evaluate(()=>window.sent.length=0)
  await page.touchscreen.tap(153,24)
  assert.equal(await page.evaluate(()=>window.sent.filter(m=>m.t==='button').length),0,'letterbox routed input')
  await page.click('#settingsButton')
  await page.selectOption('#displayFit','auto')
  await page.setViewportSize({width:768,height:1024})
  await page.waitForSelector('#screen[data-fit=contain]')
  await page.selectOption('#displayFit','fill')
  assert.equal(await page.getAttribute('#screen','data-fit'),'fill')
  await page.selectOption('#displayFit','auto')
  for(const [width,height] of [[1440,1080],[1366,1024],[1194,834],[1024,768],[768,1024],[600,853],[507,680],[390,810],[320,640],[812,375]]){
    await page.setViewportSize({width,height})
    // Mobile WebKit changes the layout viewport and then the fixed layers.
    // Inspect the composited frame, not a mixture of old and new coordinates.
    await page.waitForFunction(([w,h])=>innerWidth===w&&innerHeight===h,[width,height])
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    const fit=await page.evaluate(()=>{
      // The dock intentionally contains its larger absolutely positioned
      // sheet. Check the sheet and each actual button against viewport bounds.
      const nodes=['sessionPanel','toolbar','disconnect','shadeButton','settingsButton','diagnose']
      return nodes.filter(id=>{
        const el=document.getElementById(id)
        const r=el.getBoundingClientRect()
        return r.left<-1||r.right>innerWidth+1||r.top<-1||r.bottom>innerHeight+1||(id!=='toolbar'&&el.scrollWidth>el.clientWidth+1)
      })
    })
    assert.deepEqual(fit,[],'overflow in '+width+'×'+height+' '+fit)
  }
  await page.setViewportSize({width:1024,height:768})
  assert.equal(await page.inputValue('#remotePointer'),'computer')
  await page.selectOption('#remotePointer','ipad')
  assert.equal(await page.getAttribute('#screen','data-hide-local'),'false')
  assert.equal(await page.getAttribute('#screen','data-computer-cursor'),'false')
  await page.selectOption('#remotePointer','both')
  assert.equal(await page.getAttribute('#screen','data-hide-local'),'false')
  await page.selectOption('#remotePointer','computer')
  assert.equal(await page.getAttribute('#screen','data-hide-local'),'true')
  assert.equal(await page.getAttribute('#screen','data-computer-cursor'),'true')
  await page.click('#watchOnly')
  await page.click('#panelClose')
  await page.evaluate(()=>window.sent.length=0)
  await page.touchscreen.tap(501,312)
  await page.keyboard.press('Control+A')
  assert.deepEqual(await page.evaluate(()=>window.sent),[])
  await page.click('#unlockInput')
  await page.touchscreen.tap(512,384)
  const buttons=await page.evaluate(()=>window.sent.filter(m=>m.t==='button'))
  assert.deepEqual(buttons.map(b=>b.down),[true,false])
  assert.ok(buttons.every(b=>Math.abs(b.x-.5)<.02&&Math.abs(b.y-.5)<.02))
  await page.click('#settingsButton')
  await page.selectOption('#remoteQuality','reading')
  await page.click('#dock')
  assert.equal(await page.getAttribute('#toolbar','data-dock'),'left')
  await page.click('[data-chord=desktop]')
  assert.deepEqual(await page.evaluate(()=>window.sent.filter(m=>m.t==='key').map(k=>k.code)),['MetaLeft','KeyD','KeyD','MetaLeft'])
  await page.click('#shadeButton')
  assert.equal(await page.getAttribute('#shadeButton','aria-pressed'),'true')
  await page.click('#shadeButton')
  assert.equal(await page.getAttribute('#shadeButton','aria-pressed'),'false')
  await page.evaluate(()=>window.sessionFixture({native:false,policy:'auto',issue:'source'}))
  assert.equal(await page.textContent('#shadeCaption'),'屏幕可见')
  assert.equal(await page.getAttribute('#toolbar','data-privacy'),'warn')
  await page.click('#toggleBar')
  assert.equal(await page.isVisible('#disconnect'),true)
  await page.click('#toggleBar')
  await page.click('#shadeButton')
  assert.match(await page.textContent('#panelMessage'),/兼容采集/)
  await page.click('#panelClose')
  await page.evaluate(()=>window.sessionFixture({},true))
  assert.equal(await page.getAttribute('#toolbar','data-privacy'),'off')
  await page.click('#shadeButton')
  assert.ok(await page.isDisabled('#remoteQuality'))
  assert.ok(await page.isDisabled('#remotePointer'))
  assert.equal(await page.getAttribute('#screen','data-hide-local'),'false')
  await page.click('#disconnect')
  assert.equal(await page.getAttribute('body','data-phase'),'online')
  assert.deepEqual(failures,[])
  console.log('PASS WebKit viewer UI: 10 layouts, touch coordinates, watch-only, cursor, quality, shortcuts, privacy toggle, old-host fallback')
}finally{await browser.close()}
