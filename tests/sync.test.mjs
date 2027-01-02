import test from "node:test";
import assert from "node:assert/strict";
import {decode,parseProducerLevel,sample,toInput,validate} from "../src/profile.ts";
import {createProfileCommitter} from "../src/profileCommit.ts";
import {createSyncController} from "../src/syncController.ts";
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

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function harness({ initialProfile = sample(), initialRemote = {}, initialBase, onSynced, exchangeImpl } = {}) {
  let latest = structuredClone(initialProfile);
  let stored = { profile: latest, sync: initialBase ? structuredClone(initialBase) : undefined };
  let server = structuredClone(initialRemote);
  const requests = [];
  const states = [];

  const committer = createProfileCommitter({
    getLatest: () => latest,
    setLatest: next => { latest = next; },
    persist: async (profile, sync) => {
      stored = {
        profile: profile ?? stored.profile,
        sync: sync === null ? undefined : sync ?? stored.sync,
      };
    },
  });

  const controller = createSyncController({
    getProfile: () => latest,
    isLocalReady: () => true,
    waitLocalIdle: () => committer.whenIdle(),
    initialBase: stored.sync,
    exchange: async changes => {
      requests.push(changes ? { method: "POST", changes: structuredClone(changes) } : { method: "GET" });
      if (exchangeImpl) return exchangeImpl(changes, server, next => { server = next; });
      if (!changes) return structuredClone(server);
      const next = applyChanges(server, changes);
      if (!next) throw Error("409 conflict");
      server = next;
      return structuredClone(server);
    },
    commitProfile: (before, next, base) => committer.sync(before, next, base),
    persistBase: base => committer.syncBase(base),
    onSynced,
    onState: state => states.push(state),
    debounceMs: 10,
  });

  async function edit(mutator) {
    const next = structuredClone(latest);
    mutator(next);
    const { profile, committed } = committer.edit(next);
    controller.notifyProfile(profile);
    await committed;
    return profile;
  }

  return {
    controller,
    edit,
    requests,
    states,
    get latest() { return latest; },
    get stored() { return stored; },
    get server() { return server; },
    set server(v) { server = v; },
  };
}

test("GET保留中に編成条件（lastSelection）だけを変更しても最新入力を保持し、同期完了後に不要なPOSTや再試行ループを起こさない", async () => {
  const initial = sample();
  const base = applyChanges({}, reconcile(initial, {}, {}).send);
  const remote = applyChanges(base, [{ key: "card:H1", base: 0, value: { level: 35, limitBreak: 2 } }]);
  const getGate = deferred();
  let getCount = 0;

  const h = harness({
    initialProfile: initial,
    initialBase: base,
    initialRemote: remote,
    exchangeImpl: async (changes, srv) => {
      if (!changes) {
        getCount++;
        if (getCount === 1) await getGate.promise;
        return structuredClone(srv);
      }
      throw Error("POST should not be called");
    },
  });

  const syncPromise = h.controller.sync();
  await new Promise(r => setTimeout(r, 5));
  assert.equal(h.controller.getState().phase, "syncing");

  await h.edit(p => {
    p.lastSelection.goal = "final_high";
    p.lastSelection.memoryRental = "夢色リップ";
  });

  getGate.resolve();
  await syncPromise;

  assert.equal(h.controller.getState().phase, "synced");
  assert.equal(h.controller.getState().busy, false);
  assert.equal(h.latest.lastSelection.goal, "final_high");
  assert.equal(h.latest.lastSelection.memoryRental, "夢色リップ");
  assert.equal(h.latest.owned.H1?.level, 35);
  assert.equal(h.requests.filter(r => r.method === "GET").length, 1);
  assert.equal(h.requests.filter(r => r.method === "POST").length, 0);

  // Further non-synced changes must not trigger any additional sync
  await h.edit(p => { p.lastSelection.fixed = []; });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(h.requests.length, 1);
  assert.equal(h.controller.getState().phase, "synced");
  h.controller.close();
});

