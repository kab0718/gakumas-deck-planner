import { masterHandler } from "../backend/master.ts";
import { syncHandler } from "../backend/sync.ts";
import { cards, idols, version } from "../src/catalog.ts";
import { createApi } from "../backend/knowledge.ts";

export function localMasters(personal) {
  return [{ version,cards,idols },...(personal ? [personal]:[])].map(data=>({
    revision:data.version,updatedAt:new Date().toISOString(),
    cards:Object.fromEntries(data.cards.map(({id,plan,max,name,caps})=>[id,{name,plan,max,caps}])),
    idols:Object.fromEntries(data.idols.map(({id,plan,trainingMax,awakeningMax})=>[id,{plan,trainingMax,awakeningMax}])),
  }));
}

export function localApi(catalog,repo,db,store) {
  const master=masterHandler(store);
  const masters=localMasters(catalog);
  const sync=syncHandler(masters,db);
  const handle=createApi(masters,repo);
  return async (req,res,next)=>{
    if (!req.url.startsWith("/api/")) return next();
    if (!["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress) ||
        !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host ?? "")) return res.writeHead(403).end();
    try {
      let size=0;
      const chunks=[];
      for await (const chunk of req) {
        size+=chunk.length;
        if (size>65536) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const request=new Request("http://"+req.headers.host+req.url,{
        method:req.method,headers:req.headers,body:size ? Buffer.concat(chunks) : undefined,
      });
      const path=new URL(request.url).pathname;
      const revision=new URL(request.url).searchParams.get("master");
      if (db && revision && /^[a-f0-9]{40}$/.test(revision) && !masters.some(m=>m.revision===revision)) {
        const raw=await store.body(revision);
        if (raw && !masters.some(m=>m.revision===revision)) masters.push(localMasters(JSON.parse(raw).data)[1]);
      }
      const result=await (path.startsWith("/api/master/") ? master : path==="/api/sync" ? sync : handle)(request);
      res.writeHead(result.status,{"Content-Type":"application/json","Cache-Control":"no-store"});
      res.end(await result.text());
    } catch { res.writeHead(500).end(); }
  };
}
