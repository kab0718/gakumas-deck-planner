import { cardFor, catalog, eligible, forIdol, personal, idolFor, inRange, version, type Change, type Goal } from "./catalog.ts";
import { applicability, deckClaims, correction } from "./knowledge.ts";
import { extraEffects, growthGain, scoring, secondNormalValue, secondSpMultiplier, secondSpRateGain, spMultiplier, validScenario } from "./scenario.ts";
import { bestTeams, rawUtility, scoreDifference } from "./partial.ts";
import type { Input } from "./profile.ts";

const typeLabels = ["Vo", "Da", "Vi"];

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

function projectPersonal(input: Input, activeRows: Change[]) {
  const idol = idolFor(input.idolId);
  const main = idol.main!;
  const second = idol.second;
  const isFinal = input.goal === "final_high";
  const rows: Change[] = [];

  if (input.scenario) {
    const spCount = spMultiplier(input.scenario);
    const secSpCount = secondSpMultiplier(input.scenario);
    for (const [lv, slot, vec] of activeRows) {
      const mGain = vec[main * 3] ?? 0;
      const mSp = vec[main * 3 + 1] ?? 0;
      const mGrowth = vec[main * 3 + 2] ?? 0;
      if (mGain) rows.push([lv, "SP終了×" + spCount, [mGain * spCount, 0, 0, 0]]);
      if (mSp) rows.push([lv, slot, [0, mSp, 0, 0]]);
      if (mGrowth) {
        const gain = growthGain(mGrowth, spCount);
        if (gain) rows.push([lv, "レッスンボーナス×" + spCount, [gain, 0, 0, 0]]);
      }
      if (isFinal) {
        if (second !== undefined) {
          const sGain = vec[second * 3] ?? 0;
          const sSp = vec[second * 3 + 1] ?? 0;
          const sGrowth = vec[second * 3 + 2] ?? 0;
          if (sGain) rows.push([lv, "第2SP終了×" + secSpCount, [0, 0, 0, sGain * secSpCount]]);
          if (sGrowth) {
            const gain = growthGain(sGrowth, secSpCount);
            if (gain) rows.push([lv, "第2レッスンボーナス×" + secSpCount, [0, 0, 0, gain]]);
          }
          if (sSp) {
            const gain = secondSpRateGain(sSp);
            if (gain) rows.push([lv, "第2SP補正", [0, 0, 0, gain]]);
          }
        }
      } else {
        const ppt = (vec[9] ?? 0) + (vec[10 + main] ?? 0);
        if (ppt) rows.push([lv, "選抜リソース", [0, 0, 0, ppt]]);
      }
    }
    return rows;
  }

  // Normal mode (SP only, hif-0.6.3 4-axis goal split)
  for (const [lv, slot, vec] of activeRows) {
    const mGain = vec[main * 3] ?? 0;
    const mSp = vec[main * 3 + 1] ?? 0;
    const mGrowth = vec[main * 3 + 2] ?? 0;
    let fourth = 0;
    if (isFinal) {
      if (second !== undefined) {
        fourth = secondNormalValue(vec[second * 3] ?? 0, vec[second * 3 + 1] ?? 0, vec[second * 3 + 2] ?? 0);
      }
    } else {
      fourth = (vec[9] ?? 0) + (vec[10 + main] ?? 0);
    }
    const out = [mGain, mSp, mGrowth, fourth];
    if (out.some(Boolean)) rows.push([lv, slot, out]);
  }
  return rows;
}

function projectLegacy(input: Input, rawRows: Change[]) {
  if (input.scenario) {
    const spCount = spMultiplier(input.scenario);
    const rows: Change[] = [];
    for (const [lv, slot, vec] of rawRows) {
      if (vec[0]) rows.push([lv, "SP終了×" + spCount, [vec[0] * spCount, 0]]);
      if (vec[1]) rows.push([lv, slot, [0, vec[1]]]);
      if (vec[2]) {
        const gain = growthGain(vec[2], spCount);
        if (gain) rows.push([lv, "レッスンボーナス×" + spCount, [gain, 0]]);
      }
    }
    return rows;
  }
  if (personal) {
    return rawRows
      .map(([lv, slot, vec]): Change => [lv, slot, vec.slice(0, 2)])
      .filter(row => row[2].some(Boolean));
  }
  return rawRows;
}

function evaluate(input: Input, rows: Change[], level: number) {
  const act = active(rows, level);
  if (!personal) return act.filter(row => row[2].some(Boolean));
  if (input.legacy) return projectLegacy(input, forIdol(act, input.idolId).filter(row => row[2].some(Boolean)));
  // Pre-growth snapshots have two fields per attribute, not three.
  return projectPersonal(input, act.map(([lv, slot, v]): Change => [
    lv, slot, v.length === 6 ? [v[0], v[1], 0, v[2], v[3], 0, v[4], v[5], 0] : v,
  ]));
}

