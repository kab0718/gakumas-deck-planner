import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {createHash} from "node:crypto";
import {knowledgeStore} from "./test-store.mjs";
import {createApi} from "./data.mjs";
import {sampleServer} from "./server.mjs";
import {worker} from "./mock.mjs";
import {automaticUpdates as createUpdates} from "./automatic.mjs";
import {gemini,ledger} from "./gemini.mjs";

import {cards,idols,installPersonal} from "../src/catalog.ts";
import {sample,toInput} from "../src/profile.ts";
import {validKnowledge} from "../src/knowledge.ts";
import {search} from "../src/planner.ts";
import {updatedEdition} from "../src/terminal.ts";
import {Failure} from "./shared/backend/knowledge.ts";

const goals=["qualifier_stable","final_high"];
const goalLabel={qualifier_stable:"選抜安定",final_high:"本戦高評価"};
    async function collect({report,guard,key,candidates,clock,repo,revision,account,engine,master,modify}) {
      const now=clock();
      const suggestions=[];
      for (const [i,goal] of goals.entries()) {
        const saved=await modify(repo,revision,data=>{
          const live=data.automaticRuns[0];
          if (live?.id!==report.id || live.status!=="running") return false;
          live.progress="攻略情報を検索中 "+(i+1)+" / "+goals.length+"（"+goalLabel[goal]+"）";
          live.reservedYen=report.reservedYen;
          return true;
        });
        if (!saved || !await account.current(guard)) { report.reason="stopped"; return; }
        const grounded=await engine.ground(goal,master,key+goal,guard);
        report.reservedYen+=grounded.reservedYen ?? 0;
        if (grounded.usage) (report.usage ??= []).push({goal,...grounded.usage});
        if (grounded.searchSuggestion) suggestions.push({goal,renderedContent:grounded.searchSuggestion});
        if (grounded.errorKind) {
          report.results.push({goal,reason:grounded.errorKind});
          report.reason=grounded.errorKind;
          if (suggestions.length) report.searchSuggestions=suggestions;
          return;
        }
        for (const item of grounded.items) {
          if (item.reason) {
            report.results.push({goal,...(item.url ? {url:item.url}:{}),
              ...(item.domain ? {domain:item.domain}:{}),
              ...(item.title ? {title:item.title}:{}),
              ...(item.position ? {position:item.position}:{}),reason:item.reason});
          } else {
            const rowIndex=report.results.length;
            const domains=[...new Set(item.sources.map(s=>s.domain))];
            report.results.push({goal,url:item.sources[0].url,domain:item.sources[0].domain,
              domains,title:item.sources[0].title,position:item.rule.position,reason:"見送り"});
            candidates.push({rowIndex,rule:item.rule,sources:item.sources,checked:now});
          }
        }
      }
      if (suggestions.length) report.searchSuggestions=suggestions;
    }


// Keep exercising the old response parser and shared transaction guarantees with fixtures only.
const automaticUpdates=(db,env,send,clock)=>createUpdates(db,env,send,clock,{collect,
  cost:engine=>engine.groundingCost*goals.length});
const revision="a".repeat(40);
const data={version:revision,cards,idols:idols.map(i=>({...i,stats:{},main:0})),images:{}};
installPersonal(data);
const format="hif-device-1";
const raw=JSON.stringify({format,data});
const sha256=createHash("sha256").update(raw).digest("hex");
const meta=JSON.stringify({format,sha256,version:revision,counts:{cards:cards.length,idols:idols.length}});

// Notice: NO BRAVE_SEARCH_API_KEY, NO YOUTUBE_API_KEY, NO AUTO_SEARCH_YEN, NO AI_ALLOWED_HOSTS required!
const env={
  AUTO_MASTER_VERSION:revision,
  AI_MODEL:"gemini-test",
  GEMINI_API_KEY:"fake",
  AI_ENABLED:"1",
  AI_BUDGET_YEN:"100",
  AI_INPUT_YEN_PER_MILLION:"100",
  AI_OUTPUT_YEN_PER_MILLION:"400",
  AI_MAX_OUTPUT_TOKENS:"1000",
  AI_MAX_INPUT_TOKENS:"1048576",
  AI_TOOL_YEN:"0",
  AUTO_MAX_INPUT_TOKENS:"20000",
  AUTO_GROUNDING_YEN:"2",
  AUTO_RIGHTS_CONFIRMED:"1",
  AUTO_ENABLED:"1",
};

const cardName=id=>cards.find(c=>c.id===id)?.name;
const redirectUrl=(token="AUZIYQtoken1234567890")=>"https://vertexaisearch.cloud.google.com/grounding-api-redirect/"+token;
const sampleSuggestion=(label="H.I.F 攻略")=>
  `<style>.container{display:flex;align-items:center}.chip{border:1px solid #dadce0;border-radius:16px;padding:4px 12px}</style>`+
  `<div class="container"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2L2 22h20z"/></svg>`+
  `<a class="chip" href="https://vertexaisearch.cloud.google.com/grounding-api-redirect/SUGGESTION1234567890">${label}</a></div>`;

function buildGroundedResponse(items,chunks,options={}) {
  const suggestion="suggestion" in options ? options.suggestion : (chunks.length ? sampleSuggestion() : undefined);
  const {thought,supportOverride}=options;
  const serialized=items.map(item=>JSON.stringify(item.payload));
  const text='{"items":['+serialized.join(",")+"]}";
  const parts=thought ? [{thought:true,text:thought},{text}] : [{text}];
  const partIndex=thought ? 1 : 0;
  const supports=supportOverride ?? [];
  if (!supportOverride) {
    let cursor='{"items":['.length;
    for (let i=0;i<items.length;i++) {
      const s=serialized[i];
      const byteStart=Buffer.byteLength(text.slice(0,cursor),"utf8");
      const byteEnd=byteStart+Buffer.byteLength(s,"utf8");
      if (items[i].chunkIndices?.length) {
        supports.push({
          segment:{partIndex,startIndex:byteStart,endIndex:byteEnd,text:s},
          groundingChunkIndices:items[i].chunkIndices,
        });
      }
      cursor+=s.length+1;
    }
  }
  const groundingMetadata={
    groundingChunks:chunks.map(c=>({web:c})),
    groundingSupports:supports,
    ...(suggestion!==undefined ? {searchEntryPoint:{renderedContent:suggestion}} : {}),
  };
  return Response.json({
    ...(options.usageMetadata ? {usageMetadata:options.usageMetadata} : {}),
    candidates:[{finishReason:"STOP",content:{parts},groundingMetadata}],
  });
}

