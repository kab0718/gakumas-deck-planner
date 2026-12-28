import { bonusFor } from "./knowledge.ts";

// The raw correction must survive until the end. A later caution can cancel a bonus.
// Process each card once, filling either an owned slot or the helper slot, never both.
type Choice = { own: string; helper: string; set: string; align: number; raw: number };
type State = { members: string; gain: number; sp: number; stamina: number; bonus: number; best: Choice[] };
type Metrics = { id: string; align?: number; own?: number[]; helper?: number[]; ownBonus?: number; helperBonus?: number };

function idOrder(a: Pick<Choice, "own" | "helper">, b: Pick<Choice, "own" | "helper">) {
  if (a.own !== b.own) return a.own < b.own ? -1 : 1;
  return a.helper < b.helper ? -1 : a.helper === b.helper ? 0 : 1;
}

function choose(n: number, k: number) {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let i = 1; i <= k; i++) result = result * (n - k + i) / i;
  return Math.round(result);
}

// The smallest possible nonzero score step is at least 1/(2000*800*100).
// Ignore floating-point addition noise before applying the tie-break rules.
export function scoreDifference(a: number, b: number) {
  return Math.abs(a - b) < 1e-12 ? 0 : a - b;
}

export function rawUtility(values: number[], caps: number[], weights: number[]) {
  const [maxGain, maxSp, maxStamina = 0] = caps;
  if (maxStamina) {
    return weights[0] * Math.max(0, values[0] ?? 0) * maxSp * maxStamina +
      weights[1] * Math.max(0, values[1] ?? 0) * maxGain * maxStamina +
      weights[2] * Math.max(0, values[2] ?? 0) * maxGain * maxSp;
  }
  return weights[0] * Math.max(0, values[0] ?? 0) * maxSp +
    weights[1] * Math.max(0, values[1] ?? 0) * maxGain;
}

