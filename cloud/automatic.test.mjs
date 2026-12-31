import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {createHash} from "node:crypto";
import {knowledgeStore} from "./test-store.mjs";
import {createApi} from "./data.mjs";
import {sampleServer} from "./server.mjs";
import {worker} from "./mock.mjs";
import {automaticUpdates} from "./automatic.mjs";
import {day} from "./discovery.mjs";
import {gemini,ledger} from "./gemini.mjs";

import {cards,idols,installPersonal} from "../src/catalog.ts";
import {sample,toInput} from "../src/profile.ts";
import {validKnowledge} from "../src/knowledge.ts";
import {search} from "../src/planner.ts";
import {updatedEdition} from "../src/terminal.ts";
import {Failure} from "./shared/backend/knowledge.ts";

const revision="a".repeat(40);
const data={version:revision,cards,idols:idols.map(i=>({...i,stats:{},main:0})),images:{}};
installPersonal(data);
const format="hif-device-1";
const raw=JSON.stringify({format,data});
const sha256=createHash("sha256").update(raw).digest("hex");
const meta=JSON.stringify({format,sha256,version:revision,counts:{cards:cards.length,idols:idols.length}});
const env={AUTO_MASTER_VERSION:revision,AI_MODEL:"gemini-test",GEMINI_API_KEY:"fake",AI_ENABLED:"1",AI_BUDGET_YEN:"100",
  AI_INPUT_YEN_PER_MILLION:"1000",AI_OUTPUT_YEN_PER_MILLION:"2000",AI_MAX_OUTPUT_TOKENS:"500",
  AI_MAX_INPUT_TOKENS:"2000",AI_TOOL_YEN:"0",AI_ALLOWED_HOSTS:"example.com,other.org,www.youtube.com",
  AUTO_RIGHTS_CONFIRMED:"1",AUTO_ENABLED:"1",AUTO_SEARCH_YEN:"1",BRAVE_SEARCH_API_KEY:"test",YOUTUBE_API_KEY:"test"};
const article={url:"https://example.com/a"};
const video={id:"abcdefghijk"};
const videoDetails=[{modality:"VIDEO",tokenCount:100}];
const cardName=id=>cards.find(c=>c.id===id)?.name;
const urlOf=s=>s.url ?? "https://www.youtube.com/watch?v="+s.id;

