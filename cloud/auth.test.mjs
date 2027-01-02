import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { OAuth2Client } from "google-auth-library";
import { checkOwner } from "./iap.mjs";
import { sampleServer } from "./server.mjs";

test("IAP protects HTML, assets and sample API",async t=>{
  const {privateKey,publicKey}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const client=new OAuth2Client();
  client.getIapPublicKeys=async()=>({pubkeys:{test:publicKey.export({type:"spki",format:"pem"})}});
  const encode=data=>Buffer.from(JSON.stringify(data)).toString("base64url");
  const iat=Math.floor(Date.now()/1000);
  function token(extra={}) {
    const data=encode({alg:"ES256",kid:"test"})+"."+encode({iat,exp:iat+600,
      iss:"https://cloud.google.com/iap",aud:"sample",email:"owner@example.org",...extra});
    return data+"."+sign("sha256",Buffer.from(data),{key:privateKey,dsaEncoding:"ieee-p1363"}).toString("base64url");
  }
  const server=sampleServer(checkOwner("owner@example.org","sample",client),createApi({},{})).listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const get=(path,jwt)=>fetch("http://127.0.0.1:"+server.address().port+path,{headers:{
    "X-Gakumas":"local","X-Goog-Authenticated-User-Email":"accounts.google.com:owner@example.org",
    ...(jwt && {"X-Goog-IAP-JWT-Assertion":jwt})}});
  for (const path of ["/api/images/private/"+"a".repeat(40)+"/index.json","/api/knowledge","/api/knowledge/sources","/api/knowledge/restore","/api/edition/current"])
    for (const jwt of [undefined,token({email:"other@example.org"})])
      assert.equal((await get(path,jwt)).status,403);
  const assets=await readdir(new URL("./public/assets",import.meta.url));
  assert.ok(assets.length);
  for (const path of ["/","/api/sample","/assets/"+assets[0]]) {
    for (const jwt of [undefined,token()+"bad",token({email:"other@example.org"}),token({aud:"other"}),
      token({iss:"other"}),token({exp:iat-1})]) {
      const res=await get(path,jwt);
      assert.equal(res.status,403);
      assert.equal(await res.text(),"");
    }
    assert.equal((await get(path,token())).status,200);
  }
  for (const path of ["/api/unknown","/__personal/catalog.json","/server.mjs"])
    assert.equal((await get(path,token())).status,404);
});

import {createApi} from "./data.mjs";
import {version,cards,idols} from "../src/catalog.ts";
test("sample data, image, edition and guarded Firestore synchronization",async t=>{
  const records=new Map();
  const raw=JSON.stringify({version,cards,idols});
  const db={
    collection(name){
      if(name==="sampleMasters") return {doc:id=>({get:async()=>({data:()=>({raw,
        history:JSON.stringify({current:3,editions:[{id:3,rules:[]}]})})})})};
      if(name==="knowledge") return {doc:()=>({})};
      assert.equal(name,"sampleProfiles");
      return {doc:id=>({collection:()=>({doc:key=>key})})};
    },
    runTransaction:fn=>fn({get:async()=>({get:()=>undefined,docs:Array.from(records,([id,v])=>({id,data:()=>v}))}),
      set:(key,v)=>records.set(key,v)})
  };
  const server=sampleServer(async jwt=>jwt==="test",createApi(db,{request:async()=>({data:"<svg/>"})}))
    .listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const host="127.0.0.1:"+server.address().port;
  const get=(path,changes,headers={})=>fetch("http://"+host+"/api/"+path,{
    method:changes?"POST":"GET",body:changes&&JSON.stringify(changes),headers:{"X-Goog-IAP-JWT-Assertion":"test",
      "Content-Type":"application/json","X-Planner":"sync",Origin:"https://"+host,...headers}});
  const sync="sync?master="+version;
  for(const path of ["master/active","master/"+version,"images/sample.svg","edition/current",sync]){
    assert.equal((await get(path,undefined,{"X-Goog-IAP-JWT-Assertion":""})).status,403);
  }
  assert.equal(await (await get("master/"+version)).text(),raw);
  assert.equal((await (await get("master/active")).json()).edition,3);
  assert.equal((await (await get("edition/current")).json()).id,3);
  assert.equal(await (await get("images/sample.svg")).text(),"<svg/>");
  const changes=[{key:"card:A",base:0,value:{level:2}},{key:"idol:demo-sense",base:0,value:{training:1,awakening:0}}];
  assert.equal((await get(sync,changes,{Origin:"https://other.invalid"})).status,403);
  assert.equal((await get(sync,changes,{"X-Planner":"","X-Gakumas":"local"})).status,403);
  assert.equal((await get(sync,[{key:"card:unknown",base:0,value:null}])).status,422);
  assert.equal(records.size,0);
  assert.equal((await get(sync,changes)).status,200);
  assert.equal((await get(sync,[{...changes[0],value:null}])).status,409);
  assert.equal(Object.keys(await (await get(sync)).json()).length,2);
});

