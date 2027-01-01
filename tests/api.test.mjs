import {test,after} from "node:test";
import assert from "node:assert/strict";
import {createApi,fixture,memory,recommendationKey} from "../backend/knowledge.ts";
import {localMasters} from "../scripts/rehearsal.mjs";
import {applicability,validKnowledge,withheldRules} from "../src/knowledge.ts";
import {sample,toInput} from "../src/profile.ts";
import {search} from "../src/planner.ts";

const emulator=process.env.FIRESTORE_EMULATOR_HOST ? await import("../backend/emulator.ts") : undefined;
const db=emulator?.connect();
after(async()=>{await db?.terminate();});
function store() {
  return db ? emulator.repository(db,"api-"+crypto.randomUUID()) : memory();
}
const rule={url:"https://youtu.be/g72Mvj8o5fU?t=42",title:"検証用",position:"0:42",modeId:"hif",
  goal:"qualifier_stable",planId:"sense",slot:"helper",cardId:"H2",minLevel:40,direction:"recommend",reason:"主力加算"};
function setup(extractor=fixture,repo=store(),masters=localMasters()) {
  const jobs=[];
  const handle=createApi(masters,repo,task=>jobs.push(task),extractor);
  const call=async (route="",body,status=200,headers={},master="hif-test-1")=>{
    const path=route.startsWith("/api/") ? route : "/api/knowledge"+route+"?master="+master;
    const res=await handle(new Request("http://localhost"+path,{
      method:body ? "POST":"GET",headers:{"X-Gakumas":"local","Content-Type":"application/json",...headers},
      body:body ? JSON.stringify(body):undefined,
    }));
    const data=await res.json();
    assert.equal(res.status,status,route+" "+JSON.stringify(data).slice(0,180));
    return data;
  };
  const drain=async()=>{while(jobs.length) await jobs.shift()();};
  return {call,jobs,drain};
}
test("マスターAPI、本人確認、入力検査",async()=>{
  const {call}=setup();
  assert.equal((await call("/api/masters")).masters[0].cardCount,10);
  assert.equal((await call("/api/masters/hif-test-1")).cards.H1.max,50);
  await call("/api/masters/unknown",undefined,404);
  await call("",undefined,403,{"X-Gakumas":""});
  await call("",undefined,403,{"Sec-Fetch-Site":"cross-site"});
  await call("",{},403,{"Origin":"http://other"});
  await call("",{},403,{"Content-Type":"text/plain"});
  await call("",{rule,requestKey:"?"},422);
  await call("",{rule:{...rule,title:"a".repeat(8300)},requestKey:"request01"},413);
  await call("",{rule:{...rule,unsupported:true},requestKey:"request02"},422);
  await call("",{rule:{...rule,partner:{cardId:"A",slot:"owned",minLevel:1,unsupported:1}},requestKey:"request03"},422);
  await call("/sources",{title:"private",url:"https://user:pass@example.org"},422);
});
test("手入力の二重送信、未承認の隔離、競合、解除と復帰、失敗分の再検査・取り下げ",async()=>{
  const {call,jobs,drain}=setup();
  const rank=k=>search(toInput(sample(),k)).decks.map(d=>d.helper.id);
  const send=()=>call("",{rule,requestKey:"request01"},202);
  const {id}=await send();
  assert.equal((await send()).id,id);
  assert.equal(jobs.length,1);
  await drain();
  const before=await call();
  assert.equal(before.updates[0].status,"pending");
  assert.equal(rank(before)[0],"H1");
  await call("/"+id+"/approve",{base:1},409);
  const approved=await call("/"+id+"/approve",{base:0});
  assert.ok(validKnowledge(approved));
  assert.equal(rank(approved)[0],"H2");
  assert.equal(approved.rules[0].sourceId,"https://www.youtube.com/watch?v=g72Mvj8o5fU");
  const removed=await call("/remove",{sourceId:approved.rules[0].url,base:approved.version});
  assert.deepEqual(rank(before),rank(removed));
  const restored=await call("/restore",{base:removed.version,edition:approved.version});
  assert.deepEqual(rank(approved),rank(restored));
  assert.equal(restored.previous.length,3);
  const bad=await call("",{rule:{...rule,cardId:"?"},requestKey:"unknown1"},202);
  await drain();
  assert.equal((await call()).updates[0].errorKind,"unknown_card");
  await call("/"+bad.id+"/approve",{base:restored.version},404);
  await call("/"+bad.id+"/retry",{},202);
  await call("/"+bad.id+"/retry",{},202);
  assert.equal(jobs.length,1);
  await drain();
  await call("/"+bad.id+"/dismiss",{});
  assert.deepEqual((await call()).updates,[]);
});
test("3件中タイムアウト・不明カードだけを再試行、正常分の一括承認と再解析抑止",async()=>{
  const {call,drain,jobs}=setup();
  const {examples}=await call();
  for (const n of [0,0,2,3]) await call("/sources",examples[n],201);
  const sourceIds=(await call()).sources.map(s=>s.id);
  assert.equal(sourceIds.length,3);
  const run=()=>call("/runs",{sourceIds,requestKey:"batch0001"},202);
  const {acceptedRun}=await run();
  assert.equal((await run()).acceptedRun.id,acceptedRun.id);
  assert.equal(jobs.length,1);
  await drain();
  const stage=await call();
  assert.equal(stage.runs[0].status,"partial");
  assert.equal(stage.runs[0].usage.apiCalls,0);
  const pending=stage.updates.find(d=>d.status==="pending");
  await call("/approve_batch",{base:0,ids:[pending.id,999]},404);
  assert.equal((await call()).version,0);
  assert.equal((await call("/approve_batch",{base:0,ids:[pending.id]})).rules.length,1);
  const retry=await call("/runs/"+acceptedRun.id+"/retry_failed",{requestKey:"retry0001"},202);
  assert.equal(retry.acceptedRun.sourceIds.length,2);
  await drain();
  await call("/runs",{sourceIds:[pending.sourceRecordId],requestKey:"batch0002"},202);
  await drain();
  assert.equal((await call()).runs[0].results[0].status,"unchanged");
});
test("費用超過を受付前に拒否し、課金不明は再送しない",async()=>{
  for (const budget of [0,1]) {
    const {call,drain,jobs}=setup({cost:1,budget,extract:async()=>{throw Error("unknown")}});
    const {sources}=await call("/sources",(await call()).examples[0],201);
    const {acceptedRun}=await call("/runs",{sourceIds:[sources[0].id],requestKey:"limit0001"},budget ? 202:422);
    assert.equal(jobs.length,budget);
    if (budget) {
      await drain();
      await call("/runs/"+acceptedRun.id+"/retry_failed",{requestKey:"retry0001"},422);
      assert.equal((await call()).runs[0].results[0].errorKind,"billing_unknown");
    }
  }
});
test("別マスターの承認済みメモは再検査し、承認まで適用しない",async()=>{
  const masters=localMasters();
  masters.push({...masters[0],revision:"other"});
  const {call,drain}=setup(fixture,store(),masters);
  const {id}=await call("",{requestKey:"original01",rule},202);
  await drain();
  await call("/"+id+"/approve",{base:0});
  const stage=await call("/migrate",{fromMaster:masters[0].revision,requestKey:"migrate01"},202,{},"other");
  assert.equal(stage.updates.length,1);
  await drain();
  const verified=await call("",undefined,200,{},"other");
  assert.equal(verified.updates[0].status,"pending");
  assert.deepEqual(verified.rules,[]);
});
test("同期APIは版付きで更新し、二重送信・競合・削除と入力範囲を検査する",async()=>{
  const {syncHandler}=await import("../backend/sync.ts");
  const [m]=localMasters();
  const master="test-"+crypto.randomUUID();
  const handler=syncHandler([{...m,revision:master}],db);
  const send=async (body,status=200)=>{
    const res=await handler(new Request("http://localhost/api/sync?master="+master,{
      method:body ? "POST":"GET", headers:{"X-Gakumas":"local","Content-Type":"application/json"},
      body:body ? JSON.stringify(body):undefined,
    }));
    assert.equal(res.status,status);
    if (res.ok) return res.json();
  };
  const change={key:"card:A",base:0,value:{level:40}};
  const first=await send([change]);
  assert.deepEqual(await send([change]),first);
  await send([{...change,value:{level:41}},{...change,key:"card:B"}],409);
  assert.deepEqual(await send(),first);
  await send([{...change,value:{level:41,limitBreak:0}}],422);
  await send([{...change,selection:"private"}],422);
  const deleted=await send([{...change,base:1,value:null}]);
  assert.deepEqual(deleted["card:A"],{version:2,value:null});
  await send([change],409);
  const charsetRes=await handler(new Request("http://localhost/api/sync?master="+master,{
    method:"POST",headers:{"X-Gakumas":"local","Content-Type":"application/json; charset=utf-8"},
    body:JSON.stringify([{key:"card:B",base:0,value:{level:30}}]),
  }));
  assert.equal(charsetRes.status,200);
});
test("目標不一致・目標変更・非同期抽出中の参照・中断再開・削除済み除外・NaN予算防御",async()=>{
  const repo=store();
  let calls=0, release;
  const gate=new Promise(r=>{release=r;});
  const extractor={
    cost:0,budget:0,
    async extract(source) {
      calls++;
      if (source.url.endsWith("/slow")) await gate;
      if (source.url.endsWith("/mismatch"))
        return {fingerprint:"fp-mismatch",rule:{...rule,url:source.url,goal:"qualifier_stable"}};
      return {fingerprint:"constant-fp",rule:{...rule,url:source.url,goal:source.goal}};
    },
  };
  const {call,jobs,drain}=setup(extractor,repo);
  await call("/sources",{title:"目標不一致",url:"https://example.org/mismatch",goal:"final_high"},201);
  await call("/sources",{title:"変更対象",url:"https://example.org/slow",goal:"qualifier_stable"},201);
  const srcs=(await call()).sources;
  const slow=srcs.find(s=>s.url.endsWith("/slow"));
  const mismatch=srcs.find(s=>s.url.endsWith("/mismatch"));
  await call("/runs",{sourceIds:[slow.id,mismatch.id],requestKey:"run-async01"},202);
  const runningTask=jobs.shift()();
  await new Promise(r=>setTimeout(r,20));
  const mid=await call();
  assert.equal(mid.runs[0].status,"running");
  assert.equal(mid.runs[0].stalled,false);
  release();
  await runningTask;
  const done=await call();
  assert.equal(done.runs[0].status,"partial");
  assert.equal(done.runs[0].results.find(r=>r.sourceId===mismatch.id).errorKind,"invalid_input");
  assert.equal(done.updates.filter(u=>u.status==="pending").length,1);
  await call("/sources",{title:"変更対象",url:"https://example.org/slow",goal:"final_high"},201);
  await call("/runs",{sourceIds:[slow.id],requestKey:"run-goal01"},202);
  await drain();
  assert.equal((await call()).runs[0].results[0].status,"pending");
  await call("/sources/"+mismatch.id+"/remove",{});
  await call("/runs/"+done.runs[0].id+"/retry_failed",{requestKey:"retry-del1"},422);
  const seeded=await repo.load("hif-test-1");
  seeded.runs.unshift({
    id:++seeded.sequence,requestKey:"interrupted1",sourceIds:[slow.id,9999],status:"running",force:true,
    results:[{sourceId:slow.id,url:slow.url,title:slow.title,status:"pending",updateIds:[]}],
    createdAt:new Date().toISOString(),extractor:"fixture",modelVersion:"offline-fixture-v1",
    promptVersion:"extract-v1",usage:{apiCalls:0},
  });
  await repo.save("hif-test-1",seeded);
  const beforeCalls=calls;
  const stalledState=await call();
  assert.equal(stalledState.runs[0].stalled,true);
  await call("/runs/"+stalledState.runs[0].id+"/resume",{},202);
  await drain();
  assert.equal(calls,beforeCalls);
  const resumed=await call();
  assert.equal(resumed.runs[0].status,"partial");
  assert.equal(resumed.runs[0].results.length,2);
  const missingUsage=await repo.load("hif-test-1");
  missingUsage.runs.unshift({
    id:++missingUsage.sequence,requestKey:"interrupted2",sourceIds:[slow.id],status:"running",force:true,
    results:[],createdAt:new Date().toISOString(),extractor:"fixture",modelVersion:"offline-fixture-v1",
    promptVersion:"extract-v1",usage:{apiCalls:0},
  });
  await repo.save("hif-test-1",missingUsage);
  await call("/runs/"+missingUsage.runs[0].id+"/resume",{},202);
  await drain();
  assert.equal((await call()).runs[0].usage.estimatedYen,0);
  const capped=setup({cost:2,budget:1,extract:extractor.extract},repo);
  await capped.call("/runs",{sourceIds:[slow.id],requestKey:"overbudget1"},422);
  for (const badBudget of [NaN,-1]) {
    const invalid=setup({cost:0,budget:badBudget,extract:extractor.extract},repo);
    await invalid.call("/runs",{sourceIds:[slow.id],requestKey:"badbudget-"+String(badBudget)},422);
  }
  const unlimited=setup({cost:100,budget:"unlimited",extract:extractor.extract},repo);
  await unlimited.call("/runs",{sourceIds:[slow.id],requestKey:"unlimited01"},202);
  await unlimited.drain();
  assert.equal((await unlimited.call()).runs[0].status,"completed");
});

