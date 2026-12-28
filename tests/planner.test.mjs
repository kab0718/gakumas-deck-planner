import test from "node:test";
import assert from "node:assert/strict";
import fixture from "../fixtures/hif-v1.json" with { type: "json" };
import { active, search } from "../src/planner.ts";
import { decode, load, sample, save, storageKey, toInput } from "../src/profile.ts";

for (const scenario of fixture.cases) {
  test(scenario.id, () => {
    const input = { legacy:true, ...fixture.input, ...scenario.set };
    const result = search(input);
    assert.equal(result.error, scenario.error);
    if (scenario.best) {
      const [deck] = result.decks;
      assert.equal(result.count, scenario.validDecks);
      assert.deepEqual([deck.own.map(c => c.id).join(""), deck.helper.id, deck.total], scenario.best);
    } else if (scenario.top) {
      assert.deepEqual(result.decks.map(d => [d.helper.id, d.total]), scenario.top);
    }
  });
}

test("初期例と同じ自前で全助っ人を比較し、上位3種類を返す", () => {
  const p = sample();
  const [deck] = search({...toInput(p),legacy:true}).decks;
  assert.deepEqual(deck.before, [60,400,12,6,4]);
  assert.deepEqual(deck.points, [15,22.5,15,9,4]);
  assert.equal(deck.total, 65.5);
  p.lastSelection.samplePool = false;
  const result = search(toInput(p));
  assert.equal(result.count, 4);
  assert.equal(new Set(result.decks.map(d => d.helper.id)).size, 3);
  assert.equal(result.decks[0].helper.id, "F");
  assert.equal(result.decks[0].helper.level, 60);
  assert.equal(p.owned.F.level, 40);
  assert.deepEqual(result, search(toInput(p)));
  p.lastSelection.excludeHelpers = ["F"];
  assert.deepEqual(search({...toInput(p),legacy:true}).decks[0], deck);
});

test("指定助っ人を自前候補から外し、重複・未所持・プラン違反を検知する", () => {
  const input = toInput(sample());
  const searchWith = patch => search({ ...input, ...patch });
  assert.equal(searchWith({ fixed: ["A","A"] }).error, "DUPLICATE_CARD");
  assert.equal(searchWith({ fixed: ["X"] }).error, "INVALID_FIXED");
  assert.equal(searchWith({ fixed: ["X"], owned: { ...input.owned, X: 1 } }).error, "PLAN_MISMATCH");
  assert.equal(searchWith({ fixed: [], helperId: "F", helperPool: { F: 60 } }).count, 1);
  assert.equal(searchWith({ fixed: [], excludeOwned: ["A","B"] }).missing, 1);
});

test("同一枠だけを更新し、段階順に依存しない", () => {
  assert.deepEqual(active([[6,"a",[4]], [2,"a",[1]], [3,"b",[2]]], 6), [[6,"a",[4]], [3,"b",[2]]]);
});

test("同じ人物の別ID、未設定と0、各プランの保存・再読み込み", () => {
  const data = new Map();
  const store = { getItem: key => data.get(key) ?? null, setItem: (k,v) => data.set(k,v) };
  const p = load(store);
  p.idolStates["demo-logic"] = { training: 6, awakening: 3 };
  p.idolStates["demo-anomaly"] = { training: null, awakening: 0 };
  p.lastSelection.idolId = "demo-anomaly";
  save(store, p);
  assert.deepEqual(load(store), p);
  assert.equal(search(toInput(load(store))).error, "INVALID_STAGE");
  const old = data.get(storageKey);
  assert.throws(() => save({ setItem() { throw Error("quota"); } }, sample()), /quota/);
  assert.equal(data.get(storageKey), old);
  data.set(storageKey, "{");
  assert.throws(() => load(store));
  assert.equal(data.get(storageKey), "{");
});

test("未知ID、重複、欠損、上限超過や小数の保存を拒否する", () => {
  for (const change of [
    p => p.schemaVersion++, p => p.masterVersion = "unknown",
    p => p.owned.bad = {level:1}, p => p.lastSelection.fixed = ["A","A"],
    p => delete p.idolStates["demo-sense"].training, p => p.owned.A.level = 41.5,
    p => p.owned.A = {level:41,limitBreak:0}, p => p.owned.A.level = 0,
    p => p.lastSelection.helperLevels.H1 = 51, p => p.owned.B.level = 51,
    p => p.lastSelection.excludeHelpers = ["unknown"], p => p.lastSelection.goal = "bad",
  ]) {
    const p = sample();
    change(p);
    assert.throws(() => decode(JSON.stringify(p)));
    let written = false;
    assert.throws(() => save({ setItem() { written = true; } }, p));
    assert.equal(written, false);
  }
  const p = sample();
  p.owned.A.level = 60;
  assert.deepEqual(decode(JSON.stringify(p)).owned.A, { level: 60 });
});

test("3プランで自前と助っ人にプラン制限を反映する", () => {
  for (const id of ["demo-sense","demo-logic","demo-anomaly"]) {
    const p = sample();
    p.lastSelection = { ...p.lastSelection, fixed: [], samplePool: false, idolId: id };
    p.idolStates[id] = { training: 2, awakening: 0 };
    p.owned.H3 = { level: 20 };
    const out = search(toInput(p));
    assert.ok(out.count > 0);
    if (id !== "demo-sense") assert.ok(out.decks.every(d => d.own.every(c => !["A","F"].includes(c.id))));
  }
});

test("全探索から選んだ5枚を復元しても、元の固定枠のみで組み直せる", () => {
  const p = sample();
  p.lastSelection.fixed = ["B"];
  const best = search(toInput(p)).decks[0];
  p.lastSelection.comparedTeam = best.own.map(c => c.id);
  const restored = decode(JSON.stringify(p));
  assert.deepEqual(toInput(restored).fixed, best.own.map(c => c.id));
  assert.deepEqual(search(toInput(restored)).decks[0], best);
  delete restored.lastSelection.comparedTeam;
  restored.lastSelection.helperId = best.helper.id;
  assert.deepEqual(toInput(restored).fixed, ["B"]);
  assert.equal(search(toInput(restored)).count, 5);
  for (const team of [["B"], ["A","C","D","E","F"], ["B","B","C","D","F"], ["B","C","D","E","H1"]]) {
    p.lastSelection.comparedTeam = team;
    assert.throws(() => decode(JSON.stringify(p)));
  }
});
