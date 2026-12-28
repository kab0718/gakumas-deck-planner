(async page=>{
 const origin=new URL(page.url()).origin+"/";
 const ctx=await page.context().browser().newContext();
 const p=await ctx.newPage();
 if(!/^http:\/\/(localhost|127\.0\.0\.1):[0-9]+\/$/.test(origin)) throw Error("local only");
 await p.route("**/api/sync**",r=>r.abort());
 const requests=[];
 p.on("request",r=>{if(r.url().includes("/api/")) requests.push(r.url().split("/api/")[1])});
 const check=(value,name)=>{if(!value)throw Error(name)};
 const ready=()=>p.waitForSelector(".personal",{timeout:5000});
 await p.goto(origin+"?sample");
 await p.waitForSelector(".shell");
 check(!requests.length,"sample");
 const meta=await p.evaluate(async()=>{
   const get=path=>fetch("/api/master/"+path,{headers:{"X-Gakumas":"local"}});
   const meta=await (await get("active")).json();
   const raw=await (await get(meta.version)).text();
   const {data}=JSON.parse(raw);
   const card=data.cards[0].id,idolId=data.idols[0].id;
   const profile={schemaVersion:1,masterVersion:meta.version,owned:{[card]:{level:3}},idolStates:{[idolId]:{training:1,awakening:1}},lastSelection:{idolId,goal:"qualifier_stable",fixed:[card],excludeOwned:[],excludeHelpers:[],helperId:null,helperLevels:{},samplePool:false}};
   localStorage.setItem("gakumas.hif.personal.v1",JSON.stringify(profile));
   localStorage.setItem("gakumas.hif.device.v1",raw);
   localStorage.setItem("gakumas.hif.rehearsal."+meta.version,JSON.stringify({["card:"+card]:{version:1,value:{level:2}}}));
   localStorage.setItem("ui","keep");
   return meta;
 });
 requests.length=0;
 await p.route("**/api/master/active",r=>r.abort());
 await p.goto(origin);
 await p.waitForSelector("#root button",{timeout:5000});
 check(!requests.some(path=>path.startsWith("sync")),"initial offline sync");
 await p.unroute("**/api/master/active");
 await p.reload(); await ready();
 check(requests.includes("master/"+meta.version),"initial");
 const state=()=>p.evaluate(async()=>{
   const s=await new Promise(resolve=>{
     const open=indexedDB.open("gakumas.hif.personal");
     open.onsuccess=()=>{
       const get=open.result.transaction("data").objectStore("data").get("current");
       get.onsuccess=()=>resolve(get.result);
     };
   });
   return [Object.values(s.profile.owned)[0].level,Object.values(s.sync??{})[0]?.value.level,localStorage.length,localStorage.ui,s.meta.version,document.querySelector("[role=alert]")?.textContent];
 });
 const first=await state();
 check(first[0]===3 && first[1]===2 && first[2]===4,"migration");
 requests.length=0;
 await p.reload(); await ready();
 const second=await state();
 check(second[2]===1 && second[3]==="keep" && second[0]===3 && second[1]===2,"cleanup");
 check(requests.filter(s=>s.startsWith("master/")).length===1,"cache");
 await p.route("**/api/master/active",r=>r.abort());
 await p.reload(); await ready();
 check((await state())[5],"offline");
 await p.unroute("**/api/master/active");
 const next="b".repeat(40);
 const data=await p.evaluate(async version=>{
   const meta=await (await fetch("/api/master/active",{headers:{"X-Gakumas":"local"}})).json();
   const raw=(await (await fetch("/api/master/"+meta.version,{headers:{"X-Gakumas":"local"}})).text()).replace(meta.version,version);
   const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw));
   return {raw,meta:{...meta,version,sha256:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("")}};
 },next);
 await p.route("**/api/master/active",r=>r.fulfill({json:data.meta}));
 await p.route("**/api/master/"+next,r=>r.fulfill({body:"broken"}));
 await p.reload(); await ready();
 check((await state())[4]===meta.version && (await state())[5],"broken");
 await p.unroute("**/api/master/"+next);
 const removed=await p.evaluate(async raw=>{
   const obj=JSON.parse(raw);
   const unknown=obj.data.cards.shift().id;
   const body=JSON.stringify(obj);
   const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(body));
   return {body,unknown,sha256:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("")};
 },data.raw);
 await p.unroute("**/api/master/active");
 await p.route("**/api/master/active",r=>r.fulfill({json:{...data.meta,sha256:removed.sha256,counts:{...meta.counts,cards:meta.counts.cards-1}}}));
 await p.route("**/api/master/"+next,r=>r.fulfill({body:removed.body}));
 await p.reload(); await ready();
 check((await state())[5].includes(removed.unknown),"unknown ID");
 await p.unroute("**/api/master/active");
 await p.unroute("**/api/master/"+next);
 await p.route("**/api/master/active",r=>r.fulfill({json:data.meta}));
 await p.route("**/api/master/"+next,r=>r.fulfill({body:data.raw}));
 await p.addInitScript(()=>{
   if(sessionStorage.full){
     const put=IDBObjectStore.prototype.put;
     IDBObjectStore.prototype.put=function(...args){
       const result=put.apply(this,args);
       if(args[1]==="raw") this.transaction.abort();
       return result;
     };
   }
 });
 await p.evaluate(()=>sessionStorage.full="yes");
 await p.reload(); await ready();
 check((await state())[4]===meta.version && (await state())[1]===2,"abort");
 await p.evaluate(()=>sessionStorage.removeItem("full"));
 await p.reload(); await ready();
 check((await state())[4]===next && (await state())[0]===3,"upgrade");
 await ctx.close();
 return "sample, migration, reload, initial offline, offline, corrupt, unknown ID, transaction abort, upgrade OK";
})
