import { cardFor, catalog, eligible, forIdol, personal, idolFor, inRange, version, type Change } from "./catalog.ts";
import { deckClaims, correction } from "./knowledge.ts";
import { extraEffects, scoring, validScenario } from "./scenario.ts";
import { bestTeams } from "./partial.ts";
import type { Input } from "./profile.ts";

export function active(rows: Change[], level: number) {
  const slots = new Map<string, Change>();
  for (const row of rows) {
    const [min, slot] = row;
    if (min <= level && min >= (slots.get(slot)?.[0] ?? 0)) slots.set(slot, row);
  }
  return [...slots.values()];
}

function sum(rows: Change[], targets: number[]) {
  return targets.map((_, i) => rows.reduce((total, row) => total + (row[2][i] ?? 0), 0));
}

function evaluate(input: Input, rows: Change[], level: number) {
  return forIdol(active(rows, level), input.idolId).filter(row => row[2].some(Boolean));
}

function support(input: Input, id: string, level: number) {
  const card = cardFor(id);
  const rows = evaluate(input,card.changes,level);
  if (input.scenario) rows.push(...extraEffects(card.modifiers,level,idolFor(input.idolId).main!,input.scenario));
  return rows;
}

function score(input: Input, ids: string[], helper: string) {
  const idol = idolFor(input.idolId);
  const { axes, targets, weights } = scoring(input.goal,input.scenario,input.legacy);
  const training = evaluate(input, idol.training, input.training!);
  const awakening = evaluate(input, idol.awakening, input.awakening!);
  const own = ids.map(id => ({ id, level: input.owned[id], effects: support(input,id,input.owned[id]) }));
  const level = input.helperPool[helper];
  const effects = support(input,helper,level);
  const base = [...training, ...awakening, ...own.flatMap(item => item.effects)];
  const before = sum(base,targets);
  const after = sum([...base, ...effects],targets);
  const points = targets.map((cap, i) =>
    weights[i] * Math.min(cap, Math.max(0, after[i])) / cap);
  const basic = points.reduce((total, p) => total + p, 0);
  const claims = deckClaims(input,ids,helper);
  const bonus = correction(input,claims);
  return {
    axes, targets, weights, claims,
    own, helper: { id: helper, level, effects }, training, awakening,
    before, after, points, basic, bonus, total: basic+bonus, gap: 0,
    unevaluated: personal ? [input.scenario ? "回数・条件が不明な効果" : "体力・イベント・条件付き効果","プラン相性","H.I.F固有"] : [],
    masterVersion: version, knowledgeVersion: input.knowledge?.version ?? 0,
    logicVersion: !input.legacy ? "hif-0.6.0" : input.scenario ? "scenario-1" : personal ? "sp-probe-1" : "synthetic-1",
  };
}
export type Deck = ReturnType<typeof score>;

function* combinations(pool: string[], count: number, start = 0): Generator<string[]> {
  if (!count) {
    yield [];
    return;
  }
  for (let i = start; i <= pool.length - count; i++) {
    for (const tail of combinations(pool, count - 1, i + 1)) yield [pool[i], ...tail];
  }
}

function compare(a: Deck, b: Deck) {
  const points = b.total - a.total || b.basic - a.basic;
  if (points) return points;
  const ids = (deck: Deck) => [...deck.own.map(c => c.id), deck.helper.id].join("\0");
  return ids(a) < ids(b) ? -1 : ids(a) === ids(b) ? 0 : 1;
}

export const errors = {
  INVALID_SCENARIO: "試算条件と目標値を確認してください。",
  INVALID_STAGE: "特訓と才能開花を両方選択してください。0段階も指定できます。",
  INVALID_BREAK: "上限解放とLvが一致しません。上限解放を見直すかLvを下げてください。",
  INVALID_LEVEL: "カードのLvを1から個別の上限までの整数で入力してください。",
  FIXED_EXCLUDED: "同じサポカを固定・除外しています。手持ちで設定を変更してください。",
  DUPLICATE_CARD: "同じサポカが重複しています。固定を外すか、助っ人を変更してください。",
  PLAN_MISMATCH: "プランに合わない固定カードか助っ人があります。固定または指定を解除してください。",
  INVALID_FIXED: "固定は所持しているサポカから5枚まで選べます。",
  INSUFFICIENT_OWNED: "自前のサポカが不足しています。",
  NO_HELPER: "助っ人候補がありません。除外を解除するか、自前と重ならない同プランの候補に広げてください。",
  UNKNOWN_ID: "未対応のカードまたはPアイドルです。",
};
export type Result = { error?: keyof typeof errors; missing?: number; decks: Deck[]; count: number };

