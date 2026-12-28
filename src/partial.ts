import { bonusFor } from "./knowledge.ts";

// The raw correction must survive until the end. A later caution can cancel a bonus.
// Process each card once, filling either an owned slot or the helper slot, never both.
type Choice = { own: string; helper: string; set: string; align: number; raw: number };
type State = { members: string; gain: number; sp: number; stamina: number; bonus: number; best: Choice[] };
type Metrics = { id: string; align?: number; own?: number[]; helper?: number[]; ownBonus?: number; helperBonus?: number };
type Pairs = { members: Set<string>; score: (ids: string[], helper: string) => number; maxBonus?: number };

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
  if (caps.length <= 3) {
    const [maxGain, maxSp, maxStamina = 0] = caps;
    if (maxStamina) {
      return weights[0] * Math.max(0, values[0] ?? 0) * maxSp * maxStamina +
        weights[1] * Math.max(0, values[1] ?? 0) * maxGain * maxStamina +
        weights[2] * Math.max(0, values[2] ?? 0) * maxGain * maxSp;
    }
    return weights[0] * Math.max(0, values[0] ?? 0) * maxSp +
      weights[1] * Math.max(0, values[1] ?? 0) * maxGain;
  }
  let sum = 0;
  for (let i = 0; i < caps.length; i++) sum += weights[i] * Math.max(0, values[i] ?? 0) / caps[i];
  return sum;
}