function defaultRule(goal,card="H1",patch={}) {
  const name=cardName(card);
  return {
    modeId:"hif",goal,planId:"sense",cardId:card,cardName:name,slot:"helper",minLevel:31,
    direction:"recommend",position:name+"の推奨節",reason:"SP発生率と体力維持を補える（"+goal+"）",...patch,
  };
}

async function setup(t,changes={},adapter) {
  const config={...env,...changes};
  const store=knowledgeStore();
  const db={...store,collection:name=>name==="privateMasters" ?
    {doc:()=>({get:async()=>({data:()=>({raw,meta})})})} : store.collection(name)};

  let tokenSeq=0;
  const nextRedirect=()=>redirectUrl("AUZIYQ"+String(++tokenSeq).padStart(16,"0"));
  const state={
    calls:0,
    payloads:[],
    now:Date.now(),
    inputTokenLimit:1048576,
    outputTokenLimit:8192,
    countTokens:500,
    responder:null,
    goals:{
      qualifier_stable:()=>({
        chunks:[
          {uri:nextRedirect(),title:"seesaawiki.jp"},
          {uri:nextRedirect(),title:"game8.jp"},
        ],
        items:[{payload:defaultRule("qualifier_stable","H1"),chunkIndices:[0,1]}],
        suggestion:sampleSuggestion("学マス H.I.F 選抜 安定"),
      }),
      final_high:()=>({
        chunks:[
          {uri:nextRedirect(),title:"H.I.F本戦攻略 - gamewith.jp"},
          {uri:nextRedirect(),title:"note.com"},
        ],
        items:[{payload:defaultRule("final_high","H1"),chunkIndices:[0,1]}],
        suggestion:sampleSuggestion("学マス H.I.F 本戦 高評価"),
      }),
    },
  };
  const tasks=[];
  const send=async(endpoint,options)=>{
    assert.ok(endpoint.includes("generativelanguage.googleapis.com"),"unexpected external host: "+endpoint);
    if (options.method==="GET")
      return Response.json({name:"models/gemini-test",inputTokenLimit:state.inputTokenLimit,outputTokenLimit:state.outputTokenLimit});
    if (endpoint.endsWith(":countTokens")) {
      if (state.onCount) await state.onCount();
      return Response.json({totalTokens:state.countTokens});
    }
    state.calls++;
    const payload=JSON.parse(options.body);
    state.payloads.push(payload);
    if (state.reject) return new Response(null,{status:402});
    if (state.unknown) throw Error("connection dropped");
    if (state.fail) return new Response(null,{status:500});
    const goal=options.body.includes("final_high") ? "final_high" : "qualifier_stable";
    if (state.onGenerate) {
      const override=await state.onGenerate(goal,payload);
      if (override) return override;
    }
    if (state.responder) return state.responder(goal,payload);
    const spec=typeof state.goals[goal]==="function" ? state.goals[goal]() : state.goals[goal];
    if (!spec) return buildGroundedResponse([],[]);
    return buildGroundedResponse(spec.items ?? [],spec.chunks ?? [],spec);
  };
  const updates=adapter ? createUpdates(db,config,(url,options)=>adapter(state,url,options),()=>state.now) : automaticUpdates(db,config,send,()=>state.now);
  const dispatch=async task=>{if (state.down) throw Error();tasks.push(task);};
  const api=createApi(db,{},revision,sha256,dispatch,undefined,(master,repo,queue)=>updates(master,{
    load:repo.load,
    save:(rev,d)=>{
      if (state.conflict?.()) throw new Failure(409);
      return repo.save(rev,d);
    },
  },queue));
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
  return Object.assign(state,{config,get,api,db,tasks,host,start,nextRedirect,run:async()=>{
    await start();
    await api.processTask(tasks.at(-1));
    return get();
  }});
}

