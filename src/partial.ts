import { bonusFor } from "./knowledge.ts";

// The raw correction must survive until the end. A later caution can cancel a bonus.
// Process each card once, filling either an owned slot or the helper slot, never both.
type Choice = { own: string; helper: string };
type State = { members: string; gain: number; sp: number; stamina: number; bonus: number; count: number; best: Choice[] };
type Metrics = { id: string; own?: number[]; helper?: number[]; ownBonus?: number; helperBonus?: number };

function order(a: Choice, b: Choice) {
  if (a.own !== b.own) return a.own < b.own ? -1 : 1;
  return a.helper < b.helper ? -1 : a.helper === b.helper ? 0 : 1;
}

export function bestTeams(cards: Metrics[], needed: number, base: number[], caps: number[], weights: number[], baseBonus = 0,
    pairs?: { members: Set<string>; score: (ids: string[], helper: string) => number },
    legacy = true) {
  const [maxGain,maxSp,maxStamina = 0] = caps;
  let minBonus = baseBonus, maxBonus = baseBonus;
  for (const card of cards) {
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
    bonus: baseBonus, count: 1, best: [{ own: "", helper: "" }],
  });
  function extend(state: State, target: Map<number | string,State>, id: string, dg: number, dsp: number, dst: number, loan: boolean, adjustment: number) {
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
      bucket = { members, gain, sp, stamina, bonus, count: 0, best: [] };
      target.set(key, bucket);
    }
    bucket.count += state.count;
    // Every future option is identical for prefixes in this bucket. Retain the first
    // three ID sequences for tie-breaking, but count all represented combinations.
    const best = bucket.best;
    for (const c of state.best) {
      if (best.length === 3 && c.own > best[2].own) break;
      const own = loan ? c.own : c.own + id + "\0";
      const helper = loan ? id : c.helper;
      if (best.length === 3) {
        const worst = best[2];
        if (own > worst.own || (own === worst.own && helper >= worst.helper)) break;
      }
      const next: Choice = { own, helper };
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
  const totalCards = cards.length;
  for (let idx = 0; idx < totalCards; idx++) {
    const card = cards[idx];
    const remaining = totalCards - idx;
    const own = card.own, helper = card.helper;
    const ownBonus = card.ownBonus ?? 0, helperBonus = card.helperBonus ?? 0;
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
        if (ownTarget) extend(state, ownTarget, card.id, og, osp, ost, false, ownBonus);
        if (helperTarget) extend(state, helperTarget, card.id, hg, hsp, hst, true, helperBonus);
      }
    }
  }
  let count = 0;
  const finalists = [];
  for (const state of slots.at(-1)!.values()) {
    count += state.count;
    const basic = weights[0]*state.gain/maxGain + weights[1]*state.sp/maxSp +
      (maxStamina ? weights[2]*state.stamina/maxStamina : 0);
    const first = state.best[0];
    const bonus = pairs ? pairs.score(first.own.split("\0").filter(Boolean),first.helper)
      : legacy ? bonusFor(state.bonus) : state.bonus;
    const total = basic + bonus;
    for (const choice of state.best) finalists.push({ ...choice, total, basic });
  }
  finalists.sort((a,b) => b.total-a.total || b.basic-a.basic || order(a,b));
  return { count, top: finalists.slice(0,3).map(c => ({
    ids: c.own.split("\0").filter(Boolean), helper: c.helper,
  })) };
}
