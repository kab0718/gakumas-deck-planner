import test from "node:test";
import assert from "node:assert/strict";
import {
  applyLimitBreakChange,
  detectConfusableCards,
  filterAndSortCards,
  maxLevelFor,
  normalizeSearchText,
  orderedRarities,
  orderedTypes,
  parseLevelInput,
  pruneExpandedCards,
  quickLevelsFor,
  shortCardId,
  stepLevel,
  summarizeCardTraits,
  tokenizeQuery,
  typeTone,
  updateExpandedCards,
} from "../src/inventory-helpers.ts";
import { decode, helperBreakChange, load, sample, save, toInput } from "../src/profile.ts";

const card = (overrides) => ({
  id: "demo-1",
  name: "架空カード",
  alias: "",
  type: "Vo",
  rarity: "SSR",
  plan: "sense",
  caps: [40, 45, 50, 55, 60],
  max: 60,
  changes: [],
  modifiers: [],
  ...overrides,
});

test("検索テキストの正規化でカタカナ・全角半角・記号・空白の表記ゆれを吸収する", () => {
  assert.equal(normalizeSearchText("きらめく♪瞬間！"), normalizeSearchText("キラメク瞬間"));
  assert.equal(normalizeSearchText("ﾘｽﾞﾑ〜に乗って…"), normalizeSearchText("りずむに乗って"));
  assert.equal(normalizeSearchText("ＡＢＣ　１２３"), "abc123");
  assert.equal(normalizeSearchText("「放課後・ステップ」☆×♡"), normalizeSearchText("放課後すてっぷ"));
  assert.equal(normalizeSearchText("demo_card-3-0042"), "democard30042");
  assert.deepEqual(tokenizeQuery("  SSR　Vo  朝の合図  "), ["SSR", "Vo", "朝の合図"]);
});

test("複数キーワードAND・属性検索・記号単体検索・関連度順・並び順が機能する", () => {
  const list = [
    card({ id: "demo_card-3-0010", name: "朝の合図！", alias: "あさのあいず", rarity: "SSR", type: "Vo", plan: "sense" }),
    card({ id: "demo_card-2-0020", name: "軽やかな♪ステップ", alias: "かろやかなすてっぷ", rarity: "SR", type: "Da", plan: "any", caps: [30, 35, 40, 45, 50], max: 50 }),
    card({ id: "demo_card-1-0030", name: "光のリボン", alias: "ひかりのりぼん", rarity: "R", type: "Vi", plan: "logic", caps: [20, 25, 30, 35, 40], max: 40 }),
    card({ id: "demo_card-3-0042", name: "午後のアシストメモ", alias: "", rarity: "SSR", type: "アシスト", plan: "anomaly" }),
  ];
  const owned = { "demo_card-1-0030": { level: 20 } };
  const run = (patch) => filterAndSortCards(list, owned, {
    query: "", rarity: "", type: "", plan: "", status: "", sort: "default", ...patch,
  }).map(c => c.id);

  // 記号やカタカナ/ひらがなの違いを吸収
  assert.deepEqual(run({ query: "あさのあいず" }), ["demo_card-3-0010"]);
  assert.deepEqual(run({ query: "軽やかなすてっぷ" }), ["demo_card-2-0020"]);
  assert.deepEqual(run({ query: "ﾋｶﾘﾉﾘﾎﾞﾝ" }), ["demo_card-1-0030"]);

  // スペース区切りAND + 属性検索（レアリティ・タイプ・プラン・短縮ID）
  assert.deepEqual(run({ query: "SSR Vo" }), ["demo_card-3-0010"]);
  assert.deepEqual(run({ query: "センス ボーカル" }), ["demo_card-3-0010"]);
  assert.deepEqual(run({ query: "全プラン だんす" }), ["demo_card-2-0020"]);
  assert.deepEqual(run({ query: "アノマリー あしすと" }), ["demo_card-3-0042"]);
  assert.deepEqual(run({ query: "#3-0042" }), ["demo_card-3-0042"]);
  assert.deepEqual(run({ query: "0042" }), ["demo_card-3-0042"]);
  assert.deepEqual(run({ query: "demo_card-3-0042" }), ["demo_card-3-0042"]);

  assert.deepEqual(run({ query: "demo_card-3-004" }), ["demo_card-3-0042"]);

  // 記号単体検索のフォールバック
  assert.deepEqual(run({ query: "♪" }), ["demo_card-2-0020"]);

  // 短縮英字の誤ヒット防止（"r" が SR/SSR や ID 接頭辞にマッチしない、"a" が Da や ID 接頭辞にマッチしない）
  assert.deepEqual(run({ query: "r" }), ["demo_card-1-0030"]);
  assert.deepEqual(run({ query: "a" }), []);
  assert.deepEqual(run({ query: "c" }), []);

  // フィルタ併用と並び順
  assert.deepEqual(run({ rarity: "SSR", status: "other" }), ["demo_card-3-0010", "demo_card-3-0042"]);
  assert.deepEqual(run({ sort: "owned_first" })[0], "demo_card-1-0030");
  assert.deepEqual(orderedRarities(list), ["SSR", "SR", "R"]);
  assert.deepEqual(orderedTypes(list), ["Vo", "Da", "Vi", "アシスト"]);

  // 関連度順（完全一致・前方一致が部分一致より先に出る）
  const ranked = filterAndSortCards([
    card({ id: "sub", name: "明日の光のリボン", alias: "" }),
    card({ id: "prefix", name: "光のリボンと風", alias: "" }),
    card({ id: "exact", name: "光のリボン", alias: "" }),
  ], {}, { query: "光のリボン", rarity: "", type: "", plan: "", status: "" }).map(c => c.id);
  assert.deepEqual(ranked, ["exact", "prefix", "sub"]);
});