test("GEMINI_API_KEY only: 2 google_search calls ship both goals, preserve CSP and unmodified search suggestions, and never cache or accumulate URLs",async t=>{
  const s=await setup(t);
  const server=worker(s.api,"queue",async v=>v==="Bearer queue").listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const post=(path,task,auth="Bearer queue")=>fetch("http://127.0.0.1:"+server.address().port+path,{
    method:"POST",body:JSON.stringify(task),headers:{authorization:auth,"X-CloudTasks-QueueName":"queue"}});

  // Verify existing CSP header is strictly preserved.
  const cspRes=await fetch("http://"+s.host+"/api/knowledge/refresh?master="+revision,{headers:{"X-Planner":"knowledge"}});
  assert.equal(cspRes.headers.get("content-security-policy"),
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");

  // Unoperated reads, sync, edition/current produce 0 Gemini calls and 0 budget reservations.
  assert.equal((await s.get()).sources.length,0);
  assert.equal((await s.get("/refresh")).last,undefined);
  assert.equal((await s.get("edition/current")).version,0);
  const syncRes=await fetch("http://"+s.host+"/api/sync?master="+revision,{headers:{"X-Planner":"sync"}});
  assert.equal(syncRes.status,200);
  const beforeBudget=await s.db.runTransaction(tx=>tx.get(s.db.collection("analysisBudgets").doc("gemini")));
  assert.equal(beforeBudget.get("reservedYen"),undefined);
  assert.equal(s.tasks.length,0);
  assert.equal(s.calls,0);

  // Concurrent requests coalesce; worker redelivery never pays twice.
  const [a,b]=await Promise.all([s.start("device-one"),s.start("device-two")]);
  assert.equal(a.acceptedId,b.acceptedId);
  assert.equal(s.tasks.length,1);
  const [task]=s.tasks;
  assert.equal((await post("/analysis",task,"Bearer stranger")).status,403);
  assert.equal(s.calls,0);
  const responses=await Promise.all([post("/analysis",task),post("/analysis",task)]);
  assert.deepEqual(responses.map(r=>r.status),[204,204]);
  assert.equal((await post("/analysis",task)).status,204);
  assert.equal((await s.start("device-two")).acceptedId,task.id);
  assert.equal((await s.start("device-one")).acceptedId,task.id);
  assert.equal(s.tasks.length,1);

  // Exactly 2 google_search Gemini calls (1 per goal), priced at realistic cap (20k input + 1k output -> 3 + 2 tool = 5 yen each -> 10 yen total).
  assert.equal(s.calls,2);
  assert.deepEqual(s.payloads[0].tools,[{google_search:{}}]);
  assert.deepEqual(s.payloads[1].tools,[{google_search:{}}]);
  const state=await s.get();
  assert.equal(state.updates.length,0);
  assert.equal(state.automation.runs.length,1);
  assert.equal(state.automation.runs[0].reservedYen,10);
  assert.equal(state.automation.runs[0].adopted,2);
  assert.equal(state.automation.runs[0].results.length,2);
  assert.equal(state.automation.runs[0].searchSuggestions.length,2);
  assert.equal(state.automation.runs[0].searchSuggestions[0].renderedContent,sampleSuggestion("学マス H.I.F 選抜 安定"));
  assert.equal(state.automation.runs[0].searchSuggestions[1].renderedContent,sampleSuggestion("学マス H.I.F 本戦 高評価"));
  assert.ok(!JSON.stringify(state).includes("requestKey"));
  assert.ok(!JSON.stringify(state).includes("evidence"));
  assert.ok(!JSON.stringify(state).includes("attempted"));
  // Lightweight /refresh response omits searchSuggestions and results.
  const refreshStatus=await s.get("/refresh");
  assert.equal(refreshStatus.last.searchSuggestions,undefined);
  assert.equal(refreshStatus.last.results,undefined);

  // Edition passes client validation (including vertexaisearch redirect URLs) and updates planner score for both goals.
  const profile=sample();
  const download=(path,options)=>fetch("http://"+s.host+path,options);
  const edition=await updatedEdition(profile,download);
  assert.ok(validKnowledge(edition));
  assert.equal(edition.rules.length,2);
  assert.ok(edition.rules.every(r=>r.url.startsWith("https://vertexaisearch.cloud.google.com/grounding-api-redirect/")));
  for (const goal of ["qualifier_stable","final_high"]) {
    profile.lastSelection.goal=goal;
    profile.lastSelection.helperId="H1";
    const before=search(toInput(profile)).decks[0];
    const after=search(toInput(profile,edition)).decks[0];
    assert.equal(after.total,before.total+1);
    assert.equal(after.knowledgeVersion,state.version);
  }

  // Second run does NOT use any 7-day cache (calls Gemini 2 times fresh), detects unchanged despite rotated redirect tokens,
  // and retains ONLY the single latest run in Firestore (no URL history accumulation).
  const firstRunId=state.automation.runs[0].id;
  const again=await s.run();
  assert.equal(s.calls,4);
  assert.equal(again.version,state.version);
  assert.equal(again.automation.runs.length,1);
  assert.notEqual(again.automation.runs[0].id,firstRunId);
  assert.equal(again.automation.runs[0].status,"unchanged");
  const storedRuns=await s.db.runTransaction(tx=>tx.get(
    s.db.collection("knowledge").doc(revision).collection("automaticRuns").orderBy("id","desc")));
  assert.equal(storedRuns.docs.length,1);
  assert.equal(storedRuns.docs[0].get("id"),again.automation.runs[0].id);
});

test("multi-domain corroboration, conflict isolation, invalid cards, ungrounded claims, and thinking parts",async t=>{
  const s=await setup(t);
  s.goals.qualifier_stable=()=>({
    thought:"思考テキスト：日本語で考え中",
    chunks:[
      {uri:s.nextRedirect(),title:"seesaawiki.jp"},
      {uri:s.nextRedirect(),title:"game8.jp"},
      {uri:s.nextRedirect(),title:"www.example.co.jp"},
      {uri:s.nextRedirect(),title:"sub.example.co.jp"},
      {uri:s.nextRedirect(),title:"出典ドメインなし"},
    ],
    items:[
      // Corroborated by 2 independent domains -> adopted
      {payload:defaultRule("qualifier_stable","H1"),chunkIndices:[0,1]},
      // Same registrable site (www.example.co.jp & sub.example.co.jp) -> single site rejected
      {payload:defaultRule("qualifier_stable","H2"),chunkIndices:[2,3]},
      // Conflicting pair on H3
      {payload:defaultRule("qualifier_stable","H3",{direction:"recommend"}),chunkIndices:[0,1]},
      {payload:defaultRule("qualifier_stable","H3",{direction:"caution"}),chunkIndices:[0,1]},
      // Unknown card name
      {payload:defaultRule("qualifier_stable","H1",{cardName:"誤認カード"}),chunkIndices:[0,1]},
      // Ungrounded (no support indices)
      {payload:defaultRule("qualifier_stable","H2"),chunkIndices:[]},
      // Redirect chunk with no verifiable domain -> unverified_source
      {payload:defaultRule("qualifier_stable","H2"),chunkIndices:[4]},
      // Invalid condition (minLevel > max)
      {payload:defaultRule("qualifier_stable","H2",{minLevel:999}),chunkIndices:[0,1]},
      // Goal mismatch
      {payload:defaultRule("final_high","H2"),chunkIndices:[0,1]},
      // Punctuation-only reason
      {payload:defaultRule("qualifier_stable","H2",{reason:"！！！"}),chunkIndices:[0,1]},
    ],
    suggestion:sampleSuggestion("H.I.F 選抜"),
  });
  s.goals.final_high=()=>({chunks:[],items:[]});

  const state=await s.run();
  assert.deepEqual(state.rules.map(r=>r.cardId),["H1"]);
  const reasons=state.automation.runs[0].results.map(r=>r.reason);
  for (const expected of ["採用・複数サイトの出典が一致","独立した出典が不足","条件または推奨が矛盾",
    "unknown_card","unverified_source","invalid_input","goal_mismatch"]) {
    assert.ok(reasons.includes(expected),"missing reason: "+expected+" in "+JSON.stringify(reasons));
  }
});

test("separate items for the same claim across two independent sites corroborate, while cross-goal single sites do not",async t=>{
  const s=await setup(t);
  s.goals.qualifier_stable=()=>({
    chunks:[
      {uri:s.nextRedirect(),title:"seesaawiki.jp"},
      {uri:s.nextRedirect(),title:"gamewith.jp"},
    ],
    items:[
      {payload:defaultRule("qualifier_stable","H1"),chunkIndices:[0]},
      {payload:defaultRule("qualifier_stable","H1"),chunkIndices:[1]},
    ],
    suggestion:sampleSuggestion("H.I.F 選抜"),
  });
  s.goals.final_high=()=>({
    chunks:[{uri:s.nextRedirect(),title:"note.com"}],
    items:[{payload:defaultRule("final_high","H1"),chunkIndices:[0]}],
    suggestion:sampleSuggestion("H.I.F 本戦"),
  });
  const state=await s.run();
  assert.equal(state.rules.length,1);
  assert.equal(state.rules[0].goal,"qualifier_stable");
  assert.equal(state.automation.runs[0].results.find(r=>r.goal==="final_high").reason,"独立した出典が不足");
});

test("three corroborated cards sharing two chunk URLs adopt up to unique sourceId capacity without displacing rules",async t=>{
  const s=await setup(t);
  s.goals.qualifier_stable=()=>({
    chunks:[
      {uri:s.nextRedirect(),title:"seesaawiki.jp"},
      {uri:s.nextRedirect(),title:"game8.jp"},
    ],
    items:[
      {payload:defaultRule("qualifier_stable","H1"),chunkIndices:[0,1]},
      {payload:defaultRule("qualifier_stable","H2"),chunkIndices:[0,1]},
      {payload:defaultRule("qualifier_stable","H3"),chunkIndices:[0,1]},
    ],
    suggestion:sampleSuggestion("H.I.F 選抜"),
  });
  s.goals.final_high=()=>({chunks:[],items:[]});
  const state=await s.run();
  assert.equal(state.rules.length,2);
  assert.deepEqual(state.rules.map(r=>r.cardId),["H1","H2"]);
  assert.ok(validKnowledge(state));
  assert.equal(state.automation.runs[0].results[2].reason,"出典URLは別の条件で適用中");
});

test("missing or malicious search suggestions reject the run without publishing partial results",async t=>{
  // Missing searchEntryPoint when groundingChunks are present
  const missing=await setup(t);
  missing.goals.final_high=()=>({
    chunks:[
      {uri:missing.nextRedirect(),title:"seesaawiki.jp"},
      {uri:missing.nextRedirect(),title:"game8.jp"},
    ],
    items:[{payload:defaultRule("final_high","H1"),chunkIndices:[0,1]}],
    suggestion:undefined,
  });
  const resMissing=await missing.run();
  assert.equal(resMissing.version,0);
  assert.equal(resMissing.automation.runs[0].status,"failed");
  assert.equal(resMissing.automation.runs[0].reason,"missing_search_suggestions");
  assert.equal(resMissing.automation.runs[0].results[0].reason,"更新中断のため見送り");

  // Malicious XSS payloads in renderedContent
  for (const xss of [
    '<script>alert(1)</script><a href="https://www.google.com/search?q=hif">q</a>',
    '<div onclick="alert(1)"><a href="https://www.google.com/search?q=hif">q</a></div>',
    '<a href="javascript:alert(1)">q</a>',
    '<iframe src="https://evil.example"></iframe><a href="https://www.google.com/search?q=hif">q</a>',
    '<style>@import url(https://evil.example/a.css);</style><a href="https://www.google.com/search?q=hif">q</a>',
    '<div>no anchor link</div>',
  ]) {
    const bad=await setup(t);
    bad.goals.qualifier_stable=()=>({
      chunks:[
        {uri:bad.nextRedirect(),title:"seesaawiki.jp"},
        {uri:bad.nextRedirect(),title:"game8.jp"},
      ],
      items:[{payload:defaultRule("qualifier_stable","H1"),chunkIndices:[0,1]}],
      suggestion:xss,
    });
    const res=await bad.run();
    assert.equal(res.version,0);
    assert.equal(res.automation.runs[0].status,"failed");
    assert.equal(res.automation.runs[0].reason,"invalid_search_suggestions");
    assert.equal(res.automation.runs[0].searchSuggestions,undefined);
  }
});

test("empty results, API outage, budget exhaustion, and disabled configs preserve the current edition",async t=>{
  // 5 yen per call * 2 goals = 10 yen per run. Budget = 15 allows 1 full run (10 yen), leaving 5 yen (< 2 calls).
  const s=await setup(t,{AI_BUDGET_YEN:"15"});
  const first=await s.run();
  assert.equal(first.version,2);
  assert.match((await s.get("/refresh")).disabled,/予算/);
  await s.get("/refresh",{requestKey:"no-budget"},422);
  assert.equal(s.calls,2);

  // Empty search results preserve current edition
  const emptyRun=await setup(t);
  emptyRun.goals.qualifier_stable=()=>({chunks:[],items:[]});
  emptyRun.goals.final_high=()=>({chunks:[],items:[]});
  const emptyState=await emptyRun.run();
  assert.equal(emptyState.version,0);
  assert.equal(emptyState.automation.runs[0].status,"empty");

  // Goal 1 succeeds, Goal 2 hits API 500 -> discards partial results and preserves current edition
  const outage=await setup(t);
  const base=await outage.run();
  assert.equal(base.version,2);
  outage.goals.qualifier_stable=()=>({
    chunks:[{uri:outage.nextRedirect(),title:"seesaawiki.jp"},{uri:outage.nextRedirect(),title:"game8.jp"}],
    items:[{payload:defaultRule("qualifier_stable","H2"),chunkIndices:[0,1]}],
    suggestion:sampleSuggestion("H.I.F 選抜"),
  });
  outage.onGenerate=async goal=>{ if (goal==="final_high") return new Response(null,{status:500}); };
  const failed=await outage.run();
  assert.equal(failed.version,base.version);
  assert.equal(failed.automation.runs[0].status,"failed");
  assert.equal(failed.automation.runs[0].reason,"billing_unknown");
  assert.equal(failed.automation.runs[0].results[0].reason,"更新中断のため見送り");

  // Missing or invalid config values disable refresh without calling Gemini (AI_ALLOWED_HOSTS is NOT required!)
  for (const patch of [
    {AI_ENABLED:"0"},{AUTO_ENABLED:"0"},{AUTO_RIGHTS_CONFIRMED:""},{AI_BUDGET_YEN:"0"},
    {AUTO_MASTER_VERSION:"b".repeat(40)},{AI_INPUT_YEN_PER_MILLION:""},
    {AUTO_MAX_INPUT_TOKENS:"0"},{AUTO_MAX_OUTPUT_TOKENS:"0"},{AUTO_GROUNDING_YEN:"-1"},
  ]) {
    const disabled=await setup(t,patch);
    assert.ok((await disabled.get("/refresh")).disabled,JSON.stringify(patch));
    await disabled.get("/refresh",{requestKey:"disabled"},422);
    assert.equal(disabled.tasks.length,0);
    assert.equal(disabled.calls,0);
  }

  // Worker missing GEMINI_API_KEY fails cleanly with 0 calls and 0 yen reserved.
  const noKey=await setup(t,{GEMINI_API_KEY:""});
  const noKeyRes=await noKey.run();
  assert.match(noKeyRes.automation.runs[0].reason,/設定/);
  assert.equal(noKey.calls,0);
  assert.equal(noKeyRes.automation.runs[0].reservedYen,0);
});

test("restore quarantines withdrawn claims, manual edits win, and manual URL override only blocks that URL for that goal",async t=>{
  const s=await setup(t);
  s.goals.final_high=()=>({chunks:[],items:[]});
  const active=await s.run();
  assert.equal(active.rules.length,1);
  const restored=await s.get("/restore",{base:active.version,edition:active.previous[0].id});
  const afterRestore=await s.run();
  assert.equal(afterRestore.rules.length,0);
  assert.equal(afterRestore.automation.runs[0].results[0].reason,"復帰・解除済み");

  // Adopt H2, then manually edit H2 -> manual edit takes precedence over future grounding runs.
  s.goals.qualifier_stable=()=>({
    chunks:[{uri:s.nextRedirect(),title:"seesaawiki.jp"},{uri:s.nextRedirect(),title:"game8.jp"}],
    items:[{payload:defaultRule("qualifier_stable","H2"),chunkIndices:[0,1]}],
    suggestion:sampleSuggestion("H.I.F 選抜"),
  });
  const adopted=await s.run();
  assert.equal(adopted.rules[0].cardId,"H2");
  const {sourceId,status,checkedAt,...rule}=adopted.rules[0];
  const draft=await s.get("",{requestKey:"manual-44",rule:{...rule,url:"https://example.com/manual",minLevel:35}});
  const edited=await s.get("/"+draft.id+"/approve",{base:adopted.version});
  assert.equal(edited.rules[0].minLevel,35);
  const retained=await s.run();
  assert.equal(retained.version,edited.version);
  assert.equal(retained.rules[0].minLevel,35);
  assert.equal(retained.automation.runs[0].results[0].reason,"手動修正を優先");

  // Manual URL override on a specific direct URL suppresses only that URL for the same goal.
  const u=await setup(t);
  u.goals.final_high=()=>({chunks:[],items:[]});
  const manualUrl="https://example.com/a";
  const mDraft=await u.get("",{requestKey:"manual-url-override",rule:{
    url:manualUrl,title:"手動",position:"第1章",modeId:"hif",goal:"qualifier_stable",planId:"sense",
    slot:"helper",cardId:"H2",minLevel:40,direction:"recommend",reason:"手動修正"}});
  await u.get("/"+mDraft.id+"/approve",{base:0});
  u.goals.qualifier_stable=()=>({
    chunks:[{uri:manualUrl,title:"example.com"},{uri:"https://other.org/b",title:"other.org"}],
    items:[{payload:defaultRule("qualifier_stable","H1"),chunkIndices:[0,1]}],
    suggestion:sampleSuggestion("H.I.F 選抜"),
  });
  // manualUrl is excluded so only other.org remains -> insufficient independent sources for H1
  assert.deepEqual((await u.run()).rules.map(r=>r.cardId),["H2"]);
  // Adding a third independent domain lets H1 adopt while keeping manual H2 on manualUrl
  u.goals.qualifier_stable=()=>({
    chunks:[
      {uri:manualUrl,title:"example.com"},
      {uri:"https://other.org/b",title:"other.org"},
      {uri:u.nextRedirect(),title:"game8.jp"},
    ],
    items:[{payload:defaultRule("qualifier_stable","H1"),chunkIndices:[0,1,2]}],
    suggestion:sampleSuggestion("H.I.F 選抜"),
  });
  const both=await u.run();
  assert.deepEqual(both.rules.map(r=>r.cardId).sort(),["H1","H2"]);
  assert.equal(both.rules.find(r=>r.cardId==="H2").sourceId,manualUrl);
  assert.notEqual(both.rules.find(r=>r.cardId==="H1").sourceId,manualUrl);
});

test("restore during countTokens stops before reservation, and owner approval during analysis wins",async t=>{
  const s=await setup(t);
  s.goals.final_high=()=>({chunks:[],items:[]});
  const first=await s.run();
  s.goals.qualifier_stable=()=>({
    chunks:[{uri:s.nextRedirect(),title:"seesaawiki.jp"},{uri:s.nextRedirect(),title:"game8.jp"}],
    items:[{payload:defaultRule("qualifier_stable","H2"),chunkIndices:[0,1]}],
    suggestion:sampleSuggestion("H.I.F 選抜"),
  });
  let restored=false;
  s.onCount=async()=>{
    if (!restored) {
      restored=true;
      await s.get("/restore",{base:first.version,edition:first.previous[0].id});
    }
  };
  const stopped=await s.run();
  assert.equal(stopped.rules.length,0);
  assert.equal(stopped.automation.runs[0].status,"stopped");
  assert.equal(stopped.automation.runs[0].reservedYen,0);
  assert.equal(s.calls,2);

  // Owner approval during analysis wins over automatic publication.
  const m=await setup(t);
  m.goals.final_high=()=>({chunks:[],items:[]});
  const draft=await m.get("",{requestKey:"manual-in-flight",rule:{
    url:"https://example.com/manual",title:"手動",position:"節",modeId:"hif",goal:"qualifier_stable",planId:"sense",
    slot:"helper",cardId:"H1",minLevel:40,direction:"caution",reason:"手動修正"}});
  let approved=false;
  m.onCount=async()=>{
    if (!approved) {
      approved=true;
      await m.get("/"+draft.id+"/approve",{base:0});
    }
  };
  const state=await m.run();
  assert.equal(state.rules.length,1);
  assert.equal(state.rules[0].minLevel,40);
  assert.equal(state.automation.runs[0].status,"skipped");
  assert.equal(state.automation.runs[0].results[0].reason,"手動修正を優先");
});

test("payment rejection, billing_unknown, dispatch failure, timeout, DB conflict, and receipts surviving run replacement",async t=>{
  // HTTP 402 releases reservation and next run recovers
  const p=await setup(t);
  p.reject=true;
  const rejected=await p.run();
  assert.equal(p.calls,1);
  assert.equal(rejected.version,0);
  assert.equal(rejected.automation.runs[0].reservedYen,0);
  assert.equal(rejected.automation.runs[0].reason,"payment_required");
  p.reject=false;
  const recovered=await p.run();
  assert.equal(recovered.rules.length,2);

  // Dispatch outage, 20-min timeout, billing_unknown never replays
  const d=await setup(t);
  d.down=true;
  assert.equal((await d.start()).last.status,"failed");
  d.down=false;
  const queued=await d.start();
  d.now+=21*60000;
  assert.equal((await d.get("/refresh")).last.status,"interrupted");
  await d.api.processTask(d.tasks[0]);
  assert.equal(d.calls,0);
  d.unknown=true;
  const unknown=await d.run();
  assert.notEqual(unknown.automation.runs[0].id,queued.last.id);
  assert.equal(unknown.automation.runs[0].reason,"billing_unknown");
  await d.api.processTask(d.tasks.at(-1));
  assert.equal(d.calls,1);
  assert.equal(unknown.version,0);

  // Generation conflicts retry only DB writes, not Gemini calls
  const c=await setup(t);
  let writes=0;
  c.conflict=()=>++writes%2;
  const conflicted=await c.run();
  assert.equal(c.calls,2);
  assert.equal(conflicted.rules.length,2);

  // Receipts survive single-run replacement and legacy paused runs need no resume
  const r=await setup(t);
  const ref=r.db.collection("knowledge").doc(revision);
  await r.db.runTransaction(async tx=>{
    tx.set(ref,{automation:{paused:true,epoch:4,blocked:[]}});
    tx.set(ref.collection("automaticRuns").doc("123"),{id:123,epoch:3,goal:"final_high",status:"running",results:[]});
  });
  const first=await r.start("first-click");
  await r.api.processTask(r.tasks[0]);
  assert.equal((await r.get()).rules.length,2);
  for (let i=0;i<3;i++) await r.run();
  assert.equal((await r.get()).automation.runs.length,1);
  assert.equal((await r.start("first-click")).acceptedId,first.acceptedId);
  assert.equal(r.tasks.length,4);
});

test("changed citation publishes a new edition and cannot immediately reappear after rollback",async t=>{
  const s=await setup(t);
  s.goals.final_high=()=>({chunks:[],items:[]});
  const first=await s.run();
  s.goals.qualifier_stable=()=>({
    chunks:[{uri:s.nextRedirect(),title:"seesaawiki.jp"},{uri:s.nextRedirect(),title:"game8.jp"}],
    items:[{payload:defaultRule("qualifier_stable","H1",{position:cardName("H1")+"の別の節"}),chunkIndices:[0,1]}],
    suggestion:sampleSuggestion("H.I.F 選抜 改訂"),
  });
  const second=await s.run();
  assert.notEqual(second.version,first.version);
  const restored=await s.get("/restore",{base:second.version,edition:first.version});
  assert.equal((await s.run()).version,restored.version);
});

test("manual batch run analyzes registered URLs with URL Context and shares cumulative budget with grounding refresh",async t=>{
  const config={
    ...env,
    AI_BUDGET_YEN:"12",
    AI_MAX_INPUT_TOKENS:"2000",
    AI_INPUT_YEN_PER_MILLION:"1000",
    AI_OUTPUT_YEN_PER_MILLION:"2000",
    AI_MAX_OUTPUT_TOKENS:"500",
    AI_TOOL_YEN:"0",
    AUTO_MAX_INPUT_TOKENS:"2000",
    AUTO_GROUNDING_YEN:"2",
    AI_ALLOWED_HOSTS:"example.com,www.youtube.com",
  };
  const store=knowledgeStore();
  const db={...store,collection:name=>name==="privateMasters" ?
    {doc:()=>({get:async()=>({data:()=>({raw,meta})})})} : store.collection(name)};
  const articleUrl="https://example.com/a";
  let calls=0;
  const tasks=[];
  const send=async(endpoint,options)=>{
    if (options.method==="GET") return Response.json({name:"models/gemini-test",inputTokenLimit:2000,outputTokenLimit:500});
    if (endpoint.endsWith(":countTokens")) return Response.json({totalTokens:500});
    calls++;
    const name=cardName("H1");
    const rule={url:articleUrl,goal:"qualifier_stable",cardId:"H1",cardName:name,modeId:"hif",planId:"sense",
      slot:"helper",minLevel:31,reason:"手動登録記事の根拠",direction:"recommend",position:name+"の節"};
    return Response.json({candidates:[{finishReason:"STOP",
      content:{parts:[{text:JSON.stringify(rule)}]},urlContextMetadata:{urlMetadata:[
        {retrievedUrl:articleUrl,urlRetrievalStatus:"URL_RETRIEVAL_STATUS_SUCCESS"}]}}]});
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
  const added=await call("/sources",{title:"登録記事",url:articleUrl,goal:"qualifier_stable"},201);
  await call("/runs",{requestKey:"manual-run-1",sourceIds:[added.sources[0].id]},202);
  assert.equal(tasks.length,1);
  await api.processTask(tasks[0]);
  const afterManual=await call();
  assert.equal(calls,1);
  assert.equal(afterManual.version,0);
  assert.equal(afterManual.updates.length,1);
  assert.equal(afterManual.updates[0].status,"pending");
  // Manual run reserved 3 yen out of 12 yen -> 9 yen remaining, which is under 2 grounding calls (5 yen * 2 = 10 yen).
  const status=await call("/refresh");
  assert.match(status.disabled,/予算/);
  await call("/refresh",{requestKey:"after-manual"},422);
  assert.equal(tasks.length,1);
  assert.equal(calls,1);
});

test("automatic work honors explicit unlimited, records per-goal metering, and rejects budget or model changes before generation",async t=>{
  const s=await setup(t,{AI_BUDGET_YEN:"unlimited"});
  s.goals.qualifier_stable=()=>({
    chunks:[{uri:s.nextRedirect(),title:"seesaawiki.jp"},{uri:s.nextRedirect(),title:"game8.jp"}],
    items:[{payload:defaultRule("qualifier_stable","H1"),chunkIndices:[0,1]}],
    suggestion:sampleSuggestion("学マス H.I.F 選抜 安定"),
    usageMetadata:{promptTokenCount:1000,toolUsePromptTokenCount:500,candidatesTokenCount:200,thoughtsTokenCount:50},
  });
  s.goals.final_high=()=>({
    chunks:[{uri:s.nextRedirect(),title:"gamewith.jp"},{uri:s.nextRedirect(),title:"note.com"}],
    items:[{payload:defaultRule("final_high","H1"),chunkIndices:[0,1]}],
    suggestion:sampleSuggestion("学マス H.I.F 本戦 高評価"),
    usageMetadata:{promptTokenCount:2000,candidatesTokenCount:300},
  });
  const completed=await s.run();
  assert.equal(s.calls,2);
  assert.equal(completed.automation.runs[0].reservedYen,10);
  assert.deepEqual(completed.automation.runs[0].usage,[
    {goal:"qualifier_stable",inputTokens:1500,outputTokens:250,calculatedYen:2.25},
    {goal:"final_high",inputTokens:2000,outputTokens:300,calculatedYen:2.32},
  ]);
  assert.deepEqual(completed.metering,{reservedYen:10,inputTokens:3500,outputTokens:550,calculatedYen:4.57});
  const status=await s.get("/refresh");
  assert.equal(status.last.usage,undefined);
  assert.equal(status.last.budgetYen,undefined);
  assert.equal(status.last.modelVersion,undefined);

  // Unlimited -> finite budget switch stops before generation.
  await s.start();
  const finiteWorker=createApi(s.db,{},revision,sha256,async()=>{},undefined,
    automaticUpdates(s.db,env,async()=>{throw Error("unexpected request");},()=>s.now));
  await finiteWorker.processTask(s.tasks.at(-1));
  assert.equal((await s.get()).automation.runs[0].reason,"configuration_changed");

  // Model change under same budget stops before generation.
  await s.start();
  const modelWorker=createApi(s.db,{},revision,sha256,async()=>{},undefined,
    automaticUpdates(s.db,{...env,AI_BUDGET_YEN:"unlimited",AI_MODEL:"gemini-other"},async()=>{throw Error("unexpected request");},()=>s.now));
  await modelWorker.processTask(s.tasks.at(-1));
  assert.equal((await s.get()).automation.runs[0].reason,"configuration_changed");

  // Finite -> unlimited budget switch also stops before generation.
  const f=await setup(t,{AI_BUDGET_YEN:"100"});
  await f.start();
  const unlimitedWorker=createApi(f.db,{},revision,sha256,async()=>{},undefined,
    automaticUpdates(f.db,{...env,AI_BUDGET_YEN:"unlimited"},async()=>{throw Error("unexpected request");},()=>f.now));
  await unlimitedWorker.processTask(f.tasks.at(-1));
  assert.equal((await f.get()).automation.runs[0].reason,"configuration_changed");

  // HTTP 429 under unlimited retains reservation and reports rate_limit without re-calling.
  const limited=await setup(t,{AI_BUDGET_YEN:"unlimited"});
  limited.onGenerate=async()=>new Response(null,{status:429});
  const res429=await limited.run();
  assert.equal(res429.automation.runs[0].reason,"rate_limit");
  assert.equal(res429.automation.runs[0].reservedYen,5);
  assert.equal(res429.metering.reservedYen,5);
  assert.equal(limited.calls,1);

  // Invalid AI_MODEL with valid budget reports config error, not missing budget.
  const badModel=await setup(t,{AI_MODEL:"",AI_BUDGET_YEN:"100"});
  assert.match((await badModel.get("/refresh")).disabled,/設定/);
});

const discoveryEnv={ARTICLE_RIGHTS_CONFIRMED:"1",TAVILY_API_KEY:"fake",TAVILY_MAX_CREDITS:"24",
  TAVILY_CREDIT_YEN:"1",YOUTUBE_RIGHTS_CONFIRMED:"1",YOUTUBE_API_KEY:"fake",YOUTUBE_MAX_CALLS:"3"};
const article="https://note.com/author/n/nabcdef";
const video="abcdefghijk";
async function discoveryResponse(s,url,options) {
  const endpoint=new URL(url);
  if (endpoint.hostname==="api.tavily.com") {
    if (s.outage) return new Response(null,{status:429});
    const search=endpoint.pathname==="/search";
    return Response.json({usage:{credits:search ? 2:1},results:[search ?
      {url:article,title:"学マス HIF 攻略",published_date:"2026-05-01"} :
      {url:article,raw_content:"学マス HIF サポカ "+cardName("H1")+"の推奨節 PLv20 比較で100点上昇 "+(s.change ?? "")}]});
  }
  if (endpoint.hostname.endsWith("googleapis.com") && endpoint.pathname.includes("/youtube/")) {
    if (s.videoOutage) return new Response(null,{status:429});
    const videoId=s.videoId ?? video;
    return Response.json({items:endpoint.pathname.endsWith("/search") ? [{id:{videoId}}] :
      (s.visible ?? [videoId]).map(id=>({id,status:{privacyStatus:"public",uploadStatus:"processed"},
        snippet:{title:"学マス H.I.F 攻略",channelId:"channel",liveBroadcastContent:"none"}}))});
  }
  assert.equal(endpoint.hostname,"generativelanguage.googleapis.com");
  if (options.method==="GET") return Response.json({name:"models/gemini-test",inputTokenLimit:1048576,outputTokenLimit:8192});
  if (url.endsWith(":countTokens")) return Response.json({totalTokens:500,promptTokensDetails:[{modality:"VIDEO",tokenCount:200}]});
  const payload=JSON.parse(options.body);
  assert.equal(payload.tools,undefined);
  s.calls++;
  const isVideo=payload.contents[0].parts.some(p=>p.fileData);
  const rule=defaultRule("qualifier_stable","H1",s.patch);
  const value=isVideo ? {descriptionConsistent:true,restricted:false,restrictions:"",entity:"support",context:"recommended",
    seconds:25,center:[.4,.5],goal:rule.goal,planId:"sense",slot:"helper",minLevel:31,reason:"体力を維持するため"} :
    {kind:s.kind ?? "verified",rule};
  return Response.json({usageMetadata:{promptTokenCount:500,candidatesTokenCount:50,
    promptTokensDetails:isVideo && !s.noVideo ? [{modality:"VIDEO",tokenCount:200}]:[]},
    candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify(value)}]}}]});
}

