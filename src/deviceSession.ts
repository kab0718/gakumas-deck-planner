import { deviceKey } from "./device.ts";
import { personalStorageKey } from "./profile.ts";
import { pruneEditions } from "./cache.ts";

const lockName="gakumas.hif.personal";
const generation="gakumas.hif.logoutGeneration";
const clearing="gakumas.hif.clearing";
let watching=false;

// Exclusive maintenance never races another tab between cache insertion and profile commit.
export async function enterDevice(clean:()=>Promise<void>,sample=false) {
  const started=localStorage.getItem(generation);
  const name=sample ? "gakumas.hif.cloud.sample" : lockName;
  if (!sample && localStorage.getItem(clearing)) throw Error("端末の消去が中断しました。ログアウトを再試行してください。");
  if (!navigator.locks) return;
  await navigator.locks.request(name,{ifAvailable:true},async lock=>{
    if (lock) await clean().catch(()=>{}); // A failed cleanup can wait until the next boot.
  });
  await new Promise<void>((resolve,reject)=>{
    void navigator.locks.request(name,{mode:"shared"},async()=>{
      if (!sample && (localStorage.getItem(clearing) || localStorage.getItem(generation)!==started))
        throw Error("消去処理が行われました。利用を再開する場合は再読み込みしてください。");
      resolve();
      await new Promise<void>(release=>window.addEventListener("pagehide",()=>release(),{once:true}));
    }).catch(reject);
  });
  if (!watching) {
    watching=true;
    window.addEventListener("pageshow",event=>{ if (event.persisted) location.reload(); });
  }
}

export async function eraseDevice(clear:()=>Promise<void>) {
  if (!navigator.locks) throw Error("このブラウザでは安全に消去できません。");
  await navigator.locks.request(lockName,{ifAvailable:true},async lock=>{
    if (!lock) throw Error("他の編成プランナーのタブを閉じてから再試行してください。");
    localStorage.setItem(clearing,"1");
    await clear();
    await pruneEditions(new Set());
    for (const key of Object.keys(localStorage))
      if (key===deviceKey || key===personalStorageKey || /^gakumas\.hif\.rehearsal\.[a-f0-9]{40}$/.test(key))
        localStorage.removeItem(key);
    localStorage.setItem(generation,crypto.randomUUID());
    localStorage.removeItem(clearing);
  });
}
