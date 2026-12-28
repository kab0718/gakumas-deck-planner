import test from "node:test";
import assert from "node:assert/strict";
import {sample,validate} from "../src/profile.ts";
import {values,reconcile,merge} from "../src/sync.ts";
import {applyChanges,validChange} from "../backend/sync.ts";
import {localMasters} from "../scripts/rehearsal.mjs";

test("初回、別項目、同じ項目の削除競合、再接続・二重送信",()=>{
  const a=sample(),b=sample();
  const initial=reconcile(a,{},{});
  const base=applyChanges({},initial.send);
  assert.deepEqual(applyChanges(base,initial.send),base);
  assert.deepEqual(Object.keys(base),[...Object.keys(values(a))]);
  assert.equal(Object.keys(base).length,7);
  b.owned={};
  b.idolStates={};
  const first=reconcile(b,{},base);
  assert.equal(first.send.length,0);
  const received=merge(b,first.receive);
  assert.deepEqual(values(received),values(a));
  a.owned.A.level=41;
  received.owned.B.level=31;
  const remote=applyChanges(base,reconcile(a,base,base).send);
  const patch=reconcile(received,base,remote);
  assert.deepEqual(patch.conflicts,[]);
  const updated=applyChanges(remote,patch.send);
  const pc=merge(received,patch.receive);
  assert.equal(pc.owned.A.level,41);
  assert.equal(updated["card:B"].value.level,31);
  delete pc.owned.B;
  const offline=reconcile(pc,updated,updated);
  const other=applyChanges(updated,[{key:"card:B",value:{level:32},base:2}]);
  assert.equal(applyChanges(other,offline.send),undefined);
  assert.equal(reconcile(pc,updated,other).conflicts.length,1);
  const deleted=applyChanges(other,[{key:"card:B",value:null,base:3}]);
  assert.deepEqual(deleted["card:B"],{version:4,value:null});
  assert.equal(reconcile(received,base,deleted).conflicts.length,1);
  const done=merge(a,{"card:B":null});
  validate(done);
  assert.ok(!done.lastSelection.fixed.includes("B"));
  assert.throws(()=>reconcile(done,deleted,{}));
});
test("同期対象以外の入力、範囲外、未知IDを拒否",()=>{
  const [m]=localMasters();
  for (const c of reconcile(sample(),{},{}).send) assert.ok(validChange(m,c));
  for(const [key,value] of [["card:?",null],["card:A",{level:60,limitBreak:0}],
    ["card:A",{level:20,lastSelection:{}}],["idol:demo-sense",{training:1,awakening:9}],["settings:goal",null]])
    assert.ok(!validChange(m,{key,value,base:0}));
});