test("zero registrations: two independent providers, no Google Search, one edition and no duplicate charges",async t=>{
  const match={id:"H1",seconds:25,center:[.4,.5],context:"recommended",rental:true,score:.99,margin:.1};
  const s=await setup(t,{...discoveryEnv,YOUTUBE_ANALYSIS_IDS:video,
    VIDEO_MATCHES_JSON:JSON.stringify({revision,videos:{[video]:[match]}})},discoveryResponse);
  s.kind="recommendation";
  await Promise.all([s.start("device-first"),s.start("device-second")]);
  assert.equal(s.tasks.length,1);
  await s.api.processTask(s.tasks[0]);
  await s.api.processTask(s.tasks[0]);
  const state=await s.get();
  const report=state.automation.runs[0];
  assert.equal(state.sources.length,0);
  assert.equal(s.calls,2,JSON.stringify(report));
  assert.equal(report.adopted,1,JSON.stringify(report));
  assert.equal(report.cache,undefined);
  assert.equal((await s.get("/refresh")).last.cache,undefined);
  assert.equal(state.metering.youtubeQuota,3);
  assert.equal(state.metering.tavilyCredits,13);
  assert.equal(state.metering.inputTokens,1000);
  assert.equal(report.reservedYen,19);
  assert.ok(validKnowledge(await updatedEdition(sample(),(path,options)=>fetch("http://"+s.host+path,options))));
  assert.ok(!JSON.stringify(state).includes("raw_content"));
  s.kind="practice";
  s.change="追加";
  s.patch={minPLv:20};
  s.videoOutage=true;
  const partial=await s.run();
  assert.equal(partial.version,state.version);
  assert.equal(partial.automation.runs[0].results[0].reason,"既存の強い根拠を優先");
  s.config.YOUTUBE_ANALYSIS_IDS="";
  s.outage=true;
  assert.equal((await s.run()).version,state.version);
  s.videoOutage=false;
  const retry=await s.run();
  assert.equal(retry.automation.runs[0].withdrawn,1);
  assert.equal(retry.rules.length,0);
});

