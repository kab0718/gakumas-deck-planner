import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {knowledgeStore} from "./test-store.mjs";
import {gemini,ledger,policy} from "./gemini.mjs";
import {verifyCaller,worker} from "./mock.mjs";
import {createApi,memory} from "./shared/backend/knowledge.ts";

const env={AI_MODEL:"gemini-test",GEMINI_API_KEY:"fake",AI_ENABLED:"1",AI_BUDGET_YEN:"3",
  AI_INPUT_YEN_PER_MILLION:"1000",AI_OUTPUT_YEN_PER_MILLION:"2000",AI_MAX_OUTPUT_TOKENS:"500",
  AI_MAX_INPUT_TOKENS:"2000",AI_TOOL_YEN:"0",AI_ALLOWED_HOSTS:"example.com,www.youtube.com"};
const article={url:"https://example.com/test",kind:"article",title:"記事",goal:"qualifier_stable"};
const video={...article,url:"https://www.youtube.com/watch?v=abcdefghijk",kind:"youtube"};
const master={revision:"a".repeat(40),cards:{A:{name:"確認A",max:50,plan:"sense"},B:{name:"確認B",max:60,plan:"sense"},
  C:{name:"確認C",max:60,plan:"any"}},idols:{}};
const details=[{modality:"VIDEO",tokenCount:400}];
function response(source,patch={},fetched=true) {
  const rule={url:source.url,goal:source.goal,cardId:"A",cardName:"確認A",modeId:"hif",slot:"helper",planId:"sense",
    reason:"試験用",direction:"recommend",minLevel:40,position:"0:42",
    partner:{cardId:"B",cardName:"確認B",slot:"owned",minLevel:1},...patch};
  return Response.json({usageMetadata:{promptTokensDetails:fetched ? details : []},candidates:[{
    finishReason:"STOP",content:{parts:[{text:JSON.stringify(rule)}]},
    urlContextMetadata:{urlMetadata:[{retrievedUrl:source.url,urlRetrievalStatus:fetched ? "URL_RETRIEVAL_STATUS_SUCCESS":"URL_RETRIEVAL_STATUS_ERROR"}]}
  }]});
}
function setup(source=article,generate=()=>response(source),config=env,count=()=>Response.json({totalTokens:500,promptTokensDetails:details})){
  const calls=[],reserved=new Map();
  const db={collection:()=>({doc:path=>({path,collection:()=>({doc:path=>({path})})})}),
    runTransaction:fn=>fn({get:async ref=>({exists:reserved.has(ref.path),get:k=>reserved.get(ref.path)?.[k]}),
      set:(ref,v,opts)=>reserved.set(ref.path,opts?.merge ? {...reserved.get(ref.path),...v} : v)})};
  const engine=gemini(config,ledger(db),async(url,options)=>{
    if (options.method==="GET") return Response.json({name:"models/gemini-test",inputTokenLimit:2000,outputTokenLimit:1000});
    const payload=JSON.parse(options.body);
    assert.equal(options.headers["x-goog-api-key"],"fake");
    assert.ok(!options.body.includes("private-profile"));
    if (url.endsWith(":countTokens")) return count();
    calls.push(payload);
    return generate();
  });
  return {calls,engine,reserved,run:(id="key")=>engine.extract(source,{...master,profile:"private-profile"},id)};
}
test("no key or budget, unknown estimate, excess or repeated reservation prevents generation",async()=>{
  for (const [config,kind] of [[{}, "ai_disabled"],[{...env,AI_BUDGET_YEN:"0"},"ai_disabled"],
    [{...env,AI_BUDGET_YEN:"0x10"},"ai_disabled"],[{...env,AI_MODEL:"gemini-.."},"ai_disabled"],
    [{...env,AI_MAX_INPUT_TOKENS:"1999"},"estimate_unknown"],[{...env,AI_MAX_OUTPUT_TOKENS:"1001"},"estimate_unknown"],
    [{...env,AI_BUDGET_YEN:"2"},"budget_exceeded"],[{...env,AI_INPUT_YEN_PER_MILLION:""},"estimate_unknown"],
    [{...env,AI_TOOL_YEN:""},"estimate_unknown"],[{...env,AI_TOOL_YEN:" "},"estimate_unknown"]]){
    const t=setup(article,undefined,config);
    assert.equal((await t.run()).errorKind,kind);
    assert.equal(t.calls.length,0);
  }
  const t=setup();
  assert.equal((await t.run()).reservedYen,3);
  assert.equal((await t.run()).errorKind,"billing_unknown");
  assert.equal((await t.run("second")).errorKind,"budget_exceeded");
  assert.equal(t.calls.length,1);
  assert.deepEqual(t.calls[0].tools,[{urlContext:{}}]);
  const unknown=setup(video,undefined,env,()=>Response.json({totalTokens:100}));
  assert.equal((await unknown.run()).errorKind,"estimate_unknown");
  assert.equal(unknown.calls.length,0);
  const nullCount=setup(article,undefined,env,()=>Response.json(null));
  assert.equal((await nullCount.run()).errorKind,"estimate_unknown");
  assert.equal(nullCount.calls.length,0);
});
test("video and article require fetch evidence, matching citation and validated card conditions",async()=>{
  const v=setup(video,undefined,{...env,AI_ALLOWED_HOSTS:"Example.COM, www.youtube.com"});
  const result=await v.run();
  assert.equal(result.rule.partner.cardId,"B");
  assert.equal(v.calls[0].contents[0].parts[0].fileData.fileUri,video.url);
  assert.equal(result.reservedYen,2);
  const noPartner=await setup(article,()=>response(article,{partner:null})).run();
  assert.equal(noPartner.errorKind,undefined);
  assert.equal(noPartner.rule.partner,undefined);
  for (const badSource of [
    {...article,url:"not-a-url"},
    {...article,url:"https://evil.example/test"},
    {...article,url:"https://example.com/test?"},
    {...article,kind:"other"},
  ]) {
    const bad=setup(badSource);
    assert.equal((await bad.run()).errorKind,"invalid_input");
    assert.equal(bad.calls.length,0);
  }
  for (const source of [video,article])
    assert.equal((await setup(source,()=>response(source,{},false)).run()).errorKind,"fetch_error");
  assert.equal((await setup(article,()=>Response.json({candidates:[{
    finishReason:"STOP",content:{parts:[{text:"{}"}]},
    urlContextMetadata:{urlMetadata:[{retrievedUrl:article.url,urlRetrievalStatus:"URL_RETRIEVAL_STATUS_SUCCESS"}]}
  }]})).run()).errorKind,"invalid_input");
  for (const [patch,kind] of [[{goal:"final_high"},"goal_mismatch"],[{url:video.url},"url_mismatch"],
    [{cardId:"Z"},"unknown_card"],[{cardName:"??"},"unknown_card"],[{minLevel:51},"invalid_input"],
    [{minLevel:1.5},"invalid_input"],[{position:""},"invalid_input"],
    [{modeId:"nia"},"invalid_input"],[{planId:"logic"},"invalid_input"],[{slot:"both"},"invalid_input"],
    [{direction:"neutral"},"invalid_input"],[{extra:"nope"},"invalid_input"],
    [{partner:{cardId:"Z",cardName:"確認Z",slot:"owned",minLevel:1}},"unknown_card"],
    [{partner:{cardId:"B",cardName:"確認B",slot:"helper",minLevel:1}},"invalid_input"],
    [{partner:{cardId:"A",cardName:"確認A",slot:"owned",minLevel:1}},"invalid_input"],
    [{partner:{cardId:"B",cardName:"確認B",slot:"owned",minLevel:61}},"invalid_input"],
    [{partner:"bad"},"invalid_input"]])
    assert.equal((await setup(article,()=>response(article,patch)).run()).errorKind,kind);
});
test("article prompts require retrieval and explicit recommendations, with plan and limit break preserved",async()=>{
  const source={...article,goal:"final_high"};
  const rule={cardId:"C",cardName:"確認C",position:"確認Cを借りる理由",planId:"any",partner:null,
    minLevel:1,minLimitBreak:4,reason:"完凸の助っ人を推奨"};
  const t=setup(source,()=>response(source,rule));
  const result=await t.run();
  const prompt=t.calls[0].contents[0].parts[0].text;
  assert.match(prompt,/^最初に必ず URL Context/);
  assert.equal(prompt.split("\n")[1],source.url);
  assert.match(prompt,/本戦高評価/);
  assert.match(prompt,/効果の見本.*除外/);
  assert.match(prompt,/完凸だけならminLevel=1、minLimitBreak=4/);
  assert.equal(result.rule.planId,"any");
  assert.equal(result.rule.minLevel,1);
  assert.equal(result.rule.minLimitBreak,4);
  assert.equal(result.rule.slot,"helper");
  assert.equal((await setup(source,()=>response(source,rule,false)).run()).errorKind,"fetch_error");
  const missing=setup(source,()=>Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:"{}"}]}}]}));
  assert.equal((await missing.run()).errorKind,"fetch_error");
  for (const patch of [{planId:"any"},{...rule,partner:{cardId:"A",cardName:"確認A",slot:"owned",minLevel:1}}])
    assert.equal((await setup(source,()=>response(source,patch)).run()).errorKind,"invalid_input");
  const videoRun=setup(video,()=>response(video,rule));
  assert.equal((await videoRun.run()).errorKind,"invalid_input");
  assert.ok(!JSON.stringify(videoRun.calls[0]).includes("URL Context"));
});

