const fs=require('fs'),os=require('os'),path=require('path');
const {_electron}=require('D:/temo/temo-web/node_modules/playwright-core');
const APP='D:/temo/elos-app';
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'p2-new-'));const data=path.join(root,'data'),user=path.join(root,'user');
 fs.mkdirSync(data,{recursive:true});fs.mkdirSync(user,{recursive:true});
 const env={...process.env,ELOS_DATA_DIR:data};delete env.ELECTRON_RUN_AS_NODE;
 const app=await _electron.launch({executablePath:path.join(APP,'node_modules/electron/dist/electron.exe'),args:['.',`--user-data-dir=${user}`],cwd:APP,env,timeout:90000});
 const win=await app.firstWindow({timeout:60000});await win.waitForTimeout(2000);
 await win.locator('button, .choice, [role="button"]').filter({hasText:'كمبيوتر المحل الأساسي'}).first().click();
 await win.waitForTimeout(1500);
 const fields=await win.evaluate(()=>[...document.querySelectorAll('input,textarea,select')].map(e=>({tag:e.tagName,id:e.id,type:e.type,ph:e.placeholder,vis:!!(e.offsetWidth||e.offsetHeight)})));
 console.log(JSON.stringify(fields.filter(f=>f.vis),null,1));
 const btns=await win.evaluate(()=>[...document.querySelectorAll('button')].filter(b=>b.offsetWidth).map(b=>({id:b.id,txt:(b.innerText||'').trim().slice(0,40)})));
 console.log('VISIBLE BUTTONS',JSON.stringify(btns));
 await app.close();process.exit(0);
})().catch(e=>{console.error('FATAL',e.message);process.exit(1)});