test("single practice requires a known minimum, changes scores by half, reuses analysis and respects restore",async t=>{
  const s=await setup(t,discoveryEnv,discoveryResponse);
  s.kind="practice";
  s.patch={authorPLv:35};
  const held=await s.run();
  assert.equal(held.version,0);
  assert.match(held.automation.runs[0].results[0].reason,/参考/);
  s.change="追記";
  s.patch={minPLv:20};
  s.videoOutage=true;
  const state=await s.run();
  assert.equal(state.rules[0]?.weak,true,JSON.stringify(state.automation));
  const profile=sample();
  profile.lastSelection.helperId="H1";
  const edition=await updatedEdition(profile,(path,options)=>fetch("http://"+s.host+path,options));
  assert.ok(validKnowledge(edition));
  for (const producerLevel of [19,20]) {
    profile.producerLevel=producerLevel;
    const before=search(toInput(profile)).decks[0].total;
    assert.equal(search(toInput(profile,edition)).decks[0].total,before+(producerLevel===20 ? .5:0));
  }
  assert.equal((await s.run()).version,state.version);
  assert.equal(s.calls,2);
  s.outage=true;
  const failed=await s.run();
  assert.equal(failed.automation.runs[0].status,"failed");
  assert.equal(failed.version,state.version);
  const restored=await s.get("/restore",{base:state.version,edition:state.previous[0].id});
  s.outage=false;
  assert.equal((await s.run()).version,restored.version);
});

