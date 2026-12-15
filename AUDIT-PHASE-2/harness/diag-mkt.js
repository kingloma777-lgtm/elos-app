const path=require('path');
const {launch}=require('./lib/ui');
(async()=>{
 const {app,win,seed}=await launch();
 await app.evaluate(async({BrowserWindow},{sid})=>{const w=BrowserWindow.getAllWindows()[0];await w.webContents.executeJavaScript(`localStorage.setItem('sessionId', ${JSON.stringify(sid)});`);await w.loadURL('app://elos/app.html#marketing');},{sid:seed.sessionId});
 await win.waitForTimeout(5000);
 const cands=[win,...win.frames().filter(f=>f!==win.mainFrame())];
 for(const c of cands){const len=await c.evaluate(()=>document.body.innerText.length).catch(()=>-1);const u=c.url?c.url():'SHELL';console.log(len,u);}
 const shell=await win.evaluate(()=>({len:document.body.innerText.length, iframes:[...document.querySelectorAll('iframe')].map(f=>({src:f.src,name:f.name,w:f.offsetWidth,h:f.offsetHeight}))}));
 console.log(JSON.stringify(shell));
 await app.close();process.exit(0);
})().catch(e=>{console.error('FATAL',e.message);process.exit(1)});
