// This importer only accepts the synthetic portion of the frozen stage 5 backup.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {cards,idols,version,cardFor,idolFor} from "../src/catalog.ts";
import {validConditions} from "../src/conditions.ts";

const project=process.env.GOOGLE_CLOUD_PROJECT;
if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project ?? "")) throw Error("Set GOOGLE_CLOUD_PROJECT to a valid project ID");
const digest=s=>createHash("sha256").update(s).digest("hex");
const read=(file,hash)=>{
  const raw=readFileSync(process.argv[2]+"/"+file+".json");
  assert.equal(digest(raw),hash);
  return JSON.parse(raw);
};
const master=read("masters","ec651fd3a1a698d7eec5c3c731a6e068e5a00bc75e5c3ae463b1cd2cfda8104b").find(m=>m.id===1);
assert.equal(master.revision,version);
assert.deepEqual(Object.keys(master.cards).sort(),cards.map(c=>c.id).sort());
for (const c of cards) assert.equal(master.cards[c.id].max,c.max);
for (const table of ["sources","update_runs"])
  assert.deepEqual(read(table,"37517e5f3dc66819f61f5a7bb8ace1921282415f10551d2defa5c3eb0985b570"),[]);
const updates=read("updates","bbb98e7dc5d1806cc7cdbfb43de18a0202d87dcf1655025766235a87dfd1dbed");
const editions=read("editions","facabbf52a3df03ab066897becd47a2da463405242b1cd6396b4f5d9404e4bd3");
assert.deepEqual(editions.map(e=>[e.id,e.rules.length]),[[1,0],[2,1],[3,0]]);
assert.equal(updates.length,1);
for (const row of [...updates,...editions]) assert.equal(row.master_id,master.id);
for (const rule of [updates[0].payload,...editions.flatMap(e=>e.rules)])
  assert.ok(validConditions(rule,{card:cardFor,idol:idolFor}));
const raw=JSON.stringify({version,cards,idols});
const fields={raw:{stringValue:raw},sha256:{stringValue:digest(raw)},
  history:{stringValue:JSON.stringify({legacyId:master.id,sources:[],runs:[],updates,editions,current:3})}};
console.log(version,cards.length,idols.length,digest(raw));
if(process.argv[3]!=="--apply") process.exit(0);
const token=execFileSync("gcloud",["auth","print-access-token"],{encoding:"utf8"}).trim();
async function api(url,body){
  const res=await fetch(url,{method:body?"POST":"GET",headers:{"x-goog-user-project":project,Authorization:"Bearer "+token,
    "Content-Type":"application/json"},body:body && JSON.stringify(body)});
  if (res.status===404 && !body) return null;
  const data=await res.json();
  if (!res.ok) throw Error(data.error.message);
  return data;
}
const rules="https://firebaserules.googleapis.com/v1/projects/"+project;
const release=rules+"/releases/cloud.firestore";
const source={files:[{name:"firestore.rules",content:readFileSync("firestore.rules","utf8")}]};
if(!await api(release)){
  const set=await api(rules+"/rulesets",{source});
  await api(rules+"/releases",{name:"projects/"+project+"/releases/cloud.firestore",rulesetName:set.name});
}
const active=await api(release);
const current=await api("https://firebaserules.googleapis.com/v1/"+active.rulesetName);
assert.deepEqual(current.source.files.map(f=>f.content),[source.files[0].content]);
console.log("deny-all rules verified");
const url="https://firestore.googleapis.com/v1/projects/"+project+"/databases/(default)/documents/sampleMasters";
if(!await api(url+"/"+version)) await api(url+"?documentId="+version,{fields});
assert.deepEqual((await api(url+"/"+version)).fields,fields);
console.log("verified master and all three editions");