async function setup(t,changes={}) {
  const config={...env,...changes};
  const store=knowledgeStore();
  const db={...store,collection:name=>name==="privateMasters" ?
    {doc:()=>({get:async()=>({data:()=>({raw,meta})})})} : store.collection(name)};

  const state={sources:[article,video],searches:0,calls:0,now:Date.now()};
  const tasks=[];
  state.final=[];
  state.queries=[];
  const generate=async(endpoint,options)=>{
    if (options.method==="GET") return Response.json({name:"models/gemini-test",inputTokenLimit:2000,outputTokenLimit:500});
    if (endpoint.endsWith(":countTokens")) {
      if (state.onCount) await state.onCount();
      return Response.json({totalTokens:500,promptTokensDetails:videoDetails});
    }
    state.calls++;
    if (state.reject) return new Response(null,{status:402});
    const payload=JSON.parse(options.body);
    if (state.unknown) throw Error("connection dropped");
    const goal=options.body.includes("final_high") ? "final_high" : "qualifier_stable";
    const source=(goal==="final_high" ? state.final : state.sources).find(s=>options.body.includes(urlOf(s)));
    const url=urlOf(source);
    const cardId=source.card ?? "H1";
    const name=cardName(cardId);
    const rule={url,goal,cardId,cardName:name,modeId:"hif",planId:"sense",slot:"helper",minLevel:31,
      reason:"推奨理由 "+url,direction:"recommend",position:source.url ? name+"について":"1:23",
      attribution:{publisher:source.author ?? url,original:true,date:new Date(state.now-day).toISOString().slice(0,10)},
      ...source.patch};
    if (!JSON.stringify(payload).includes("attribution")) throw Error("Missing citation instruction");
    return Response.json({usageMetadata:{promptTokensDetails:videoDetails},candidates:[{finishReason:"STOP",
      content:{parts:[{text:JSON.stringify(rule)}]},urlContextMetadata:{urlMetadata:[
        {retrievedUrl:url,urlRetrievalStatus:"URL_RETRIEVAL_STATUS_SUCCESS"}]}}]});
  };
  const send=async(endpoint,options)=>{
    if (endpoint.includes("generativelanguage")) return generate(endpoint,options);
    state.searches++;
    if (state.fail) throw Error("outage");
    const query=new URL(endpoint).searchParams.get("q");
    const title=query.includes("本戦") ? "H.I.F 本戦":"H.I.F 選抜";
    const sources=query.includes("本戦") ? state.final : state.sources;
    state.queries.push([title,endpoint.includes("brave.com") ? "article":"youtube"]);
    if (state.onSearch) await state.onSearch();
    return endpoint.includes("brave.com") ? Response.json({web:{results:sources.filter(s=>s.url)
      .map(s=>({url:s.url,title:s.title ?? title+s.url,page_age:s.date}))}}) :
      Response.json({items:sources.filter(s=>s.id).map(s=>({id:{videoId:s.id},snippet:{
        title:s.title ?? title+s.id,publishedAt:s.date ?? state.published,channelId:s.channel ?? s.id}}))});
  };
  const updates=automaticUpdates(db,config,send,()=>state.now);
  const dispatch=async task=>{if(state.down) throw Error();tasks.push(task);};
  const api=createApi(db,{},revision,sha256,dispatch,undefined,(master,repo,queue)=>updates(master,{
    load:repo.load,
    save:(revision,data)=>{
      if (state.conflict?.()) throw new Failure(409);
      return repo.save(revision,data);
    }
  },queue));
  state.published=new Date(state.now-day).toISOString();
  const server=sampleServer(async()=>true,api).listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const host="127.0.0.1:"+server.address().port;
  const get=async(route="",body,status)=>{
    const res=await fetch("http://"+host+"/api/"+(route==="edition/current"?route:"knowledge"+route)+"?master="+revision,{
      method:body?"POST":"GET",body:body && JSON.stringify(body),
      headers:{Origin:"https://"+host,"Content-Type":"application/json","X-Planner":"knowledge"}});
    assert.ok(status ? res.status===status : res.ok,route+" "+res.status);
    return res.json();
  };
  const start=(requestKey=crypto.randomUUID())=>get("/refresh",{requestKey});
  return Object.assign(state,{get,api,db,tasks,host,start,run:async(days=0)=>{
    state.now+=days*day;
    await start();
    await api.processTask(tasks.at(-1));
    return get();
  }});
}

