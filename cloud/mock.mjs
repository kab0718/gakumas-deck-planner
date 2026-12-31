// Cloud Run must require IAM invocation by the queue and scheduler service accounts only.
// Queue headers are routing checks, never a substitute for Cloud Run authentication.
import {createServer} from "node:http";
import {pathToFileURL} from "node:url";
import {createApi,createDatabase} from "./data.mjs";
import {OAuth2Client} from "google-auth-library";
import {scheduledUpdate} from "./automatic.mjs";
import {gemini,ledger} from "./gemini.mjs";

export function verifyCaller(env,client=new OAuth2Client()) {
  const audience=env.ANALYSIS_AUDIENCE, email=env.ANALYSIS_INVOKER;
  return async header=>{
    if (!audience || !email || !header?.startsWith("Bearer ")) return false;
    try {
      const ticket=await client.verifyIdToken({idToken:header.slice(7),audience});
      const claims=ticket.getPayload();
      return claims?.email_verified===true && claims.email===email && claims.aud===audience;
    } catch { return false; }
  };
}

export function worker(api,queue,authorize=verifyCaller(process.env),schedule) {
  return createServer(async(req,res)=>{
    if (req.url==="/scheduled") {
      if (!schedule || req.method!=="POST" || req.headers["x-cloudscheduler-jobname"]!==schedule.job ||
          !schedule.job || !await schedule.authorize(req.headers.authorization)) return res.writeHead(403).end();
      const time=Date.parse(req.headers["x-cloudscheduler-scheduletime"]);
      if (!Number.isFinite(time) || time>Date.now()+60000 || Date.now()-time>3600000)
        return res.writeHead(400).end();
      try { await api.scheduled(schedule.update,time); res.writeHead(204).end(); }
      catch { res.writeHead(503).end(); }
      return;
    }
    if (!queue || req.method!=="POST" || req.headers["x-cloudtasks-queuename"]!==queue || !await authorize(req.headers.authorization))
      return res.writeHead(403).end();
    const chunks=[];
    let size=0;
    try {
      for await (const chunk of req) {
        size+=chunk.length;
        if (size>1024) return res.writeHead(413).end();
        chunks.push(chunk);
      }
    } catch { if (!res.writableEnded && !res.destroyed) res.writeHead(400).end(); return; }
    let body;
    try { body=JSON.parse(Buffer.concat(chunks).toString()); }
    catch { return res.writeHead(400).end(); }
    if (req.url==="/mock" && body?.mode==="mock")
      return res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({mode:"mock",ai:false,costYen:0,drafts:[]}));
    if (req.url!=="/analysis" || !Number.isSafeInteger(body?.id) || !Number.isSafeInteger(body.attempt) ||
        typeof body.master!=="string" || typeof body.requestKey!=="string") return res.writeHead(400).end();
    try { await api.processTask(body); res.writeHead(204).end(); }
    catch { res.writeHead(503).end(); }
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const queue=process.env.ANALYSIS_QUEUE_NAME || "analysis-mock";
  const db=createDatabase();
  const account=ledger(db);
  const extractor=gemini(process.env,account);
  const update=scheduledUpdate(process.env,account,extractor);
  const schedule=update && process.env.AUTO_JOB && process.env.AUTO_INVOKER &&
    process.env.AUTO_INVOKER!==process.env.ANALYSIS_INVOKER ? {job:process.env.AUTO_JOB,update,
    authorize:verifyCaller({...process.env,ANALYSIS_INVOKER:process.env.AUTO_INVOKER})} : null;
  worker(createApi(db,undefined,undefined,undefined,null,extractor),queue,undefined,schedule).listen(Number(process.env.PORT || 8080),"0.0.0.0");
}
