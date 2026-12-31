export type RefreshRun = {
  id:number; started:string; status:string; progress?:string; reason?:string; edition?:number; adopted?:number;
};
type Status = {master:string; version:number; disabled?:string; last?:RefreshRun};
export type RefreshState = Partial<Status> & {checking?:boolean; sending?:boolean; warning?:string; saving?:boolean};
export const inProgress=(run?:RefreshRun)=>run?.status==="queued" || run?.status==="running";

// Lives for the app session, independently of the currently mounted tab.
// Only start() can POST. Recovery and online events always read existing state.
export function refreshMonitor(master:string, applyCurrent:()=>Promise<void>,
    notify:(state:RefreshState)=>void, send=fetch, currentVersion?:()=>number|undefined) {
  let state:RefreshState={};
  let timer:ReturnType<typeof setTimeout> | undefined;
  let busy=false, closed=false, pending=false, undelivered=false;
  let requestKey:string|undefined;
  function update(next:RefreshState) {
    state=next;
    if (!closed) notify(next);
  }
  async function check(start=false) {
    if (closed) return;
    if (busy) { pending=true; return; }
    busy=true;
    clearTimeout(timer);
    let delay=0;
    try {
      if (!start && !inProgress(state.last)) update({...state,checking:true});
      if (start) {
        requestKey ??= crypto.randomUUID();
        update({...state,sending:true,warning:undefined});
      }
      const response=await send("/api/knowledge/refresh?master="+encodeURIComponent(master),{
        method:start ? "POST":"GET",headers:{"X-Planner":"knowledge","Content-Type":"application/json"},
        body:start ? JSON.stringify({requestKey}) : undefined,cache:"no-store",signal:AbortSignal.timeout(8000),
      });
      if (!response.ok && !(start && response.status===422)) throw Error();
      const status:Status=await response.json();
      if (closed) return;
      if (status.master!==master || !Number.isSafeInteger(status.version) || status.version<0) throw Error();
      if (start || status.last?.id!==state.last?.id) requestKey=undefined;
      if (inProgress(status.last)) {
        update(status);
        delay=2500;
      } else if (status.version && currentVersion?.()!==status.version) {
        update({...status,saving:true});
        await applyCurrent();
        undelivered=false;
        update(status);
      } else {
        undelivered=false;
        update(status);
      }
    } catch {
      if (state.saving) undelivered=true;
      update({...state,checking:false,sending:false,saving:false,warning:undelivered ?
        "配信済み・端末未反映。現在の版を維持し、取得と保存を再試行します。" :
        "更新状況を確認できません。通信の復帰後に再確認します。"});
      delay=10000;
    } finally {
      busy=false;
      if (!closed && (pending || delay)) timer=setTimeout(()=>void check(),pending ? 0 : delay);
      pending=false;
    }
  }
  return {
    check:()=>check(),
    start:()=>!busy && state.master && !state.disabled && !state.warning && !inProgress(state.last) ? check(true) : undefined,
    close:()=>{closed=true;clearTimeout(timer);},
  };
}