test("only an owner action dispatches, both goals ship together, replays never pay twice",async t=>{
  const s=await setup(t);
  s.final=[article,video];
  const server=worker(s.api,"queue",async v=>v==="Bearer queue").listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const post=(path,task,auth="Bearer queue")=>fetch("http://127.0.0.1:"+server.address().port+path,{
    method:"POST",body:JSON.stringify(task),headers:{authorization:auth,"X-CloudTasks-QueueName":"queue"}});
  assert.equal((await post("/scheduled",{},"Bearer scheduler")).status,403);
  assert.equal((await post("/scheduled",{})).status,400);
  assert.equal((await s.get()).sources.length,0);
  assert.equal((await s.get("/refresh")).last,undefined);
  assert.equal((await s.get("edition/current")).version,0);
  const syncRes=await fetch("http://"+s.host+"/api/sync?master="+revision,{headers:{"X-Planner":"sync"}});
  assert.equal(syncRes.status,200);
  const beforeBudget=await s.db.runTransaction(tx=>tx.get(s.db.collection("analysisBudgets").doc("gemini")));
  assert.equal(beforeBudget.get("reservedYen"),undefined);
  assert.equal(s.tasks.length,0);
  assert.equal(s.searches,0);
  assert.equal(s.calls,0);
  const [a,b]=await Promise.all([s.start("device-one"),s.start("device-two")]);
  assert.equal(a.acceptedId,b.acceptedId);
  assert.equal(s.tasks.length,1);
  const [task]=s.tasks;
  assert.equal((await post("/analysis",task,"Bearer stranger")).status,403);
  assert.equal(s.searches,0);
  assert.equal(s.calls,0);
  const responses=await Promise.all([post("/analysis",task),post("/analysis",task)]);
  assert.deepEqual(responses.map(r=>r.status),[204,204]);
  assert.equal((await post("/analysis",task)).status,204);
  assert.equal((await s.start("device-two")).acceptedId,task.id);
  assert.equal((await s.start("device-one")).acceptedId,task.id);
  assert.equal(s.tasks.length,1);
  const state=await s.get();
  assert.equal(state.updates.length,0);
  assert.equal(state.automation.runs.length,1);
  assert.equal(state.automation.runs[0].reservedYen,14);
  assert.equal(state.automation.runs[0].adopted,2);
  assert.equal(state.automation.runs[0].results.length,4);
  assert.equal(new Set(s.queries.map(row=>row.join(":"))).size,4);
  assert.ok(!JSON.stringify(state).includes("requestKey"));
  assert.ok(!JSON.stringify(state).includes("evidence"));
  assert.ok(!JSON.stringify(state).includes("attempted"));
  const profile=sample();
  const download=(path,options)=>fetch("http://"+s.host+path,options);
  const edition=await updatedEdition(profile,download);
  assert.ok(validKnowledge(edition));
  assert.equal(edition.rules.length,2);
  const saved={...profile,knowledgeKey:"cached"};
  assert.equal(await updatedEdition(saved,download,async()=>edition),undefined);
  await assert.rejects(updatedEdition(saved,async()=>Response.json({...edition,master:"wrong"})));
  await assert.rejects(updatedEdition(saved,async()=>new Response(null,{status:503})));
  assert.equal(saved.knowledgeKey,"cached");
  for (const goal of ["qualifier_stable","final_high"]) {
    profile.lastSelection.goal=goal;
    profile.lastSelection.helperId="H1";
    const before=search(toInput(profile)).decks[0];
    const after=search(toInput(profile,edition)).decks[0];
    assert.equal(after.total,before.total+1);
    assert.equal(after.knowledgeVersion,state.version);
  }
  assert.equal(s.calls,4);
  assert.equal(s.searches,4);
  const again=await s.run();
  assert.equal(again.version,state.version);
  assert.equal(again.automation.runs[0].status,"unchanged");
  assert.equal(s.calls,4);
  assert.equal(s.searches,8);
  assert.equal((await s.run(7)).version,state.version);
  assert.equal(s.calls,8);
});

test("mixed recommendations isolate conflicts, missing citations, stale results and misidentified cards",async t=>{
  const s=await setup(t);
  s.sources=[article,video,{url:"https://other.org/b",card:"H2"},
    {id:"abcdefghij2",card:"H2",patch:{direction:"caution"}},
    {url:"https://other.org/c",patch:{cardName:"誤認"}},{id:"abcdefghij3",patch:{position:"不明"}},
    {id:"abcdefghij4",date:"2020-01-01"},{...video},{url:"https://example.com/a#part"},
    {url:"https://other.org/d",title:"NIA"}];
  const state=await s.run();
  assert.deepEqual(state.rules.map(r=>r.cardId),["H1"]);
  const reasons=state.automation.runs[0].results.map(r=>r.reason);
  for (const reason of ["条件または推奨が矛盾","unknown_card","古い情報または日付不明","unverified_source","対象外または転載"])
    assert.ok(reasons.includes(reason),reason);
  assert.equal(reasons.filter(r=>r==="重複URL").length,2);
  assert.equal(s.calls,6);
  s.sources=[article,video,{url:"https://other.org/b" ,card:"H2"},{id:"abcdefghij5",card:"H2"}];
  assert.deepEqual((await s.run(2)).rules.map(r=>r.cardId),["H1","H2"]);
});

test("same author, channel or copied reasoning cannot corroborate, a later independent source can",async t=>{
  const s=await setup(t);
  s.sources=[{...article,author:"Alice"},{...video,author:"ＡＬＩＣＥ"}];
  assert.equal((await s.run()).version,0);
  s.sources.push({url:"https://other.org/b"});
  assert.equal((await s.run(2)).rules.length,1);
  assert.equal(s.calls,3);
  for (const sources of [[video,{id:"abcdefghij2",channel:video.id}],
    [article,{...video,patch:{reason:"推奨理由 "+article.url}}],[article,{...video,patch:{minLevel:30}}]]) {
    const other=await setup(t);
    other.sources=sources;
    assert.equal((await other.run()).version,0);
  }
});