import {createHash} from "node:crypto";
test("private catalog is pinned, gated and isolated from sample profiles",async t=>{
  const revision="a".repeat(40);
  const raw=JSON.stringify({format:"hif-device-1",data:{version:revision,images:{},
    cards:[{id:"test-card",max:5,caps:[1,2,3,4,5],changes:[],modifiers:[]}],
    idols:[{id:"test-idol",person:"Test",stats:{},training:[],awakening:[],trainingMax:6,awakeningMax:4}]}});
  const sha256=createHash("sha256").update(raw).digest("hex");
  const meta={version:revision,format:"hif-device-1",sha256,counts:{cards:1,idols:1}};
  const records=new Map();
  let corrupt=true;
  const db={
    collection(name) {
      if (name==="privateMasters") return {doc:id=>{
        assert.equal(id,revision);
        return {get:async()=>({data:()=>({raw:corrupt?raw+" ":raw,meta:JSON.stringify(meta)})})};
      }};
      assert.equal(name,"privateProfiles");
      return {doc:id=>{assert.equal(id,revision);return {collection:()=>({doc:key=>key})};}};
    },
    runTransaction:fn=>fn({get:async()=>({get:()=>undefined,docs:Array.from(records,([id,v])=>({id,data:()=>v}))}),
      set:(key,v)=>records.set(key,v)})
  };
  const server=sampleServer(async jwt=>jwt==="owner",createApi(db,{},revision,sha256)).listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const host="127.0.0.1:"+server.address().port;
  const get=(path,changes,jwt="owner")=>fetch("http://"+host+"/api/"+path,{
    method:changes?"POST":"GET",body:changes&&JSON.stringify(changes),headers:{"X-Goog-IAP-JWT-Assertion":jwt,
      "Content-Type":"application/json","X-Planner":"sync",Origin:"https://"+host}});
  assert.deepEqual(await (await get("images/private/"+revision+"/index.json")).json(),[]);
  assert.equal((await get("images/private/"+revision+"/test-card")).status,404);
  const sync="sync?master="+revision;
  for(const path of ["master/active","master/"+revision,sync])
    assert.equal((await get(path,undefined,"")).status,403);
  assert.equal((await get("master/active")).status,503);
  corrupt=false;
  assert.deepEqual(await (await get("master/active")).json(),meta);
  assert.equal(await (await get("master/"+revision)).text(),raw);
  for (const path of ["master/"+"b".repeat(40),"edition/current?master=unknown","sync?master=unknown"])
    assert.equal((await get(path)).status,404);
  assert.equal((await get(sync,[{key:"card:A",base:0,value:{level:1}}])).status,422);
  const changes=[{key:"card:test-card",base:0,value:{level:4}},
    {key:"idol:test-idol",base:0,value:{training:1,awakening:2}}];
  assert.equal((await get(sync,changes)).status,200);
  assert.equal(Object.keys(await (await get(sync)).json()).length,2);
});

import {knowledgeStore} from "./test-store.mjs";

