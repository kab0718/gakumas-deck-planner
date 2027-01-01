import {test} from "node:test";
import assert from "node:assert/strict";
import {cards,idols,installPersonal} from "../src/catalog.ts";
import {sample} from "../src/profile.ts";
import {previewBackup} from "../src/terminal.ts";
import {verify} from "../src/master.ts";
import {checkPrevious,personalDocuments} from "../scripts/cloud-personal.mjs";
import {research} from "../scripts/master.mjs";
import {existsSync} from "node:fs";
import {resolve} from "node:path";
import {createHash} from "node:crypto";

const version="a".repeat(40), fromVersion="b".repeat(40);
const input=sample();
const data={version,date:"test",cards,idols,images:{}};
installPersonal(data);
input.masterVersion=version;
input.lastSelection.samplePool=false;
const meta={version,fromVersion,aliases:{old:"A",oldIdol:input.lastSelection.idolId,helper:"H1"}};
const parse=(p,m=meta)=>previewBackup(JSON.stringify(p),m);
test("same version round trip and explicit old version without ID changes",()=>{
  assert.deepEqual(parse(input).profile,input);
  const old={...input,masterVersion:fromVersion,knowledge:{master:fromVersion,version:2,rules:[]}};
  assert.deepEqual(parse(old,{...meta,aliases:{}}).profile,input);
  assert.equal(parse(old).edition,undefined);
  assert.throws(()=>parse(old,{version}),/対応表/);
  assert.throws(()=>parse({...sample(),masterVersion:"hif-test-1"}),/対応表/);
  assert.throws(()=>previewBackup("{"));
});
test("migrate all references before previewing, reject collisions and invalid inputs",()=>{
  const old=structuredClone(input), s=old.lastSelection;
  old.masterVersion=fromVersion;
  old.producerLevel=64;
  old.owned.old={level:1,limitBreak:0};
  delete old.owned.A;
  old.idolStates={oldIdol:{training:1,awakening:1}};
  Object.assign(s,{idolId:"oldIdol",helperId:"helper",helperLevels:{helper:1},helperBreaks:{helper:1},
    memoryRental:"夢色リップ",
    fixed:["old"],comparedTeam:["old","B","C","D","E"],excludeOwned:["F"],excludeHelpers:["helper"]});
  const result=parse(old).profile;
  assert.equal(result.producerLevel,64);
  assert.deepEqual(result.owned.A,{level:1,limitBreak:0});
  assert.deepEqual(result.idolStates,{[meta.aliases.oldIdol]:{training:1,awakening:1}});
  assert.deepEqual(result.lastSelection,{...s,idolId:meta.aliases.oldIdol,helperId:"H1",helperLevels:{H1:1},
    helperBreaks:{H1:1},fixed:["A"],comparedTeam:["A","B","C","D","E"],excludeHelpers:["H1"]});
  assert.throws(()=>parse(old,{...meta,aliases:{}}),/不明/);
  assert.throws(()=>parse({...old,owned:{...old.owned,A:{level:1}}}),/重複/);
  assert.throws(()=>parse({...old,owned:[]}));
  assert.throws(()=>parse({...old,knowledge:{master:version,rules:[],version:1}}));
  assert.throws(()=>parse({...old,owned:{...old.owned,old:{level:0}}}));
  assert.equal(old.masterVersion,fromVersion);
});
test("invalid migration map fails before installing a device bundle",async()=>{
  const format="hif-device-1";
  const raw=JSON.stringify({format,data:{...data,cards:cards.map(c=>({...c,modifiers:[]})),
    idols:idols.map(i=>({...i,stats:{},training:[],awakening:[]}))}});
  const manifest={...meta,format,sha256:createHash("sha256").update(raw).digest("hex"),
    counts:{cards:cards.length,idols:idols.length}};
  await verify({meta:manifest,raw});
  for (const aliases of [{A:"B"},{old:"unknown"},{old:"A",other:"A"}])
    await assert.rejects(verify({meta:{...manifest,aliases},raw}),/対応表/);
});