test("no results, search outage and exhausted shared budget preserve the current edition",async t=>{
  const s=await setup(t,{AI_BUDGET_YEN:"19"});
  const {version}=await s.run();
  s.sources=[];
  assert.equal((await s.run(2)).automation.runs[0].status,"empty");
  s.fail=true;
  const outage=await s.run(2);
  assert.equal(outage.automation.runs[0].status,"failed");
  assert.equal(outage.automation.runs[0].reservedYen,1);
  s.fail=false;
  s.sources=[article,video];
  const state=await s.run(4);
  assert.equal(state.automation.runs[0].reason,"budget_exceeded");
  assert.equal(s.calls,2);
  assert.equal(state.version,version);
  assert.match((await s.get("/refresh")).disabled,/予算/);
  await s.get("/refresh",{requestKey:"no-budget"},422);
  assert.equal(s.searches,13);
  for (const patch of [{AI_ENABLED:"0"},{AUTO_ENABLED:"0"},{AUTO_RIGHTS_CONFIRMED:""},{AI_BUDGET_YEN:"0"},{AUTO_SEARCH_YEN:"0"},{AUTO_MASTER_VERSION:"b".repeat(40)},{AI_INPUT_YEN_PER_MILLION:""},{AI_ALLOWED_HOSTS:" , "}]) {
    const disabled=await setup(t,patch);
    assert.ok((await disabled.get("/refresh")).disabled);
    await disabled.get("/refresh",{requestKey:"disabled"},422);
    assert.equal(disabled.tasks.length,0);
    assert.equal(disabled.searches,0);
  }
});

test("restore quarantines the withdrawn claim, and manual changes win",async t=>{
  const s=await setup(t);
  const active=await s.run();
  const restored=await s.get("/restore",{base:active.version,edition:active.previous[0].id});
  const next=await s.run(2);
  assert.equal(next.rules.length,0);
  assert.equal(next.automation.runs[0].results[0].reason,"復帰・解除済み");
  s.sources=[{...article,card:"H2"},{...video,card:"H2"}];
  const adopted=await s.run(8);
  assert.equal(adopted.rules[0].cardId,"H2");
  const {sourceId,status,checkedAt,...rule}=adopted.rules[0];
  const draft=await s.get("",{requestKey:"manual-39",rule:{...rule,url:"https://example.com/manual",minLevel:35}});
  const edited=await s.get("/"+draft.id+"/approve",{base:adopted.version});
  assert.equal(edited.rules.length,1);
  const retained=await s.run(2);
  assert.equal(retained.version,edited.version);
  assert.equal(retained.rules[0].minLevel,35);
  assert.equal(retained.automation.runs[0].results[0].reason,"手動修正を優先");
});

async function restoreDuring(t,stage) {
  const s=await setup(t);
  const first=await s.run();
  s.sources=[{...article,card:"H2"},{...video,card:"H2"}];
  s[stage]=()=>s.get("/restore",{base:first.version,edition:first.previous[0].id});
  const state=await s.run(8);
  assert.equal(state.rules.length,0);
  assert.equal(state.automation.runs[0].status,"stopped");
  assert.equal(s.calls,2);
  return s;
}

test("restore during discovery suppresses later calls and publication",async t=>{
  assert.equal((await restoreDuring(t,"onSearch")).searches,5);
});

test("unexamined sources advance past six repeated failures",async t=>{
  const s=await setup(t);
  s.sources=[...Array.from({length:6},(_,i)=>({url:"https://example.com/bad"+i,patch:{cardName:"誤認"}})),
    article,{url:"https://other.org/review"}];
  assert.equal((await s.run()).version,0);
  assert.equal(s.calls,6);
  const state=await s.run(2);
  assert.equal(s.calls,12);
  assert.equal(state.rules.length,1);
});

test("an older article date expires even when the search index date is recent",async t=>{
  const s=await setup(t);
  const old=new Date(s.now-89*day).toISOString().slice(0,10);
  s.sources=[{...article,date:s.published,patch:{attribution:{original:true,publisher:"author",date:old}}}];
  assert.equal((await s.run()).version,0);
  s.sources.push(video);
  assert.equal((await s.run(2)).version,0);
  assert.equal(s.calls,3);
});

test("restore during token counting prevents a paid generation reservation",async t=>{
  const s=await restoreDuring(t,"onCount");
  assert.equal((await s.get()).automation.runs[0].reservedYen,4);
});

