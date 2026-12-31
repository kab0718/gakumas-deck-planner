import {Failure,overlaps,problem,publishEdition,recommendationKey} from "./shared/backend/knowledge.ts";
import {gemini,ledger} from "./gemini.mjs";
import {day,digest,discover,fresh,normalized} from "./discovery.mjs";

const positive=value=>/^[1-9]\d*$/.test(value ?? "") && Number.isSafeInteger(Number(value));
const result=(source,reason)=>({goal:source.goal,kind:source.kind,url:source.url,reason});
const groups=[
  ["qualifier_stable","article"],["final_high","youtube"],
  ["qualifier_stable","youtube"],["final_high","article"],
];
const active=run=>run && ["queued","running"].includes(run.status);
const lifetime=20*60*1000;
const stopErrors=new Set(["payment_required","billing_unknown","budget_exceeded","rate_limit","timeout","stopped","estimate_unknown","ai_disabled"]);
const unattemptedErrors=new Set(["payment_required","budget_exceeded","rate_limit","stopped"]);
const unknownPublisher=/^(unknown|anonymous|none|na|null|undefined|不明|なし|無し|不詳|匿名|名無し|著者不明|作者不明|発信者不明|未記載|非公開)$/i;

function verify(source,extracted,master,now) {
  const {rule,attribution}=extracted;
  if (!rule) return extracted.errorKind ?? "invalid_input";
  const issue=problem(rule,master);
  if (issue) return issue[0];
  const pub=normalized(attribution?.publisher ?? "");
  if (rule.goal!==source.goal || rule.url!==source.url || !attribution?.original ||
      !pub || unknownPublisher.test(pub) || !normalized(rule.reason))
    return "unverified_source";
  if (source.kind==="youtube") {
    if (!/^(?:\d{1,2}:[0-5]\d|\d{1,3}):[0-5]\d$/.test(rule.position)) return "unverified_source";
  } else {
    if (!rule.position.includes(master.cards[rule.cardId].name)) return "unverified_source";
    const date=Date.parse(attribution.date);
    if (!fresh(date,now) || new Date(date).toISOString().slice(0,10)!==attribution.date) return "古い情報または日付不明";
  }
  return {rule,owner:source.owner,publisher:digest(pub),
    titleKey:source.titleKey,change:source.change,checked:now,
    published:source.kind==="youtube" ? source.stamp :
      Math.min(source.stamp ?? Infinity,Date.parse(attribution.date))};
}

// Only the latest observation may vote. A failed recheck supersedes old evidence.
// Preserve verified evidence and failure attempts from failed runs to avoid duplicate billing and starvation.
function recent(data,goal,now) {
  const cache=new Map(), attempts=new Map(), changes=new Map();
  for (const run of data.automaticRuns) {
    if (!["completed","failed","skipped","unchanged"].includes(run.status) || run.epoch!==data.automation.epoch) continue;
    for (const {url,evidence,attempted,goal:target} of run.results) {
      if ((target ?? run.goal)!==goal) continue;
      if (!url || (!attempted && !evidence) || attempts.has(url)) continue;
      attempts.set(url,evidence?.checked ?? Date.parse(run.started));
      if (evidence) changes.set(url,evidence.change);
      if (evidence && now-evidence.checked<7*day && fresh(evidence.published,now))
        cache.set(url,evidence);
    }
  }
  return {cache,attempts,changes};
}

// Retry only the DB change, never an external request or a budget reservation.
async function modify(repo,revision,change) {
  for (let attempt=0;;attempt++) {
    const data=await repo.load(revision);
    if (!change(data)) return;
    try {
      await repo.save(revision,data);
      return data;
    } catch (e) {
      if (!(e instanceof Failure && e.status===409) || attempt>=4) throw e;
    }
  }
}

function decide(data,report,rows) {
  const active=data.editions[0];
  let rules=active?.rules ?? [];
  let automatic=active?.automatic ?? [];
  report.adopted=0;
  const manual=rules.filter(r=>!automatic.includes(r.url));
  const activeRows=[];
  for (const row of rows) {
    if (manual.some(r=>r.url===row.url && r.goal===row.evidence.rule.goal)) row.reason="手動修正を優先";
    else activeRows.push(row);
  }
  const done=new Set();
  for (const row of activeRows) {
    const {rule}=row.evidence;
    const key=recommendationKey(rule);
    if (done.has(key)) continue;
    done.add(key);
    const group=activeRows.filter(v=>recommendationKey(v.evidence.rule)===key);
    const mark=reason=>group.forEach(v=>{v.reason=reason;});
    if (activeRows.some(v=>overlaps(rule,v.evidence.rule) && recommendationKey(v.evidence.rule)!==key)) {
      mark("条件または推奨が矛盾"); continue;
    }
    if (manual.some(r=>overlaps(r,rule))) {
      mark("手動修正を優先"); continue;
    }
    if (data.automation.blocked.includes(key)) { mark("復帰・解除済み"); continue; }
    const independent=group.some(({evidence:a})=>group.some(({evidence:b})=>
      a.owner!==b.owner && a.publisher!==b.publisher && a.titleKey!==b.titleKey &&
      normalized(a.rule.reason)!==normalized(b.rule.reason)));
    if (!independent) { mark("独立した出典が不足"); continue; }
    const existing=rules.find(r=>recommendationKey(r)===key);
    if (existing && group.some(v=>v.url===existing.url && v.evidence.rule.position===existing.position &&
        v.evidence.rule.reason===existing.reason)) { mark("採用済み・変更なし"); continue; }
    // sourceId is a URL in the device format. Never displace an unrelated recommendation.
    const selected=group.find(v=>!rules.some(r=>r.url===v.url && !overlaps(r,rule)));
    if (!selected) { mark("出典URLは別の条件で適用中"); continue; }
    rules=rules.filter(r=>!overlaps(r,rule));
    rules.push({...selected.evidence.rule,status:"approved",sourceId:selected.url,
      checkedAt:new Date(selected.evidence.checked).toISOString()});
    automatic=automatic.filter(url=>rules.some(r=>r.url===url));
    if (!automatic.includes(selected.url)) automatic.push(selected.url);
    report.adopted++;
    mark("採用・独立した複数の出典が一致");
  }
  if (report.adopted) report.edition=publishEdition(data,rules,automatic);
}

