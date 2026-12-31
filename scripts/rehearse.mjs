import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import assert from "node:assert/strict";
import {connect,repository} from "../backend/emulator.ts";
import {empty} from "../backend/knowledge.ts";
import {localMasters} from "./rehearsal.mjs";
import {readPersonal} from "./personal.mjs";
import {validConditions} from "../src/conditions.ts";

const dir=resolve(process.argv[2]);
const read=table=>JSON.parse(readFileSync(resolve(dir,table+".json"),"utf8"));
const masters=read("masters");
const catalog=localMasters(readPersonal(resolve(import.meta.dirname,"../..")));
const tables=["sources","update_runs","updates","editions"];
const rows=Object.fromEntries(tables.map(t=>[t,read(t)]));
for (const table of [masters,...Object.values(rows)]) {
  assert.equal(new Set(table.map(r=>r.id)).size,table.length);
  assert.ok(table.every(r=>Number.isSafeInteger(r.id) && r.id>0));
}
assert.equal(new Set(masters.map(m=>m.revision)).size,masters.length);
for (const table of Object.values(rows)) assert.ok(table.every(r=>masters.some(m=>m.id===r.master_id)));
const imports=masters.map(m=>{
  const master=catalog.find(c=>c.revision===m.revision);
  assert.ok(master,"未知のマスター版");
  assert.deepEqual(Object.keys(master.cards).sort(),Object.keys(m.cards).sort());
  for (const [id,c] of Object.entries(m.cards)) {
    assert.equal(master.cards[id].max,c.max);
    assert.equal(master.cards[id].plan,c.plan);
  }
  const utc=s=>typeof s==="string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s) ? s+"Z" : s;
  const select=table=>rows[table].filter(row=>row.master_id===m.id).sort((a,b)=>b.id-a.id);
  const sources=select("sources").map(s=>({
    id:s.id,url:s.canonical_url,title:s.title,kind:s.kind,goal:s.goal,status:s.last_status,
    fingerprint:s.content_fingerprint,errorKind:s.last_error_kind,error:s.last_error,
    lastCheckedAt:utc(s.last_checked_at),lastAppliedAt:utc(s.last_applied_at),
  }));
  const runs=select("update_runs").map(r=>({
    id:r.id,requestKey:r.request_key,status:r.status,extractor:r.extractor,modelVersion:r.model_version,
    promptVersion:r.prompt_version,force:r.force,sourceIds:r.source_ids,results:r.results,usage:r.usage,
    createdAt:utc(r.created_at),finishedAt:utc(r.finished_at),
  }));
  const updates=select("updates").map(d=>({
    id:d.id,requestKey:d.request_key,status:d.status,rule:d.payload,problem:d.problem,errorKind:d.error_kind,
    sourceRecordId:d.source_id,runId:d.update_run_id,checkedAt:utc(d.updated_at),
  }));
  const editions=select("editions").map(({id,created_at,rules})=>({id,created_at:utc(created_at),rules}));
  assert.ok(editions.length<=4);
  for (const d of updates) {
    if (d.sourceRecordId!=null) assert.ok(sources.some(s=>s.id===d.sourceRecordId));
    if (d.runId!=null) assert.ok(runs.some(r=>r.id===d.runId));
  }
  for (const r of runs) {
    assert.ok(r.sourceIds.every(id=>sources.some(s=>s.id===id)));
    for (const result of r.results) {
      assert.ok(r.sourceIds.includes(result.sourceId));
      assert.ok(result.updateIds.every(id=>updates.some(d=>d.id===id && d.runId===r.id)));
    }
  }
  for (const e of editions) for (const r of e.rules) {
    assert.equal(r.status,"approved");
    assert.ok(validConditions(r,{card:id=>master.cards[id],idol:id=>master.idols[id]}));
  }
  const sequence=Math.max(0,...[...sources,...runs,...updates,...editions].map(r=>r.id));
  return {legacyId:m.id,revision:m.revision,data:{...empty(),sequence,sources,runs,updates,editions}};
});
const db=connect();
try {
  const repo=repository(db);
  for (let i=1;i<=2;i++) for (const {legacyId,revision,data} of imports) {
    const ref=db.collection("rehearsal").doc(revision);
    const meta=await ref.get();
    const previous=await repo.load(revision);
    if (meta.exists) {
      assert.equal(meta.get("legacyId"),legacyId);
      assert.deepEqual(previous,data,"移行先に差分があります。新しい試験環境を使用してください。");
    } else {
      assert.deepEqual(previous,empty());
      await repo.save(revision,Object.assign(previous,data));
      await ref.update({legacyId});
    }
    assert.deepEqual(await repo.load(revision),data);
    assert.equal((await ref.get()).get("current"),data.editions[0]?.id ?? 0);
    console.log(i,revision,{sources:data.sources.length,runs:data.runs.length,updates:data.updates.length,
      versions:data.editions.map(e=>e.id),current:data.editions[0]?.id ?? 0});
  }
} finally { await db.terminate(); }
