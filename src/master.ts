import type { PersonalData } from "./catalog.ts";

export type Manifest = {
  version:string; format:string; sha256:string; counts:{cards:number; idols:number};
  fromVersion?:string; aliases?:Record<string,string>;
};
export type Bundle = {meta:Manifest; raw:string};

export async function verify({meta,raw}:Bundle):Promise<PersonalData> {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw));
  const hash=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
  if (meta.format!=="hif-device-1" || !/^[a-f0-9]{40}$/.test(meta.version) || hash!==meta.sha256)
    throw Error("マスターの形式または検証値が一致しません。");
  const {format,data}=JSON.parse(raw) as {format:string;data:PersonalData};
  if (format!==meta.format || data.version!==meta.version || !Array.isArray(data.cards) ||
      !Array.isArray(data.idols) || !data.cards.length || !data.idols.length ||
      data.cards.length!==meta.counts.cards || data.idols.length!==meta.counts.idols ||
      Object.keys(data.images).length || !data.cards.every(c=>c.id && c.caps.length===5 &&
        c.max===c.caps[4] && Array.isArray(c.changes) && Array.isArray(c.modifiers)) ||
      !data.idols.every(i=>i.id && i.stats && Array.isArray(i.training) && Array.isArray(i.awakening)) ||
      new Set([...data.cards,...data.idols].map(row=>row.id)).size!==data.cards.length+data.idols.length)
    throw Error("マスターの件数または内容が不正です。");
  if (meta.fromVersion!==undefined) {
    const ids=new Set([...data.cards,...data.idols].map(v=>v.id));
    const a=meta.aliases;
    if (!/^[a-f0-9]{40}$/.test(meta.fromVersion) || meta.fromVersion===meta.version ||
        !a || typeof a!=="object" || Array.isArray(a) ||
        Object.entries(a).some(([from,to])=>!from || ids.has(from) || !ids.has(to)) ||
        new Set(Object.values(a)).size!==Object.keys(a).length) throw Error("旧ID対応表が不正です。");
  }
  data.cards.reverse();
  data.idols.sort((a,b)=>a.person.localeCompare(b.person,"ja") || b.id.localeCompare(a.id));
  return data;
}