test("Geminiの予算予約は並行処理でも上限を守り、同一受付を重複させない",{skip:!db},async()=>{
  const {ledger}=await import("../cloud/gemini.mjs");
  const collection="budget-"+crypto.randomUUID();
  const {reserve,releaseRejected}=ledger({collection:()=>db.collection(collection),runTransaction:fn=>db.runTransaction(fn)});
  const results=await Promise.all(["a","b"].map(key=>reserve(key,3,3)));
  assert.equal(results.filter(v=>v===null).length,1);
  assert.equal(results.filter(v=>v==="budget_exceeded").length,1);
  const winner=results[0]===null?"a":"b";
  assert.equal(await reserve(winner,3,6),"billing_unknown");
  assert.equal((await db.collection(collection).doc("gemini").get()).get("reservedYen"),3);
  assert.equal(await releaseRejected("missing",3),false);
  assert.equal(await releaseRejected(winner,2),false);
  assert.equal(await reserve("other",2,5),null);
  await Promise.all([releaseRejected(winner,3),releaseRejected(winner,3)]);
  assert.equal((await db.collection(collection).doc("gemini").get()).get("reservedYen"),2);
  assert.equal(await reserve(winner,3,5),"billing_unknown");
  assert.equal(await reserve("new",3,5),null);
});