test("HTTP 402 is distinct from retrieval failure and only releases the rejected generation",async()=>{
  const rejected=()=>Response.json({error:{status:"RESOURCE_EXHAUSTED",message:"private"}},{status:402});
  const preflight=setup(article,undefined,env,rejected);
  assert.deepEqual(await preflight.run(),{errorKind:"payment_required"});
  assert.equal(preflight.reserved.size,0);
  assert.equal(preflight.calls.length,0);

  let paid=false;
  const t=setup(article,()=>paid ? response(article) : rejected());
  assert.deepEqual(await t.run(),{errorKind:"payment_required",called:true,reservedYen:0});
  assert.equal(t.reserved.get("gemini").reservedYen,0);
  paid=true;
  assert.equal((await t.run()).errorKind,"billing_unknown");
  assert.equal((await t.run("new-request")).rule.cardId,"A");
  assert.equal(t.calls.length,2);
  assert.equal(t.reserved.get("gemini").reservedYen,3);
  const misleading=setup(article,()=>Response.json({errorKind:"payment_required"}));
  const misleadingResult=await misleading.run();
  assert.equal(misleadingResult.errorKind,"fetch_error");
  assert.equal(misleadingResult.reservedYen,3);
  assert.equal(misleading.reserved.get("gemini").reservedYen,3);
  const misleadingPreflight=setup(article,undefined,env,()=>Response.json({errorKind:"rate_limit"}));
  assert.equal((await misleadingPreflight.run()).errorKind,"estimate_unknown");
  assert.equal(misleadingPreflight.calls.length,0);
});

