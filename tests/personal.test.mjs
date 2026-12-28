import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { deriveVersion, personalSchema, readPersonal } from "../scripts/personal.mjs";
import { cards, idols, installPersonal, forIdol, cardFor, eligible } from "../src/catalog.ts";
import { active, compareDecks, search } from "../src/planner.ts";
import { initialProfile, load, save, storageKey, toInput } from "../src/profile.ts";
import { bestTeams } from "../src/partial.ts";

test("2項目の探索と単純な全探索で同点順、件数、1〜3位が一致", () => {
  for (const needed of [1,2,3,4,5]) {
    for (const base of [[0,0],[55,700],[80,900]]) {
      const options = Array.from({length:10}, (_,n) => ({
        id: String(n), own: n < 9 ? [n%4*7,n%3*100] : undefined,
        helper: n%3 ? [n%2*13,n%4*75] : undefined,
      }));
      const all = [];
      for (let mask=0;mask<512;mask++) {
        const own = options.filter((_,n) => mask & (1<<n));
        if (own.length !== needed) continue;
        for (const c of options) {
          if (!c.helper || own.includes(c)) continue;
          const [gain,sp] = base.map((b,i) => own.reduce((sum,o) => sum+o.own[i], b+c.helper[i]));
          const total = Math.min(gain,68)*25/68+Math.min(sp,800)*25/800;
          all.push({ids:own.map(o => o.id),helper:c.id,total});
        }
      }
      all.sort((a,b) => b.total-a.total || a.ids.join("").localeCompare(b.ids.join("")) || a.helper.localeCompare(b.helper));
      const expected = all.slice(0,3).map(({ids,helper}) => ({ids,helper}));
      assert.deepEqual(bestTeams(options,needed,base,[68,800],[25,25]),{count:all.length,top:expected});
    }
  }
});

const root = resolve(import.meta.dirname,"../..");
const reference = resolve(root,"gakumas-research/recent-results.json");
test("個人用マスターと独立した調査結果の照合", {skip: !existsSync(reference)}, async t => {
  const data = readPersonal(root);
  const {revision,results} = JSON.parse(readFileSync(reference,"utf8"));
  assert.equal(data.version,deriveVersion(revision));
  assert.match(data.version,/^[a-f0-9]{40}$/);
  assert.notEqual(data.version,revision);
  assert.notEqual(deriveVersion(revision,personalSchema),deriveVersion(revision,"hif-0.6.0"));
  installPersonal(data);
  assert.equal(cards.length,222);
  assert.equal(idols.length,167);
  assert.equal(results.length,56);

  await t.test("個人用の初期所持は0枚、未設定段階を保持しサンプルを保護", () => {
    const store = new Map([[storageKey,"sample"]]);
    const profile = initialProfile();
    assert.deepEqual(profile.owned,{});
    assert.equal(toInput(profile).training,null);
    assert.equal(Object.keys(toInput(profile).helperPool).length,222);
    profile.owned[cards[0].id] = {level:30};
    save({setItem:(k,v) => store.set(k,v)},profile);
    assert.equal(store.get(storageKey),"sample");
    assert.deepEqual(load({getItem:k => store.get(k)}),profile);
  });
  await t.test("7種類×4育成段階×2目標でSP・上昇量・順位と部分点を照合", () => {
    for (const r of results) {
      const levels = items => Object.fromEntries(items.map(c=>[c.id,c.lv]));
      const input = { legacy:true, ...toInput(initialProfile()), idolId:r.id, training:r.training, awakening:r.awakening,
        goal:r.goal, owned:levels(r.owned), fixed:r.owned.map(c=>c.id), helperPool:levels(r.ranking) };
      const out = search(input);
      assert.equal(out.count,3);
      const latest = search({...input,legacy:false});
      const [w0, w1, w2, w3] = r.goal === "qualifier_stable" ? [5, 6, 3, 4] : [7, 4, 6, 5];
      const fourthCap = r.goal === "qualifier_stable" ? 120 : 160;
      for (const deck of latest.decks) {
        const expectedBasic = w0*Math.min(68,deck.after[0])/68 +
          w1*Math.min(800,deck.after[1])/800 + w2*Math.min(300,deck.after[2])/300 +
          w3*Math.min(fourthCap,deck.after[3])/fourthCap;
        assert.ok(Math.abs(deck.basic - expectedBasic) < 1e-9);
      }
      assert.ok(latest.decks[0].basic >= latest.decks[1].basic && latest.decks[1].basic >= latest.decks[2].basic);
      for (const [i,deck] of out.decks.entries()) {
        const expected = r.ranking[i];
        assert.equal(deck.helper.id,expected.id);
        assert.deepEqual(deck.after,[expected.postLesson,expected.spPermil]);
        assert.ok(Math.abs(deck.total-expected.diagnostic)<1e-9);
        assert.ok(deck.unevaluated.length);
      }
    }
  });
  await t.test("体当たりのラブコールはLv30で10.5%、Lv31で21%", () => {
    const card = cards.find(c => c.name === "体当たりのラブコール");
    const vi = idols.find(i=>i.main === 2);
    const sp = lv => active(forIdol(card.changes,vi.id),lv).reduce((s,row)=>s+row[2][1],0);
    assert.deepEqual([sp(30),sp(31)], [105,210]);
  });
  await t.test("222枚所持で各プランの合法な6枚を重複なく返す", () => {
    for (const plan of ["sense","logic","anomaly"]) {
      const p = initialProfile();
      const idol = idols.find(i => i.plan === plan);
      p.lastSelection.idolId = idol.id;
      p.idolStates[idol.id] = { training: 6, awakening: 3 };
      p.owned = Object.fromEntries(cards.map(c => [c.id,{level:c.max}]));
      const out = search(toInput(p));
      const n = cards.filter(c=>eligible(c,idol.id)).length;
      assert.equal(out.count,n*(n-1)*(n-2)*(n-3)*(n-4)*(n-5)/120);
      assert.equal(out.decks.length,3);
      for (const deck of out.decks) {
        const ids = [...deck.own,deck.helper].map(c=>c.id);
        assert.equal(new Set(ids).size,6);
        assert.ok(ids.every(id=>eligible(cardFor(id),idol.id)));
      }
    }
  });
});