test("GET中に同期対象を変更しても古い応答で上書きせず最新値で再照合し、POST中の変更では送信済み変更を重複送信しない", async () => {
  const initial = sample();
  const base = applyChanges({}, reconcile(initial, {}, {}).send);
  // Remote has a new card H1; local will edit A during GET, then edit C and A again during POST.
  const remote = applyChanges(base, [{ key: "card:H1", base: 0, value: { level: 30 } }]);

  const get1 = deferred();
  const post1 = deferred();
  let getCalls = 0;
  let postCalls = 0;

  const h = harness({
    initialProfile: initial,
    initialBase: base,
    initialRemote: remote,
    exchangeImpl: async (changes, srv, setSrv) => {
      if (!changes) {
        getCalls++;
        if (getCalls === 1) await get1.promise;
        return structuredClone(srv);
      }
      postCalls++;
      const updated = applyChanges(srv, changes);
      assert.ok(updated, "server should accept change");
      setSrv(updated);
      if (postCalls === 1) await post1.promise;
      return structuredClone(updated);
    },
  });

  const run = h.controller.sync();
  await new Promise(r => setTimeout(r, 5));

  // Mutate synced card A while GET #1 is pending
  await h.edit(p => { p.owned.A.level = 41; });
  get1.resolve();

  // Wait until POST #1 (sending card:A Lv41) is in flight
  while (postCalls < 1) await new Promise(r => setTimeout(r, 5));

  // Mutate another synced card B (and keep A at 41) while POST #1 is pending
  await h.edit(p => { p.owned.B.level = 42; });
  post1.resolve();
  await run;

  const posts = h.requests.filter(r => r.method === "POST");
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[0].changes.map(c => c.key), ["card:A"]);
  assert.equal(posts[0].changes[0].value.level, 41);
  // card:A was already confirmed in partial base, so POST #2 must NOT re-send card:A!
  assert.deepEqual(posts[1].changes.map(c => c.key), ["card:B"]);
  assert.equal(posts[1].changes[0].value.level, 42);

  assert.equal(h.latest.owned.A.level, 41);
  assert.equal(h.latest.owned.B.level, 42);
  assert.equal(h.latest.owned.H1.level, 30);
  assert.equal(h.controller.getState().phase, "synced");
  h.controller.close();
});

test("初回確認は確認前にPOSTせず、確認・競合選択が古くなった場合は再確認でき、攻略取得失敗は同期成功と区別する", async () => {
  const initial = sample();
  const remote = applyChanges({}, [{ key: "card:A", base: 0, value: { level: 50 } }]);
  let failKnowledge = true;

  const h = harness({
    initialProfile: initial,
    initialRemote: remote,
    onSynced: async () => {
      if (failKnowledge) throw Error("knowledge offline");
    },
  });

  // Initial check: GET only, never POST before explicit confirmation
  await h.controller.sync();
  assert.equal(h.controller.getState().phase, "review");
  assert.equal(h.requests.filter(r => r.method === "POST").length, 0);
  const firstReview = h.controller.getState().review;
  assert.equal(firstReview.diff.conflicts.length, 1);

  // Edit a synced field before confirming -> review becomes stale
  await h.edit(p => { p.producerLevel = 62; });
  assert.equal(h.controller.getState().phase, "off");
  assert.equal(h.controller.getState().staleReview, true);

  // Attempting to submit the stale review must NOT POST; instead re-fetches review
  await h.controller.sync(firstReview);
  assert.equal(h.requests.filter(r => r.method === "POST").length, 0);
  assert.equal(h.controller.getState().phase, "review");
  assert.equal(h.controller.getState().staleReview, true);

  // Confirm the fresh review -> enters conflict phase for card:A
  const freshReview = h.controller.getState().review;
  await h.controller.sync(freshReview);
  assert.equal(h.controller.getState().phase, "conflict");
  const conflictReview = h.controller.getState().review;
  const conflictItem = conflictReview.diff.conflicts[0];
  assert.equal(conflictItem.key, "card:A");

  // Edit synced field making conflict choice stale, then try submitting stale choice -> re-reconciles cleanly
  await h.edit(p => { p.owned.A.level = 44; });
  await h.controller.sync(conflictReview, { item: conflictItem, useLocal: false });
  // Must NOT overwrite our new Lv44 with stale remote Lv50
  assert.equal(h.latest.owned.A.level, 44);
  assert.equal(h.controller.getState().phase, "conflict");

  // Now resolve with fresh conflict review -> sync succeeds, but onSynced fails -> knowledgeKept = true
  const updatedConflict = h.controller.getState().review;
  await h.controller.sync(updatedConflict, { item: updatedConflict.diff.conflicts[0], useLocal: true });
  assert.equal(h.controller.getState().phase, "synced");
  assert.equal(h.controller.getState().knowledgeKept, true);
  assert.equal(h.latest.owned.A.level, 44);
  assert.equal(h.server["card:A"].value.level, 44);

  // Stopping sync keeps all local inputs intact
  await h.controller.stop();
  assert.equal(h.controller.getState().phase, "off");
  assert.equal(h.controller.getState().base, undefined);
  assert.equal(h.latest.owned.A.level, 44);
  assert.equal(h.latest.producerLevel, 62);
  h.controller.close();
});
