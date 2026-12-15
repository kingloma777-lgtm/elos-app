const path=require('path');const fs=require('fs');
const {launch,goto,shot,OUT}=require('./lib/ui');
const {AppDatabase}=require('D:/temo/elos-app/src/db');
const {SliceBackend}=require('D:/temo/elos-app/src/backend/slice');
(async()=>{
 const {app,win,seed}=await launch();
 const a=new AppDatabase({dbPath:path.join(seed.data,'db','elos.db'),metaPath:path.join(seed.data,'db','elos.meta.db')});a.open();
 const s=new SliceBackend({db:a});s.provision();s.createItem({name:'كابل شحن Type-C',purchasePrice:25,salePrice:40,openingQty:10});a.close();
 const frame=await goto(app,win,seed.sessionId,'pos');await win.waitForTimeout(2500);
 await frame.evaluate(()=>{const b=[...document.querySelectorAll('button,.tab,[role="tab"]')].find(x=>/الإكسسوارات/.test(x.innerText));if(b)b.click();});
 await win.waitForTimeout(2000);
 const found=await frame.evaluate(()=>{
   const els=[...document.querySelectorAll('*')].filter(e=>e.children.length===0&&(e.textContent||'').includes('كابل شحن'));
   return els.slice(0,3).map(e=>({tag:e.tagName,cls:(e.className||'').toString().slice(0,60),parent:e.parentElement?e.parentElement.className.toString().slice(0,60):null,gp:e.parentElement&&e.parentElement.parentElement?e.parentElement.parentElement.className.toString().slice(0,60):null}));
 });
 console.log('name nodes:',JSON.stringify(found));
 const clicked=await frame.evaluate(()=>{
   const card=[...document.querySelectorAll('.card')].find(c=>/كابل شحن/.test(c.innerText));
   if(card){const plus=[...card.querySelectorAll('button')].find(b=>b.innerText.trim()==='+');if(plus){plus.click();return 'plus in card';}}
   const els=[...document.querySelectorAll('*')].filter(e=>e.children.length===0&&(e.textContent||'').includes('كابل شحن'));
   if(!els.length) return 'no node';
   let t=els[0]; for(let i=0;i<4&&t.parentElement;i++) t=t.parentElement;
   t.click(); return t.tagName+'.'+t.className.toString().slice(0,40);
 });
 console.log('clicked:',clicked);
 await win.waitForTimeout(2000);
 await shot(win,'new-pos-cart3.png');
 const st=await frame.evaluate(()=>({body:document.body.innerText.slice(0,300),pay:[...document.querySelectorAll('button')].filter(b=>b.offsetWidth&&/إتمام البيع/.test(b.innerText)).map(b=>({t:b.innerText,disabled:b.disabled}))}));
 console.log(JSON.stringify(st,null,1));
 await app.close();process.exit(0);
})().catch(e=>{console.error('FATAL',e.message);process.exit(1)});
