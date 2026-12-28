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
  const legacyCounts = { audition: 0, item: 0, drink: 0, delete: 0, change: 0, customize: 0, shop: 0, buy: 0 };
  const legacyScenario = { gainTarget: 150, staminaTarget: 10, events: false, counts: legacyCounts };
  assert.equal(validScenario(legacyScenario),true);
  assert.equal(validScenario({ ...conditions, counts: { ...conditions.counts, cardGet: 21 } }), false);
  assert.equal(validScenario({ ...conditions, counts: { ...conditions.counts, cardGet: 20 } }), true);
  assert.equal(validScenario({ ...conditions, counts: { ...conditions.counts, activity: 11 } }), false);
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

  // Issue #15: H.I.F actions, plan/focus synergy, 2nd attribute, and selection-only P-point non-double-counting
  const p2Rows = [
    [1, "act", "activity", 2, [0, 38, 0, 0]],
    [1, "pre", "present", -1, [0, 0, 8, 5]],
    [1, "sch", "school", -1, [0, 3, 0, 0]],
    [1, "d20", "sp_deck20", 4, [0, 15, 0, 0]],
    [1, "les", "lesson_da", -1, [0, 6, 0, 0]],
    [1, "nrm", "lesson_da_normal", -1, [0, 9, 0, 0]],
    [1, "rev", "card_get_review", -1, [0, 4, 0, 0]],
    [1, "evp", "event", 1, [0, 10, 0, 0, 20]],
  ];
  const p2Scen = {
    ...defaults, spLessons: 4, events: true,
    counts: { ...defaults.counts, activity: 3, present: 2, school: 2, spDeck20: 2, normalLesson: 2, cardGet: 12 },
  };
  const qualFx = extraEffects(p2Rows, 50, 1, p2Scen, { goal: "qualifier_stable", second: 2, plan: "logic", focusKey: "ExamReview" });
  const qualSum = [0, 1, 2, 3].map(i => qualFx.reduce((s, r) => s + r[2][i], 0));
  // main(Da): activity 38*2=76 + school 3*2=6 + spDeck20 15*2=30 + lesson_da 6*(4+2)=36 + normal 9*2=18 + review 4*6=24 + event 10 = 200
  // stamina: present 5*2=10; selection P-point: event 20
  assert.deepEqual(qualSum, [200, 0, 10, 20]);

  const finalFx = extraEffects(p2Rows, 50, 1, p2Scen, { goal: "final_high", second: 2, plan: "logic", focusKey: "ExamReview" });
  const finalSum = [0, 1, 2, 3].map(i => finalFx.reduce((s, r) => s + r[2][i], 0));
  // 4th axis in final_high is 2nd attr (Vi=2): present 8*2=16; event P-point 20 is NOT counted!
  assert.deepEqual(finalSum, [200, 0, 10, 16]);

  // Mismatched focus (ExamCardPlayAggressive) gets 0 from ExamReview card-get trigger
  const mismatchFx = extraEffects([[1, "rev", "card_get_review", -1, [0, 4, 0, 0]]], 50, 1, p2Scen, {
    goal: "final_high", second: 2, plan: "logic", focusKey: "ExamCardPlayAggressive",
  });
  assert.deepEqual(mismatchFx, []);
});