test("unconfirmed 402 reservation release keeps the conservative estimate and notifies the user",async()=>{
  const repo=memory(),tasks=[];
  const engine=gemini(env,{
    reserve:async()=>null,
    releaseRejected:async()=>{throw Error("firestore unavailable");},
  },async(url,options)=>{
    if (options.method==="GET") return Response.json({name:"models/gemini-test",inputTokenLimit:2000,outputTokenLimit:1000});
    if (url.endsWith(":countTokens")) return Response.json({totalTokens:500});
    return new Response(null,{status:402});
  });
  const api=createApi([master],repo,undefined,engine,true,async task=>tasks.push(task));
  const call=async (path="",body)=>{
    const res=await api(new Request("https://example.org/api/knowledge"+path+"?master="+master.revision,{
      method:body?"POST":"GET",headers:{"X-Planner":"knowledge","Content-Type":"application/json"},
      body:body && JSON.stringify(body)}));
    assert.ok(res.ok);
    return res.json();
  };
  const {sources}=await call("/sources",article);
  await call("/runs",{sourceIds:sources.map(s=>s.id),requestKey:"release-fail-test"});
  await api.processTask(tasks[0]);
  const {runs:[run]}=await call();
  assert.equal(run.status,"failed");
  assert.deepEqual(run.usage,{apiCalls:1,estimatedYen:3});
  assert.equal(run.results[0].errorKind,"payment_required");
  assert.match(run.results[0].problem,/予算予約の解除を確認できませんでした。/);
});

test("one payment rejection stops the batch and leaves no retry button or drafts",async()=>{
  const repo=memory(),tasks=[],t=setup(article,()=>new Response(null,{status:402}));
  const api=createApi([master],repo,undefined,t.engine,true,async task=>tasks.push(task));
  const call=async (path="",body)=>{
    const res=await api(new Request("https://example.org/api/knowledge"+path+"?master="+master.revision,{
      method:body?"POST":"GET",headers:{"X-Planner":"knowledge","Content-Type":"application/json"},
      body:body && JSON.stringify(body)}));
    assert.ok(res.ok);
    return res.json();
  };
  await call("/sources",article);
  const {sources}=await call("/sources",{...article,url:"https://example.com/second"});
  await call("/runs",{sourceIds:sources.map(s=>s.id),requestKey:"payment-test"});
  await api.processTask(tasks[0]);
  await api.processTask(tasks[0]);
  const {runs:[run],updates}=await call();
  assert.equal(run.status,"failed");
  assert.deepEqual(run.usage,{apiCalls:1,estimatedYen:0});
  assert.deepEqual(run.retryable,[]);
  assert.equal(run.results.length,2);
  for (const result of run.results) {
    assert.equal(result.errorKind,"payment_required");
    assert.match(result.problem,/Google AI Studio/);
  }
  assert.equal(updates.length,0);
  assert.equal(t.calls.length,1);
});