test("同名・類似名の候補を検出し、画像なしでも短縮IDと効果タグで区別できる", () => {
  const list = [
    card({ id: "demo_card-3-0001", name: "朝焼けのステップ！", rarity: "SSR", type: "Vo", plan: "sense" }),
    card({ id: "demo_card-2-0002", name: "朝焼けのステップ", rarity: "SR", type: "Da", plan: "logic" }),
    card({ id: "demo_card-3-0003", name: "放課後のメロディ", rarity: "SSR", type: "Vi", plan: "any" }),
    card({ id: "demo_card-3-0004", name: "放課後のメロディ・夏", rarity: "SSR", type: "Vi", plan: "any" }),
    card({ id: "demo_card-1-0005", name: "まったく別の名前", rarity: "R", type: "Vo", plan: "any" }),
  ];

  const confusable = detectConfusableCards(list);
  assert.deepEqual(confusable.get("demo_card-3-0001"), { kind: "same", peerIds: ["demo_card-2-0002"] });
  assert.deepEqual(confusable.get("demo_card-2-0002"), { kind: "same", peerIds: ["demo_card-3-0001"] });
  assert.deepEqual(confusable.get("demo_card-3-0003"), { kind: "similar", peerIds: ["demo_card-3-0004"] });
  assert.deepEqual(confusable.get("demo_card-3-0004"), { kind: "similar", peerIds: ["demo_card-3-0003"] });
  assert.equal(confusable.get("demo_card-1-0005"), undefined);

  assert.equal(shortCardId("demo_card-3-0003"), "3-0003");
  assert.equal(shortCardId("H1"), "H1");
  assert.equal(typeTone("Vo"), "vo");
  assert.equal(typeTone("Da"), "da");
  assert.equal(typeTone("Vi"), "vi");
  assert.equal(typeTone("アシスト"), "assist");

  assert.deepEqual(
    summarizeCardTraits(card({ changes: [[1, "0", [0, 0, 10, 0, 0, 80]]] })),
    ["SP率", "SP終了"],
  );
  // 9軸（個人データ形式）および5軸（検証サンプル形式）の効果タグ要約
  assert.deepEqual(
    summarizeCardTraits(card({
      changes: [[1, "0", [10, 100, 0, 0, 0, 0, 0, 0, 0]], [30, "1", [0, 0, 50, 0, 0, 0, 0, 0, 0]]],
      modifiers: [[1, "0", "sp_vo", -1, [0, 0, 0, 5]]],
    })),
    ["SP率", "SP終了", "レッスン+"],
  );
  assert.deepEqual(
    summarizeCardTraits(card({
      changes: [[1, "main", [10, 80, 4, 0, 0]]],
      modifiers: [],
    })),
    ["SP補正", "パラメータ", "体力"],
  );
});

test("Lv入力の全角正規化・範囲検査・クイックプリセット・上限解放連動・再読み込み保持を検証する", () => {
  const ssr = card({ caps: [40, 45, 50, 55, 60], max: 60 });
  const sr = card({ caps: [30, 35, 40, 45, 50], max: 50 });

  assert.equal(parseLevelInput("50", 60), 50);
  assert.equal(parseLevelInput(" ５０ ", 60), 50);
  assert.equal(parseLevelInput("", 60), null);
  assert.equal(parseLevelInput("0", 60), null);
  assert.equal(parseLevelInput("61", 60), null);
  assert.equal(parseLevelInput("40.5", 60), null);
  assert.equal(parseLevelInput("-5", 60), null);
  assert.equal(parseLevelInput("50a", 60), null);

  assert.equal(maxLevelFor(ssr, undefined), 60);
  assert.equal(maxLevelFor(ssr, 2), 50);
  assert.deepEqual(quickLevelsFor(ssr, undefined), [1, 40, 45, 50, 55, 60]);
  assert.deepEqual(quickLevelsFor(ssr, 2), [1, 40, 45, 50]);
  assert.deepEqual(quickLevelsFor(sr, 0), [1, 30]);

  assert.equal(stepLevel(1, -1, 60), 1);
  assert.equal(stepLevel(30, 1, 60), 31);
  assert.equal(stepLevel(60, 1, 60), 60);

  // 上限解放を下げたときは現在Lvを上限に合わせて自動調整する
  assert.deepEqual(applyLimitBreakChange({ level: 60 }, ssr, 2), {
    next: { level: 50, limitBreak: 2 },
    adjusted: true,
  });
  assert.deepEqual(applyLimitBreakChange({ level: 40 }, ssr, 2), {
    next: { level: 40, limitBreak: 2 },
    adjusted: false,
  });

  // 即時登録→Lv更新→上限解放調整→保存→再読み込みで内容が残る
  const backing = new Map();
  const store = { getItem: k => backing.get(k) ?? null, setItem: (k, v) => backing.set(k, v) };
  const p = sample();
  p.owned.H1 = { level: 1 };
  save(store, p);
  assert.equal(load(store).owned.H1.level, 1);

  const clamped = applyLimitBreakChange({ level: 50 }, sr, 1);
  p.owned.H1 = clamped.next;
  save(store, p);
  assert.deepEqual(load(store).owned.H1, { level: 35, limitBreak: 1 });
});

