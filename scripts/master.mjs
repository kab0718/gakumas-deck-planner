import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { convertResearch } from "./personal.mjs";
import { connect } from "../backend/emulator.ts";
import { verify } from "../src/master.ts";

export function research() {
  return Object.fromEntries(["support","idol","effects","hif"].map(key=>[key,
    JSON.parse(readFileSync(new URL("../../gakumas-research/"+key+".json",import.meta.url),"utf8"))]));
}
const digest=text=>createHash("sha256").update(text).digest("hex");
export function prepare(files,aliases={}) {
  const {support,idol,effects,hif}=files;
  const sourceRevision=support.meta.revision;
  if (!/^[a-f0-9]{40}$/.test(sourceRevision)) throw Error("調査版が不正です");
  const tables=new Map();
  function add(table,id,row) {
    if (!tables.has(table)) tables.set(table,new Map());
    const rows=tables.get(table);
    if (!id || id.includes("/") || rows.has(id)) throw Error("IDが不正または重複しています "+id);
    rows.set(id,row);
  }
  function skill(key) {
    if (!effects.skills[key]?.parts?.length) throw Error("効果参照が不正です "+key);
    return key;
  }
  for (const {id,rows,...card} of support.supports) {
    const seen=new Set();
    const changes=rows.map(([minLevel,slot,key])=>{
      const pair=minLevel+"-"+slot;
      if (seen.has(pair) || minLevel<1 || minLevel>card.cap.at(-1)) throw Error("効果行が不正です "+id);
      seen.add(pair);
      return {minLevel,slot,skill:skill(key)};
    });
    add("cards",id,{changes,source:JSON.stringify(card)});
  }
  for (const item of idol.idols) {
    if (item.eligible && !hif.stages[item.examGroup]) throw Error("試験参照が不正です "+item.id);
    item.prima.forEach(skill);
    for (const step of [...item.training,...item.awakening]) for (const [,key] of step.skills) skill(key);
    add("idols",item.id,{source:JSON.stringify(item)});
  }
  for (const [id,rows] of Object.entries(hif.stages))
    for (const row of rows) if (!hif.coefficients[row.curveId]?.length) throw Error("係数参照が不正です "+id);
  for (const [table,items] of Object.entries({skills:effects.skills,stages:hif.stages,coefficients:hif.coefficients}))
    for (const [id,value] of Object.entries(items)) add(table,id,{source:JSON.stringify(value)});
  for (const lesson of hif.lessons) add("lessons",lesson.id,{source:JSON.stringify(lesson)});
  add("settings","excluded",{characters:hif.excluded});
  const data=convertResearch(key=>structuredClone(files[key]));
  const version=data.version;
  if (!/^[a-f0-9]{40}$/.test(version)) throw Error("派生マスター版が不正です");
  for (const table of ["cards","idols"]) {
    data[table].sort((a,b)=>a.id<b.id?-1:1);
    for (const item of data[table]) tables.get(table).get(item.id).device=JSON.stringify(item);
  }
  const ids=new Set([...data.cards,...data.idols].map(row=>row.id));
  if (!aliases || typeof aliases!=="object" || Array.isArray(aliases) ||
      Object.entries(aliases).some(([from,to])=>!from || ids.has(from) || !ids.has(to)))
    throw Error("旧ID対応表が不正です");
  const format="hif-device-1", raw=JSON.stringify({format,data});
  const counts=Object.fromEntries([...tables].map(([k,v])=>[k,v.size]));
  counts.allIdols=counts.idols;
  counts.idols=data.idols.length;
  counts.changes=support.supports.reduce((n,c)=>n+c.rows.length,0);
  const meta={version,format,date:data.date,counts,sha256:digest(raw),aliases,
    sources:Object.entries(files).map(([key,file])=>({file:key+".json",...file.meta,sha256:digest(JSON.stringify(file))}))};
  return {tables,meta,raw};
}

export async function publish(db,{tables,meta,raw},name="gameMasters") {
  await verify({meta,raw});
  const root=db.collection(name), ref=root.doc(meta.version);
  const previous=(await ref.get()).data();
  if (previous && !isDeepStrictEqual(previous,meta)) throw Error("登録済みの版は変更できません");
  for (const [table,rows] of tables) {
    const collection=ref.collection(table);
    const match=async()=>{
      const docs=await collection.get();
      for (const doc of docs.docs)
        if (!isDeepStrictEqual(doc.data(),rows.get(doc.id))) throw Error("登録内容が異なります "+doc.id);
      return new Set(docs.docs.map(d=>d.id));
    };
    const existing=await match();
    const missing=[...rows].filter(([id])=>!existing.has(id));
    if (previous && missing.length) throw Error("登録済みの版が不完全です");
    for (let i=0;i<missing.length;i+=100) {
      const batch=db.batch();
      for (const [id,value] of missing.slice(i,i+100)) batch.create(collection.doc(id),value);
      await batch.commit();
    }
    if ((await match()).size!==rows.size) throw Error("登録件数が一致しません");
  }
  await db.runTransaction(async tx=>{
    const current=(await tx.get(ref)).data();
    if (current && !isDeepStrictEqual(current,meta)) throw Error("版が競合しました");
    if (!current) tx.set(ref,meta);
    tx.set(root.doc("active"),meta);
  });
}

if (import.meta.main) {
  const db=connect();
  try {
    const aliases=process.argv[2] ? JSON.parse(readFileSync(process.argv[2],"utf8")) : {};
    const snapshot=prepare(research(),aliases);
    await publish(db,snapshot);
    console.log(snapshot.meta.version,snapshot.meta.counts,snapshot.meta.sha256);
  } finally { await db.terminate(); }
}