test("4軸の厳密枝刈り探索（own/helper差・負補正・ペア含む）が全探索と完全一致する", () => {
  const caps = [100, 200, 20, 80];
  const weights = [8, 4, 2, 6];
  const base = [10, 40, 2, 5];
  const options = [
    { id: "C0", align: 2, own: [30, 50, 4, 10], helper: [40, 60, 5, 12], ownBonus: 1, helperBonus: 0 },
    { id: "C1", align: 2, own: [25, 80, 6, 0], helper: [25, 80, 6, 0], ownBonus: 0, helperBonus: -1 },
    { id: "C2", align: 1, own: [10, 40, 8, 35], helper: [15, 40, 8, 40], ownBonus: 0, helperBonus: 1 },
    { id: "C3", align: 1, own: [0, 90, 2, 30], helper: undefined, ownBonus: 0, helperBonus: 0 },
    { id: "C4", align: 0, own: undefined, helper: [50, 50, 10, 40], ownBonus: 0, helperBonus: 1 },
    { id: "C5", align: 2, own: [35, 30, 5, 20], helper: [35, 30, 5, 20], ownBonus: 0, helperBonus: 0 },
    { id: "C6", align: 1, own: [20, 60, 4, 25], helper: [20, 60, 4, 25], ownBonus: -1, helperBonus: 0 },
    { id: "C7", align: 2, own: [35, 30, 5, 20], helper: [35, 30, 5, 20], ownBonus: 0, helperBonus: 0 },
  ];
  const pairs = {
    members: new Set(["C0", "C2"]),
    maxBonus: 4,
    score: (ids, h) => {
      let b = ids.reduce((s, id) => s + (options.find(o => o.id === id).ownBonus ?? 0), options.find(o => o.id === h).helperBonus ?? 0);
      if (ids.includes("C0") && h === "C2") b += 2;
      return b;
    },
  };
  for (const needed of [1, 2, 3]) {
    const all = [];
    const ownOpts = options.filter(o => o.own);
    const comb = (arr, k, start = 0, acc = []) => {
      if (acc.length === k) {
        for (const h of options) {
          if (!h.helper || acc.includes(h)) continue;
          const ids = acc.map(x => x.id).sort();
          const vals = caps.map((_, j) => base[j] + h.helper[j] + acc.reduce((s, x) => s + x.own[j], 0));
          const basic = caps.reduce((s, c, j) => s + weights[j] * Math.min(c, vals[j]) / c, 0);
          const bonus = pairs.score(ids, h.id);
          const align = acc.reduce((s, x) => s + x.align, h.align);
          const raw = caps.reduce((s, c, j) => s + weights[j] * vals[j] / c, 0);
          all.push({ ids, helper: h.id, set: [...ids, h.id].sort().join("\0"), total: basic + bonus, basic, align, raw, key: ids.join("\0") + "\0" + h.id });
        }
        return;
      }
      for (let i = start; i <= arr.length - (k - acc.length); i++) comb(arr, k, i + 1, [...acc, arr[i]]);
    };
    comb(ownOpts, needed);
    all.sort((a, b) =>
      (Math.abs(b.total - a.total) < 1e-12 ? 0 : b.total - a.total) ||
      (Math.abs(b.basic - a.basic) < 1e-12 ? 0 : b.basic - a.basic) ||
      (b.align - a.align) ||
      (Math.abs(b.raw - a.raw) < 1e-12 ? 0 : b.raw - a.raw) ||
      (a.key < b.key ? -1 : a.key === b.key ? 0 : 1));
    const expected = [];
    const seen = new Set();
    for (const item of all) {
      if (seen.has(item.set)) continue;
      seen.add(item.set);
      expected.push({ ids: item.ids, helper: item.helper });
      if (expected.length === 3) break;
    }
    const actual = bestTeams(options, needed, base, caps, weights, 0, pairs, false);
    assert.equal(actual.count, all.length);
    assert.deepEqual(actual.top, expected);
  }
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

test("デッキ20枚SPと種別ごとの削除が想定回数を超えない", () => {
  const rows = [
    [1, "sp", "sp_deck20", 4, [1, 0, 0, 0]],
    [1, "m", "delete_mental", -1, [1, 0, 0, 0]],
    [1, "a", "delete_active", -1, [1, 0, 0, 0]],
  ];
  const scenario = { ...defaults, spLessons: 1, counts: { ...defaults.counts, spDeck20: 4, delete: 3 } };
  for (const plan of ["logic", "sense", "anomaly"]) {
    const effects = extraEffects(rows, 1, 0, scenario, { goal: "qualifier_stable", plan });
    assert.deepEqual(effects.map(row => row[2][0]), plan === "logic" ? [1, 2, 1] : [1, 1, 2]);
  }
});
