import type { Firestore } from "@google-cloud/firestore";
import { same, type Snapshot, type Change, type Row } from "../src/sync.ts";
import type { Master } from "./knowledge.ts";

const range=(n:number,min:number,max:number)=>Number.isInteger(n) && n>=min && n<=max;
export function validChange(m:Master,c:Change) {
  if (!c || typeof c.key!=="string" || !Number.isSafeInteger(c.base) || c.base<0 ||
      Object.keys(c).some(k=>!["key","value","base"].includes(k))) return false;
  const [kind,id,...extra]=c.key.split(":");
  if (!id || extra.length) return false;
  const v=c.value;
  if (v!==null && (!v || typeof v!=="object" || Array.isArray(v))) return false;
  if (c.key==="profile:producerLevel")
    return v===null || ("producerLevel" in v && Object.keys(v).length===1 &&
      range(v.producerLevel,1,Number.MAX_SAFE_INTEGER));
  if (kind==="card" && Object.hasOwn(m.cards,id)) {
    const card=m.cards[id];
    return v===null || ("level" in v && Object.keys(v).every(k=>["level","limitBreak"].includes(k)) &&
      (v.limitBreak===undefined || range(v.limitBreak,0,4)) &&
      range(v.level,1,card.caps[v.limitBreak ?? 4]));
  }
  if (kind==="idol" && Object.hasOwn(m.idols,id)) {
    const idol=m.idols[id];
    return v===null || ("training" in v && Object.keys(v).every(k=>["training","awakening"].includes(k)) &&
      (v.training===null || range(v.training,0,idol.trainingMax)) &&
      (v.awakening===null || range(v.awakening,0,idol.awakeningMax)));
  }
  return false;
}
export function applyChanges(rows:Snapshot,changes:Change[]) {
  const next={...rows};
  for (const c of changes) {
    const current=rows[c.key];
    if (same(current?.value ?? null,c.value)) continue;
    if ((current?.version ?? 0)!==c.base) return undefined;
    next[c.key]={version:c.base+1,value:c.value};
  }
  return next;
}
export function createSync(masters:Master[],db:Firestore|undefined, mode:"local"|"cloud"|"personal", accepts:(h:Headers)=>boolean) {
  if (mode!=="local" && !db) throw Error("Firestore required");
  const memory=new Map<string,Snapshot>();
  return async (request:Request) => {
    const headers=request.headers;
    const url=new URL(request.url);
    if (!["GET","POST"].includes(request.method) || !accepts(headers) ||
        ![null,"same-origin"].includes(headers.get("Sec-Fetch-Site")) ||
        (headers.has("Origin") && headers.get("Origin")!==url.origin) ||
        (request.method==="POST" && headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()!=="application/json"))
      return new Response(null,{status:403});
    const m=masters.find(v=>v.revision===url.searchParams.get("master"));
    if (!m) return new Response(null,{status:404});
    const changes:Change[]=request.method==="GET" ? [] : await request.json().catch(()=>null);
    if (!Array.isArray(changes) || changes.length>400 || !changes.every(c=>validChange(m,c)) ||
        new Set(changes.map(c=>c.key)).size!==changes.length) return new Response(null,{status:422});
    let result:Snapshot|undefined;
    if (db) {
      const items=db.collection(mode==="personal" ? "privateProfiles" : mode==="cloud" ? "sampleProfiles":"localProfiles").doc(m.revision).collection("items");
      result=await db.runTransaction(async tx=>{
        const current:Snapshot={};
        for (const doc of (await tx.get(items)).docs) current[doc.id]=doc.data() as Row;
        const next=applyChanges(current,changes);
        if (next) for (const {key} of changes)
          if (current[key]!==next[key]) tx.set(items.doc(key),next[key]);
        return next;
      });
    } else {
      result=applyChanges(memory.get(m.revision) ?? {},changes);
      if (result) memory.set(m.revision,result);
    }
    return result ? Response.json(result):new Response(null,{status:409});
  };
}