test("preflight timeout, rate limit, generation interrupted after reservation",async()=>{
  const timeout=()=>{throw new DOMException("timeout","TimeoutError");};
  assert.equal((await setup(article,undefined,env,timeout).run()).errorKind,"timeout");
  assert.equal((await setup(article,()=>new Response(null,{status:429})).run()).errorKind,"rate_limit");
  const t=setup(article,timeout);
  assert.equal((await t.run()).errorKind,"billing_unknown");
  assert.equal((await t.run()).errorKind,"billing_unknown");
  assert.equal(t.calls.length,1);
});
test("worker checks verified caller and audience",async t=>{
  const verify=verifyCaller({ANALYSIS_AUDIENCE:"worker",ANALYSIS_INVOKER:"queue@example.com"},
    {verifyIdToken:async({idToken,audience})=>({getPayload:()=>({aud:audience,email:idToken,email_verified:true})})});
  assert.equal(await verify(),false);
  assert.equal(await verify("Bearer other@example.com"),false);
  assert.equal(await verify("Bearer queue@example.com"),true);
  let authCalls=0;
  const server=worker({processTask:async()=>{}},"analysis",async h=>{authCalls++;return h==="Bearer ok";}).listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const base="http://127.0.0.1:"+server.address().port;
  assert.equal((await fetch(base+"/analysis",{method:"GET"})).status,403);
  assert.equal((await fetch(base+"/analysis",{method:"POST",headers:{"X-CloudTasks-QueueName":"wrong"}})).status,403);
  assert.equal(authCalls,0);
  assert.equal((await fetch(base+"/analysis",{method:"POST",headers:{"X-CloudTasks-QueueName":"analysis"}})).status,403);
  assert.equal(authCalls,1);
  assert.equal((await fetch(base+"/analysis",{method:"POST",headers:{"X-CloudTasks-QueueName":"analysis",Authorization:"Bearer ok"},body:"x".repeat(1025)})).status,413);
  assert.equal((await fetch(base+"/analysis",{method:"POST",headers:{"X-CloudTasks-QueueName":"analysis",Authorization:"Bearer ok"},body:"{"})).status,400);
});
test("resume skips completed sources, records deletion, and a new goal needs approval",async()=>{
  const repo=memory(),tasks=[];
  let source=article;
  const t=setup(article,()=>response(source),{...env,AI_BUDGET_YEN:"12"});
  const open=()=>createApi([master],repo,undefined,t.engine,true,async task=>tasks.push(task));
  const call=async (action="",body)=>{
    const res=await open()(new Request("https://example.org/api/knowledge"+action+"?master="+master.revision,{
      method:body?"POST":"GET",headers:{"X-Planner":"knowledge","Content-Type":"application/json"},
      body:body && JSON.stringify(body)}));
    assert.ok(res.ok,action+" "+res.status);
    return res.json();
  };
  const [first]=(await call("/sources",source)).sources;
  const [second]=(await call("/sources",{...source,url:"https://example.com/deleted"})).sources;
  await call("/runs",{sourceIds:[first.id,second.id],requestKey:"first-run"});
  const saved=await repo.load(master.revision);
  saved.sources=saved.sources.filter(s=>s.id!==second.id);
  await repo.save(master.revision,saved);
  await open().processTask(tasks[0]);
  const state=await call();
  assert.equal(state.runs[0].results[1].title,"削除済みの情報源");
  const approved=await call("/"+state.updates[0].id+"/approve",{base:0});
  const partial=await repo.load(master.revision);
  partial.runs[0].status="running";
  partial.runs[0].results.pop();
  await repo.save(master.revision,partial);
  await open().processTask(tasks[0]);
  assert.equal(t.calls.length,1);
  source={...article,goal:"final_high"};
  await call("/sources",source);
  await call("/runs",{sourceIds:[first.id],requestKey:"second-run"});
  await open().processTask(tasks[1]);
  const changed=await call();
  assert.equal(t.calls.length,2);
  assert.deepEqual(changed.rules,approved.rules);
  assert.equal(changed.updates[0].rule.goal,"final_high");
  assert.equal(changed.updates[0].status,"pending");
  await call("/sources",article);
  const stale=await call();
  assert.equal(stale.updates[0].status,"failed");
  assert.equal(stale.updates[0].errorKind,"goal_mismatch");
  for (const action of ["retry","approve"]) {
    const res=await open()(new Request("https://example.org/api/knowledge/"+stale.updates[0].id+"/"+action+"?master="+master.revision,{
      method:"POST",headers:{"X-Planner":"knowledge","Content-Type":"application/json"},body:JSON.stringify({base:stale.version})}));
    assert.ok([409,404].includes(res.status));
  }
  assert.deepEqual((await call()).rules,approved.rules);
});