test("generation conflicts retry only database writes",async t=>{
  const s=await setup(t);
  let writes=0;
  s.conflict=()=>++writes%2;
  const state=await s.run();
  assert.equal(writes,8);
  assert.equal(s.searches,4);
  assert.equal(s.calls,2);
  assert.equal(state.automation.runs[0].reservedYen,9);
  assert.equal(state.rules.length,1);
});

test("changed citations are rechecked and cannot immediately reappear after rollback",async t=>{
  const s=await setup(t);
  const first=await s.run();
  const title="H.I.F 選抜 改訂";
  s.sources=[{...article,title,patch:{position:cardName("H1")+"の別の節"}},video];
  const second=await s.run(2);
  assert.equal(s.calls,3);
  assert.notEqual(second.version,first.version);
  const restored=await s.get("/restore",{base:second.version,edition:first.version});
  assert.equal((await s.run(2)).version,restored.version);
});

test("payment rejection stops the batch and the next run recovers without approval",async t=>{
  const s=await setup(t);
  s.reject=true;
  const failed=await s.run();
  assert.equal(s.calls,1);
  assert.equal(failed.version,0);
  assert.equal(failed.automation.runs[0].reservedYen,4);
  assert.equal(failed.automation.runs[0].results[0].reason,"payment_required");
  s.reject=false;
  const recovered=await s.run(2);
  assert.equal(recovered.rules.length,1);
  assert.equal(recovered.updates.length,0);
});

test("mid-run failure caches verified evidence and advances past a timing-out source",async t=>{
  const s=await setup(t);
  let failSecond=true;
  s.onCount=async()=>{
    if (failSecond && s.calls===1) {
      failSecond=false;
      throw new DOMException("timeout","TimeoutError");
    }
  };
  const failed=await s.run();
  assert.equal(failed.automation.runs[0].status,"failed");
  assert.equal(s.calls,1);
  // Next run reuses the already-verified article without paying for it again.
  const recovered=await s.run(2);
  assert.equal(recovered.rules.length,1);
  assert.equal(s.calls,2);

  // A permanently timing-out source at the head must not starve unseen sources.
  const starved=await setup(t);
  const badUrl="https://example.com/slow";
  let seenCount=0;
  starved.sources=[{url:badUrl},article,video];
  starved.onCount=async()=>{
    if (seenCount++===0) throw new DOMException("timeout","TimeoutError");
  };
  assert.equal((await starved.run()).automation.runs[0].status,"failed");
  // On the next run, unseen article and video are processed before retrying badUrl.
  const next=await starved.run(2);
  assert.equal(next.rules.length,1);
});

test("priority-tier alternation interleaves articles and videos despite earlier recheck articles",async t=>{
  const s=await setup(t);
  const oldArticles=Array.from({length:5},(_,i)=>({url:"https://example.com/old"+i,patch:{cardName:"誤認"}}));
  s.sources=oldArticles;
  await s.run();
  assert.equal(s.calls,5);
  // Now 5 old articles are rechecks, plus 3 unseen articles and 6 unseen videos.
  const unseenArticles=[{url:"https://example.com/new0",card:"H1"},
    {url:"https://example.com/new1",card:"H2"},{url:"https://example.com/new2",card:"H2"}];
  const unseenVideos=Array.from({length:6},(_,i)=>({id:"vid0000000"+i,card:i===0 ? "H1":"H2"}));
  s.sources=[...oldArticles,...unseenArticles,...unseenVideos];
  const state=await s.run(2);
  assert.equal(s.calls,11);
  // Unseen tier alternates article/video so both new0 and vid00000000 are examined and corroborate H1.
  assert.ok(state.rules.some(r=>r.cardId==="H1"));
});