test("cloud manual knowledge, conflicts, three generations and master isolation",async t=>{
  const revision="a".repeat(40);
  const raw=JSON.stringify({format:"hif-device-1",data:{version:revision,images:{},
    cards:[{id:"personal",plan:"sense",max:5,caps:[1,2,3,4,5],changes:[],modifiers:[]}],
    idols:[{id:"idol",plan:"sense",trainingMax:6,awakeningMax:4,person:"Test",stats:{},training:[],awakening:[]}]}});
  const sha256=createHash("sha256").update(raw).digest("hex");
  const meta=JSON.stringify({version:revision,format:"hif-device-1",sha256,counts:{cards:1,idols:1}});
  const masters={privateMasters:{raw,meta},sampleMasters:{raw:JSON.stringify({version,cards,idols}),
    history:JSON.stringify({current:3,editions:[1,2,3].map(id=>({id,rules:[],created_at:"2026-01-01"}))})}};
  const store=knowledgeStore();
  const db={...store,collection:name=>masters[name] ?
    {doc:()=>({get:async()=>({data:()=>masters[name]})})} : store.collection(name)};
  let api=createApi(db,{},revision,sha256);
  const server=sampleServer(async jwt=>jwt==="owner",(req,res)=>api(req,res)).listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const host="127.0.0.1:"+server.address().port;
  async function call(action="",body,status=200,master=revision,headers={}) {
    const path=action==="current" ? "edition/current":"knowledge"+action;
    const response=await fetch("http://"+host+"/api/"+path+(master?"?master="+master:""),{
      method:body?"POST":"GET",body:body && JSON.stringify(body),headers:{
        "X-Goog-IAP-JWT-Assertion":"owner","Content-Type":"application/json",
        Origin:"https://"+host,"X-Planner":"knowledge",...headers}});
    const text=await response.text();
    assert.equal(response.status,status,path+" "+text.slice(0,100));
    return text && JSON.parse(text);
  }
  const source={title:"記事",url:"https://example.com/test",goal:"qualifier_stable"};
  for (const headers of [{"X-Goog-IAP-JWT-Assertion":"other"},{"X-Goog-IAP-JWT-Assertion":""},
    {Origin:"https://other.invalid"},{"X-Planner":"sync"},{"Content-Type":"text/plain"}])
    {
      await call("/sources",source,403,revision,headers);
      await call("/refresh",{requestKey:"unauthorized"},403,revision,headers);
    }
  await call("/refresh",{requestKey:"sample-test"},404,version);
  await call("/refresh",{requestKey:"unknown-master"},404,"unknown");
  await call("/refresh",{requestKey:"short"},422);
  await call("/automation",{paused:false,epoch:0},404);
  await call("/runs",{},404);
  await call("",undefined,404,"unknown");
  assert.equal((await call()).sources.length,0);
  assert.deepEqual((await call()).metering,{reservedYen:0});
  assert.equal((await call("",undefined,200,version)).metering,undefined);
  assert.equal((await call("/sources",source,201)).sources.length,1);
  const rule={...source,idolId:"idol",minTraining:3,minAwakening:1,minLimitBreak:2,cardId:"personal",minLevel:3,planId:"sense",modeId:"hif",slot:"helper",
    direction:"recommend",position:"第1章",reason:"検証"};
  const draft={rule,requestKey:"manual-001"};
  const {id,status}=await call("",draft,202);
  assert.equal(status,"pending");
  assert.equal((await call("",draft,202)).id,id);
  assert.equal((await call("",draft,202,version)).status,"failed");
  assert.equal((await call("current",undefined,200,"")).version,0);
  const first=await call("/"+id+"/approve",{base:0});
  await call("/remove",{base:0,sourceId:source.url},409);
  api=createApi(db,{},revision,sha256);
  assert.deepEqual((await call("current")).rules,first.rules);
  assert.equal(first.rules[0].cardId,"personal");
  assert.equal(first.rules[0].minTraining,3);
  const sample=await call("",undefined,200,version);
  assert.equal(sample.version,3);
  assert.deepEqual(sample.previous.map(e=>e.id),[2,1]);
  assert.deepEqual(sample.rules,[]);
  assert.deepEqual(sample.sources,[]);
  const updatedSample=await call("/restore",{base:3,edition:2},200,version);
  const manifest=await fetch("http://"+host+"/api/sample-master/active",{
    headers:{"X-Goog-IAP-JWT-Assertion":"owner"}});
  assert.equal((await manifest.json()).edition,updatedSample.version);
  assert.deepEqual((await call("current")).rules,first.rules);
  const removed=await call("/remove",{base:first.version,sourceId:source.url});
  assert.deepEqual((await call("current")).rules,[]);
  const restored=await call("/restore",{base:removed.version,edition:first.version});
  assert.deepEqual(restored.rules,first.rules);
  assert.ok(restored.version>removed.version);
  const oldest=restored.previous[2].id;
  const latest=await call("/restore",{base:restored.version,edition:oldest});
  assert.equal(latest.previous.length,3);
  assert.deepEqual(latest.rules,[]);
  await call("/restore",{base:latest.version,edition:oldest},404);
});

test("two instances cannot overwrite concurrent edits to the same master",async()=>{
  const {repository}=await import("./shared/backend/repository.ts");
  const db=knowledgeStore();
  const a=repository(db,"knowledge"), b=repository(db,"knowledge");
  const stale=await b.load(version);
  const next=await a.load(version);
  next.sequence=42;
  await a.save(version,next);
  await assert.rejects(b.save(version,stale),{status:409});
  assert.equal((await b.load(version)).sequence,42);
});