export function bestTeams(cards: Metrics[], needed: number, base: number[], caps: number[], weights: number[], baseBonus = 0,
    pairs?: { members: Set<string>; score: (ids: string[], helper: string) => number },
    legacy = true) {
  const [maxGain,maxSp,maxStamina = 0] = caps;
  const dedup = !legacy;
  const order = legacy
    ? idOrder
    : (a: Choice, b: Choice) => b.align - a.align || b.raw - a.raw || idOrder(a, b);
  const rawDelta = (g: number, s: number, st: number) => maxStamina
    ? weights[0] * g * maxSp * maxStamina + weights[1] * s * maxGain * maxStamina + weights[2] * st * maxGain * maxSp
    : weights[0] * g * maxSp + weights[1] * s * maxGain;

  let ownCount = 0, helperCount = 0, bothCount = 0;
  for (const card of cards) {
    if (card.own) ownCount++;
    if (card.helper) helperCount++;
    if (card.own && card.helper) bothCount++;
  }
  const count = bothCount * choose(ownCount - 1, needed) + (helperCount - bothCount) * choose(ownCount, needed);
  if (!count) return { count: 0, top: [] };

  // Exact equivalence-class pruning: among non-pair cards with identical metrics,
  // bonus, and alignment (sorted by ID ascending), at most needed + 3 earliest IDs
  // can ever appear in the top 3 results.
  const keepLimit = needed + 3;
  const classCounts = new Map<string, number>();
  const activeCards: Metrics[] = [];
  for (const card of cards) {
    if (pairs?.members.has(card.id)) {
      activeCards.push(card);
      continue;
    }
    const sig = JSON.stringify([
      card.own ?? null, card.helper ?? null,
      card.own ? (card.ownBonus ?? 0) : 0, card.helper ? (card.helperBonus ?? 0) : 0,
      legacy ? 0 : (card.align ?? 0),
    ]);
    const seen = classCounts.get(sig) ?? 0;
    if (seen < keepLimit) {
      classCounts.set(sig, seen + 1);
      activeCards.push(card);
    }
  }

  let minBonus = baseBonus, maxBonus = baseBonus;
  for (const card of activeCards) {
    const ob = card.own ? (card.ownBonus ?? 0) : 0;
    const hb = card.helper ? (card.helperBonus ?? 0) : 0;
    minBonus += Math.min(0, ob, hb);
    maxBonus += Math.max(0, ob, hb);
  }
  const spStride = maxSp + 1;
  const staminaStride = maxStamina + 1;
  const bonusStride = maxBonus - minBonus + 1;
  // Even indexes have no helper, odd indexes have one. Descending order prevents reuse.
  const slots = Array.from({length: (needed+1)*2}, () => new Map<number | string,State>());
  slots[0].set(0, {
    members: "", gain: Math.min(maxGain, Math.max(0, base[0])),
    sp: Math.min(maxSp, Math.max(0, base[1])),
    stamina: Math.min(maxStamina, Math.max(0, base[2] ?? 0)),
    bonus: baseBonus,
    best: [{ own: "", helper: "", set: "", align: 0, raw: rawUtility(base, caps, weights) }],
  });
  function extend(state: State, target: Map<number | string,State>, id: string, dg: number, dsp: number, dst: number, dAlign: number, loan: boolean, adjustment: number) {
    const gain = Math.min(maxGain, state.gain + dg);
    const sp = Math.min(maxSp, state.sp + dsp);
    const stamina = Math.min(maxStamina, state.stamina + dst);
    const bonus = state.bonus + adjustment;
    const numeric = (((gain * spStride + sp) * staminaStride + stamina) * bonusStride) + (bonus - minBonus);
    // Prefixes that could complete different pairs must not share a top-three list.
    const members = pairs?.members.has(id) ? state.members + (loan ? "H" : "O") + id + "\0" : state.members;
    const key = members ? members + numeric : numeric;
    let bucket = target.get(key);
    if (!bucket) {
      bucket = { members, gain, sp, stamina, bonus, best: [] };
      target.set(key, bucket);
    }
    // Every future option is identical for prefixes in this bucket. Retain the best
    // three choices (distinct card sets when dedup is enabled).
    const best = bucket.best;
    const dRaw = legacy ? 0 : rawDelta(dg, dsp, dst);
    for (const c of state.best) {
      const nAlign = c.align + dAlign;
      const nRaw = c.raw + dRaw;
      if (best.length === 3) {
        const worst = best[2];
        if (!legacy) {
          if (nAlign < worst.align || (nAlign === worst.align && nRaw < worst.raw)) break;
        } else if (c.own > worst.own) break;
      }
      const own = loan ? c.own : c.own + id + "\0";
      const helper = loan ? id : c.helper;
      if (best.length === 3) {
        const worst = best[2];
        if (!legacy) {
          if (nAlign === worst.align && nRaw === worst.raw &&
              (own > worst.own || (own === worst.own && helper >= worst.helper))) break;
        } else if (own > worst.own || (own === worst.own && helper >= worst.helper)) break;
      }
      const set = dedup ? c.set + id + "\0" : "";
      const next: Choice = { own, helper, set, align: nAlign, raw: nRaw };
      if (dedup) {
        const dup = best.findIndex(item => item.set === set);
        if (dup !== -1) {
          if (order(next, best[dup]) >= 0) continue;
          best.splice(dup, 1);
        }
      }
      let pos = best.length;
      while (pos > 0 && order(next, best[pos - 1]) < 0) pos--;
      if (best.length < 3) best.splice(pos, 0, next);
      else {
        if (pos < 2) best[2] = best[1];
        if (pos < 1) best[1] = best[0];
        best[pos] = next;
      }
    }
  }
  const totalCards = activeCards.length;
  for (let idx = 0; idx < totalCards; idx++) {
    const card = activeCards[idx];
    const remaining = totalCards - idx;
    const own = card.own, helper = card.helper;
    const ownBonus = card.ownBonus ?? 0, helperBonus = card.helperBonus ?? 0;
    const dAlign = legacy ? 0 : (card.align ?? 0);
    const og = own ? own[0] : 0, osp = own ? own[1] : 0, ost = own ? (own[2] ?? 0) : 0;
    const hg = helper ? helper[0] : 0, hsp = helper ? helper[1] : 0, hst = helper ? (helper[2] ?? 0) : 0;
    for (let i = slots.length - 2; i >= 0; i--) {
      if (needed - (i >> 1) + (1 - (i & 1)) > remaining) continue;
      const canOwn = !!own && i + 2 < slots.length;
      const canHelper = !!helper && (i & 1) === 0;
      if (!canOwn && !canHelper) continue;
      const source = slots[i];
      if (!source.size) continue;
      const ownTarget = canOwn ? slots[i + 2] : undefined;
      const helperTarget = canHelper ? slots[i + 1] : undefined;
      for (const state of source.values()) {
        if (ownTarget) extend(state, ownTarget, card.id, og, osp, ost, dAlign, false, ownBonus);
        if (helperTarget) extend(state, helperTarget, card.id, hg, hsp, hst, dAlign, true, helperBonus);
      }
    }
  }
  const finalists = [];
  for (const state of slots.at(-1)!.values()) {
    const basic = weights[0]*state.gain/maxGain + weights[1]*state.sp/maxSp +
      (maxStamina ? weights[2]*state.stamina/maxStamina : 0);
    const first = state.best[0];
    const bonus = pairs ? pairs.score(first.own.split("\0").filter(Boolean),first.helper)
      : legacy ? bonusFor(state.bonus) : state.bonus;
    const total = basic + bonus;
    for (const choice of state.best) finalists.push({ ...choice, total, basic });
  }
  finalists.sort((a,b) => (legacy ? b.total-a.total || b.basic-a.basic
    : scoreDifference(b.total,a.total) || scoreDifference(b.basic,a.basic)) || order(a,b));
  const picked: typeof finalists = [];
  const seenSets = new Set<string>();
  for (const choice of finalists) {
    if (dedup) {
      if (seenSets.has(choice.set)) continue;
      seenSets.add(choice.set);
    }
    picked.push(choice);
    if (picked.length === 3) break;
  }
  return { count, top: picked.map(c => ({
    ids: c.own.split("\0").filter(Boolean), helper: c.helper,
  })) };
}