test("ことねの攻略例はPLv64、夢色リップのメモリーレンタル時のみ61から補正する",async()=>{
  const {call,drain}=setup();
  const memo={...rule,url:"https://www.youtube.com/watch?v=txdy3v2j6_4",title:"ことねの攻略例",
    position:"PLv条件",reason:"夢色リップを借りる場合は61",idolId:"demo-sense",
    authorPLv:80,minPLv:64,rentalPLv:61,unlockKind:"skill",unlockName:"夢色リップ",targetMaster:"hif-test-1"};
  const {id}=await call("",{rule:memo,requestKey:"producer01"},202);
  await drain();
  const edition=await call("/"+id+"/approve",{base:0});
  assert.ok(validKnowledge(edition));
  const [approved]=edition.rules;
  for (const [producerLevel,memoryRental,status,applies] of [
    [undefined,"夢色リップ","条件不明",false],[60,"夢色リップ","対象外",false],
    [61,undefined,"条件付き",false],[61,"夢色リップ","条件付き",true],
    [62,"別カード","条件付き",false],[63,undefined,"条件付き",false],
    [64,undefined,"適用可",true],[65,"別カード","適用可",true],
  ]) {
    const p=sample();
    p.producerLevel=producerLevel;
    p.lastSelection.memoryRental=memoryRental;
    const input=toInput(p,edition);
    assert.equal(applicability(approved,input).status,status);
    assert.equal(search(input).decks[0].helper.id,applies ? "H2":"H1");
  }
  const withRule=patch=>({...edition,rules:[{...approved,...patch}]});
  for (const patch of [{targetMaster:"old"},{idolId:"other"},{goal:"final_high"}])
    assert.equal(search(toInput({...sample(),producerLevel:90},withRule(patch))).decks[0].helper.id,"H1");
  assert.equal(applicability({...approved,unlockName:42},{producerLevel:61,memoryRental:"夢色リップ"}).status,"条件不明");
  assert.equal(applicability(null,{producerLevel:61}).status,"条件不明");
  assert.equal(applicability({authorPLv:64},{producerLevel:90}).status,"条件不明");
  for (const badPLv of [0,-1,Number.NaN,1.5,"64"])
    assert.equal(applicability(approved,{producerLevel:badPLv}).status,"条件不明");
  assert.equal(applicability(approved,{producerLevel:61,memoryRental:42}).applies,false);
  assert.equal(applicability(approved,{producerLevel:61,memoryRental:" 夢色ﾘｯﾌﾟ "}).applies,true);
  assert.match(applicability(approved,{producerLevel:60}).reason,/PLv64未満.*PLv61未満/);
  assert.equal(applicability(rule,{}).applies,true);
  assert.ok(validKnowledge(withRule({unlockKind:"drink",rentalPLv:undefined})));
  for (const patch of [{unlockKind:"drink"},{unlockName:""},{targetMaster:undefined},{rentalPLv:64},{minPLv:1.2}])
    assert.ok(!validKnowledge(withRule(patch)));
  // Withheld rules surface on the matching deck only when PLv/rental blocks application.
  const deckOwn=["A","B","C","D","E"];
  assert.equal(withheldRules(toInput(sample(),edition),deckOwn,"H2")[0]?.result.status,"条件不明");
  assert.equal(withheldRules(toInput({...sample(),producerLevel:60},edition),deckOwn,"H2")[0]?.result.status,"対象外");
  assert.equal(withheldRules(toInput({...sample(),producerLevel:61},edition),deckOwn,"H2")[0]?.result.status,"条件付き");
  assert.deepEqual(withheldRules(toInput({...sample(),producerLevel:61,lastSelection:{...sample().lastSelection,memoryRental:"夢色リップ"}},edition),deckOwn,"H2"),[]);
  assert.deepEqual(withheldRules(toInput({...sample(),producerLevel:64},edition),deckOwn,"H2"),[]);
  assert.deepEqual(withheldRules(toInput(sample(),edition),deckOwn,"H1"),[]);
  const badDraft=await call("",{rule:{...memo,unlockKind:"drink"},requestKey:"producer02"},202);
  await drain();
  const failed=(await call()).updates.find(u=>u.id===badDraft.id);
  assert.equal(failed.errorKind,"invalid_input");
  assert.match(failed.problem,/PLv/);
});

test("PLv指定のない自動推薦は従来の除外キーを維持する",()=>{
  const old=JSON.stringify(["qualifier_stable","sense",null,null,null,['["H2","helper",40,null]'],"recommend"]);
  assert.equal(recommendationKey(rule),old);
  const withMin=recommendationKey({...rule,minPLv:64,unlockKind:"skill",unlockName:"夢色リップ",rentalPLv:61,targetMaster:"hif-test-1"});
  assert.notEqual(withMin,old);
  assert.equal(recommendationKey({...rule,authorPLv:80,minPLv:64,unlockKind:"skill",unlockName:" 夢色ﾘｯﾌﾟ ",rentalPLv:61,targetMaster:"hif-test-1"}),withMin);
  const authorOnly=recommendationKey({...rule,authorPLv:64});
  assert.notEqual(authorOnly,old);
  assert.notEqual(authorOnly,withMin);
});
