import {imageReader,validBucket,validId} from "./images.mjs";
import {automaticUpdates} from "./automatic.mjs";
import {ledger,policy} from "./gemini.mjs";
import {taskDispatcher} from "./tasks.mjs";
import {Firestore} from "@google-cloud/firestore";
import {GoogleAuth} from "google-auth-library";
import {createHash} from "node:crypto";
import {verify} from "./shared/src/master.ts";
import {createSync} from "./shared/backend/syncCore.ts";

import {createApi as createKnowledge} from "./shared/backend/knowledge.ts";
import {repository} from "./shared/backend/repository.ts";

const version="hif-test-1";
const project=process.env.GOOGLE_CLOUD_PROJECT;
const hash="998c3514f2e38c2f11283f813f223a6561629b6c55b0e9bde352c65c9ebf783f";
const index=rows=>Object.fromEntries(rows.map(row=>[row.id,row]));

export function createDatabase(){
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project ?? "")) throw Error("Set GOOGLE_CLOUD_PROJECT to a valid project ID");
  return new Firestore({projectId:project,ignoreUndefinedProperties:true});
}

export function createApi(db=createDatabase(),auth=new GoogleAuth({
  scopes:["https://www.googleapis.com/auth/devstorage.read_only"]}),
  revision=process.env.PRIVATE_VERSION,sha=process.env.PRIVATE_SHA256,dispatch=taskDispatcher(),extractor,updates,
  images) {
  if ((revision || sha) && (!/^[a-f0-9]{40}$/.test(revision) || !/^[a-f0-9]{64}$/.test(sha)))
    throw Error("Invalid private master configuration");
  if (images===undefined) {
    const bucket=process.env.PRIVATE_IMAGE_BUCKET, manifest=process.env.DISPLAY_MANIFEST_SHA256;
    if (bucket && !validBucket(bucket)) throw Error("Invalid private image configuration");
    if (manifest) {
      images=imageReader(auth,bucket,revision,"display",manifest);
      if (!images) throw Error("Invalid private image configuration");
    }
  }
  function services(meta,cards,idols,seed=[]) {
    const master={revision:meta.version,cards:index(cards),idols:index(idols)};
    const sync=createSync([master],db,meta.version===version ? "cloud":"personal",
      headers=>headers.get("X-Planner")==="sync");
    const collection="knowledge";
    // A fixture recommendation must never enter a personal approval queue.
    const disabled={...policy(process.env),summary:async()=>ledger(db).summary(),extract:async()=>({errorKind:"ai_disabled"})};
    const analysis=meta.version===version ? (extractor?.name ? undefined : extractor) : extractor ?? disabled;
    const repo=repository(db,collection,seed);
    let service;
    const refresh=()=>service ??= (updates ?? automaticUpdates(db,process.env))(master,repo,dispatch);
    const knowledge=createKnowledge([master],repo,undefined,analysis,true,dispatch,
      meta.version===version ? undefined : key=>refresh().request(key));
    async function currentEdition() {
      const ref=db.collection(collection).doc(meta.version);
      const edition=await db.runTransaction(async tx=>{
        const id=(await tx.get(ref)).get("current");
        if (!id) return seed[0] ?? {id:0,rules:[]};
        const row=(await tx.get(ref.collection("editions").doc(String(id)))).data();
        if (row?.id!==id) throw Error("Missing edition");
        return row;
      });
      return {id:edition.id,created_at:edition.created_at,rules:edition.rules,master:meta.version,version:edition.id};
    }
    return {sync,knowledge,currentEdition,refresh};
  }
  let personal;
  async function loadPersonal(){
    if (personal) return personal;
    const snapshot=await db.collection("privateMasters").doc(revision).get();
    const {raw,meta:encoded}=snapshot.data();
    const meta=JSON.parse(encoded);
    if (meta.version!==revision || meta.sha256!==sha) throw Error("Unexpected private master");
    const {cards,idols}=await verify({meta,raw});
    personal={raw,meta,imageIds:new Set([...cards,...idols].map(row=>row.id)),...services(meta,cards,idols)};
    return personal;
  }
  let sample;
  async function load(){
    if (sample) return sample;
    const doc=await db.collection("sampleMasters").doc(version).get();
    const {raw,history}=doc.data();
    if (createHash("sha256").update(raw).digest("hex")!==hash) throw Error("Invalid sample");
    const {cards,idols}=JSON.parse(raw);
    const {current,editions}=JSON.parse(history);
    const edition=editions.find(e=>e.id===current);
    if (!edition || edition.id!==3 || edition.rules.length) throw Error("Invalid edition");
    const meta={version,sha256:hash,format:"sample-1",counts:{cards:cards.length,idols:idols.length},edition:current};
    const seed=editions.map(({id,created_at,rules})=>({id,created_at,rules})).sort((a,b)=>b.id-a.id);
    sample={raw,meta,...services(meta,cards,idols,seed)};
    return sample;
  }
  async function sampleManifest() {
    const selected=await load();
    return {...selected.meta,edition:(await selected.currentEdition()).id};
  }
  const handle=async (req,res)=>{
    const path=req.url.split("?")[0];
    const knowledge=path==="/api/knowledge" || path.startsWith("/api/knowledge/");
    if (path==="/api/sync" || knowledge || path==="/api/edition/current") {
      if (path==="/api/edition/current" && req.method!=="GET") return res.writeHead(405).end();
      if (!["GET","POST"].includes(req.method)) return res.writeHead(405).end();
      const origin="https://"+req.headers.host;
      if (req.method==="POST" && req.headers.origin!==origin) return res.writeHead(403).end();
      const chunks=[];
      let size=0;
      for await (const chunk of req) {
        size+=chunk.length;
        if(size>65536) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const request=new Request(origin+req.url,{method:req.method,headers:req.headers,
        body:req.method==="POST"?Buffer.concat(chunks):undefined});
      const requested=new URL(request.url).searchParams.get("master") ??
        (path==="/api/edition/current" ? revision || version : null);
      const selected=requested===version ? await load() :
        revision && requested===revision ? await loadPersonal() : undefined;
      if (!selected) return res.writeHead(404).end();
      if (path==="/api/edition/current") {
        res.setHeader("Content-Type","application/json");
        return res.end(JSON.stringify(await selected.currentEdition()));
      }
      const result=await (knowledge ? selected.knowledge : selected.sync)(request);
      res.writeHead(result.status,{"Content-Type":"application/json"});
      return res.end(await result.text());
    }
    if (req.method!=="GET") return res.writeHead(405).end();
    if (path.startsWith("/api/images/private/")) {
      res.setHeader("Cross-Origin-Resource-Policy","same-origin");
      const site=req.headers["sec-fetch-site"];
      if (site && site!=="same-origin") return res.writeHead(403).end();
      const match=path.match(/^\/api\/images\/private\/([a-f0-9]{40})\/([a-z0-9_-]+|index\.json)$/);
      if (!match || match[1]!==revision || (match[2]!=="index.json" && !validId(match[2])))
        return res.writeHead(404).end();
      if (!images) {
        if (match[2]!=="index.json") return res.writeHead(404).end();
        res.setHeader("Content-Type","application/json");
        return res.end("[]");
      }
      const {imageIds}=await loadPersonal();
      const id=match[2];
      if (id==="index.json") {
        res.setHeader("Content-Type","application/json");
        return res.end(JSON.stringify((await images.ids()).filter(key=>imageIds.has(key))));
      }
      const image=imageIds.has(id) && await images.read(id);
      if (!image) return res.writeHead(404).end();
      res.setHeader("Content-Type",image.type);
      return res.end(image.bytes);
    }
    if (path==="/api/images/sample.svg"){
      const {data}=await auth.request({url:"https://storage.googleapis.com/"+project+"-private/sample.svg",
        responseType:"arraybuffer",timeout:5000});
      res.setHeader("Content-Type","image/svg+xml");
      res.setHeader("Content-Security-Policy","default-src 'none'; sandbox");
      return res.end(Buffer.from(data));
    }
    res.setHeader("Content-Type","application/json");
    if (revision && path==="/api/master/"+revision) return res.end((await loadPersonal()).raw);
    switch(path){
      case "/api/sample":return res.end(JSON.stringify({mode:"sample",ai:false,sync:true}));
      case "/api/master/active":return res.end(JSON.stringify(revision ? (await loadPersonal()).meta : await sampleManifest()));
      case "/api/sample-master/active":return res.end(JSON.stringify(await sampleManifest()));
      case "/api/master/"+version:return res.end((await load()).raw);
      default:return res.writeHead(404).end();
    }
  };
  return Object.assign(handle,{async processTask(task) {
    if (task.kind==="refresh") {
      if (revision && task.master===revision && task.attempt===0)
        await (await loadPersonal()).refresh().process(task);
      return;
    }
    if (task.kind!==undefined) throw Error("Unknown task type");
    const selected=task.master===version ? await load() :
      revision && task.master===revision ? await loadPersonal() : undefined;
    if (!selected) throw Error("Unknown task master");
    await selected.knowledge.processTask(task);
  }});
}