test("3軸・攻略補正ありの集約探索を自前5枚の全組み合わせと照合", {skip: !existsSync(reference)}, async () => {
  const {defaults} = await import("../src/scenario.ts");
  const data = readPersonal(root);
  installPersonal(data);
  const r = JSON.parse(readFileSync(reference,"utf8")).results[0];
  const hand = [...r.owned,...r.ranking];
  const rules = hand.map((c,n) => ({status:"approved", modeId:"hif", planId:r.plan,
    goal:r.goal, slot:n%2 ? "helper":"owned", cardId:c.id, minLevel:1,
    direction:n%3 ? "recommend":"caution", reason:c.id}));
  rules.push({...rules[0],slot:"owned",direction:"recommend",reason:"pair",
    partner:{slot:"helper",cardId:hand[7].id,minLevel:1}});
  const input = { ...toInput(initialProfile(),{master:data.version,version:3,rules}),
    idolId:r.id,goal:r.goal,training:6,awakening:3,
    owned:Object.fromEntries(hand.map(c=>[c.id,c.lv])),
    helperPool:Object.fromEntries(hand.map(c=>[c.id,cardFor(c.id).max])),
    scenario:{...defaults,events:true,counts:{...defaults.counts,shop:1,item:4,audition:2}},
  };
  const all = [];
  for (let mask=0;mask<256;mask++) {
    const fixed = hand.filter((_,i)=>mask & (1<<i)).map(c=>c.id);
    if (fixed.length === 5) all.push(...search({...input,fixed}).decks);
  }
  const key = deck=>deck.own.map(c=>c.id).concat(deck.helper.id).join("/");
  const setKey = deck=>[...deck.own.map(c=>c.id),deck.helper.id].sort().join("/");
  all.sort((a,b)=>compareDecks(a,b,false));
  const expected = [];
  const seenSets = new Set();
  for (const deck of all) {
    const sk = setKey(deck);
    if (seenSets.has(sk)) continue;
    seenSets.add(sk);
    expected.push(deck);
    if (expected.length === 3) break;
  }
  const result = search(input);
  assert.equal(result.count,168);
  assert.deepEqual(result.decks.map(key),expected.map(key));
  assert.deepEqual(result.decks.map(d=>d.total),expected.map(d=>d.total));
});

