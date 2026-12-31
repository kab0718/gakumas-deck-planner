import test from "node:test";
import assert from "node:assert/strict";
import { sample, toInput, decode } from "../src/profile.ts";
import { deckClaims, validKnowledge } from "../src/knowledge.ts";
import { search } from "../src/planner.ts";

const base = {
  status:"approved",modeId:"hif",goal:"qualifier_stable",planId:"sense",slot:"helper",
  cardId:"H1",minLevel:31,direction:"recommend",reason:"SP 支援",title:"検証",position:"1",
  checkedAt:"2026-12-28",idolId:"demo-sense",minAwakening:2,minLimitBreak:1,
  partner:{cardId:"A",slot:"owned",minLevel:40,minLimitBreak:2},
};
const edition = (...rules) => ({ master:sample().masterVersion,version:4,rules:rules.map((r,i) => {
  const url = "https://example.org/"+i;
  return {...base,...r,sourceId:url,url};
}) });
function setup() {
  const p = sample();
  p.lastSelection.helperBreaks = {H1:1};
  p.owned.A.limitBreak = 2;
  p.idolStates["demo-sense"].awakening = 2;
  return p;
}
const result = (p,knowledge=edition({})) => search(toInput(decode(JSON.stringify(p)),knowledge));
test("v0.6 条件・順番・未入力を照合し、加点と根拠を同時に外す", () => {
  const p = setup();
  assert.equal(validKnowledge(edition({})),true);
  const first = result(p).decks[0];
  assert.equal(first.bonus,1);
  assert.equal(first.claims.length,1);
  p.lastSelection.fixed.reverse();
  assert.deepEqual(result(p).decks[0],first);
  for (const change of [
    p => p.lastSelection.helperLevels.H1=30, p => p.owned.A.level=39,
    p => p.idolStates["demo-sense"].awakening=1, p => p.owned.A.limitBreak=1,
    p => delete p.owned.A.limitBreak, p => delete p.lastSelection.helperBreaks,
    p => p.lastSelection.fixed[0]="F",
  ]) {
    const q = setup();
    change(q);
    for (const d of result(q).decks) {
      assert.equal(d.bonus,0);
      assert.deepEqual(d.claims,[]);
    }
  }
  for (const rule of [{status:"pending"},{idolId:"demo-logic"},{minTraining:1},{slot:"owned"}])
    assert.ok(result(p,edition(rule)).decks.every(d => d.claims.length===0));
  for (const bad of [{partner:null},{partner:{...base.partner,cardId:"H1"}},{partner:{...base.partner,extra:1}},
    {unsupportedCond:true},{minLimitBreak:5},{idolId:"?"}])
    assert.ok(!validKnowledge(edition(bad)));
});
test("全プラン共通の助っ人推奨でも、承認・目標・完凸・相方の制約を守る", () => {
  const shared={planId:"any",idolId:undefined,minAwakening:undefined,partner:undefined,minLevel:1,minLimitBreak:4};
  const knowledge=edition(shared);
  assert.ok(validKnowledge(knowledge));
  for (const patch of [{cardId:"H2"},{partner:base.partner},{idolId:"demo-sense"},{planId:"unknown"}])
    assert.ok(!validKnowledge(edition({...shared,...patch})));
  const input={...toInput(setup(),knowledge),helperBreaks:{H1:4}};
  for (const idolId of ["demo-sense","demo-logic","demo-anomaly"])
    assert.equal(deckClaims({...input,idolId},[],"H1").length,1);
  for (const patch of [{helperBreaks:{H1:3}},{helperBreaks:{}},{goal:"final_high"},
    {knowledge:edition({...shared,status:"pending"})}])
    assert.deepEqual(deckClaims({...input,...patch},[],"H1"),[]);
  const pair=edition({...shared,partner:{cardId:"B",slot:"owned",minLevel:1}});
  assert.ok(validKnowledge(pair));
  assert.deepEqual(deckClaims({...input,knowledge:pair},[],"H1"),[]);
  assert.equal(deckClaims({...input,knowledge:pair,owned:{B:1}},["B"],"H1").length,1);
  for (const idolId of ["demo-sense","demo-logic","demo-anomaly"]) {
    const profile=setup();
    profile.owned.H3={level:30};
    profile.lastSelection.idolId=idolId;
    profile.lastSelection.helperBreaks={H1:4};
    profile.lastSelection.fixed=["B","C","D","E","H3"];
    profile.idolStates[idolId]={training:0,awakening:0};
    const approved=search(toInput(profile,pair)).decks.find(d=>d.helper.id==="H1");
    const pending=search(toInput(profile,edition({...shared,status:"pending"}))).decks.find(d=>d.helper.id==="H1");
    assert.equal(approved?.bonus,1);
    assert.equal(pending?.bonus,0);
  }
});
test("v0.6 相方の左右を入れ替えても重複は1回、矛盾は保留、異なる条件は独立", () => {
  const p = setup();
  const reverse = {...base.partner,reason:"ＳＰ支援",partner:{slot:"helper",cardId:"H1",minLevel:31,minLimitBreak:1}};
  const d = result(p,edition({},reverse)).decks[0];
  assert.equal(d.bonus,1);
  assert.equal(d.claims[0].sources.length,2);
  const c = result(p,edition({},reverse,{direction:"caution",reason:"逆の主張"},{minLevel:30})).decks[0];
  assert.deepEqual(c.claims.map(x => x.delta),[0,1]);
  assert.equal(result(p,edition(...Array.from({length:7},(_,n)=>({reason:String(n)})))).decks[0].bonus,7);
});
test("v0.6 旧採点と混在せず通信なしでWorkerの順位と根拠を再現する", async () => {
  const p = sample();
  const input = toInput(p);
  const expected = search(input);
  assert.deepEqual(expected.decks.map(d => [d.helper.id,d.total]),[["H1",15.8],["H2",15],["H3",14.8]]);
  assert.equal(expected.decks[0].logicVersion,"hif-0.6.3");
  const oldFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail("外部通信");
  let response;
  globalThis.self = { postMessage: msg => { response = structuredClone(msg); } };
  try {
    await import("../src/search.worker.ts");
    for (const data of [input, toInput(setup(),edition({})),input]) {
      self.onmessage({data:{input:structuredClone(data),requestId:7}});
      assert.deepEqual(response,{requestId:7,result:search(data)});
    }
  } finally {
    delete globalThis.self;
    globalThis.fetch = oldFetch;
  }
});
