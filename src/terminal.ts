import { catalog, idolFor, inRange, installPersonal, type PersonalData } from "./catalog.ts";
import { validKnowledge } from "./knowledge.ts";
import { cacheEdition, cachedEdition } from "./cache.ts";
import { load, initialProfile, personalStorageKey, validate, save, type Profile } from "./profile.ts";
import { verify, type Bundle, type Manifest } from "./master.ts";
import type { Snapshot } from "./sync.ts";

import { deviceKey, legacySync, readLegacy, type Migration } from "./device.ts";

type State={revision:string; profile:Profile; sync?:Snapshot; meta:Manifest};
let db:IDBDatabase;
let current:State|undefined;
export const terminal=()=>current;
export let warning="";
let offline=false;

function open(name="gakumas.hif.personal") {
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open(name,1);
    req.onupgradeneeded=()=>req.result.createObjectStore("data");
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>resolve(req.result);
  });
}
function get<T>(key:string) {
  return new Promise<T|undefined>((resolve,reject)=>{
    const req=db.transaction("data").objectStore("data").get(key);
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}

// Revision check prevents an old tab from undoing a migration or a newer edit.
function write(next:State,extras:Record<string,unknown>={}) {
  return new Promise<void>((resolve,reject)=>{
    const tx=db.transaction("data","readwrite"), store=tx.objectStore("data");
    tx.onabort=()=>reject(tx.error ?? Error("別の画面で更新されました。再読み込みしてください。"));
    tx.oncomplete=()=>{ current=next; resolve(); };
    const req=store.get("current");
    req.onsuccess=()=>{
      if (req.result?.revision!==current?.revision) return tx.abort();
      store.put(next,"current");
      for (const [key,value] of Object.entries(extras)) store.put(value,key);
    };
  });
}
let queue=Promise.resolve();
export function persist(profile?:Profile,sync?:Snapshot|null) {
  if (profile) validate(profile);
  if (!current) {
    if (profile) save(localStorage,profile);
    return Promise.resolve();
  }
  const task=queue.then(()=>write({...current!,revision:crypto.randomUUID(),
    profile:profile ?? current!.profile,sync:sync===null ? undefined : sync ?? current!.sync}));
  queue=task.catch(()=>{});
  return task;
}

async function request(path:string) {
  const response=await fetch("/api/master/"+path,{headers:import.meta.env.MODE==="cloud" ? {} : {"X-Gakumas":"local"},
    signal:AbortSignal.timeout(10000),cache:"no-store"});
  if (!response.ok) throw Error("マスターを取得できません。");
  return response;
}

export function migrateProfile(old:Profile,data:PersonalData,aliases:Record<string,string>={}) {
  const ids=new Set([...data.cards,...data.idols].map(v=>v.id));
  const id=(key:string)=>{
    const next=Object.hasOwn(aliases,key)?aliases[key]:key;
    if (!ids.has(next)) throw Error("不明なID "+key);
    return next;
  };
  function map<T>(rows:Record<string,T>) {
    const mapped=Object.fromEntries(Object.entries(rows).map(([key,value])=>[id(key),value]));
    if (Object.keys(mapped).length!==Object.keys(rows).length) throw Error("IDの対応が重複しています。");
    return mapped;
  }
  const p=structuredClone(old), s=p.lastSelection;
  p.masterVersion=data.version;
  p.owned=map(p.owned);
  p.idolStates=map(p.idolStates);
  s.idolId=id(s.idolId);
  if (s.helperId) s.helperId=id(s.helperId);
  s.helperLevels=map(s.helperLevels);
  if (s.helperBreaks) s.helperBreaks=map(s.helperBreaks);
  s.fixed=s.fixed.map(id);
  s.excludeOwned=s.excludeOwned.map(id);
  s.excludeHelpers=s.excludeHelpers.map(id);
  s.comparedTeam=s.comparedTeam?.map(id);
  return {profile:p,id};
}


// Only clean up unchanged keys after reopening and restoring the original snapshot.
async function confirmMigration(state:State,raw:string) {
  const backup=await get<Migration>("migration");
  if (!backup || backup.checked || state.meta.version!==backup.version ||
      (backup.saved===null && backup.device===null)) return;
  if (backup.device!==null && raw!==backup.device) return;
  if (backup.saved!==null) {
    const {profile:restored}=await readLegacy(state.meta,backup);
    validate(restored);
    if (restored.knowledgeKey) await cachedEdition(restored.knowledgeKey);
    if (state.profile.knowledgeKey) await cachedEdition(state.profile.knowledgeKey);
    // Cloud startup can replace only the edition reference before the second boot.
    if (JSON.stringify({...restored,knowledgeKey:undefined})!==JSON.stringify({...state.profile,knowledgeKey:undefined}) ||
        JSON.stringify(JSON.parse(backup.base ?? "null"))!==JSON.stringify(state.sync ?? null)) return;
  }
  const keys:[string,string|null][]=[[deviceKey,backup.device],[personalStorageKey,backup.saved],
    [legacySync(backup.version),backup.base]];
  if (keys.some(([key,value])=>localStorage.getItem(key)!==value)) return;
  for (const [key,value] of keys) if (value!==null) localStorage.removeItem(key);
  await write(state,{migration:{...backup,checked:true,device:null}});
}

function checkSync(sync:Snapshot,id:(key:string)=>string) {
  if (!sync || typeof sync!=="object" || Array.isArray(sync)) throw Error("同期状態が不正です。");
  for (const [key,row] of Object.entries(sync)) {
    const [kind,keyId,...extra]=key.split(":");
    const item=id(keyId);
    const card=kind==="card" && catalog.get(item);
    const idol=kind==="idol" && idolFor(item);
    const v=row?.value;
    if (extra.length || (!card && !idol) || !Number.isSafeInteger(row.version) || row.version<1 ||
        (v!==null && (!v || typeof v!=="object" || (card ?
          !("level" in v && inRange(v.limitBreak ?? 4,0,4) && inRange(v.level,1,card.caps[v.limitBreak ?? 4])) :
          !(idol && "training" in v && (v.training===null || inRange(v.training,0,idol.trainingMax)) &&
            (v.awakening===null || inRange(v.awakening,0,idol.awakeningMax)))))))
      throw Error("同期状態が不正です "+key);
  }
}

export async function bootSample() {
  offline=false;
  const {version,cards,idols}=await import("./catalog.ts");
  db=await open("gakumas.hif.cloud.sample");
  current=await get<State>("current");
  const raw=JSON.stringify({version,cards,idols});
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw))),
    n=>n.toString(16).padStart(2,"0")).join("");
  if (current) {
    validate(current.profile);
    if (current.sync) checkSync(current.sync,key=>key);
    if (current.meta.sha256!==hash) throw Error("サンプルの版が一致しません。");
  }
  async function fetchSample(key:string) {
    const response=await fetch(key==="active" ? "/api/sample-master/active" : "/api/master/"+key,{cache:"no-store",signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw Error("サンプルを取得できません。");
    return response;
  }
  try {
    const meta:Manifest=await (await fetchSample("active")).json();
    if (meta.version!==version || meta.sha256!==hash) throw Error("サンプルの内容が一致しません。");
    if (!current) {
      if (await (await fetchSample(version)).text()!==raw) throw Error("取得内容が一致しません。");
      await write({revision:crypto.randomUUID(),profile:load(localStorage),meta});
    }
  } catch(error) {
    if (!current) throw error;
    offline=true;
    warning="マスターを確認できないため、端末のサンプルを使用しています。";
  }
}

export async function boot() {
  offline=false;
  db=await open();
  current=await get<State>("current");
  const raw=await get<string>("raw");
  let fallback:PersonalData|undefined;
  if (current && raw) {
    try {
      const data=await verify({meta:current.meta,raw});
      installPersonal(data);
      validate(current.profile);
      if (current.sync) checkSync(current.sync,key=>key);
      fallback=data;
    } catch { /* Fetch a clean copy before allowing edits. */ }
  }
  try {
    const meta:Manifest=await (await request("active")).json();
    if (import.meta.env.MODE==="cloud" && meta.format==="sample-1" && !current) return bootSample();
    if (!/^[a-f0-9]{40}$/.test(meta.version)) throw Error("マスター版が不正です。");
    const same=current?.meta.version===meta.version;
    if (same && current!.meta.sha256!==meta.sha256) throw Error("同じ版の検証値が変わりました。");
    if (same && fallback) {
      await confirmMigration(current!,raw!);
      return;
    }
    const bundle:Bundle={meta,raw:await (await request(meta.version)).text()};
    const data=await verify(bundle);
    const extras:Record<string,unknown>={raw:bundle.raw};
    let profile=current?.profile, sync=current?.sync;
    if (!current) {
      const device=localStorage.getItem(deviceKey);
      const saved=localStorage.getItem(personalStorageKey);
      const base=localStorage.getItem(legacySync(meta.version));
      const backup={version:meta.version,saved,base,device};
      ({profile,sync}=await readLegacy(meta,backup));
      extras.migration=backup;
    }
    const edition=profile?.knowledgeKey && fallback ? await cachedEdition(profile.knowledgeKey):undefined;
    if (current && !same && fallback) extras.previous={...current,raw};
    if (current && !same && !fallback) throw Error("旧版を復元してから更新してください。");
    installPersonal(data);
    const {profile:next,id}=migrateProfile(profile ?? initialProfile(),data,same || !current ? {} : meta.aliases);
    validate(next);
    if (sync) {
      checkSync(sync,id);
      // Remote row versions belong to a single master. Review the new namespace before sending.
      if (current && !same) sync=undefined;
    }
    if (edition && !same) {
      for (const rule of edition.rules) {
        rule.cardId=id(rule.cardId);
        if (rule.partner) rule.partner.cardId=id(rule.partner.cardId);
        if (rule.idolId) rule.idolId=id(rule.idolId);
      }
      if (!validKnowledge({...edition,master:data.version})) throw Error("攻略情報の条件を再確認してください。");
      // Approval is bound to the old master. Keep the original with the recovery snapshot.
      delete next.knowledgeKey;
    } else if (next.knowledgeKey) await cachedEdition(next.knowledgeKey);
    await write({revision:crypto.randomUUID(),profile:next,sync,meta},extras);
    if (edition && !same) warning="マスターが変わりました。攻略情報は新版の承認版を取得するまで補正なしで表示します。";
  } catch (err) {
    if (!fallback) throw err;
    installPersonal(fallback);
    offline=true;
    warning="更新を保留し、保存済みの版を使用しています。"+(err instanceof Error?err.message:"");
  }
}

// A failed edition fetch must never invalidate an otherwise usable offline profile.
export async function refreshEdition() {
  if (!current) return;
  if (offline || (typeof navigator!=="undefined" && navigator.onLine===false)) {
    warning+=" 攻略情報の最新版を確認できなかったため、端末の適用状態を維持しています。";
    return;
  }
  const {meta,profile}=current;
  try {
    const response=await fetch("/api/edition/current?master="+encodeURIComponent(meta.version),
      {cache:"no-store",signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw Error();
    const {master,version,rules}=await response.json();
    const next={master,version,rules};
    if (master!==meta.version || !validKnowledge(next)) throw Error();
    if (!version && !rules.length) return;
    const saved=profile.knowledgeKey ? await cachedEdition(profile.knowledgeKey).catch(()=>undefined) : undefined;
    if (saved && saved.version===version && JSON.stringify(saved.rules)===JSON.stringify(rules)) return;
    const knowledgeKey=await cacheEdition(next);
    await persist({...profile,knowledgeKey});
  } catch {
    warning+=" 攻略情報の最新版を確認できなかったため、端末の適用状態を維持しています。";
  }
}