test("disabling AI after acceptance ends the batch without sending requests",async()=>{
  const repo=memory(),tasks=[],t=setup();
  const api=createApi([master],repo,undefined,t.engine,true,async task=>tasks.push(task));
  const post=async (path,body)=>{
    const res=await api(new Request("https://example.org/api/knowledge"+path+"?master="+master.revision,{
      method:"POST",headers:{"X-Planner":"knowledge","Content-Type":"application/json"},body:JSON.stringify(body)}));
    assert.ok(res.ok);
    return res.json();
  };
  const {sources}=await post("/sources",article);
  const sourceIds=sources.map(s=>s.id);
  await post("/runs",{sourceIds,requestKey:"before-disable"});
  const disabled=createApi([master],repo,undefined,gemini({},{reserve:()=>assert.fail(),releaseRejected:()=>assert.fail()}),true);
  await disabled.processTask(tasks[0]);
  const state=await repo.load(master.revision);
  assert.equal(state.runs[0].status,"failed");
  assert.equal(state.runs[0].results[0].errorKind,"configuration_changed");
  assert.equal(t.calls.length,0);
  await post("/runs",{sourceIds,requestKey:"after-enable"});
  assert.equal(tasks.length,2);
  const higherLimit=setup(article,undefined,{...env,AI_BUDGET_YEN:"100"});
  await createApi([master],repo,undefined,higherLimit.engine,true).processTask(tasks[1]);
  assert.equal((await repo.load(master.revision)).runs[0].results[0].errorKind,"configuration_changed");
  assert.equal(higherLimit.calls.length,0);
  await post("/runs",{sourceIds,requestKey:"prompt-change"});
  assert.equal(tasks.length,3);
  const olderPrompt=setup();
  await createApi([master],repo,undefined,{...olderPrompt.engine,promptVersion:"extract-v1"},true).processTask(tasks[2]);
  assert.equal((await repo.load(master.revision)).runs[0].results[0].errorKind,"configuration_changed");
  assert.equal(olderPrompt.calls.length,0);
});