test("所持カードを個別・一括で開閉しても絞り込み対象外の開閉状態は変わらない", () => {
  const initial = new Set(["A"]);
  const opened = updateExpandedCards(initial, ["B", "C"], true);
  assert.deepEqual(opened, new Set(["A", "B", "C"]));
  const closed = updateExpandedCards(opened, ["B"], false);
  assert.deepEqual(closed, new Set(["A", "C"]));
  assert.deepEqual(updateExpandedCards(closed, ["B", "C"], false), initial);
  assert.deepEqual(initial, new Set(["A"]));
  assert.equal(opened.size, 3);

  // 未所持になったカードID（一括登録の取り消しや同期削除など）は展開状態から除外する
  assert.equal(pruneExpandedCards(opened, { A: { level: 1 }, B: { level: 1 }, C: { level: 1 } }), opened);
  const pruned = pruneExpandedCards(opened, { A: { level: 1 }, C: { level: 1 } });
  assert.deepEqual(pruned, new Set(["A", "C"]));
  assert.deepEqual(opened, new Set(["A", "B", "C"]));
});

test("所持カードの0凸指定と未指定を区別して保存・復元し採点入力に渡す", () => {
  const sr = card({ caps: [30, 35, 40, 45, 50], max: 50 });
  const backing = new Map();
  const store = { getItem: k => backing.get(k) ?? null, setItem: (k, v) => backing.set(k, v) };
  const p = sample();
  p.owned.H1 = applyLimitBreakChange({ level: 30 }, sr, 0).next;
  save(store, p);
  const loadedZero = load(store);
  assert.equal(loadedZero.owned.H1.limitBreak, 0);
  assert.equal(toInput(loadedZero).ownedBreaks.H1, 0);

  p.owned.H1 = applyLimitBreakChange(loadedZero.owned.H1, sr, undefined).next;
  save(store, p);
  const loadedUnset = load(store);
  assert.equal(loadedUnset.owned.H1.limitBreak, undefined);
  assert.equal(toInput(loadedUnset).ownedBreaks.H1, undefined);
});

test("助っ人の上限解放を変更・解除しても表示Lvと他のカードの設定を保持する", () => {
  const profile = sample();
  const s = profile.lastSelection;
  assert.equal(s.helperBreaks, undefined);

  // 初期状態（helperBreaks未定義）から0凸設定→解除まで安全に更新できる
  const firstSet = helperBreakChange(s, "H1", 30, 0);
  assert.deepEqual(firstSet.helperBreaks, { H1: 0 });
  assert.equal(firstSet.helperLevels.H1, 30);
  assert.equal(s.helperBreaks, undefined);

  profile.owned.H1 = { level: 35, limitBreak: 1 };
  delete s.helperLevels.H1;
  s.helperBreaks = { H1: 0, H2: 4 };
  const level = toInput(profile).helperPool.H1;
  assert.equal(level, 30);

  const cleared = helperBreakChange(s, "H1", level, undefined);
  assert.deepEqual(cleared.helperBreaks, { H2: 4 });
  assert.deepEqual(s.helperBreaks, { H1: 0, H2: 4 });
  assert.equal(s.helperLevels.H1, undefined);
  Object.assign(s, cleared);
  const input = toInput(decode(JSON.stringify(profile)));
  assert.equal(input.helperPool.H1, 30);
  assert.equal(input.helperPool.H2, 60);
  assert.equal(input.helperBreaks.H1, undefined);
  assert.equal(input.owned.H1, 35);
  assert.equal(input.ownedBreaks.H1, 1);

  Object.assign(s, helperBreakChange(s, "H1", level, 0));
  assert.deepEqual(toInput(decode(JSON.stringify(profile))).helperBreaks, { H1: 0, H2: 4 });
});