test("manual override on a URL only suppresses that URL for the same goal and preserves independent sources",async t=>{
  const s=await setup(t);
  // Manually approve article URL for H2 on the current goal.
  const initialGoal="qualifier_stable";
  const draft=await s.get("",{requestKey:"manual-url-override",rule:{
    url:article.url,title:"手動",position:"第1章",modeId:"hif",goal:initialGoal,planId:"sense",
    slot:"helper",cardId:"H2",minLevel:40,direction:"recommend",reason:"手動修正"}});
  await s.get("/"+draft.id+"/approve",{base:0});
  // article + video alone cannot adopt H1 because article URL is manually overridden for this goal.
  s.sources=[article,video];
  assert.equal((await s.run()).rules.map(r=>r.cardId).join(","),"H2");
  // Adding a second independent source (other.org) allows H1 to be adopted while keeping manual H2 on article.url,
  // even if the overridden URL's ignored extraction has a conflicting condition or direction for H1.
  s.sources=[{...article,patch:{direction:"caution"}},{url:"https://other.org/independent"},video];
  const adopted=await s.run(2);
  assert.deepEqual(adopted.rules.map(r=>r.cardId).sort(),["H1","H2"]);
  assert.equal(adopted.rules.find(r=>r.cardId==="H2").sourceId,article.url);
  assert.notEqual(adopted.rules.find(r=>r.cardId==="H1").sourceId,article.url);
  assert.equal(adopted.automation.runs[0].results.find(r=>r.url===article.url).reason,"手動修正を優先");
});

test("placeholder publisher and punctuation-only reason are rejected",async t=>{
  const s=await setup(t);
  s.sources=[{...article,author:"著者不明"},{...video,patch:{reason:"！！！"}}];
  const rejected=await s.run();
  assert.equal(rejected.version,0);
  assert.ok(rejected.automation.runs[0].results.every(r=>r.reason==="unverified_source"));

});

test("unconfirmed credentials, lost tasks and indeterminate charges never start a replacement job",async t=>{
  const disabled=await setup(t,{BRAVE_SEARCH_API_KEY:""});
  const failed=await disabled.run();
  assert.match(failed.automation.runs[0].reason,/設定/);
  assert.equal(disabled.searches,0);
  assert.equal(failed.automation.runs[0].reservedYen,0);

  const s=await setup(t);
  s.down=true;
  assert.equal((await s.start()).last.status,"failed");
  s.down=false;
  const queued=await s.start();
  s.now+=21*60000;
  assert.equal((await s.get("/refresh")).last.status,"interrupted");
  await s.api.processTask(s.tasks[0]);
  assert.equal(s.searches,0);
  s.unknown=true;
  const state=await s.run();
  assert.notEqual(state.automation.runs[0].id,queued.last.id);
  assert.equal(state.automation.runs[0].reason,"billing_unknown");
  await s.api.processTask(s.tasks.at(-1));
  assert.equal(s.calls,1);
  assert.equal(state.version,0);
});

test("the six extractions balance goals and media, and one source per goal cannot corroborate",async t=>{
  const s=await setup(t);
  s.sources=[article];
  s.final=[video];
  const first=await s.run();
  assert.equal(first.version,0);
  assert.equal(first.automation.runs[0].status,"skipped");
  s.sources=s.final=Array.from({length:10},(_,i)=>[{url:"https://example.com/item"+i},{id:"1234567890"+i}]).flat();
  const next=await s.run();
  const results=next.automation.runs[0].results;
  assert.equal(results.length,40);
  const examined=results.filter(r=>r.reason!=="件数上限");
  assert.equal(examined.length,6);
  assert.equal(examined.filter(r=>r.goal==="final_high").length,3);
  assert.equal(examined.filter(r=>r.kind==="youtube").length,3);
  assert.equal(s.calls,8);
});

test("legacy paused history needs no resume, and receipts survive report pruning",async t=>{
  const s=await setup(t);
  const ref=s.db.collection("knowledge").doc(revision);
  await s.db.runTransaction(async tx=>{
    tx.set(ref,{automation:{paused:true,epoch:4,blocked:[]}});
    tx.set(ref.collection("automaticRuns").doc("123"),{id:123,epoch:3,goal:"final_high",status:"running",results:[]});
  });
  const first=await s.start("first-click");
  await s.api.processTask(s.tasks[0]);
  assert.equal((await s.get()).rules.length,1);
  const removed=await s.get("/remove",{base:(await s.get()).version,sourceId:article.url});
  for (let i=0;i<15;i++) assert.equal((await s.run()).version,removed.version);
  assert.equal((await s.get()).automation.runs.length,14);
  assert.equal((await s.start("first-click")).acceptedId,first.acceptedId);
  assert.equal(s.tasks.length,16);
  assert.equal(s.calls,2);
});