test("checkPrevious validates previous version, old ID existence and matching kind",async()=>{
  const format="hif-device-1";
  const make=(ver,cardList,idolList)=>{
    const raw=JSON.stringify({format,data:{version:ver,date:"test",images:{},
      cards:cardList.map(c=>({...c,modifiers:[]})),
      idols:idolList.map(i=>({...i,stats:{},training:[],awakening:[]}))}});
    const m={version:ver,format,sha256:createHash("sha256").update(raw).digest("hex"),
      counts:{cards:cardList.length,idols:idolList.length}};
    return {meta:m,raw};
  };
  const prevCards=cards.map(c=>c.id==="A" ? {...c,id:"old"} : c.id==="H1" ? {...c,id:"helper"} : c);
  const prevIdols=idols.map(i=>i.id===input.lastSelection.idolId ? {...i,id:"oldIdol"} : i);
  const prev=make(fromVersion,prevCards,prevIdols);
  const next=make(version,cards,idols);
  const nextMeta={...next.meta,fromVersion,aliases:meta.aliases};
  await checkPrevious(prev,next.raw,nextMeta);
  await assert.rejects(checkPrevious({...prev,meta:{...prev.meta,version:"c".repeat(40)}},next.raw,nextMeta),/移行元/);
  await assert.rejects(checkPrevious(prev,next.raw,{...nextMeta,aliases:{missing:"A"}}),/旧ID/);
  await assert.rejects(checkPrevious(prev,next.raw,{...nextMeta,aliases:{oldIdol:"A"}}),/種類/);
});

const hasResearch=existsSync(resolve(import.meta.dirname,"../../gakumas-research/support.json"));
test("personalDocuments validates migration metadata when generating private master",{skip:!hasResearch},async()=>{
  const files=research();
  const base=await personalDocuments(files);
  const prev="b".repeat(40);
  const valid=await personalDocuments(files,{fromVersion:prev,toVersion:base.meta.version,aliases:{}});
  assert.equal(valid.meta.fromVersion,prev);
  await assert.rejects(personalDocuments(files,{fromVersion:prev,toVersion:"c".repeat(40),aliases:{}}));
  await assert.rejects(personalDocuments(files,{fromVersion:base.meta.version,toVersion:base.meta.version,aliases:{}}));
  const firstCard=JSON.parse(base.documents.get(base.meta.version).raw).data.cards[0].id;
  await assert.rejects(personalDocuments(files,{fromVersion:prev,toVersion:base.meta.version,
    aliases:{legacy1:firstCard,legacy2:firstCard}}),/重複/);
});

import {belongsToCache} from "../src/cache.ts";
test("cleanup distinguishes sample, private and unrelated records",()=>{
  for (const sample of [false,true]) {
    assert.equal(belongsToCache(version,sample),!sample);
    assert.equal(belongsToCache("hif-test-1",sample),sample);
    assert.equal(belongsToCache(undefined,sample),false);
  }
});

import {eraseDevice} from "../src/deviceSession.ts";
test("logout does not erase when another tab is active, and signals interrupted erasure",async t=>{
  const storage=new Map();
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{
    setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k),removeItem:k=>storage.delete(k)}});
  t.after(()=>{delete globalThis.localStorage;delete navigator.locks;});
  let free=false;
  Object.defineProperty(navigator,"locks",{configurable:true,value:{request:(_,options,fn)=>fn(free?{}:null)}});
  let attempts=0;
  const fail=async()=>{attempts++;throw Error("disk");};
  await assert.rejects(eraseDevice(fail),/タブ/);
  assert.equal(attempts,0);
  free=true;
  await assert.rejects(eraseDevice(fail),/disk/);
  assert.equal(storage.get("gakumas.hif.clearing"),"1");
});
