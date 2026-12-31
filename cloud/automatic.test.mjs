import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {createHash} from "node:crypto";
import {knowledgeStore} from "./test-store.mjs";
import {createApi} from "./data.mjs";
import {sampleServer} from "./server.mjs";
import {worker} from "./mock.mjs";
import {scheduledUpdate} from "./automatic.mjs";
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
  const api=createApi(db,{},revision,sha256,null);
  const account=ledger(db);
  const state={sources:[article,video],searches:0,calls:0,now:Date.now()};
  const engine=gemini(config,account,async(endpoint,options)=>{
    if (options.method==="GET") return Response.json({name:"models/gemini-test",inputTokenLimit:2000,outputTokenLimit:500});
    if (endpoint.endsWith(":countTokens")) {
      if (state.onCount) await state.onCount();
      return Response.json({totalTokens:500,promptTokensDetails:videoDetails});
    }
    state.calls++;
    if (state.reject) return new Response(null,{status:402});
    const payload=JSON.parse(options.body);
    const source=state.sources.find(s=>options.body.includes(urlOf(s)));
    const url=urlOf(source);
    const cardId=source.card ?? "H1";
    const name=cardName(cardId);
    const rule={url,goal:state.goal,cardId,cardName:name,modeId:"hif",planId:"sense",slot:"helper",minLevel:31,
      reason:"推奨理由 "+url,direction:"recommend",position:source.url ? name+"について":"1:23",
      attribution:{publisher:source.author ?? url,original:true,date:new Date(state.now-day).toISOString().slice(0,10)},
      ...source.patch};
    if (!JSON.stringify(payload).includes("attribution")) throw Error("Missing citation instruction");
    return Response.json({usageMetadata:{promptTokensDetails:videoDetails},candidates:[{finishReason:"STOP",
      content:{parts:[{text:JSON.stringify(rule)}]},urlContextMetadata:{urlMetadata:[
        {retrievedUrl:url,urlRetrievalStatus:"URL_RETRIEVAL_STATUS_SUCCESS"}]}}]});
  });
  const update=scheduledUpdate(config,account,engine,async endpoint=>{
    state.searches++;
    if (state.fail) throw Error("outage");
    const query=new URL(endpoint).searchParams.get("q");
    const title=query.includes("本戦") ? "H.I.F 本戦":"H.I.F 選抜";
    state.goal=query.includes("本戦") ? "final_high":"qualifier_stable";
    if (state.onSearch) await state.onSearch();
    return endpoint.includes("brave.com") ? Response.json({web:{results:state.sources.filter(s=>s.url)
      .map(s=>({url:s.url,title:s.title ?? title+s.url,page_age:s.date}))}}) :
      Response.json({items:state.sources.filter(s=>s.id).map(s=>({id:{videoId:s.id},snippet:{
        title:s.title ?? title+s.id,publishedAt:s.date ?? state.published,channelId:s.channel ?? s.id}}))});
  });
  state.published=new Date(state.now-day).toISOString();
  const server=sampleServer(async()=>true,api).listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const host="127.0.0.1:"+server.address().port;
  const get=async(route="",body)=>{
    const res=await fetch("http://"+host+"/api/"+(route==="edition/current"?route:"knowledge"+route)+"?master="+revision,{
      method:body?"POST":"GET",body:body && JSON.stringify(body),
      headers:{Origin:"https://"+host,"Content-Type":"application/json","X-Planner":"knowledge"}});
    assert.ok(res.ok,route+" "+res.status);
    return res.json();
  };
  return Object.assign(state,{get,api,update,host,run:async(days=0)=>{
    state.now+=days*day;
    await api.scheduled(update,state.now);
    return get();
  }});
}

