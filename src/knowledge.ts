import { catalog, idolFor, version, type Goal } from "./catalog.ts";
import type { Input } from "./profile.ts";

import { producerFields, validProducer, validConditions, type Requirement, type Conditions } from "./conditions.ts";

export type Rule = Conditions & {
  weak?: true; modeId: "hif"; planId: string; goal: Goal; slot: "owned" | "helper"; cardId: string;
  minLevel: number; direction: "recommend" | "caution"; reason: string; title: string;
  url: string; position: string; sourceId: string; status: "approved"; checkedAt: string;
};
export type Knowledge = { master: string; version: number; rules: Rule[] };
export type Claim = { rule: Rule; delta: number; sources: Rule[] };

function safeSource(raw: unknown) {
  if (typeof raw !== "string") return false;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      !url.hash && (!url.search || (url.hostname === "www.youtube.com" && /^\?v=[\w-]{11}$/.test(url.search)));
  } catch { return false; }
}

const allowedRuleKeys = new Set([...producerFields,"modeId","planId","goal","slot","cardId","minLevel","minLimitBreak",
  "idolId","minAwakening","minTraining","partner","direction","reason","title","url","position",
  "weak","sourceId","status","checkedAt"]);
const allowedPartnerKeys = new Set(["cardId","slot","minLevel","minLimitBreak"]);

export function validKnowledge(data: Knowledge) {
  return data && data.master === version && Number.isSafeInteger(data.version) && data.version >= 0 &&
    Array.isArray(data.rules) && data.rules.every(r => r && typeof r === "object" && !Array.isArray(r)) &&
    new Set(data.rules.map(r => r.sourceId)).size === data.rules.length && data.rules.every(r => {
      const card = catalog.get(r.cardId);
      const keysOk = Object.entries(r).every(([k,v]) => v === undefined || allowedRuleKeys.has(k));
      const partnerOk = r.partner === undefined || (!!r.partner && typeof r.partner === "object" &&
        !Array.isArray(r.partner) && Object.entries(r.partner).every(([k,v]) => v === undefined || allowedPartnerKeys.has(k)));
      return card && (r.weak===undefined || r.weak===true) && keysOk && partnerOk && validConditions(r,{card: id => catalog.get(id), idol: idolFor}) &&
        r.status === "approved" && r.modeId === "hif"
        && ["qualifier_stable","final_high"].includes(r.goal)
        && ["recommend","caution"].includes(r.direction) && safeSource(r.sourceId) && r.url === r.sourceId
        && [r.title,r.reason,r.position,r.checkedAt,r.url].every(v => typeof v === "string" && v.trim());
    });
}

type Producer = { producerLevel?: number; memoryRental?: string };
export function applicability(rule: Rule, {producerLevel, memoryRental}: Producer) {
  if (!validProducer(rule)) return {status:"条件不明", reason:"PLv条件の入力を確認してください", applies:false};
  const {minPLv, rentalPLv, unlockName, authorPLv} = rule;
  if (minPLv===undefined) return authorPLv===undefined
    ? {status:"適用可", reason:"PLv指定なし", applies:true}
    : {status:"条件不明", reason:"投稿者の実践PLvのみで最低条件は不明", applies:false};
  if (rule.targetMaster!==version)
    return {status:"条件不明", reason:"対象版が異なるため再確認が必要", applies:false};
  if (producerLevel===undefined)
    return {status:"条件不明", reason:"プロフィールのPLvが未設定", applies:false};
  if (typeof producerLevel!=="number" || !Number.isSafeInteger(producerLevel) || producerLevel<1)
    return {status:"条件不明", reason:"プロフィールのPLvが不正", applies:false};
  if (producerLevel>=minPLv)
    return {status:"適用可", reason:"PLv"+minPLv+"以上", applies:true};
  if (rentalPLv!==undefined && producerLevel>=rentalPLv && unlockName) {
    const rented = typeof memoryRental==="string" &&
      memoryRental.normalize("NFKC").trim()===unlockName.normalize("NFKC").trim();
    return {status:"条件付き", reason:unlockName+"のメモリーレンタル"+(rented ? "を指定済み" : "が必要"), applies:rented};
  }
  return {status:"対象外",
    reason:rentalPLv!==undefined ? "PLv"+minPLv+"未満（メモリーレンタル時もPLv"+rentalPLv+"未満）" : "PLv"+minPLv+"未満",
    applies:false};
}