test("owner approval during analysis wins over automatic publishing",async t=>{
  const s=await setup(t);
  const draft=await s.get("",{requestKey:"manual-in-flight",rule:{
    url:"https://example.com/manual",title:"手動",position:"節",modeId:"hif",goal:"qualifier_stable",planId:"sense",
    slot:"helper",cardId:"H1",minLevel:40,direction:"caution",reason:"手動修正"}});
  s.onCount=async()=>{
    if (s.calls===1) await s.get("/"+draft.id+"/approve",{base:0});
  };
  const state=await s.run();
  assert.equal(state.rules.length,1);
  assert.equal(state.rules[0].minLevel,40);
  assert.equal(state.automation.runs[0].status,"skipped");
  assert.ok(state.automation.runs[0].results.every(r=>r.reason==="手動修正を優先"));
});

test("a late budget failure discards even a fully corroborated first goal",async t=>{
  const s=await setup(t,{AI_BUDGET_YEN:"9"});
  s.sources.push({url:"https://other.org/extra"});
  const state=await s.run();
  assert.equal(s.calls,2);
  assert.equal(state.version,0);
  assert.equal(state.automation.runs[0].reason,"budget_exceeded");
  assert.equal(state.automation.runs[0].reservedYen,9);
});

test("manual batch run only analyzes registered URLs and shares cumulative budget with refresh",async t=>{
  const config={...env,AI_BUDGET_YEN:"6"};
  const store=knowledgeStore();
  const db={...store,collection:name=>name==="privateMasters" ?
    {doc:()=>({get:async()=>({data:()=>({raw,meta})})})} : store.collection(name)};
  let searches=0, calls=0;
  const tasks=[];
  const send=async(endpoint,options)=>{
    if (!endpoint.includes("generativelanguage")) { searches++; throw Error("unexpected search"); }
    if (options.method==="GET") return Response.json({name:"models/gemini-test",inputTokenLimit:2000,outputTokenLimit:500});
    if (endpoint.endsWith(":countTokens")) return Response.json({totalTokens:500,promptTokensDetails:videoDetails});
    calls++;
    const name=cardName("H1");
    const rule={url:article.url,goal:"qualifier_stable",cardId:"H1",cardName:name,modeId:"hif",planId:"sense",
      slot:"helper",minLevel:31,reason:"手動登録記事の根拠",direction:"recommend",position:name+"の節"};
    return Response.json({usageMetadata:{promptTokensDetails:videoDetails},candidates:[{finishReason:"STOP",
      content:{parts:[{text:JSON.stringify(rule)}]},urlContextMetadata:{urlMetadata:[
        {retrievedUrl:article.url,urlRetrievalStatus:"URL_RETRIEVAL_STATUS_SUCCESS"}]}}]});
  };
  const account=ledger(db);
  const extractor=gemini(config,account,send);
  const updates=automaticUpdates(db,config,send);
  const api=createApi(db,{},revision,sha256,async task=>{tasks.push(task);},extractor,updates);
  const server=sampleServer(async()=>true,api).listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const host="127.0.0.1:"+server.address().port;
  const call=async(route="",body,status)=>{
    const res=await fetch("http://"+host+"/api/knowledge"+route+"?master="+revision,{
      method:body?"POST":"GET",body:body && JSON.stringify(body),
      headers:{Origin:"https://"+host,"Content-Type":"application/json","X-Planner":"knowledge"}});
    assert.ok(status ? res.status===status : res.ok,route+" "+res.status);
    return res.json();
  };
  const added=await call("/sources",{title:"登録記事",url:article.url,goal:"qualifier_stable"},201);
  await call("/runs",{requestKey:"manual-run-1",sourceIds:[added.sources[0].id]},202);
  assert.equal(tasks.length,1);
  await api.processTask(tasks[0]);
  const afterManual=await call();
  assert.equal(searches,0);
  assert.equal(calls,1);
  assert.equal(afterManual.version,0);
  assert.equal(afterManual.updates.length,1);
  assert.equal(afterManual.updates[0].status,"pending");
  // Manual run reserved 3 yen out of 6 yen, leaving 3 yen which is under 4 searches (4 yen).
  const status=await call("/refresh");
  assert.match(status.disabled,/予算/);
  await call("/refresh",{requestKey:"after-manual"},422);
  assert.equal(tasks.length,1);
  assert.equal(searches,0);
});
