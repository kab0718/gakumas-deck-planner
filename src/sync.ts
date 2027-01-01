import type { Owned, Profile, Stages } from "./profile.ts";

export type Value = { producerLevel:number } | Pick<Owned,"level"|"limitBreak"> | Stages | null;
export type Row = { version:number; value:Value };
export type Snapshot = Record<string,Row>;
export type Change = { key:string; base:number; value:Value };
export type Conflict = { key:string; local:Value; remote:Row };

export function same(a:Value,b:Value) {
  if (!a || !b) return a===b;
  if ("producerLevel" in a) return "producerLevel" in b && a.producerLevel===b.producerLevel;
  if ("level" in a) return "level" in b && a.level===b.level && a.limitBreak===b.limitBreak;
  return "training" in b && a.training===b.training && a.awakening===b.awakening;
}
export function values(p:Profile) {
  const rows:Record<string,Value>={};
  if (p.producerLevel!==undefined) rows["profile:producerLevel"]={producerLevel:p.producerLevel};
  for (const [id,{level,limitBreak}] of Object.entries(p.owned))
    rows["card:"+id]=limitBreak===undefined ? {level}:{level,limitBreak};
  for (const [id,{training,awakening}] of Object.entries(p.idolStates))
    if (training!==null || awakening!==null) rows["idol:"+id]={training,awakening};
  return rows;
}
export function reconcile(p:Profile,base:Snapshot,remote:Snapshot) {
  const local=values(p);
  const send:Change[]=[], receive:Record<string,Value>={}, conflicts:Conflict[]=[];
  for (const key of new Set([...Object.keys(base),...Object.keys(remote),...Object.keys(local)])) {
    const before=base[key], here=local[key] ?? null, there=remote[key];
    if (before && (!there || there.version<before.version)) throw Error("同期先の版が戻っています。");
    if (same(here,there?.value ?? null)) continue;
    if (same(here,before?.value ?? null) && there) receive[key]=there.value;
    else if (!there || there.version===before?.version) send.push({key,base:before?.version ?? 0,value:here});
    else conflicts.push({key,local:here,remote:there});
  }
  return {send,receive,conflicts};
}

export function merge(p:Profile,receive:Record<string,Value>):Profile {
  const next=structuredClone(p);
  const selection=next.lastSelection;
  for (const [key,v] of Object.entries(receive)) {
    const [kind,id]=key.split(":");
    if (key==="profile:producerLevel" && (!v || "producerLevel" in v)) {
      if (v) next.producerLevel=v.producerLevel;
      else delete next.producerLevel;
    } else if (kind==="card") {
      if (v && "level" in v) next.owned[id]={...v};
      else if (!v) {
        delete next.owned[id];
        selection.fixed=selection.fixed.filter(c=>c!==id);
        selection.excludeOwned=selection.excludeOwned.filter(c=>c!==id);
        if (selection.comparedTeam?.includes(id)) delete selection.comparedTeam;
      } else throw Error("カードの同期値が不正です。");
    } else if (kind==="idol" && (!v || "training" in v)) {
      if (v) next.idolStates[id]={...v};
      else if (id===selection.idolId) next.idolStates[id]={training:null,awakening:null};
      else delete next.idolStates[id];
    } else throw Error("同期項目が不正です。");
  }
  return next;
}
