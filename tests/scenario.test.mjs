import test from "node:test";
import assert from "node:assert/strict";
import claims from "../fixtures/knowledge-v1.json" with { type: "json" };
import { search } from "../src/planner.ts";
import { defaults, extraEffects, idolStats, spMultiplier, validScenario } from "../src/scenario.ts";
import { validKnowledge } from "../src/knowledge.ts";
import { sample, toInput } from "../src/profile.ts";
import { bestTeams } from "../src/partial.ts";

test("条件と上限を守り、解放段階が変わると前の効果を破棄する", () => {
  const conditions = { ...defaults, counts: { ...defaults.counts, item: 9 } };
  const rows = [
    [1,"a","item",4,[0,10,0,0]], [31,"a","item",5,[0,15,0,0]],
    [1,"b","event",1,[0,20,0,2]], [1,"c","item",0,[0,999,0,0]], [40,"a","start",0,[]],
  ];
  assert.deepEqual(extraEffects(rows,30,1,defaults),[]);
  assert.deepEqual(extraEffects(rows,30,1,conditions).map(r=>r[2]),[[40,0,0]]);
  assert.deepEqual(extraEffects(rows,31,1,{...conditions,events:true}).map(r=>r[2]),[[75,0,0],[20,0,2]]);
  assert.deepEqual(extraEffects(rows,40,1,conditions),[]);
  assert.deepEqual(extraEffects(rows,30,0,conditions),[]);
  assert.equal(validScenario({...conditions, counts:{...conditions.counts,audition:4}}), false);
  assert.equal(validScenario({...conditions,staminaTarget:0}),false);
  assert.equal(validScenario({...conditions,counts:{}}),false);
  assert.equal(validScenario({...conditions,spLessons:0}),false);
  assert.equal(validScenario({...conditions,spLessons:11}),false);
  assert.equal(validScenario({...conditions,spLessons:4}),true);
  const legacyScenario = { gainTarget: 150, staminaTarget: 10, events: false, counts: defaults.counts };
  assert.equal(validScenario(legacyScenario),true);
  assert.equal(spMultiplier(undefined),1);
  assert.equal(spMultiplier(legacyScenario),1);
  assert.equal(spMultiplier(defaults),4);

  // Issue #14: limit=-1 (unlimited assumption) and SP-end stamina triggers
  const p1Rows = [
    [1, "u", "shop", -1, [0, 14, 0, 0]],
    [1, "s1", "sp_end", -1, [0, 0, 0, 4]],
    [1, "s2", "sp_da", -1, [0, 0, 0, 7]],
    [1, "s3", "sp_vo", -1, [0, 0, 0, 7]],
  ];
  const p1Scen = { ...defaults, spLessons: 4, counts: { ...defaults.counts, shop: 3 } };
  assert.deepEqual(
    extraEffects(p1Rows, 50, 1, p1Scen).map(r => [r[1], r[2]]),
    [["相談開始×3", [42, 0, 0]], ["SP終了×4", [0, 0, 16]], ["主力SP終了×4", [0, 0, 28]]],
  );
});

test("特訓・才能開花のステータス差分をそれぞれの系列だけで累積", () => {
  const idol = {stats:{initial:[1,2,3],growth:[10,20,30],stamina:30,
    training:[[10,10,10,0],[0,0,0,3]],awakening:[[0,50,20,0],[0,0,0,3]]}};
  assert.deepEqual(idolStats(idol,2,1),{initial:[11,12,13],growth:[10,70,50],stamina:33});
});

