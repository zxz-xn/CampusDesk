// Keep all GPU tests on an owned, non-interactive synthetic chart outside
// the union of physical screens. Fail BEFORE capture if placement is unsafe.
export async function openChart(app){
  const fixtureWindow=app.waitForEvent('window',{timeout:12000})
  const size=await app.evaluate(async({BrowserWindow,screen})=>{
    BrowserWindow.getAllWindows()[0].hide()
    const right=Math.max(...screen.getAllDisplays().map(d=>d.bounds.x+d.bounds.width))
    const unit=Math.ceil(40/screen.getPrimaryDisplay().scaleFactor)*4
    const area={x:Math.ceil((right+96)/4)*4,y:0,width:unit*16,height:unit*10}
    const w=new BrowserWindow({...area,show:false,frame:false,thickFrame:false,hasShadow:false,
      skipTaskbar:true,focusable:false,enableLargerThanScreen:true,webPreferences:{
        backgroundThrottling:false,sandbox:true,nodeIntegration:false,contextIsolation:true}})
    globalThis.__surfaceChart=w
    w.setIgnoreMouseEvents(true)
    await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(
      '<title>CampusDesk.test.surface</title><meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'">'+
      '<style>body{background:#eaf1ee;color:#173d38;font:22px Segoe UI,sans-serif;padding:9%}'+
      'main{padding:45px;background:white;border-radius:24px}b{color:#127466;font:600 24px Segoe UI}h1{font:600 52px Segoe UI}'+
      'i{position:fixed;left:0;top:0;width:12%;height:100%;background:#257e62}div{width:20%;height:6px;background:#349d81;animation:flow 3s infinite alternate linear}'+
      '@keyframes flow{to{transform:translateX(300%)}}</style><i></i><main><b>CampusDesk　/　DISPLAY TEST</b>'+
      '<h1>图书馆工作台</h1><div></div><p>测试画面　·　Windows → iPad</p>'+
      '<p>Aa Bb　1234567890　细节　鼠标与键盘　｜　小字清晰度</p></main>'))
    w.setBounds(area)
    if(w.getBounds().x<right)throw Error('Unsafe fixture position')
    w.showInactive()
    if(w.getBounds().x<right){w.hide();throw Error('Invalid offscreen placement')}
    const {width,height}=screen.dipToScreenRect(w,w.getContentBounds())
    return [width,height]
  })
  const chart=await fixtureWindow
  return {chart,size}
}
