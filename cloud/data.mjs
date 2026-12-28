import {Firestore} from "@google-cloud/firestore";
import {GoogleAuth} from "google-auth-library";
import {createHash} from "node:crypto";
import {createSync} from "./shared/backend/syncCore.ts";

const version="hif-test-1";
const project=process.env.GOOGLE_CLOUD_PROJECT;
const hash="998c3514f2e38c2f11283f813f223a6561629b6c55b0e9bde352c65c9ebf783f";
const index=rows=>Object.fromEntries(rows.map(row=>[row.id,row]));

function createDatabase(){
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project ?? "")) throw Error("Set GOOGLE_CLOUD_PROJECT to a valid project ID");
  return new Firestore({projectId:project});
}

export function createApi(db=createDatabase(),auth=new GoogleAuth({
  scopes:["https://www.googleapis.com/auth/devstorage.read_only"]})) {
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
    const sync=createSync([{revision:version,cards:index(cards),idols:index(idols)}],db,"cloud",
      headers=>headers.get("X-Planner")==="sync");
    sample={raw,meta,sync,edition};
    return sample;
  }
  return async (req,res)=>{
    const path=req.url.split("?")[0];
    if (path==="/api/sync") {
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
      const result=await (await load()).sync(request);
      res.writeHead(result.status,{"Content-Type":"application/json"});
      return res.end(await result.text());
    }
    if (req.method!=="GET") return res.writeHead(405).end();
    if (path==="/api/images/sample.svg"){
      const {data}=await auth.request({url:"https://storage.googleapis.com/"+project+"-private/sample.svg",
        responseType:"arraybuffer",timeout:5000});
      res.setHeader("Content-Type","image/svg+xml");
      res.setHeader("Content-Security-Policy","default-src 'none'; sandbox");
      return res.end(Buffer.from(data));
    }
    res.setHeader("Content-Type","application/json");
    switch(path){
      case "/api/sample":return res.end(JSON.stringify({mode:"sample",ai:false,sync:true}));
      case "/api/master/active":return res.end(JSON.stringify((await load()).meta));
      case "/api/master/"+version:return res.end((await load()).raw);
      case "/api/edition/current":return res.end(JSON.stringify((await load()).edition));
      default:return res.writeHead(404).end();
    }
  };
}