test("攻略情報10件の対象外・矛盾・重複を除き、旧版で元の点数に戻る", () => {
  const input = {...toInput(sample()),legacy:true};
  const rules = claims.updates.map(row => ({...claims.defaults,...row, reason:row.claimId ?? claims.defaults.claimId}));
  const knowledge = { master:sample().masterVersion, version:2, rules };
  const result = search({...input,knowledge}).decks[0];
  assert.equal(result.bonus,claims.expected.bonus);
  assert.equal(result.total,claims.expected.correctedFirst);
  assert.equal(result.claims.find(c=>!c.delta).sources.length,2);
  assert.equal(search(input).decks[0].total,claims.expected.afterRollback);
  assert.equal(search({...input,knowledge,goal:"final_high"}).decks[0].bonus,0);
  assert.equal(search({...input,knowledge:{...knowledge,master:"other"}}).decks[0].bonus,0);
  assert.equal(validKnowledge(knowledge),false);
  assert.equal(validKnowledge({...knowledge,rules:[null]}),false);
});

test("同点順と補正の上限を3軸の集約探索でも維持する", () => {
  const options = [
    {id:"A",own:[10,0,1],ownBonus:5},{id:"B",own:[10,0,2],ownBonus:4},
    {id:"C",own:[10,0,2],ownBonus:4},{id:"D",helper:[0,0,0],helperBonus:-4},
  ];
  const best = bestTeams(options,1,[0,0,0],[10,100,2],[10,10,2],6);
  assert.deepEqual(best.top.map(t=>t.ids[0]),["B","C","A"]);
  const rules = Array.from({length:9},(_,n)=>({...claims.defaults,reason:String(n)}));
  const input = toInput(sample(),{ master:sample().masterVersion,version:1,rules });
  input.legacy = true;
  assert.equal(search(input).decks[0].bonus,5);
  assert.equal(search({...input,helperId:"H1",knowledge:{...input.knowledge,rules:rules.map(r=>({...r,direction:"caution"}))}}).decks[0].bonus,-5);
});

test("v0.6.1 同点時は主力適合数→未キャップ実数値で順位を決め、同一6枚重複を除き同値類枝刈りでも件数と上位が一致", () => {
  // All combinations saturate [10, 100, 10] -> tie-break must pick align=2 cards & higher raw over earliest IDs,
  // and top 3 must be 3 distinct 2-card sets (own 1 + helper 1).
  const options = [
    { id: "C00", align: 0, own: [0, 0, 0], helper: [0, 0, 0] },
    ...Array.from({ length: 12 }, (_, i) => ({
      id: "C" + String(i + 1).padStart(2, "0"), align: 0, own: [0, 0, 0], helper: [0, 0, 0],
    })),
    { id: "Z1", align: 2, own: [15, 100, 10], helper: [15, 100, 10] },
    { id: "Z2", align: 2, own: [20, 100, 10], helper: [20, 100, 10] },
    { id: "Z3", align: 2, own: [12, 100, 10], helper: [12, 100, 10] },
    { id: "Z4", align: 1, own: [30, 100, 10], helper: [30, 100, 10] },
  ];
  const res = bestTeams(options, 1, [0, 0, 0], [10, 100, 10], [6, 6, 7], 0, undefined, false);
  assert.equal(res.count, options.length * (options.length - 1));
  const sets = res.top.map(t => [...t.ids, t.helper].sort().join("+"));
  assert.equal(new Set(sets).size, 3);
  // Top 3 distinct pairs among Z1, Z2, Z3 (align=4 each) ordered by raw gain: Z1+Z2 (35), Z2+Z3 (32), Z1+Z3 (27)
  assert.deepEqual(sets, ["Z1+Z2", "Z2+Z3", "Z1+Z3"]);
});

test("同じ4.53点の加算誤差で属性適合度の優先順位が逆転しない", () => {
  const options = [
    { id: "A", align: 0, own: [102, 400, 0] },
    { id: "B", align: 2, own: [107, 390, 0] },
    { id: "H", helper: [0, 0, 0] },
  ];
  const result = bestTeams(options, 1, [0, 0, 0], [400, 800, 25], [6, 6, 7], 0, undefined, false);
  assert.deepEqual(result.top.map(t => t.ids[0]), ["B", "A"]);
});