export function search(input: Input): Result {
  const { idolId, training, awakening, fixed, owned, excludeOwned, excludeHelpers, helperId, helperPool } = input;
  const fail = (error: keyof typeof errors, missing?: number): Result => ({ error, missing, decks: [], count: 0 });
  const idol = idolFor(idolId);
  if (input.scenario && (!personal || !validScenario(input.scenario))) return fail("INVALID_SCENARIO");
  if (!idol || [...fixed, ...excludeOwned, ...excludeHelpers, ...(helperId ? [helperId] : [])]
    .some(id => !catalog.has(id))) return fail("UNKNOWN_ID");
  if (!inRange(training, 0, idol.trainingMax) || !inRange(awakening, 0, idol.awakeningMax))
    return fail("INVALID_STAGE");
  for (const [id, level] of [...Object.entries(owned), ...Object.entries(helperPool)]) {
    if (!catalog.has(id) || !inRange(level, 1, cardFor(id).max)) return fail("INVALID_LEVEL");
  }
  for (const [limits,levels] of [[input.ownedBreaks,owned],[input.helperBreaks,helperPool]] as const) {
    for (const [id,n] of Object.entries(limits ?? {})) {
      if (n !== undefined && (!catalog.has(id) || !inRange(n,0,4) || levels[id] > cardFor(id).caps[n]))
        return fail("INVALID_BREAK");
    }
  }
  const allowed = (id: string) => eligible(cardFor(id), idolId);
  if (fixed.length > 5 || fixed.some(id => !owned[id])) return fail("INVALID_FIXED");
  if (new Set(fixed).size !== fixed.length || (helperId && fixed.includes(helperId))) return fail("DUPLICATE_CARD");
  if (fixed.some(id => excludeOwned.includes(id))) return fail("FIXED_EXCLUDED");
  if (fixed.some(id => !allowed(id)) || (helperId && !allowed(helperId))) return fail("PLAN_MISMATCH");
  const pool = Object.keys(owned).filter(id =>
    allowed(id) && !fixed.includes(id) && !excludeOwned.includes(id) && id !== helperId);
  const needed = 5 - fixed.length;
  if (pool.length < needed) return fail("INSUFFICIENT_OWNED", needed - pool.length);
  const helpers = Object.keys(helperPool).filter(id =>
    (!helperId || helperId === id) && allowed(id) && !excludeHelpers.includes(id));
  const decks: Deck[] = [];
  let count = 0;
  if (personal && needed > 0) {
    const { targets, weights } = scoring(input.goal,input.scenario,input.legacy);
    const pairIds = new Set(input.legacy || input.knowledge?.master !== version ? [] :
      input.knowledge?.rules.flatMap(r =>
        r.partner && r.status === "approved" && r.modeId === "hif" && r.goal === input.goal &&
        r.planId === idol.plan && (r.idolId === undefined || r.idolId === idolId) &&
        (r.minTraining === undefined || training >= r.minTraining) &&
        (r.minAwakening === undefined || awakening >= r.minAwakening)
          ? [r.cardId,r.partner.cardId] : []));
    const pairs = pairIds.size ? {
      members: pairIds,
      score: (ids: string[], helper: string) => correction(input,deckClaims(input,[...fixed,...ids],helper)),
    } : undefined;
    const single = (id: string, slot: "owned" | "helper") =>
      deckClaims(input,slot === "owned" ? [id] : [],slot === "helper" ? id : undefined)
        .reduce((n,c) => n+c.delta,0);
    const baseBonus = fixed.reduce((n,id) => n+single(id,"owned"),0);
    const base = sum([
      ...evaluate(input,idol.training,training), ...evaluate(input,idol.awakening,awakening),
      ...fixed.flatMap(id => support(input,id,owned[id])),
    ],targets);
    const choices = [...new Set([...pool, ...helpers])].sort().filter(id => !fixed.includes(id)).map(id => {
      const metrics = (level: number) => sum(support(input,id,level),targets);
      const ownOk = pool.includes(id), helperOk = helpers.includes(id);
      return { id,
        ownBonus: ownOk ? single(id,"owned") : 0,
        helperBonus: helperOk ? single(id,"helper") : 0,
        own: ownOk ? metrics(owned[id]) : undefined,
        helper: helperOk ? metrics(helperPool[id]) : undefined };
    });
    const best = bestTeams(choices, needed, base, targets, weights, baseBonus, pairs, !!input.legacy);
    count = best.count;
    for (const { ids, helper } of best.top) decks.push(score(input,[...fixed,...ids].sort(),helper));
  } else for (const rest of combinations(pool, needed)) {
    const ids = [...fixed, ...rest].sort();
    for (const helper of helpers) {
      if (ids.includes(helper)) continue;
      count++;
      decks.push(score(input, ids, helper));
      decks.sort(compare);
      if (decks.length > 3) decks.pop();
    }
  }
  if (!count) return fail("NO_HELPER");
  for (const deck of decks) deck.gap = deck.total - decks[0].total;
  return { decks, count };
}
