import { persist, terminal } from "./terminal.ts";
import { useEffect, useRef, useState } from "react";
import { displayName, idolFor, personal, version } from "./catalog.ts";
import { validate, type Profile } from "./profile.ts";
import { merge, reconcile, values, type Change, type Conflict, type Snapshot, type Value } from "./sync.ts";

const endpoint="/api/sync?master="+encodeURIComponent(version);
async function exchange(changes?:Change[]):Promise<Snapshot> {
  const response=await fetch(endpoint,{
    headers:{...(import.meta.env.MODE==="cloud" ? {"X-Planner":"sync"} : {"X-Gakumas":"local"}),"Content-Type":"application/json"},
    method:changes ? "POST":"GET",body:changes ? JSON.stringify(changes):undefined,
    cache:"no-store",signal:AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error("同期できません。");
  return response.json();
}
function label(key:string) {
  if (key==="profile:producerLevel") return "PLv";
  const [kind,id]=key.split(":");
  if (kind==="card") return displayName(id);
  const idol=idolFor(id);
  return idol ? idol.person+"「"+idol.title+"」" : id;
}
const show=(v:Value)=>!v ? "削除" : "producerLevel" in v ? "PLv"+v.producerLevel : "level" in v ? "Lv"+v.level+"・"+(v.limitBreak ?? "未設定")+"凸" :
  "特訓"+(v.training ?? "未設定")+"・才能開花"+(v.awakening ?? "未設定");

type Review={profile:Profile;remote:Snapshot;diff:ReturnType<typeof reconcile>};
export function SyncPanel({profile,commit,onSynced}:{profile:Profile;onSynced:()=>Promise<void>;commit:(next:Profile,base:Snapshot)=>Promise<void>}) {
  const [base,setBase]=useState<Snapshot|undefined>(()=>terminal()?.sync);
  async function stop() {
    try { await persist(undefined,null); }
    catch { setMessage("同期停止を保存できません。"); return; }
    syncedFingerprint.current=undefined;
    setBase(undefined);
    setReview(undefined);
    setMessage("同期を停止しました。端末の入力は保持しています");
  }
  const [review,setReview]=useState<Review>();
  const [message,setMessage]=useState(base ? "同期を確認中":"同期は未設定です");
  const [busy,setBusy]=useState(false);
  const [retryTick,setRetryTick]=useState(0);
  const latest=useRef(profile);
  latest.current=profile;
  const mounted=useRef(true);
  useEffect(()=>{ mounted.current=true; return ()=>{ mounted.current=false; }; },[]);
  const running=useRef(false);
  const retry=useRef(false);
  const syncedFingerprint=useRef<string|undefined>(undefined);

  async function sync(accepted?:Review,choice?:{item:Conflict;useLocal:boolean}) {
    if (!mounted.current) return;
    if (running.current) { retry.current=true; return; }
    running.current=true;
    setBusy(true);
    setMessage("同期を確認中");
    try {
      if (terminal()?.profile!==profile) throw Error("端末に保存中です。");
      const remote=accepted?.remote ?? await exchange();
      if (!mounted.current || latest.current!==profile || (accepted && accepted.profile!==profile)) return;
      const diff=reconcile(profile,base ?? {},remote);
      if (!accepted && !base) {
        setReview({profile,remote,diff});
        setMessage("最初の同期内容を確認してください");
        return;
      }
      const {send,receive,conflicts}=diff;
      if (choice) {
        const {key,local,remote}=choice.item;
        if (choice.useLocal) send.push({key,value:local,base:remote.version});
        else receive[key]=remote.value;
      }
      const next=merge(profile,receive);
      validate(next);
      const saved=send.length ? await exchange(send):remote;
      if (!mounted.current) return;
      if (latest.current!==profile) {
        if (send.length) {
          const partial={...(base ?? {})};
          for (const {key} of send) {
            if (saved[key]) partial[key]=saved[key];
            else delete partial[key];
          }
          await persist(undefined,partial);
          setBase(partial);
        }
        retry.current=true;
        return;
      }
      const confirmed={...remote};
      for (const {key} of send) {
        if (saved[key]) confirmed[key]=saved[key];
        else delete confirmed[key];
      }
      const pending=conflicts.filter(c=>c.key!==choice?.item.key);
      for (const {key} of pending) {
        if (base?.[key]) confirmed[key]=base[key];
        else delete confirmed[key];
      }
      const committed=!base || Object.keys(receive).length>0;
      const resultProfile=committed ? next:profile;
      syncedFingerprint.current=JSON.stringify(values(resultProfile));
      if (committed) await commit(next,confirmed);
      else await persist(undefined,confirmed);
      setBase(confirmed);
      setReview(pending.length ? {profile:resultProfile,
        remote:saved,diff:{send:[],receive:{},conflicts:pending}} : undefined);
      setMessage(pending.length ? "競合しています。残す内容を選んでください":"同期済み");
      if (!pending.length && import.meta.env.MODE==="cloud") {
        try { await onSynced(); }
        catch { setMessage("手持ちは同期済みです。攻略情報は端末の版を維持しています。"); }
      }
    } catch {
      setReview(undefined);
      setMessage("未同期です。通信と同期先の版を確認してください");
    } finally {
      setBusy(false);
      running.current=false;
      if (retry.current) { retry.current=false; setRetryTick(n=>n+1); }
    }
  }
  const refresh=useRef(sync);
  refresh.current=sync;
  useEffect(()=>{
    if (retryTick) void refresh.current();
  },[retryTick]);
  const fingerprint=JSON.stringify(values(profile));
  useEffect(()=>{
    if (!base) return;
    const check=()=>void refresh.current();
    window.addEventListener("online",check);
    window.addEventListener("focus",check);
    return ()=>{ window.removeEventListener("online",check);window.removeEventListener("focus",check); };
  },[!!base]);
  useEffect(()=>{
    if (!base || fingerprint===syncedFingerprint.current) return;
    setMessage("同期を確認中");
    const timer=setTimeout(()=>void refresh.current(),450);
    return ()=>clearTimeout(timer);
  },[fingerprint,!!base]);
  const active=review?.profile===profile ? review:undefined;
  return <section className="sync">
    <div className="heading"><small role="status">{message}</small>
      {base && <button className="link" disabled={busy} onClick={stop}>同期を停止</button>}
      <button disabled={busy} onClick={()=>void sync()}>{base ? "今すぐ同期":"初回差分を確認"}</button></div>
    <small>{import.meta.env.MODE==="cloud"
      ? (base ? "" : "同期を開始すると、")+(personal ? "" : "サンプルの")+"PLv・手持ち・育成段階を本人用クラウドに保存"+(base ? "しています。" : "します。")
      : "ローカル試験用です。試験用データは一時保存です。"}</small>
    {active && !base && <div className="notice">
      送信 {active.diff.send.length}件 ・ 受信 {Object.keys(active.diff.receive).length}件 ・ 競合 {active.diff.conflicts.length}件
      <p>PLv・手持ち・育成段階だけを同期します。競合した項目は選択するまで保留します。</p>
      <button disabled={busy} onClick={()=>void sync(active)}>同期を開始</button>
    </div>}
    {base && active?.diff.conflicts.map(item=><div className="notice" key={item.key}>
      <b>{label(item.key)}</b>
      <button disabled={busy} onClick={()=>void sync(active,{item,useLocal:true})}>端末の値を使う（{show(item.local)}）</button>
      <button disabled={busy} onClick={()=>void sync(active,{item,useLocal:false})}>同期先の値を使う（{show(item.remote.value)}）</button>
    </div>)}
  </section>;
}
