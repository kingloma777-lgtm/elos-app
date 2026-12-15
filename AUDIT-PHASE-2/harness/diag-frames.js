const path=require('path');
const {_electron}=require('D:/temo/temo-web/node_modules/playwright-core');
const {prepare}=require('./lib/session');
const APP='D:/temo/elos-app';
(async()=>{
 const seed=prepare();const env={...process.env,ELOS_DATA_DIR:seed.data};delete env.ELECTRON_RUN_AS_NODE;
 const app=await _electron.launch({executablePath:path.join(APP,'node_modules/electron/dist/electron.exe'),args:['.',`--user-data-dir=${seed.userDir}`],cwd:APP,env,timeout:90000});
 const win=await app.firstWindow({timeout:60000});await win.waitForTimeout(1200);
 await app.evaluate(async({BrowserWindow},{sid})=>{const w=BrowserWindow.getAllWindows()[0];await w.webContents.executeJavaScript(`localStorage.setItem('sessionId', ${JSON.stringify(sid)});`);await w.loadURL('app://elos/app.html#inventory');},{sid:seed.sessionId});
 await win.waitForTimeout(4000);
 const frames=win.frames().map(f=>({url:f.url(),name:f.name()}));
 console.log(JSON.stringify(frames,null,1));
 for(const f of win.frames()){
   try{const t=await f.evaluate(()=>document.body.innerText.slice(0,200));console.log('FRAME',f.url(),'len',t.length,JSON.stringify(t.slice(0,120)));}catch(e){}
 }
 await app.close();process.exit(0);
})().catch(e=>{console.error('FATAL',e.message);process.exit(1)});
