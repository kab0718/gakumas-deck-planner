// Separate IAM-only Cloud Run service. No outbound calls and no data access.
import {createServer} from "node:http";
createServer(async(req,res)=>{
  if(req.method!=="POST" || req.url!=="/mock" ||
     req.headers["x-cloudtasks-queuename"]!=="analysis-mock") return res.writeHead(403).end();
  let body="";
  for await (const chunk of req) {
    body+=chunk;
    if(body.length>256) return res.writeHead(413).end();
  }
  if(body!=='{"mode":"mock"}') return res.writeHead(400).end();
  const result={mode:"mock",ai:false,costYen:0,drafts:[]};
  console.log(JSON.stringify(result));
  res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(result));
}).listen(Number(process.env.PORT||8080),"0.0.0.0");