test("authenticated daily job from zero sources to one correction in the delivered edition",async t=>{
  const s=await setup(t);
  const schedule={job:"test",authorize:async v=>v==="Bearer scheduler",update:s.update};
  const server=worker(s.api,"queue",async()=>true,schedule).listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const post=(extra={})=>fetch("http://127.0.0.1:"+server.address().port+"/scheduled",{method:"POST",
    headers:{authorization:"Bearer scheduler","X-CloudScheduler-JobName":"test",
      "X-CloudScheduler-ScheduleTime":new Date(s.now).toISOString(),...extra}});
  assert.equal((await post({authorization:"Bearer queue"})).status,403);
  assert.equal((await post({"X-CloudScheduler-JobName":"wrong"})).status,403);
  assert.equal((await post({"X-CloudScheduler-ScheduleTime":"2020-01-01"})).status,400);
  assert.equal(s.searches,0);
  assert.equal((await s.get()).sources.length,0);
  const responses=await Promise.all([post(),post()]);
  assert.deepEqual(responses.map(r=>r.status),[204,204]);
  assert.equal((await post()).status,204);
  const state=await s.get();
  assert.equal(state.updates.length,0);
  assert.equal(state.automation.runs.length,1);
  assert.equal(state.automation.runs[0].reservedYen,7);
  assert.equal(state.automation.runs[0].results.length,2);
  assert.ok(!JSON.stringify(state).includes("evidence"));
  assert.ok(!JSON.stringify(state).includes("attempted"));
  const profile=sample();
  const download=(path,options)=>fetch("http://"+s.host+path,options);
  const edition=await updatedEdition(profile,download);
  assert.ok(validKnowledge(edition));
  assert.equal(edition.rules.length,1);
  const saved={...profile,knowledgeKey:"cached"};
  assert.equal(await updatedEdition(saved,download,async()=>edition),undefined);
  await assert.rejects(updatedEdition(saved,async()=>Response.json({...edition,master:"wrong"})));
  await assert.rejects(updatedEdition(saved,async()=>new Response(null,{status:503})));
  assert.equal(saved.knowledgeKey,"cached");
  profile.lastSelection.goal=s.goal;
  profile.lastSelection.helperId="H1";
  const before=search(toInput(profile)).decks[0];
  const after=search(toInput(profile,edition)).decks[0];
  assert.equal(after.total,before.total+1);
  assert.equal(after.knowledgeVersion,state.version);
  assert.equal(s.calls,2);
  assert.equal(s.searches,2);
  assert.equal((await s.run(2)).version,state.version);
  assert.equal(s.calls,2);
  assert.equal((await s.run(6)).version,state.version);
  assert.equal(s.calls,4);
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
  const s=await setup(t,{AI_BUDGET_YEN:"12"});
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
  assert.ok(state.automation.runs[0].results.every(v=>v.reason==="budget_exceeded"));
  assert.equal(s.calls,2);
  assert.equal(state.version,version);
  assert.equal((await s.run(2)).automation.runs[0].reservedYen,0);
  assert.equal(s.searches,7);
  for (const patch of [{AI_ENABLED:"0"},{AUTO_ENABLED:"0"},{AUTO_RIGHTS_CONFIRMED:""},{AI_BUDGET_YEN:"0"},{AUTO_SEARCH_YEN:"0"},{AUTO_MASTER_VERSION:"b".repeat(40)},{AI_INPUT_YEN_PER_MILLION:""},{AI_ALLOWED_HOSTS:" , "}]) {
    const disabled=await setup(t,patch);
    await disabled.run();
    assert.equal(disabled.searches,0);
  }
});

test("restore pauses, resume quarantines the withdrawn claim, and manual changes win",async t=>{
  const s=await setup(t);
  const active=await s.run();
  const restored=await s.get("/restore",{base:active.version,edition:active.previous[0].id});
  assert.ok(restored.automation.paused);
  assert.equal((await s.run(2)).rules.length,0);
  assert.equal(s.calls,2);
  await s.get("/automation",{paused:false,epoch:restored.automation.epoch});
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

test("stopping during discovery suppresses later calls and publication",async t=>{
  const s=await setup(t);
  s.onSearch=()=>s.get("/automation",{paused:true,epoch:0});
  const state=await s.run();
  assert.equal(state.version,0);
  assert.equal(state.automation.runs[0].status,"stopped");
  assert.equal(s.searches,1);
  assert.equal(s.calls,0);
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

test("stop during token counting prevents a paid generation reservation",async t=>{
  const s=await setup(t);
  s.onCount=()=>s.get("/automation",{paused:true,epoch:0});
  const state=await s.run();
  assert.equal(state.automation.runs[0].status,"stopped");
  assert.equal(state.automation.runs[0].reservedYen,2);
  assert.equal(s.calls,0);
});

test("generation conflicts retry only the initial and final writes",async t=>{
  const s=await setup(t);
  let writes=0;
  await s.api.scheduled((master,repo,now)=>s.update(master,{
    load:repo.load,
    save:(revision,data)=>{
      if (++writes%2) throw new Failure(409);
      return repo.save(revision,data);
    },
  },now),s.now);
  assert.equal(writes,4);
  assert.equal(s.searches,2);
  assert.equal(s.calls,2);
  assert.equal((await s.get()).automation.runs[0].reservedYen,7);
});

test("changed citations are rechecked and cannot immediately reappear after rollback",async t=>{
  const s=await setup(t);
  const first=await s.run();
  const title="H.I.F "+(s.goal==="final_high"?"本戦":"選抜")+" 改訂";
  s.sources=[{...article,title,patch:{position:cardName("H1")+"の別の節"}},video];
  const second=await s.run(2);
  assert.equal(s.calls,3);
  assert.notEqual(second.version,first.version);
  const restored=await s.get("/restore",{base:second.version,edition:first.version});
  await s.get("/automation",{paused:false,epoch:restored.automation.epoch});
  assert.equal((await s.run(2)).version,restored.version);
});

test("payment rejection stops the batch and the next run recovers without approval",async t=>{
  const s=await setup(t);
  s.reject=true;
  const failed=await s.run();
  assert.equal(s.calls,1);
  assert.equal(failed.version,0);
  assert.equal(failed.automation.runs[0].reservedYen,2);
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
  const initialGoal=Math.floor(s.now/day)%2 ? "final_high":"qualifier_stable";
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

test("placeholder publisher and punctuation-only reason are rejected, and stop between calls marks stopped",async t=>{
  const s=await setup(t);
  s.sources=[{...article,author:"著者不明"},{...video,patch:{reason:"！！！"}}];
  const rejected=await s.run();
  assert.equal(rejected.version,0);
  assert.ok(rejected.automation.runs[0].results.every(r=>r.reason==="unverified_source"));

  const stopped=await setup(t);
  stopped.sources=[article,video];
  stopped.onCount=async()=>{
    if (stopped.calls===1) await stopped.get("/automation",{paused:true,epoch:0});
  };
  const state=await stopped.run();
  assert.equal(state.version,0);
  assert.equal(state.automation.runs[0].status,"stopped");
  assert.equal(state.automation.runs[0].results[0].reason,"停止のため見送り");
});