function bestTeamsExactBB(cards: Metrics[], needed: number, base: number[], caps: number[], weights: number[], baseBonus: number, pairs?: Pairs) {
  const K = caps.length;
  let ownCount = 0, helperCount = 0, bothCount = 0;
  for (const card of cards) {
    if (card.own) ownCount++;
    if (card.helper) helperCount++;
    if (card.own && card.helper) bothCount++;
  }
  const count = bothCount * choose(ownCount - 1, needed) + (helperCount - bothCount) * choose(ownCount, needed);
  if (!count) return { count: 0, top: [] };

  const keepLimit = needed + 3;
  // 1. Exact equivalence-class pruning (non-pair cards sorted by ID ascending).
  const sortedById = [...cards].sort((a, b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
  const classCounts = new Map<string, number>();
  let active: Metrics[] = [];
  for (const card of sortedById) {
    if (pairs?.members.has(card.id)) {
      active.push(card);
      continue;
    }
    const sig = JSON.stringify([
      card.own ?? null, card.helper ?? null,
      card.own ? (card.ownBonus ?? 0) : 0, card.helper ? (card.helperBonus ?? 0) : 0,
      card.align ?? 0,
    ]);
    const seen = classCounts.get(sig) ?? 0;
    if (seen < keepLimit) {
      classCounts.set(sig, seen + 1);
      active.push(card);
    }
  }

  // 2. Exact Pareto-dominance pruning for non-pair cards:
  // If >= needed + 3 non-pair cards strictly beat card A in every role A can play,
  // A can never appear in the top 3 distinct card sets.
  const dominates = (b: Metrics, a: Metrics) => {
    const ba = b.align ?? 0, aa = a.align ?? 0;
    if (ba < aa) return false;
    if (a.own) {
      if (!b.own) return false;
      const bb = b.ownBonus ?? 0, ab = a.ownBonus ?? 0;
      if (bb < ab) return false;
      let strictly = ba > aa || bb > ab;
      for (let j = 0; j < K; j++) {
        const bv = b.own[j] ?? 0, av = a.own[j] ?? 0;
        if (bv < av) return false;
        if (bv > av) strictly = true;
      }
      if (!strictly && b.id >= a.id) return false;
    }
    if (a.helper) {
      if (!b.helper) return false;
      const bb = b.helperBonus ?? 0, ab = a.helperBonus ?? 0;
      if (bb < ab) return false;
      let strictly = ba > aa || bb > ab;
      for (let j = 0; j < K; j++) {
        const bv = b.helper[j] ?? 0, av = a.helper[j] ?? 0;
        if (bv < av) return false;
        if (bv > av) strictly = true;
      }
      if (!strictly && b.id >= a.id) return false;
    }
    return true;
  };
  const nonPairActive = active.filter(c => !pairs?.members.has(c.id));
  active = active.filter(a => {
    if (pairs?.members.has(a.id)) return true;
    let dom = 0;
    for (const b of nonPairActive) {
      if (b !== a && dominates(b, a) && ++dom >= keepLimit) return false;
    }
    return true;
  });

  const singleUtil = (v: number[], bonus: number) => {
    let s = bonus;
    for (let j = 0; j < K; j++) s += weights[j] * Math.min(caps[j], Math.max(0, v[j] ?? 0)) / caps[j];
    return s;
  };
  const exactRaw = (v: number[]) => rawUtility(v, caps, weights);

  type NodeCard = {
    id: string;
    align: number;
    own?: number[];
    helper?: number[];
    ownBonus: number;
    helperBonus: number;
    hi: number[];
    hiRaw: number;
    hiBonus: number;
    same: boolean;
    pot: number;
  };
  const nodeCards: NodeCard[] = active.map(c => {
    const ob = c.own ? (c.ownBonus ?? 0) : 0;
    const hb = c.helper ? (c.helperBonus ?? 0) : 0;
    const hi = Array.from({ length: K }, (_, j) => Math.max(c.own ? (c.own[j] ?? 0) : 0, c.helper ? (c.helper[j] ?? 0) : 0));
    const ownRaw = c.own ? exactRaw(c.own) : 0;
    const helperRaw = c.helper ? exactRaw(c.helper) : 0;
    const hiBonus = c.own && c.helper ? Math.max(ob, hb) : c.own ? ob : hb;
    const same = !!c.own && !!c.helper && ob === hb && c.own.every((v, j) => v === c.helper![j]);
    const pot = Math.max(c.own ? singleUtil(c.own, ob) : -Infinity, c.helper ? singleUtil(c.helper, hb) : -Infinity);
    return {
      id: c.id, align: c.align ?? 0, own: c.own, helper: c.helper,
      ownBonus: ob, helperBonus: hb, hi, hiRaw: Math.max(ownRaw, helperRaw), hiBonus, same, pot,
    };
  }).sort((a, b) => {
    const ap = pairs?.members.has(a.id) ? 1 : 0;
    const bp = pairs?.members.has(b.id) ? 1 : 0;
    return bp - ap || b.pot - a.pot || b.align - a.align || b.hiRaw - a.hiRaw || (a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
  });

  const N = nodeCards.length;
  const pickTotal = needed + 1;
  const sufAxis = Array.from({ length: N + 1 }, () => Array.from({ length: pickTotal + 1 }, () => new Float64Array(K)));
  const sufAlign = Array.from({ length: N + 1 }, () => new Int32Array(pickTotal + 1));
  const sufRaw = Array.from({ length: N + 1 }, () => new Float64Array(pickTotal + 1));
  const sufBonus = Array.from({ length: N + 1 }, () => new Float64Array(pickTotal + 1));
  const sufOwn = new Int32Array(N + 1);
  const sufHelper = new Int32Array(N + 1);

  for (let i = N - 1; i >= 0; i--) {
    sufOwn[i] = sufOwn[i + 1] + (nodeCards[i].own ? 1 : 0);
    sufHelper[i] = sufHelper[i + 1] + (nodeCards[i].helper ? 1 : 0);
    const rest = nodeCards.slice(i);
    for (let j = 0; j < K; j++) {
      const vals = rest.map(c => c.hi[j]).sort((a, b) => b - a);
      let s = 0;
      for (let r = 1; r <= pickTotal; r++) { s += vals[r - 1] ?? 0; sufAxis[i][r][j] = s; }
    }
    const als = rest.map(c => c.align).sort((a, b) => b - a);
    const raws = rest.map(c => c.hiRaw).sort((a, b) => b - a);
    const bons = rest.map(c => c.hiBonus).sort((a, b) => b - a);
    let sa = 0, sr = 0, sb = 0;
    for (let r = 1; r <= pickTotal; r++) {
      sa += als[r - 1] ?? 0; sufAlign[i][r] = sa;
      sr += raws[r - 1] ?? 0; sufRaw[i][r] = sr;
      sb += bons[r - 1] ?? 0; sufBonus[i][r] = sb;
    }
  }

  type Leaf = { total: number; basic: number; align: number; raw: number; own: string; helper: string; ids: string[] };
  const top: Leaf[] = [];
  const cmpLeaf = (a: Leaf, b: Leaf) =>
    scoreDifference(b.total, a.total) ||
    scoreDifference(b.basic, a.basic) ||
    (b.align - a.align) ||
    scoreDifference(b.raw, a.raw) ||
    idOrder(a, b);

  const cur = new Float64Array(K);
  for (let j = 0; j < K; j++) cur[j] = Math.max(0, base[j] ?? 0);
  const baseRaw = exactRaw(base);
  const picked: NodeCard[] = [];
  const leafVec = new Array<number>(K);

  function evaluateLeaf(align: number) {
    // Fast path when all picked cards are identical in own/helper roles and there are no pair rules.
    if (!pairs && picked.every(c => c.same)) {
      let basic = 0;
      let bonus = baseBonus;
      for (let j = 0; j < K; j++) {
        let s = base[j] ?? 0;
        for (let k = 0; k < pickTotal; k++) s += picked[k].own![j] ?? 0;
        leafVec[j] = s;
        basic += weights[j] * Math.min(caps[j], Math.max(0, s)) / caps[j];
      }
      for (let k = 0; k < pickTotal; k++) bonus += picked[k].ownBonus;
      const total = basic + bonus;
      const raw = exactRaw(leafVec);
      if (top.length === 3) {
        const w = top[2];
        const dt = scoreDifference(total, w.total);
        if (dt < 0) return;
        if (dt === 0) {
          const db = scoreDifference(basic, w.basic);
          if (db < 0) return;
          if (db === 0) {
            if (align < w.align) return;
            if (align === w.align && scoreDifference(raw, w.raw) < 0) return;
          }
        }
      }
      // Best helper among identical-role cards is the largest ID (minimizes sorted own IDs lexicographically).
      const sortedIds = picked.map(c => c.id).sort();
      const helper = sortedIds.pop()!;
      const cand: Leaf = { total, basic, align, raw, own: sortedIds.join("\0"), helper, ids: sortedIds };
      top.push(cand);
      top.sort(cmpLeaf);
      if (top.length > 3) top.pop();
      return;
    }

    let bestLeaf: Leaf | undefined;
    for (let h = 0; h < pickTotal; h++) {
      const hc = picked[h];
      if (!hc.helper) continue;
      let ok = true;
      for (let k = 0; k < pickTotal; k++) if (k !== h && !picked[k].own) { ok = false; break; }
      if (!ok) continue;
      let basic = 0;
      for (let j = 0; j < K; j++) {
        let s = (base[j] ?? 0) + (hc.helper[j] ?? 0);
        for (let k = 0; k < pickTotal; k++) if (k !== h) s += picked[k].own![j] ?? 0;
        leafVec[j] = s;
        basic += weights[j] * Math.min(caps[j], Math.max(0, s)) / caps[j];
      }
      const raw = exactRaw(leafVec);
      let bonus: number;
      let ownIds: string[] | undefined;
      if (pairs) {
        ownIds = [];
        for (let k = 0; k < pickTotal; k++) if (k !== h) ownIds.push(picked[k].id);
        ownIds.sort();
        bonus = pairs.score(ownIds, hc.id);
      } else {
        bonus = baseBonus + hc.helperBonus;
        for (let k = 0; k < pickTotal; k++) if (k !== h) bonus += picked[k].ownBonus;
      }
      const total = basic + bonus;
      if (top.length === 3 && !bestLeaf) {
        const w = top[2];
        const dt = scoreDifference(total, w.total);
        if (dt < 0) continue;
        if (dt === 0) {
          const db = scoreDifference(basic, w.basic);
          if (db < 0) continue;
          if (db === 0) {
            if (align < w.align) continue;
            if (align === w.align && scoreDifference(raw, w.raw) < 0) continue;
          }
        }
      }
      if (!ownIds) {
        ownIds = [];
        for (let k = 0; k < pickTotal; k++) if (k !== h) ownIds.push(picked[k].id);
        ownIds.sort();
      }
      const cand: Leaf = { total, basic, align, raw, own: ownIds.join("\0"), helper: hc.id, ids: ownIds };
      if (!bestLeaf || cmpLeaf(cand, bestLeaf) < 0) bestLeaf = cand;
    }
    if (bestLeaf) {
      top.push(bestLeaf);
      top.sort(cmpLeaf);
      if (top.length > 3) top.pop();
    }
  }

  function dfs(idx: number, rem: number, ownCap: number, helperCap: number, helperOnly: number, align: number, raw: number, bonusSum: number) {
    if (rem === 0) {
      evaluateLeaf(align);
      return;
    }
    if (N - idx < rem) return;
    if (ownCap + sufOwn[idx] < needed || helperCap + sufHelper[idx] < 1) return;
    if (top.length === 3) {
      const w = top[2];
      let ubBasic = 0;
      const sa = sufAxis[idx][rem];
      for (let j = 0; j < K; j++) ubBasic += weights[j] * Math.min(caps[j], cur[j] + sa[j]) / caps[j];
      const ubBonus = pairs ? (pairs.maxBonus ?? Infinity) : (bonusSum + sufBonus[idx][rem]);
      const ubTotal = ubBasic + ubBonus;
      if (ubTotal < w.total - 1e-12) return;
      if (ubTotal <= w.total + 1e-12) {
        if (ubBasic < w.basic - 1e-12) return;
        if (ubBasic <= w.basic + 1e-12) {
          const ubAlign = align + sufAlign[idx][rem];
          if (ubAlign < w.align) return;
          if (ubAlign === w.align && raw + sufRaw[idx][rem] < w.raw - 1e-12) return;
        }
      }
    }
    const c = nodeCards[idx];
    const nextHelperOnly = helperOnly + (c.own ? 0 : 1);
    if (nextHelperOnly <= 1) {
      for (let j = 0; j < K; j++) cur[j] += c.hi[j];
      picked.push(c);
      dfs(idx + 1, rem - 1, ownCap + (c.own ? 1 : 0), helperCap + (c.helper ? 1 : 0), nextHelperOnly, align + c.align, raw + c.hiRaw, bonusSum + c.hiBonus);
      picked.pop();
      for (let j = 0; j < K; j++) cur[j] -= c.hi[j];
    }
    dfs(idx + 1, rem, ownCap, helperCap, helperOnly, align, raw, bonusSum);
  }

  dfs(0, pickTotal, 0, 0, 0, 0, baseRaw, baseBonus);
  return { count, top: top.map(c => ({ ids: c.ids, helper: c.helper })) };
}

export function bestTeams(cards: Metrics[], needed: number, base: number[], caps: number[], weights: number[], baseBonus = 0,
    pairs?: Pairs,
    legacy = true) {
  if (!legacy) return bestTeamsExactBB(cards, needed, base, caps, weights, baseBonus, pairs);

  const [maxGain,maxSp,maxStamina = 0] = caps;
  const order = idOrder;

  let ownCount = 0, helperCount = 0, bothCount = 0;
  for (const card of cards) {
    if (card.own) ownCount++;
    if (card.helper) helperCount++;
    if (card.own && card.helper) bothCount++;
  }
  const count = bothCount * choose(ownCount - 1, needed) + (helperCount - bothCount) * choose(ownCount, needed);
  if (!count) return { count: 0, top: [] };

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
      0,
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
  const slots = Array.from({length: (needed+1)*2}, () => new Map<number | string,State>());
  slots[0].set(0, {
    members: "", gain: Math.min(maxGain, Math.max(0, base[0])),
    sp: Math.min(maxSp, Math.max(0, base[1])),
    stamina: Math.min(maxStamina, Math.max(0, base[2] ?? 0)),
    bonus: baseBonus,
    best: [{ own: "", helper: "", set: "", align: 0, raw: rawUtility(base, caps, weights) }],
  });
  function extend(state: State, target: Map<number | string,State>, id: string, dg: number, dsp: number, dst: number, loan: boolean, adjustment: number) {
    const gain = Math.min(maxGain, state.gain + dg);
    const sp = Math.min(maxSp, state.sp + dsp);
    const stamina = Math.min(maxStamina, state.stamina + dst);
    const bonus = state.bonus + adjustment;
    const numeric = (((gain * spStride + sp) * staminaStride + stamina) * bonusStride) + (bonus - minBonus);
    const members = pairs?.members.has(id) ? state.members + (loan ? "H" : "O") + id + "\0" : state.members;
    const key = members ? members + numeric : numeric;
    let bucket = target.get(key);
    if (!bucket) {
      bucket = { members, gain, sp, stamina, bonus, best: [] };
      target.set(key, bucket);
    }
    const best = bucket.best;
    for (const c of state.best) {
      if (best.length === 3 && c.own > best[2].own) break;
      const own = loan ? c.own : c.own + id + "\0";
      const helper = loan ? id : c.helper;
      if (best.length === 3 && (own > best[2].own || (own === best[2].own && helper >= best[2].helper))) break;
      const next: Choice = { own, helper, set: "", align: 0, raw: 0 };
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
  const finalists = [];
  for (const state of slots.at(-1)!.values()) {
    const basic = weights[0]*state.gain/maxGain + weights[1]*state.sp/maxSp +
      (maxStamina ? weights[2]*state.stamina/maxStamina : 0);
    const first = state.best[0];
    const bonus = pairs ? pairs.score(first.own.split("\0").filter(Boolean),first.helper) : bonusFor(state.bonus);
    const total = basic + bonus;
    for (const choice of state.best) finalists.push({ ...choice, total, basic });
  }
  finalists.sort((a,b) => (b.total-a.total || b.basic-a.basic) || order(a,b));
  return { count, top: finalists.slice(0, 3).map(c => ({
    ids: c.own.split("\0").filter(Boolean), helper: c.helper,
  })) };
}