// API and worker share non-secret limits. Only the worker needs provider credentials.
export function automaticUpdates(db,env,send=fetch,clock=Date.now) {
  const account=ledger(db);
  const engine=gemini(env,account,send);
  const cost=Number(env.AUTO_SEARCH_YEN);
  const hosts=(env.AI_ALLOWED_HOSTS ?? "").split(",").map(h=>h.trim().toLowerCase()).filter(Boolean);
  async function unavailable(revision,worker) {
    if (env.AUTO_ENABLED!=="1" || env.AI_ENABLED!=="1") return "外部AI・検索が無効です。";
    if (env.AUTO_RIGHTS_CONFIRMED!=="1") return "検索結果の利用条件が未確認です。";
    if (!/^[a-f0-9]{40}$/.test(revision) || revision!==env.AUTO_MASTER_VERSION) return "対象外のマスターです。";
    if (!positive(env.AI_BUDGET_YEN)) return "予算が設定されていません。";
    if (!positive(env.AUTO_SEARCH_YEN) || engine.name!=="gemini" || !engine.configured ||
        !hosts.includes("www.youtube.com") || !hosts.some(h=>h!=="www.youtube.com") ||
        (worker && (!env.BRAVE_SEARCH_API_KEY || !env.YOUTUBE_API_KEY || !env.GEMINI_API_KEY)))
      return "検索・解析の設定が不足しています。";
    if (!await account.available(cost*groups.length,engine.budget)) return "検索4回分の予算が不足しています。";
  }

  return (master,repo,dispatch)=>{
    const revision=master.revision;
    const ref=db.collection("knowledge").doc(revision);
    const runs=ref.collection("automaticRuns");
    const expired=run=>clock()-Date.parse(run.started)>=lifetime;

    // Receipts outlive the 14 detailed reports, including keys coalesced from other devices.
    // Bump the repository generation in the same transaction to fence concurrent owner edits.
    async function request(key) {
      const disabled=dispatch ? await unavailable(revision,false) : "更新キューが未設定です。";
      const hash=key && digest(key);
      const receipt=hash && ref.collection("refreshRequests").doc(hash);
      const state=await db.runTransaction(async tx=>{
        const meta=await tx.get(ref);
        const settings=meta.get("automation") ?? {epoch:0,blocked:[]};
        const latest=settings.latestId;
        const prior=receipt && (await tx.get(receipt)).get("id");
        let run=latest && (await tx.get(runs.doc(String(latest)))).data();
        const timedOut=active(run) && expired(run);
        const create=receipt && !prior && !disabled && (!active(run) || timedOut);
        const history=create && (await tx.get(runs.orderBy("id","desc"))).docs;
        if (timedOut) {
          run={...run,status:"interrupted",reason:"タイムアウト"};
          tx.set(runs.doc(String(run.id)),run);
        }
        if (create) {
          const id=Math.max(clock(),(latest ?? 0)+1);
          run={id,epoch:settings.epoch,requestKey:hash,started:new Date(clock()).toISOString(),
            status:"queued",reservedYen:0,results:[]};
          tx.set(runs.doc(String(id)),run);
          for (const row of history.slice(13)) tx.delete(runs.doc(String(row.get("id"))));
          for (const row of history.slice(0,13)) {
            if (row.get("goal") && row.get("status")==="running")
              tx.set(runs.doc(String(row.get("id"))),{...row.data(),status:"interrupted"});
          }
        }
        if (create || timedOut) tx.set(ref,{...meta.data(),revision,generation:(meta.get("generation") ?? 0)+1,
          automation:{epoch:settings.epoch,blocked:settings.blocked,latestId:run.id}});
        if (receipt && !prior && active(run)) tx.set(receipt,{id:run.id});
        return {create,acceptedId:prior || (key && active(run) ? run.id : undefined),
          version:meta.get("current") ?? 0,run};
      });
      if (state.create) {
        try { await dispatch({kind:"refresh",master:revision,id:state.run.id,requestKey:hash,attempt:0}); }
        catch {
          await modify(repo,revision,data=>{
            const run=data.automaticRuns[0];
            if (run?.id!==state.run.id || run.status!=="queued") return false;
            run.status="failed";
            run.reason="更新キューに送信できませんでした。";
            return true;
          });
          return request(key);
        }
      }
      const {results,requestKey,...last}=state.run ?? {};
      return Response.json({master:revision,disabled,version:state.version,acceptedId:state.acceptedId,
        last:state.run ? last : undefined},{status:key ? state.acceptedId ? 202 : 422 : 200});
    }

    async function process(task) {
      const {id,requestKey}=task;
      const base=await modify(repo,revision,data=>{
        const run=data.automaticRuns[0];
        if (run?.id!==id || run.requestKey!==requestKey || run.status!=="queued") return false;
        run.status="running";
        run.progress="記事と動画を検索中";
        return true;
      });
      if (!base) return;
      const report=base.automaticRuns[0];
      const guard={revision,id,epoch:report.epoch,expired:()=>expired(report)};
      const key="refresh:"+revision+":"+id+":";
      try {
        const reason=expired(report) ? "タイムアウト" : await unavailable(revision,true);
        if (reason) report.reason=reason;
        else await collect(base,report,guard,key);
      } catch { report.reason="更新処理を完了できませんでした。"; }
      await modify(repo,revision,data=>{
        const live=data.automaticRuns[0];
        if (live?.id!==id || live.status!=="running" || data.automation.epoch!==guard.epoch) return false;
        const final=structuredClone(report);
        delete final.progress;
        if (expired(final)) final.reason="タイムアウト";
        if (final.reason) {
          final.status="failed";
          for (const row of final.results) if (row.evidence) row.reason="更新中断のため見送り";
        } else {
          decide(data,final,final.results.filter(v=>v.evidence));
          final.status=final.adopted ? "completed" : !final.results.length ? "empty" :
            final.results.some(r=>r.reason==="採用済み・変更なし") ? "unchanged":"skipped";
        }
        data.automaticRuns[0]=final;
        return true;
      });
    }

    async function collect(base,report,guard,key) {
      const now=clock();
      const buckets=[];
      for (const [goal,kind] of groups) {
        const blocked=await account.reserve(key+goal+":"+kind,cost,engine.budget,guard);
        if (blocked) { report.reason=blocked; return; }
        report.reservedYen+=cost;
        let rows;
        try { rows=await discover(env,kind,goal,now,send); }
        catch {
          report.reason=kind==="article" ? "記事の検索に失敗しました。" : "動画の検索に失敗しました。";
          report.results.push({goal,kind,reason:report.reason});
          return;
        }
        const {cache,attempts,changes}=recent(base,goal,now);
        const seen=new Set(), queue=[];
        for (const source of rows) {
          if (source.reason) { report.results.push({...source,goal,kind}); continue; }
          if (seen.has(source.url)) { report.results.push(result(source,"重複URL")); continue; }
          seen.add(source.url);
          const saved=cache.get(source.url);
          if (saved?.change===source.change) {
            report.results.push({...result(source,"見送り"),position:saved.rule.position,evidence:saved});
            continue;
          }
          const changed=changes.has(source.url) && changes.get(source.url)!==source.change;
          const last=attempts.get(source.url);
          queue.push({source,tier:changed ? 0 : last===undefined ? 1 : 2,last:last ?? 0});
        }
        buckets.push(queue.sort((a,b)=>a.last-b.last));
      }
      // Round-robin diagonally across the two goals and media within each priority.
      const order=[];
      for (const tier of [0,1,2]) {
        const queues=buckets.map(rows=>rows.filter(row=>row.tier===tier));
        while (queues.some(q=>q.length)) for (const queue of queues)
          if (queue.length) order.push(queue.shift().source);
      }
      for (const source of order.slice(6)) report.results.push(result(source,"件数上限"));
      const selected=order.slice(0,6);
      for (const [i,source] of selected.entries()) {
        const saved=await modify(repo,revision,data=>{
          const live=data.automaticRuns[0];
          if (live?.id!==report.id || live.status!=="running") return false;
          live.progress="根拠を解析中 "+(i+1)+" / "+selected.length;
          live.reservedYen=report.reservedYen;
          return true;
        });
        if (!saved || !await account.current(guard)) { report.reason="stopped"; return; }
        const extracted=await engine.extract(source,master,key+source.goal+":"+digest(source.url),guard);
        report.reservedYen+=extracted.reservedYen ?? 0;
        const checked=verify(source,extracted,master,now);
        if (typeof checked==="string") {
          report.results.push({...result(source,checked),...(!unattemptedErrors.has(checked) && {attempted:true})});
          if (stopErrors.has(checked)) { report.reason=checked; return; }
        } else report.results.push({...result(source,"見送り"),position:checked.rule.position,evidence:checked});
      }
    }
    return {request,process};
  };
}