test("google_search grounding uses realistic token cap, validates groundingSupports with UTF-8 offsets, and enforces search suggestions",async()=>{
  const groundingEnv={
    AI_MODEL:"gemini-test",GEMINI_API_KEY:"fake",AI_ENABLED:"1",AI_BUDGET_YEN:"20",
    AI_INPUT_YEN_PER_MILLION:"100",AI_OUTPUT_YEN_PER_MILLION:"400",
    AI_MAX_OUTPUT_TOKENS:"1000",AI_MAX_INPUT_TOKENS:"1048576",AI_TOOL_YEN:"0",
    AUTO_MAX_INPUT_TOKENS:"20000",AUTO_GROUNDING_YEN:"3",
  };
  const calls=[],reserved=new Map();
  const db={collection:()=>({doc:path=>({path,collection:()=>({doc:path=>({path})})})}),
    runTransaction:fn=>fn({get:async ref=>({exists:reserved.has(ref.path),get:k=>reserved.get(ref.path)?.[k]}),
      set:(ref,v,opts)=>reserved.set(ref.path,opts?.merge ? {...reserved.get(ref.path),...v} : v)})};
  const item={modeId:"hif",goal:"qualifier_stable",planId:"sense",cardId:"A",cardName:"確認A",
    slot:"helper",minLevel:40,direction:"recommend",position:"確認Aの推奨",reason:"SP発生率が高い"};
  const itemJson=JSON.stringify(item);
  const text='{"items":['+itemJson+']}';
  const start=Buffer.byteLength('{"items":[',"utf8");
  const end=start+Buffer.byteLength(itemJson,"utf8");
  const suggestion='<style>.chip{display:inline-block}</style><a class="chip" href="https://www.google.com/search?q=hif&option=1" target="_blank">H.I.F</a>';
  const engine=gemini(groundingEnv,ledger(db),async(url,options)=>{
    if (options.method==="GET") return Response.json({name:"models/gemini-test",inputTokenLimit:1048576,outputTokenLimit:8192});
    if (url.endsWith(":countTokens")) return Response.json({totalTokens:400});
    calls.push(JSON.parse(options.body));
    return Response.json({candidates:[{
      finishReason:"STOP",
      content:{parts:[{text}]},
      groundingMetadata:{
        searchEntryPoint:{renderedContent:suggestion},
        groundingChunks:[
          {web:{uri:"https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ0000000001",title:"seesaawiki.jp"}},
          {web:{uri:"https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ0000000002",title:"game8.jp"}},
        ],
        groundingSupports:[{segment:{startIndex:start,endIndex:end,text:itemJson},groundingChunkIndices:[0,1]}],
      },
    }]});
  });
  assert.equal(engine.groundingConfigured,true);
  // 20000*100 + 1000*400 = 2,400,000 -> ceil(2.4) = 3 + 3 grounding tool = 6 yen
  assert.equal(engine.groundingCost,6);
  const result=await engine.ground("qualifier_stable",master,"ground-1");
  assert.equal(result.reservedYen,6);
  assert.equal(result.searchSuggestion,suggestion);
  assert.equal(result.items.length,1);
  assert.equal(result.items[0].rule.cardId,"A");
  assert.deepEqual(result.items[0].sources.map(s=>s.site),["seesaawiki.jp","game8.jp"]);
  assert.deepEqual(calls[0].tools,[{google_search:{}}]);
  assert.equal(calls[0].generationConfig.responseMimeType,undefined);
  // Replaying same reservation key returns billing_unknown without calling Gemini again.
  assert.equal((await engine.ground("qualifier_stable",master,"ground-1")).errorKind,"billing_unknown");
  assert.equal(calls.length,1);

  // Prompt exceeding AUTO_MAX_INPUT_TOKENS returns estimate_unknown before reservation.
  const tight=gemini({...groundingEnv,AUTO_MAX_INPUT_TOKENS:"300"},ledger(db),async(url,options)=>{
    if (options.method==="GET") return Response.json({name:"models/gemini-test",inputTokenLimit:1048576,outputTokenLimit:8192});
    if (url.endsWith(":countTokens")) return Response.json({totalTokens:400});
    assert.fail("should not call generateContent");
  });
  assert.equal((await tight.ground("qualifier_stable",master,"ground-tight")).errorKind,"estimate_unknown");

  // Non-domain dotted strings in redirect titles and repeated/short seg.text without endIndex are rejected.
  const itemA={modeId:"hif",goal:"qualifier_stable",planId:"sense",cardId:"A",cardName:"確認A",
    slot:"helper",minLevel:40,direction:"recommend",position:"確認Aの推奨",reason:"SP発生率が高い"};
  const itemB={modeId:"hif",goal:"qualifier_stable",planId:"sense",cardId:"B",cardName:"確認B",
    slot:"helper",minLevel:40,direction:"recommend",position:"確認Bの推奨",reason:"体力回復が高い"};
  const multiText=JSON.stringify({items:[itemA,itemB]});
  const aStart=Buffer.byteLength('{"items":[',"utf8");
  const aEnd=aStart+Buffer.byteLength(JSON.stringify(itemA),"utf8");
  const strict=gemini(groundingEnv,ledger(db),async(url,options)=>{
    if (options.method==="GET") return Response.json({name:"models/gemini-test",inputTokenLimit:1048576,outputTokenLimit:8192});
    if (url.endsWith(":countTokens")) return Response.json({totalTokens:400});
    return Response.json({candidates:[{
      finishReason:"STOP",
      content:{parts:[{text:multiText}]},
      groundingMetadata:{
        searchEntryPoint:{renderedContent:suggestion},
        groundingChunks:[
          {web:{uri:"https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ1000000001",title:"index.html"}},
          {web:{uri:"https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ1000000002",title:"guide.pdf"}},
          {web:{uri:"https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ1000000003",title:"ver.beta"}},
          {web:{uri:"https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ1000000004",title:"Dr.Mario"}},
          {web:{uri:"https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ1000000005",title:"seesaawiki.jp"}},
        ],
        groundingSupports:[
          // itemA only cites non-domain titles -> rejected as unverified_source
          {segment:{startIndex:aStart,endIndex:aEnd},groundingChunkIndices:[0,1,2,3]},
          // repeated field text without endIndex ("recommend") must NOT credit itemA or itemB
          {segment:{text:"recommend"},groundingChunkIndices:[4]},
        ],
      },
    }]});
  });
  const strictRes=await strict.ground("qualifier_stable",master,"ground-strict");
  assert.equal(strictRes.items.length,2);
  assert.equal(strictRes.items[0].reason,"unverified_source");
  assert.equal(strictRes.items[1].reason,"unverified_source");
});