test("metadata-only generation cannot corroborate a recommendation, even after a positive video count",async t=>{
  const match={id:"H1",seconds:25,center:[.4,.5],context:"recommended",rental:true,score:.99,margin:.1};
  const s=await setup(t,{...discoveryEnv,YOUTUBE_ANALYSIS_IDS:video,
    VIDEO_MATCHES_JSON:JSON.stringify({revision,videos:{[video]:[match]}})},discoveryResponse);
  s.kind="recommendation";
  s.noVideo=true;
  const state=await s.run();
  assert.equal(s.calls,2);
  assert.equal(state.version,0);
  assert.equal(state.metering.inputTokens,1000);
  assert.equal(state.automation.runs[0].reservedYen,19);
});

test("a measured comparison can stand alone, a correction withdraws it and retries preserve the previous edition",async t=>{
  const s=await setup(t,discoveryEnv,discoveryResponse);
  s.patch={reason:"比較で100点上昇するため"};
  const state=await s.run();
  assert.equal(state.automation.runs[0].adopted,1);
  assert.equal(state.rules[0].weak,undefined);
  s.change="訂正：掲載内容に誤りでした";
  const withdrawn=await s.run();
  assert.equal(withdrawn.rules.length,0);
  assert.equal(withdrawn.automation.runs[0].withdrawn,1);
  assert.equal((await s.run()).version,withdrawn.version);
});

