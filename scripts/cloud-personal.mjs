// Run locally only. Nothing from this module is part of the Cloud Build context.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {prepare,research} from "./master.mjs";
import {verify} from "../src/master.ts";

const digest=value=>createHash("sha256").update(value).digest("hex");

export async function personalDocuments(files) {
  const {meta:{version,format,counts,sha256,date,aliases},raw}=prepare(files);
  const meta={version,format,counts,sha256,date,aliases};
  await verify({meta,raw});
  // Replace verbose source keys with numeric references. No event text, assets,
  // source metadata or original files are stored in the private reference tables.
  const skills=Object.values(files.effects.skills);
  const ids=new Map(Object.keys(files.effects.skills).map((key,i)=>[key,i]));
  const skill=key=>{
    const id=ids.get(key);
    assert.ok(Number.isInteger(id));
    return id;
  };
  const steps=rows=>rows.map(({rank,delta,skills,raw,kinds})=>
    [rank,delta,kinds.includes("ProduceStamina")?raw:0,skills.map(([slot,key])=>[slot,skill(key)])]);
  const {stages,coefficients,lessons}=files.hif;
  const groups=Object.keys(stages), curves=Object.keys(coefficients);
  const references={
    skills:skills.map(({scope,split,countRaw,parts})=>[scope,split,countRaw,
      parts.map(({kind,min,max,when,phase,rateRaw})=>[kind,min,max,when,phase,rateRaw])]),
    effects:files.support.supports.map(({id,rows})=>[id,rows.map(([level,slot,key])=>[level,slot,skill(key)])]),
    idols:files.idol.idols.map(i=>[i.id,i.person,i.title,i.rarity,i.plan,i.initial,i.growthPermil,i.stamina,
      i.eligible,groups.indexOf(i.examGroup),steps(i.training),steps(i.awakening),i.prima.map(skill)]),
    exams:groups.map(group=>stages[group].map(({phase,exam,no,turns,voDaVi,starBase,parameterBase,curveId})=>
      [phase,exam,no,turns,voDaVi,starBase,parameterBase,curves.indexOf(curveId)])),
    curves:Object.values(coefficients),
    lessons:lessons.map(({id,stamina,subParameterType,mainParameter,subParameter,star})=>
      [id,stamina,subParameterType,mainParameter,subParameter,star]),
  };
  const documents=new Map();
  for (const [name,rows] of Object.entries(references)) {
    const data=JSON.stringify(rows);
    assert.ok(Buffer.byteLength(data)<950000);
    documents.set(version+"/tables/"+name,{data,sha256:digest(data)});
  }
  documents.set(version,{meta:JSON.stringify(meta),raw});
  return {meta,documents};
}

if (import.meta.main) {
  const {meta,documents}=await personalDocuments(research());
  console.log(meta.version,meta.sha256,meta.counts);
  if (!process.argv.includes("--apply")) process.exit(0);
  const project=process.env.GOOGLE_CLOUD_PROJECT;
  assert.match(project??"",/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);
  assert.equal(process.argv[3],meta.sha256,"Supply the checked device SHA-256 after --apply");
  const token=execFileSync("gcloud",["auth","print-access-token"],{encoding:"utf8"}).trim();
  async function api(url,body){
    const res=await fetch(url,{method:body?"POST":"GET",headers:{"x-goog-user-project":project,
      Authorization:"Bearer "+token,"Content-Type":"application/json"},body:body&&JSON.stringify(body)});
    if (res.status===404 && !body) return;
    if (!res.ok) throw Error("Cloud API HTTP "+res.status);
    return res.json();
  }
  const rules="https://firebaserules.googleapis.com/v1/";
  const active=await api(rules+"projects/"+project+"/releases/cloud.firestore");
  const set=await api(rules+active.rulesetName);
  assert.deepEqual(set.source.files.map(f=>f.content),[readFileSync("firestore.rules","utf8")]);
  const base="https://firestore.googleapis.com/v1/projects/"+project+"/databases/(default)/documents/privateMasters/";
  for(const [path,values] of documents) {
    const fields=Object.fromEntries(Object.entries(values).map(([k,stringValue])=>[k,{stringValue}]));
    const url=base+path;
    const split=url.lastIndexOf("/");
    if (!await api(url)) await api(url.slice(0,split)+"?documentId="+url.slice(split+1),{fields});
    const saved=(await api(url)).fields;
    assert.equal(Object.keys(saved).length,Object.keys(fields).length);
    for(const [key,value] of Object.entries(values)) assert.equal(digest(saved[key].stringValue),digest(value));
    console.log("verified",path.split("/")[2]??"device");
  }
}