test("explicit unlimited still reserves exactly once, keeps metering and respects a restored cap",async()=>{
  const unlimited={...env,AI_BUDGET_YEN:"unlimited"};
  assert.equal(policy(unlimited).budget,"unlimited");
  for (const value of [undefined,"","0","-1"," unlimited","UNLIMITED","Infinity","1.5"])
    assert.equal(policy({...env,AI_BUDGET_YEN:value}).name,"disabled");
  const db=knowledgeStore(),account=ledger(db);
  assert.equal(await account.reserve("before",100,100),null);
  assert.equal(await account.available(1,100),false);
  assert.equal(await account.available(1,"unlimited"),true);
  assert.deepEqual(await Promise.all([1,2].map(()=>account.reserve("video",3,"unlimited"))),[null,"billing_unknown"]);
  assert.equal(await account.record("video",{youtubeQuota:100,tavilyCredits:1.5,calculatedYen:0.8,freeTierExceeded:true}),true);
  assert.equal(await account.record("video",{confirmedYen:0}),true);
  assert.equal(await account.releaseRejected("video",3),false);
  assert.equal(await account.record("video",{confirmedYen:2}),false);
  assert.equal(await account.record("video",{youtubeQuota:100}),true);
  assert.deepEqual(await account.summary(),{reservedYen:103,youtubeQuota:100,tavilyCredits:1.5,
    calculatedYen:0.8,confirmedYen:0,freeTierExceeded:true});
  assert.equal(await account.record("video",{youtubeQuota:-1}),false);
  assert.equal(await account.record("video",null),false);
  assert.equal(await account.record("video",[]),false);
  assert.equal(await account.record("",{youtubeQuota:1}),false);
  assert.equal(await account.record("missing",{youtubeQuota:1}),false);
  assert.equal(await account.record("video",{youtubeQuota:100,extra:1}),false);
  assert.equal(await account.record("video",{tavilyCredits:NaN}),false);
  assert.equal(await account.record("video",{tavilyCredits:Infinity}),false);
  assert.equal(await account.reserve("after",1,103),"budget_exceeded");
  assert.equal(await account.reserve("after",1,104),null);
  // Floating-point sums avoid IEEE-754 drift (e.g. 0.62 * 3 === 1.86, 0.1 + 0.2 === 0.3).
  const floatDb=knowledgeStore(),floatAccount=ledger(floatDb);
  for (const k of ["f1","f2","f3"]) {
    assert.equal(await floatAccount.reserve(k,1,"unlimited"),null);
    assert.equal(await floatAccount.record(k,{calculatedYen:0.62,tavilyCredits:0.1}),true);
  }
  assert.deepEqual(await floatAccount.summary(),{reservedYen:3,calculatedYen:1.86,tavilyCredits:0.3});
  // Released (HTTP 402) reservations cannot be metered afterward.
  assert.equal(await floatAccount.reserve("rej",2,"unlimited"),null);
  assert.equal(await floatAccount.releaseRejected("rej",2),true);
  assert.equal(await floatAccount.record("rej",{confirmedYen:0}),false);
  const t=setup(video,async()=>{
    const body=await response(video).json();
    Object.assign(body.usageMetadata,{promptTokenCount:500,candidatesTokenCount:50,thoughtsTokenCount:10});
    return Response.json(body);
  },{...unlimited,AI_TOOL_YEN:"2"});
  const result=await t.run();
  // Video extraction sends no tools, so AI_TOOL_YEN is not added to calculatedYen.
  assert.deepEqual(result.usage,{inputTokens:500,outputTokens:60,calculatedYen:0.62});
  assert.equal(result.reservedYen,4);
  assert.deepEqual(await t.engine.summary(),{reservedYen:4,inputTokens:500,outputTokens:60,calculatedYen:0.62});
  assert.equal((await t.run()).errorKind,"billing_unknown");
  assert.equal(t.calls.length,1);
  // Article extraction includes toolUsePromptTokenCount and AI_TOOL_YEN in calculatedYen.
  const art=setup(article,async()=>{
    const body=await response(article).json();
    Object.assign(body.usageMetadata,{promptTokenCount:400,toolUsePromptTokenCount:100,candidatesTokenCount:60});
    return Response.json(body);
  },{...unlimited,AI_TOOL_YEN:"2"});
  const artResult=await art.run();
  assert.deepEqual(artResult.usage,{inputTokens:500,outputTokens:60,calculatedYen:2.62});
  // Metering write failure marks billing_unknown without calling Gemini again.
  let recordCalls=0;
  const brokenMeter=gemini(unlimited,{
    reserve:async()=>null,
    releaseRejected:async()=>false,
    record:async()=>{recordCalls++;throw Error("write failed");},
  },async(url,options)=>{
    if (options.method==="GET") return Response.json({name:"models/gemini-test",inputTokenLimit:2000,outputTokenLimit:1000});
    if (url.endsWith(":countTokens")) return Response.json({totalTokens:500,promptTokensDetails:details});
    const body=await response(article).json();
    Object.assign(body.usageMetadata,{promptTokenCount:500,candidatesTokenCount:50});
    return Response.json(body);
  });
  const brokenRes=await brokenMeter.extract(article,master,"broken-meter");
  assert.equal(brokenRes.errorKind,"billing_unknown");
  assert.equal(recordCalls,1);
  for (const [status,kind,amount] of [[402,"payment_required",0],[429,"rate_limit",3],[500,"billing_unknown",3]]) {
    const s=setup(article,()=>new Response(null,{status}),unlimited);
    assert.equal((await s.run()).errorKind,kind);
    assert.equal((await s.run()).errorKind,"billing_unknown");
    assert.equal(s.reserved.get("gemini").reservedYen,amount);
    assert.equal(s.calls.length,1);
  }
});