function support(input: Input, id: string, level: number) {
  const card = cardFor(id);
  const rows = evaluate(input, card.changes, level);
  if (input.scenario) {
    const idol = idolFor(input.idolId);
    rows.push(...extraEffects(card.modifiers, level, idol.main!, input.scenario, {
      goal: input.goal, second: idol.second, plan: idol.plan, focusKey: idol.focusKey, legacy: input.legacy,
    }));
  }
  return rows;
}

function cardAlign(id: string, main?: number, second?: number, goal?: Goal) {
  if (main === undefined) return 0;
  const type = cardFor(id).type;
  if (type === typeLabels[main]) return 2;
  if (type === "アシスト") return 1;
  if (goal === "final_high" && second !== undefined && type === typeLabels[second]) return 1;
  return 0;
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
  const align = personal ? [...ids, helper].reduce((n, id) => n + cardAlign(id, idol.main, idol.second, input.goal), 0) : 0;
  const raw = personal
    ? rawUtility(after, targets, weights)
    : targets.reduce((total, cap, i) => total + weights[i] * Math.max(0, after[i]) / cap, 0);
  return {
    axes, targets, weights, claims,
    own, helper: { id: helper, level, effects }, training, awakening,
    before, after, points, basic, bonus, total: basic+bonus, gap: 0,
    align, raw,
    unevaluated: personal
      ? (input.scenario
        ? ["固有Pアイテム/カード（攻略ルールで反映）", "イベント強化倍率（実機確認待ち）"]
        : ["体力・行動・プラン相性", "固有Pアイテム/カード（攻略ルールで反映）", "イベント強化倍率（実機確認待ち）"])
      : [],
    masterVersion: version, knowledgeVersion: input.knowledge?.version ?? 0,
    logicVersion: !input.legacy ? "hif-0.6.3" : input.scenario ? "scenario-1" : personal ? "sp-probe-1" : "synthetic-1",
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

export function compareDecks(a: Deck, b: Deck, legacy = false) {
  const points = legacy ? b.total - a.total || b.basic - a.basic
    : scoreDifference(b.total, a.total) || scoreDifference(b.basic, a.basic);
  if (points) return points;
  if (!legacy) {
    const tie = b.align - a.align || scoreDifference(b.raw, a.raw);
    if (tie) return tie;
  }
  const ids = (deck: Deck) => [...deck.own.map(c => c.id), deck.helper.id].join("\0");
  return ids(a) < ids(b) ? -1 : ids(a) === ids(b) ? 0 : 1;
}

const deckSetKey = (deck: Deck) => [...deck.own.map(c => c.id), deck.helper.id].sort().join("\0");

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
  const dedup = !input.legacy && needed > 0;
  if (personal && needed > 0) {
    const { targets, weights } = scoring(input.goal,input.scenario,input.legacy);
    const pairIds = new Set(input.legacy || input.knowledge?.master !== version ? [] :
      input.knowledge?.rules.flatMap(r =>
        r.partner && r.status === "approved" && r.modeId === "hif" && r.goal === input.goal &&
        (r.planId === "any" || r.planId === idol.plan) && (r.idolId === undefined || r.idolId === idolId) &&
        (r.minTraining === undefined || training >= r.minTraining) &&
        (r.minAwakening === undefined || awakening >= r.minAwakening) &&
        applicability(r, input).applies
          ? [r.cardId,r.partner.cardId] : []));
    const maxPairBonus = input.knowledge?.rules.filter(r =>
      r.status === "approved" && r.direction === "recommend" && applicability(r, input).applies).length ?? 0;
    const pairs = pairIds.size ? {
      members: pairIds,
      score: (ids: string[], helper: string) => correction(input,deckClaims(input,[...fixed,...ids],helper)),
      maxBonus: maxPairBonus,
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
      return { id, align: cardAlign(id, idol.main, idol.second, input.goal),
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
      const candidate = score(input, ids, helper);
      if (dedup) {
        const key = deckSetKey(candidate);
        const dup = decks.findIndex(d => deckSetKey(d) === key);
        if (dup !== -1) {
          if (compareDecks(candidate, decks[dup], !!input.legacy) >= 0) continue;
          decks.splice(dup, 1);
        }
      }
      decks.push(candidate);
      decks.sort((a, b) => compareDecks(a, b, !!input.legacy));
      if (decks.length > 3) decks.pop();
    }
  }
  if (!count) return fail("NO_HELPER");
  for (const deck of decks) deck.gap = input.legacy ? deck.total - decks[0].total : scoreDifference(deck.total, decks[0].total);
  return { decks, count };
}