import {taskDispatcher} from "./tasks.mjs";
import {worker} from "./mock.mjs";
test("Cloud Tasks sends only identifiers with deterministic task name and OIDC",async()=>{
  const requests=[];
  const send=taskDispatcher({ANALYSIS_QUEUE:"projects/demo/locations/asia-northeast1/queues/test",
    ANALYSIS_URL:"https://demo.run.app",ANALYSIS_CALLER:"worker@demo.iam.gserviceaccount.com"},
    {request:async options=>{requests.push(options);if (requests.length>1) throw {response:{status:409}};}});
  const task={master:version,id:5,requestKey:"request-key",attempt:0};
  await send(task);await send(task);
  const first=requests[0].data.task;
  assert.equal(first.name,requests[1].data.task.name);
  assert.equal(first.dispatchDeadline,undefined);
  assert.equal(first.httpRequest.oidcToken.audience,"https://demo.run.app");
  assert.deepEqual(JSON.parse(Buffer.from(first.httpRequest.body,"base64")),task);
  await send({kind:"refresh",master:version,id:6,requestKey:"refresh-key",attempt:0});
  assert.equal(requests[2].data.task.dispatchDeadline,"1200s");
  assert.equal(taskDispatcher({}),undefined);
});

test("queue outage, resume, duplicate delivery, partial results, retries and approvals",async t=>{
  const raw=JSON.stringify({version,cards,idols});
  const store=knowledgeStore();
  const db={...store,collection:name=>name==="sampleMasters" ?
    {doc:()=>({get:async()=>({data:()=>({raw,history:JSON.stringify({current:3,editions:[{id:3,rules:[]}]})})})})}
    : store.collection(name)};
  let down=true,calls=0;
  const tasks=[];
  const dispatch=async task=>{if (down) throw Error("offline");tasks.push(task);};
  const extractor={budget:0,cost:0,async extract({url,title,goal}){
    calls++;
    if (title==="timeout") return {errorKind:"timeout"};
    if (title==="permanent") return {errorKind:"unknown_card"};
    if (title==="unknown") throw Error();
    return {rule:{url,title,goal,modeId:"hif",planId:"sense",slot:"helper",cardId:"H1",
      minLevel:1,position:"第1章",direction:"recommend",reason:"試験"}};
  }};
  const api=createApi(db,{},undefined,undefined,dispatch,extractor);
  const server=sampleServer(async jwt=>jwt==="owner",api).listen(0,"127.0.0.1");
  const service=worker(createApi(db,{},undefined,undefined,dispatch,extractor),"analysis",async()=>true).listen(0,"127.0.0.1");
  t.after(()=>{server.close();service.close();});
  await Promise.all([once(server,"listening"),once(service,"listening")]);
  const host="127.0.0.1:"+server.address().port;
  async function call(action="",body,status=200,token="owner"){
    const res=await fetch("http://"+host+"/api/knowledge"+action+"?master="+version,{
      method:body?"POST":"GET",body:body&&JSON.stringify(body),headers:{Origin:"https://"+host,
        "X-Goog-IAP-JWT-Assertion":token,"X-Planner":"knowledge","Content-Type":"application/json"}});
    assert.equal(res.status,status,action);
    return res.ok ? res.json():null;
  }
  async function deliver(task,queue="analysis"){
    const res=await fetch("http://127.0.0.1:"+service.address().port+"/analysis",{
      method:"POST",body:JSON.stringify(task),headers:{"X-CloudTasks-QueueName":queue}});
    return res.status;
  }
  for (const title of ["ok","timeout","unknown","permanent"])
    await call("/sources",{title,url:"https://example.org/"+title},201);
  const sourceIds=(await call()).sources.map(s=>s.id);
  const input={sourceIds,force:false,requestKey:"batch-001"};
  await call("/runs",input,403,"other");
  await call("/runs",{...input,force:"yes"},422);
  await call("/runs",{...input,sourceIds:[99]},404);
  await call("/runs",input,503);
  const [run]=(await call()).runs;
  assert.equal(run.stalled,true);
  down=false;
  await call("/runs/"+run.id+"/resume",{},202);
  await call("/runs",input,202);
  assert.equal(tasks.length,1);
  await call("/runs",{...input,force:true},409);
  assert.equal(await deliver(tasks[0],"wrong"),403);
  assert.equal(await deliver(tasks[0]),204);
  assert.equal(await deliver(tasks[0]),204);
  assert.equal(calls,4);
  const state=await call();
  assert.equal(state.runs[0].status,"partial");
  assert.equal(state.updates.length,1);
  assert.deepEqual(state.rules,[]);
  await call("/runs/"+run.id+"/retry_failed",{requestKey:"retry-bad",sourceIds:[state.sources.find(s=>s.title==="permanent").id]},422);
  const next=await call("/runs/"+run.id+"/retry_failed",{requestKey:"retry-001"},202);
  assert.deepEqual(next.acceptedRun.sourceIds,[state.sources.find(s=>s.title==="timeout").id]);
  assert.equal(await deliver(tasks[1]),204);
  assert.equal(calls,5);
  const approved=await call("/"+state.updates[0].id+"/approve",{base:3});
  assert.equal(approved.rules.length,1);
  assert.equal(approved.rules[0].title,"ok");
});