test("a replacement corroborating URL is tracked even when the primary text is unchanged",async t=>{
  const match={id:"H1",seconds:25,center:[.4,.5],context:"recommended",rental:true,score:.99,margin:.1};
  const next="klmnopqrstu";
  const s=await setup(t,{...discoveryEnv,YOUTUBE_ANALYSIS_IDS:video,
    VIDEO_MATCHES_JSON:JSON.stringify({revision,videos:{[video]:[match],[next]:[match]}})},discoveryResponse);
  s.kind="recommendation";
  const initial=await s.run();
  assert.equal(initial.rules.length,1);
  s.videoId=next;
  // The original video is still public but the new frame set only supports its replacement.
  s.visible=[video,next];
  s.config.YOUTUBE_ANALYSIS_IDS=video+","+next;
  s.config.VIDEO_MATCHES_JSON=JSON.stringify({revision,videos:{[next]:[match]}});
  const replacement=await s.run();
  assert.ok(replacement.version>initial.version);
  assert.equal(replacement.rules[0].url,article);
  assert.equal(replacement.automation.runs[0].withdrawn,undefined);
  s.visible=[video];
  s.videoId=video;
  s.config.YOUTUBE_ANALYSIS_IDS=video;
  const revoked=await s.run();
  assert.equal(revoked.rules.length,0);
});
