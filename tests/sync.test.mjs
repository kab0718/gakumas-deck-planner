import test from "node:test";
import assert from "node:assert/strict";
import {decode,parseProducerLevel,sample,toInput,validate} from "../src/profile.ts";
import {checkSync} from "../src/terminal.ts";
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

test("全アイドル共通のPLvをJSON復元・同期・解除し、旧データは未設定",()=>{
  const [m]=localMasters();
  const old=decode(JSON.stringify(sample()));
  assert.equal(old.producerLevel,undefined);
  const p=sample();
  p.producerLevel=61;
  p.lastSelection.memoryRental="夢色リップ";
  const saved=decode(JSON.stringify(p));
  assert.equal(saved.producerLevel,61);
  assert.equal(saved.lastSelection.memoryRental,"夢色リップ");
  Object.assign(saved.idolStates[saved.lastSelection.idolId],{producerLevel:99,memoryRental:42});
  const input=toInput(decode(JSON.stringify(saved)));
  assert.equal(input.producerLevel,61);
  assert.equal(input.memoryRental,"夢色リップ");
  const changes=reconcile(saved,{},{}).send;
  assert.ok(changes.every(c=>validChange(m,c)));
  const base=applyChanges({},changes);
  const received=merge(old,reconcile(old,{},base).receive);
  assert.equal(received.producerLevel,61);
  assert.equal(received.lastSelection.memoryRental,undefined);
  const cleared=applyChanges(base,reconcile(old,base,base).send);
  assert.equal(merge(received,reconcile(received,base,cleared).receive).producerLevel,undefined);
  assert.equal(reconcile({...received,producerLevel:62},base,cleared).conflicts.length,1);
  for (const producerLevel of [0,-1,1.1,"61",null]) {
    assert.throws(()=>validate({...p,producerLevel}));
    assert.ok(!validChange(m,{key:"profile:producerLevel",value:{producerLevel},base:0}));
  }
  assert.ok(!validChange(m,{key:"profile:other",value:null,base:0}));
  assert.ok(!validChange(m,{key:"profile:producerLevel:extra",value:null,base:0}));
  assert.ok(!validChange(m,{key:"profile:producerLevel",value:{producerLevel:61,extra:1},base:0}));
  assert.ok(!validChange(m,{key:"profile:producerLevel",value:Object.assign([],{producerLevel:61}),base:0}));
  checkSync({"profile:producerLevel":{version:1,value:{producerLevel:61}}},k=>k);
  checkSync({"profile:producerLevel":{version:2,value:null}},k=>k);
  for (const badSync of [
    {"profile:producerLevel":null},
    {"profile:producerLevel":{version:0,value:{producerLevel:61}}},
    {"profile:producerLevel":{version:1,value:Object.assign([],{producerLevel:61})}},
    {"profile:producerLevel":{version:1,value:{producerLevel:0}}},
    {"profile:producerLevel":{version:1,value:{producerLevel:61,extra:1}}},
    {"profile:other":{version:1,value:null}},
  ]) assert.throws(()=>checkSync(badSync,k=>k));
  assert.equal(parseProducerLevel(""),undefined);
  assert.equal(parseProducerLevel("   "),undefined);
  assert.equal(parseProducerLevel("64"),64);
  assert.equal(parseProducerLevel(" ６１ "),61);
  for (const raw of ["0","-1","1.5","64.","1e2","abc","99999999999999999999"])
    assert.equal(parseProducerLevel(raw),null);
});