test("v0.6.1 想定SP回数でSP終了時上昇がスケールし、全体探索で同一6枚重複と他属性混入を防ぐ", {skip: !existsSync(reference)}, async () => {
  const {defaults} = await import("../src/scenario.ts");
  const data = readPersonal(root);
  installPersonal(data);
  const idol = idols.find(i => i.plan === "logic" && i.main === 1);
  const spGainCard = cards.find(c => eligible(c, idol.id) && forIdol(active(c.changes, c.max), idol.id).some(r => r[2][0] > 0));
  const filler = cards.filter(c => eligible(c, idol.id) && c.id !== spGainCard.id).slice(0, 5);
  const owned = Object.fromEntries([spGainCard, ...filler.slice(0, 4)].map(c => [c.id, c.max]));
  const helperPool = { [filler[4].id]: filler[4].max };
  const baseInput = { ...toInput(initialProfile()), idolId: idol.id, training: 6, awakening: 2,
    owned, fixed: Object.keys(owned), helperPool };
  const sp1 = search({ ...baseInput, scenario: { ...defaults, spLessons: 1 } }).decks[0];
  const sp4 = search({ ...baseInput, scenario: { ...defaults, spLessons: 4 } }).decks[0];
  const unitGain = forIdol(active(spGainCard.changes, spGainCard.max), idol.id).reduce((s, r) => s + r[2][0], 0);
  assert.ok(sp4.after[0] - sp1.after[0] >= unitGain * 3);
  assert.ok(sp4.own.find(c => c.id === spGainCard.id).effects.some(r => r[1] === "SP終了×4"));

  const allOwned = Object.fromEntries(cards.filter(c => eligible(c, idol.id)).map(c => [c.id, c.max]));
  const full = search({ ...toInput(initialProfile()), idolId: idol.id, training: 6, awakening: 2,
    owned: allOwned, fixed: [], helperPool: allOwned,
    scenario: { ...defaults, events: true, counts: { ...defaults.counts, audition: 3, item: 4 } } });
  const uniqueSets = new Set(full.decks.map(d => [...d.own.map(c => c.id), d.helper.id].sort().join("/")));
  assert.equal(uniqueSets.size, 3);
  const top1Types = [...full.decks[0].own, full.decks[0].helper].map(c => cardFor(c.id).type);
  assert.ok(top1Types.every(t => t === "Da" || t === "アシスト"));

  // Issue #14: Lesson Bonus (incl. 3凸 growth delta), SP-end stamina recovery, and countRaw=0 mapped actions
  const awake2 = search({ ...baseInput, awakening: 2 }).decks[0];
  const awake3 = search({ ...baseInput, awakening: 3 }).decks[0];
  assert.ok(awake3.after[2] > awake2.after[2], "3凸の成長率上昇が通常時レッスンボーナス軸に反映される");
  const spStamCard = cards.find(c => eligible(c, idol.id) && c.modifiers.some(m => m[2] === "sp_da" && m[4][3] > 0));
  assert.ok(spStamCard, "Da SP終了時体力回復カードが存在する");
  const stamDeck = search({
    ...baseInput,
    owned: Object.fromEntries([spStamCard, ...filler.slice(0, 4)].map(c => [c.id, c.max])),
    fixed: [spStamCard.id, ...filler.slice(0, 4).map(c => c.id)],
    scenario: { ...defaults, spLessons: 4 },
  }).decks[0];
  assert.ok(stamDeck.after[2] >= 20, "SP終了時体力回復が想定SP回数ぶん体力支援に反映される");

  // Issue #15: Assist symmetry, H.I.F actions, plan/focus synergy, goal split (no P-point double counting in final_high)
  const { extraEffects } = await import("../src/scenario.ts");
  const assistCard = cardFor("s_card-3-0100");
  const symScenario = { ...defaults, counts: { ...defaults.counts, shop: 2, activity: 2, present: 2 } };
  const symGains = [0, 1, 2].map(attr =>
    extraEffects(assistCard.modifiers, assistCard.max, attr, symScenario, { goal: "qualifier_stable" })
      .reduce((sum, r) => sum + r[2][0], 0));
  assert.deepEqual(symGains, [76, 76, 76], "アシストカードのVo/Da/Vi行動加算が対称に評価される");

  // Plan/focus synergy: ExamReview card scores on ExamReview idol and 0 on ExamCardPlayAggressive idol
  const reviewIdol = idols.find(i => i.plan === "logic" && i.focusKey === "ExamReview");
  const aggressiveIdol = idols.find(i => i.plan === "logic" && i.focusKey === "ExamCardPlayAggressive" && i.main === reviewIdol.main);
  const reviewCard = cards.find(c => c.modifiers.some(m => m[2] === "card_get_review" && m[4][reviewIdol.main] > 0));
  assert.ok(reviewCard && reviewIdol && aggressiveIdol);
  const cardGetScen = { ...defaults, counts: { ...defaults.counts, cardGet: 12 } };
  const reviewFx = extraEffects(reviewCard.modifiers, reviewCard.max, reviewIdol.main, cardGetScen, {
    goal: "final_high", second: reviewIdol.second, plan: reviewIdol.plan, focusKey: reviewIdol.focusKey,
  }).filter(r => r[1].startsWith("好印象獲得"));
  const mismatchFx = extraEffects(reviewCard.modifiers, reviewCard.max, aggressiveIdol.main, cardGetScen, {
    goal: "final_high", second: aggressiveIdol.second, plan: aggressiveIdol.plan, focusKey: aggressiveIdol.focusKey,
  }).filter(r => r[1].startsWith("好印象獲得"));
  assert.ok(reviewFx.length > 0 && reviewFx[0][2][0] > 0, "方針一致時にプラン相性カード獲得が加点される");
  assert.equal(mismatchFx.length, 0, "方針不一致時は該当プラン相性トリガーが加点されない");

  // Selection-only P-point/discount is evaluated in qualifier_stable and NOT double-counted in final_high
  const pptAssist = cardFor("s_card-2-0014");
  const pptQual = search({
    ...baseInput,
    goal: "qualifier_stable",
    owned: Object.fromEntries([pptAssist, ...filler.slice(0, 4)].map(c => [c.id, c.max])),
    fixed: [pptAssist.id, ...filler.slice(0, 4).map(c => c.id)],
  }).decks[0];
  const pptFinal = search({
    ...baseInput,
    goal: "final_high",
    owned: Object.fromEntries([pptAssist, ...filler.slice(0, 4)].map(c => [c.id, c.max])),
    fixed: [pptAssist.id, ...filler.slice(0, 4).map(c => c.id)],
  }).decks[0];
  assert.equal(pptQual.axes[3], "選抜リソース");
  assert.ok(pptQual.own.find(c => c.id === pptAssist.id).effects.some(r => r[2][3] > 0));
  assert.equal(pptFinal.axes[3], "第2属性");
  assert.ok(!pptFinal.axes.includes("選抜リソース"));

  // Goal switch changes Top-1 lineup in full scenario search
  const hifScen = {
    ...defaults, events: true,
    counts: {
      ...defaults.counts,
      audition: 3, item: 4, drink: 4, delete: 2, change: 1, customize: 2, shop: 2, buy: 2,
      activity: 3, present: 3, school: 2, normalLesson: 2, spDeck20: 2, cardGet: 12, cardUpgrade: 4,
    },
  };
  const fullQual = search({ ...toInput(initialProfile()), idolId: idol.id, training: 6, awakening: 2, goal: "qualifier_stable", owned: allOwned, fixed: [], helperPool: allOwned, scenario: hifScen });
  const fullFin = search({ ...toInput(initialProfile()), idolId: idol.id, training: 6, awakening: 2, goal: "final_high", owned: allOwned, fixed: [], helperPool: allOwned, scenario: hifScen });
  const setOf = d => [...d.own.map(c => c.id), d.helper.id].sort().join("/");
  assert.notEqual(setOf(fullQual.decks[0]), setOf(fullFin.decks[0]), "目標切替（選抜安定 vs 本戦高評価）で1位編成が変わる");
});

test("旧6要素マスターでもDa・ViのSP効果を正しい属性で採点する", () => {
  const pool = Array.from({ length: 6 }, (_, i) => ({
    id: "test" + i, plan: "any", type: "Da", caps: [1, 2, 3, 4, 5], max: 5,
    changes: i ? [] : [[1, "sp", [1, 10, 2, 20, 3, 30]]], modifiers: [],
  }));
  for (const main of [1, 2]) {
    const idol = { id: "test-idol", main, plan: "logic", trainingMax: 6, awakeningMax: 4, training: [], awakening: [] };
    installPersonal({ version: "old", images: {}, cards: pool, idols: [idol] });
    const fixed = pool.slice(0, 5).map(c => c.id);
    const input = { ...toInput(initialProfile()), training: 0, awakening: 0, fixed,
      owned: Object.fromEntries(fixed.map(id => [id, 1])), helperPool: { test5: 1 } };
    assert.deepEqual(search(input).decks[0].after, [main + 1, (main + 1) * 10, 0, 0]);
  }
});