test("manual work queued under finite or unlimited cap stops before generation after a policy change, and exposes metering",async()=>{
  const repo=memory(),tasks=[];
  const t=setup(article,async()=>{
    const body=await response(article).json();
    Object.assign(body.usageMetadata,{promptTokenCount:500,candidatesTokenCount:50});
    return Response.json(body);
  });
  const api=createApi([master],repo,undefined,t.engine,true,async task=>tasks.push(task));
  const call=async(path="",body)=>{
    const res=await api(new Request("https://example.org/api/knowledge"+path+"?master="+master.revision,{
      method:body?"POST":"GET",headers:{"X-Planner":"knowledge","Content-Type":"application/json"},
      body:body && JSON.stringify(body)}));
    assert.ok(res.ok);
    return res.json();
  };
  const {sources}=await call("/sources",article);
  await call("/runs",{sourceIds:sources.map(s=>s.id),requestKey:"switch-budget"});
  const worker=setup(article,undefined,{...env,AI_BUDGET_YEN:"unlimited"});
  await createApi([master],repo,undefined,worker.engine,true,async()=>{}).processTask(tasks[0]);
  assert.equal(worker.calls.length,0);
  assert.equal((await repo.load(master.revision)).runs[0].results[0].errorKind,"configuration_changed");

  // Unlimited -> finite policy change also stops before generation.
  const unlimitedApi=createApi([master],repo,undefined,worker.engine,true,async task=>tasks.push(task));
  const uRes=await unlimitedApi(new Request("https://example.org/api/knowledge/runs?master="+master.revision,{
    method:"POST",headers:{"X-Planner":"knowledge","Content-Type":"application/json"},
    body:JSON.stringify({sourceIds:sources.map(s=>s.id),requestKey:"switch-to-finite"})}));
  assert.ok(uRes.ok);
  await api.processTask(tasks[1]);
  assert.equal(t.calls.length,0);
  assert.equal((await repo.load(master.revision)).runs[0].results[0].errorKind,"configuration_changed");

  // Matching policy executes and exposes metering via GET /api/knowledge.
  await call("/runs",{sourceIds:sources.map(s=>s.id),requestKey:"matching-policy"});
  await api.processTask(tasks[2]);
  const state=await call();
  assert.deepEqual(state.metering,{reservedYen:3,inputTokens:500,outputTokens:50,calculatedYen:0.6});
  assert.deepEqual(state.runs[0].results[0].usage,{inputTokens:500,outputTokens:50,calculatedYen:0.6});
});
