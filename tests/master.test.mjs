import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { prepare, publish, research } from "../scripts/master.mjs";
import { masterHandler, masterStore } from "../backend/master.ts";
import { connect } from "../backend/emulator.ts";
import { deriveVersion, readPersonal } from "../scripts/personal.mjs";
import { verify } from "../src/master.ts";
import { migrateProfile } from "../src/terminal.ts";
import { installPersonal } from "../src/catalog.ts";
import { initialProfile, toInput } from "../src/profile.ts";
import { search } from "../src/planner.ts";

const root=resolve(import.meta.dirname,"../..");
const skip=!existsSync(resolve(root,"gakumas-research/support.json"));
test("調査版・重複・参照切れを登録前に拒否",{skip},()=>{
  for (const mutate of [
    f=>f.hif.meta.revision="different",
    f=>f.support.supports.push(f.support.supports[0]),
    f=>f.support.supports[0].rows[0][2]="missing",
    f=>f.hif.coefficients={},
  ]) {
    const files=research();
    mutate(files);
    assert.throws(()=>prepare(files));
  }
});
test("版別APIは同一オリジンの試験用リクエストだけを許可し、旧変換と採点結果が一致",{skip},async()=>{
  const files=research();
  const {meta,raw}=prepare(files);
  assert.equal(meta.version,deriveVersion(files.support.meta.revision));
  assert.notEqual(meta.version,files.support.meta.revision);
  assert.equal(meta.sources.find(s=>s.file==="support.json")?.revision,files.support.meta.revision);
  const handle=masterHandler({active:async()=>meta,body:async v=>v===meta.version?raw:undefined});
  const call=(key,headers={"X-Gakumas":"local"})=>handle(new Request("http://localhost/api/master/"+key,{headers}));
  assert.equal((await call("active",{})).status,403);
  assert.equal((await call(meta.version,{"X-Gakumas":"local",Origin:"https://example.com"})).status,403);
  assert.equal((await call("0".repeat(40))).status,404);
  const data=await verify({meta:await (await call("active")).json(),raw:await (await call(meta.version)).text()});
  for (const broken of [{raw:raw+" ",meta},{raw,meta:{...meta,format:"other"}},{raw,meta:{...meta,counts:{}}}])
    await assert.rejects(verify(broken));
  const old=readPersonal(root);
  old.images={};
  assert.deepEqual(data,old);
  installPersonal(old);
  const p=initialProfile();
  p.idolStates[old.idols[0].id]={training:1,awakening:1};
  const cards=old.cards.filter(c=>["any",old.idols[0].plan].includes(c.plan)).slice(0,6);
  p.owned=Object.fromEntries(cards.map(c=>[c.id,{level:1}]));
  const result=search(toInput(p));
  assert.ok(result.decks.length);
  installPersonal(data);
  assert.deepEqual(search(toInput(p)),result);
  const id=cards[0].id;
  p.lastSelection.fixed=["legacy"];
  p.owned.legacy=p.owned[id];
  delete p.owned[id];
  assert.throws(()=>migrateProfile(p,data),/legacy/);
  assert.deepEqual(migrateProfile(p,data,{legacy:id}).profile.lastSelection.fixed,[id]);
});
test("中断時は未公開、再実行と再登録は同一内容で、登録済みの版を変更できない",
  {skip:skip || !process.env.FIRESTORE_EMULATOR_HOST},async()=>{
  const db=connect(), name="test-"+crypto.randomUUID(), store=masterStore(db,name);
  try {
    const snapshot=prepare(research()), {meta,raw,tables}=snapshot;
    const ref=db.collection(name).doc(meta.version);
    const [id,card]=tables.get("cards").entries().next().value;
    await ref.collection("cards").doc(id).create(card);
    assert.equal(await store.active(),undefined);
    assert.equal(await store.body(meta.version),undefined);
    await publish(db,snapshot,name);
    await publish(db,snapshot,name);
    assert.deepEqual(await store.active(),meta);
    assert.equal(await store.body(meta.version),raw);
    await assert.rejects(publish(db,{...snapshot,meta:{...meta,date:"changed"}},name));
  } finally { await db.terminate(); }
});