test("resuming a running batch restores dispatchedAt on worker start and expires claims by claimed sourceId",async t=>{
  const {repository}=await import("./shared/backend/repository.ts");
  const raw=JSON.stringify({version,cards,idols});
  const store=knowledgeStore();
  const db={...store,collection:name=>name==="sampleMasters" ?
    {doc:()=>({get:async()=>({data:()=>({raw,history:JSON.stringify({current:3,editions:[{id:3,rules:[]}]})})})})}
    : store.collection(name)};
  let releaseWorker, workerClaimed;
  const claimedReady=new Promise(r=>{workerClaimed=r;});
  const workerGate=new Promise(r=>{releaseWorker=r;});
  const extractor={budget:0,cost:0,async extract({url,title,goal}){
    workerClaimed();
    await workerGate;
    return {rule:{url,title,goal,modeId:"hif",planId:"sense",slot:"helper",cardId:"H1",
      minLevel:1,position:"第1章",direction:"recommend",reason:"試験"}};
  }};
  let workerApi;
  let runningTask;
  const dispatch=async task=>{
    if (task.attempt>0) {
      // Simulate the worker starting and advancing generation before the API writes dispatchedAt.
      runningTask=workerApi.processTask(task);
      await claimedReady;
    }
  };
  const api=createApi(db,{},undefined,undefined,dispatch,extractor);
  workerApi=createApi(db,{},undefined,undefined,dispatch,extractor);
  const server=sampleServer(async jwt=>jwt==="owner",api).listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const host="127.0.0.1:"+server.address().port;
  async function call(action="",body,status=200){
    const res=await fetch("http://"+host+"/api/knowledge"+action+"?master="+version,{
      method:body?"POST":"GET",body:body&&JSON.stringify(body),headers:{Origin:"https://"+host,
        "X-Goog-IAP-JWT-Assertion":"owner","X-Planner":"knowledge","Content-Type":"application/json"}});
    assert.equal(res.status,status,action);
    return res.json();
  }
  await call("/sources",{title:"first",url:"https://example.org/first"},201);
  await call("/sources",{title:"second",url:"https://example.org/second"},201);
  const sourceIds=(await call()).sources.map(s=>s.id);
  const accepted=await call("/runs",{sourceIds,force:false,requestKey:"resume-race-001"},202);
  const runId=accepted.acceptedRun.id;
  // Simulate a crashed worker that left the run in "running" state with a stale dispatchedAt and stale claim on sourceIds[0].
  const repo=repository(db,"knowledge");
  const data=await repo.load(version);
  const targetRun=data.runs.find(r=>r.id===runId);
  targetRun.status="running";
  targetRun.dispatchedAt=new Date(Date.now()-20*60*1000).toISOString();
  targetRun.claim={sourceId:sourceIds[0],started:new Date(Date.now()-10*60*1000).toISOString()};
  // Put sourceIds[1] first to ensure stale claim targets sourceIds[0], not sourceIds[1].
  targetRun.sourceIds=[sourceIds[1],sourceIds[0]];
  await repo.save(version,data);
  const resumed=await call("/runs/"+runId+"/resume",{},202);
  assert.equal(resumed.runs[0].stalled,false);
  releaseWorker();
  await runningTask;
  const done=await call();
  const r0=done.runs[0].results.find(r=>r.sourceId===sourceIds[0]);
  const r1=done.runs[0].results.find(r=>r.sourceId===sourceIds[1]);
  assert.equal(r0.errorKind,"billing_unknown");
  assert.equal(done.sources.find(s=>s.id===sourceIds[0]).error,"呼び出しの完了を確認できません。");
  assert.equal(r1.status,"pending");
});
