const path=require('path');
const {_electron}=require('D:/temo/temo-web/node_modules/playwright-core');
const {prepare}=require('./lib/session');
const APP='D:/temo/elos-app';
(async()=>{
 const seed=prepare();
 console.log('sessionId', seed.sessionId);
 const env={...process.env,ELOS_DATA_DIR:seed.data};delete env.ELECTRON_RUN_AS_NODE;
 const app=await _electron.launch({executablePath:path.join(APP,'node_modules/electron/dist/electron.exe'),args:['.',`--user-data-dir=${seed.userDir}`],cwd:APP,env,timeout:90000});
 const win=await app.firstWindow({timeout:60000});await win.waitForTimeout(1200);
 await app.evaluate(async({BrowserWindow},{sid})=>{const w=BrowserWindow.getAllWindows()[0];await w.webContents.executeJavaScript(`localStorage.setItem('sessionId', ${JSON.stringify(sid)});`);await w.loadURL('app://elos/app.html#inventory');},{sid:seed.sessionId});
 await win.waitForTimeout(2000);
 const r=await win.evaluate(async()=>{
   const sid=localStorage.getItem('sessionId');
   const a=await fetch('elos-db://clients',{headers:{'x-session-id':sid}}).then(async x=>({s:x.status,t:(await x.text()).slice(0,120)}));
   const b=await fetch('elos-db://clients').then(async x=>({s:x.status,t:(await x.text()).slice(0,120)}));
   return {storedSid:sid?sid.slice(0,12):null, withHeader:a, withoutHeader:b};
 });
 console.log(JSON.stringify(r,null,1));
 await app.close();process.exit(0);
})().catch(e=>{console.error('FATAL',e.message);process.exit(1)});