function legacyClaims(input: Input, id: string, slot: Rule["slot"], level: number): Claim[] {
  if (!input.knowledge || input.knowledge.master !== version) return [];
  const groups = new Map<string,Rule[]>();
  for (const rule of input.knowledge.rules) {
    if (rule.status !== "approved" || rule.modeId !== "hif" || rule.goal !== input.goal ||
        rule.planId !== idolFor(input.idolId).plan || rule.slot !== slot || rule.cardId !== id || rule.minLevel > level ||
        (rule.idolId!==undefined && rule.idolId!==input.idolId) || !applicability(rule,input).applies) continue;
    const key = rule.reason.normalize("NFKC").replace(/\s/g,"");
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(rule);
  }
  return [...groups.values()].map(sources => {
    const rule = sources[0];
    const conflict = sources.some(r => r.direction !== rule.direction);
    return { rule, sources, delta: conflict ? 0 : (rule.direction === "recommend" ? 1 : -1) * (sources.every(r=>r.weak) ? 0.5 : 1) };
  });
}

export const bonusFor = (n: number) => Math.max(-5,Math.min(5,n));

function matches(input: Input, item: Requirement, ids: string[], helper?: string) {
  const own = item.slot === "owned";
  const id = item.cardId;
  if (own ? !ids.includes(id) : helper !== id) return false;
  const level = (own ? input.owned : input.helperPool)[id];
  const limit = (own ? input.ownedBreaks : input.helperBreaks)?.[id];
  return level >= item.minLevel && (item.minLimitBreak === undefined ||
    (limit !== undefined && limit >= item.minLimitBreak));
}

const requirementKey = (r: Requirement) => JSON.stringify([r.slot,r.cardId,r.minLevel,r.minLimitBreak]);

// A pair is unordered, but each member keeps its slot and unlock conditions.
export function deckClaims(input: Input, ids: string[], helper?: string): Claim[] {
  if (!input.knowledge || input.knowledge.master !== version) return [];
  if (input.legacy) return [
    ...ids.flatMap(id => legacyClaims(input,id,"owned",input.owned[id])),
    ...(helper ? legacyClaims(input,helper,"helper",input.helperPool[helper]) : []),
  ];
  const groups = new Map<string, Rule[]>();
  for (const rule of input.knowledge.rules) {
    if (rule.status !== "approved" || rule.modeId !== "hif" || rule.goal !== input.goal ||
        (rule.planId !== "any" && rule.planId !== idolFor(input.idolId).plan) ||
        (rule.idolId !== undefined && rule.idolId !== input.idolId) ||
        (rule.minTraining !== undefined && (input.training ?? -1) < rule.minTraining) ||
        (rule.minAwakening !== undefined && (input.awakening ?? -1) < rule.minAwakening) ||
        !matches(input,rule,ids,helper) || !applicability(rule,input).applies || (rule.partner && !matches(input,rule.partner,ids,helper))) continue;
    const terms = [requirementKey(rule)];
    if (rule.partner) terms.push(requirementKey(rule.partner));
    const key = JSON.stringify([terms.sort(),rule.idolId,rule.minTraining,rule.minAwakening]);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(rule);
  }
  const claims: Claim[] = [];
  for (const group of groups.values()) {
    const rule = group[0];
    if (group.some(r => r.direction !== rule.direction)) {
      claims.push({rule,sources:group,delta:0});
      continue;
    }
    const reasons = new Map<string,Rule[]>();
    for (const source of group) {
      const key = source.reason.normalize("NFKC").replace(/\s/g,"");
      if (!reasons.has(key)) reasons.set(key,[]);
      reasons.get(key)!.push(source);
    }
    for (const sources of reasons.values())
      claims.push({rule:sources[0],sources,delta:(rule.direction === "recommend" ? 1 : -1) * (sources.every(r=>r.weak) ? 0.5 : 1)});
  }
  return claims;
}

export function withheldRules(input: Input, ids: string[], helper?: string) {
  if (!input.knowledge || input.knowledge.master !== version) return [];
  const plan = idolFor(input.idolId).plan;
  const held: { rule: Rule; result: ReturnType<typeof applicability> }[] = [];
  for (const rule of input.knowledge.rules) {
    if (rule.status !== "approved" || rule.modeId !== "hif" || rule.goal !== input.goal ||
        (input.legacy ? rule.planId !== plan : rule.planId !== "any" && rule.planId !== plan) ||
        (rule.idolId !== undefined && rule.idolId !== input.idolId)) continue;
    if (!input.legacy && (
        (rule.minTraining !== undefined && (input.training ?? -1) < rule.minTraining) ||
        (rule.minAwakening !== undefined && (input.awakening ?? -1) < rule.minAwakening))) continue;
    if (!matches(input, rule, ids, helper) || (!input.legacy && rule.partner && !matches(input, rule.partner, ids, helper))) continue;
    const result = applicability(rule, input);
    if (!result.applies) held.push({ rule, result });
  }
  return held;
}

export function correction(input: Input, claims: Claim[]) {
  const raw = claims.reduce((total,c) => total+c.delta,0);
  return input.legacy ? bonusFor(raw) : raw;
}
