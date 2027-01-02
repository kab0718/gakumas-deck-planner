import {discovery} from "./discovery.mjs";
import {createHash} from "node:crypto";
import {Failure,overlaps,publishEdition,recommendationKey} from "./shared/backend/knowledge.ts";
import {gemini,isGroundingRedirect,ledger,parseBudget} from "./gemini.mjs";

const digest=value=>createHash("sha256").update(value).digest("hex");
const active=run=>run && ["queued","running"].includes(run.status);
const lifetime=20*60*1000;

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

function decide(data,report,candidates) {
  const current=data.editions[0];
  let rules=current?.rules ?? [];
  let automatic=current?.automatic ?? [];
  report.adopted=0;
  const removed=new Set(report.removedUrls);
  let support=current?.support ?? [];
  // The device stores one primary URL. A revoked corroborating URL also invalidates the claim.
  const expired=automatic.filter(url=>removed.has(url) ||
    support.some(s=>s.url===url && s.also.some(other=>removed.has(other))));
  if (expired.length) {
    rules=rules.filter(r=>!expired.includes(r.url));
    automatic=automatic.filter(url=>!expired.includes(url));
    report.withdrawn=expired.length;
  }
  const manual=rules.filter(r=>!automatic.includes(r.url));
  const activeCandidates=[];
  for (const cand of candidates) {
    const usableSources=cand.sources.filter(s=>!removed.has(s.url) && !manual.some(r=>r.url===s.url && r.goal===cand.rule.goal));
    if (!usableSources.length) {
      report.results[cand.rowIndex].reason="手動修正を優先";
    } else {
      activeCandidates.push({...cand,usableSources});
    }
  }
  const done=new Set();
  for (const cand of activeCandidates) {
    const {rule}=cand;
    const key=recommendationKey(rule);
    if (done.has(key)) continue;
    done.add(key);
    const group=activeCandidates.filter(v=>recommendationKey(v.rule)===key);
    const mark=reason=>group.forEach(v=>{report.results[v.rowIndex].reason=reason;});
    if (activeCandidates.some(v=>overlaps(rule,v.rule) && recommendationKey(v.rule)!==key)) {
      mark("条件または推奨が矛盾"); continue;
    }
    if (manual.some(r=>overlaps(r,rule))) {
      mark("手動修正を優先"); continue;
    }
    if (data.automation.blocked.includes(key)) {
      mark("復帰・解除済み"); continue;
    }
    const allSources=[];
    const seenUrls=new Set();
    for (const item of group) {
      for (const src of item.usableSources) {
        if (!seenUrls.has(src.url)) { seenUrls.add(src.url); allSources.push({item,src}); }
      }
    }
    const sites=new Set(allSources.map(entry=>entry.src.site));
    const verified=group.some(c=>c.kind==="verified");
    const weak=sites.size<2 && !verified && group.some(c=>c.kind==="practice" && c.rule.minPLv!==undefined);
    if (sites.size<2 && !verified && !weak) {
      mark("独立した出典が不足"); continue;
    }
    const domains=[...new Set(allSources.map(entry=>entry.src.domain))];
    group.forEach(v=>{report.results[v.rowIndex].domains=domains;});

    const existing=rules.find(r=>recommendationKey(r)===key);
    if (rules.some(r=>overlaps(r,rule) && r.direction!==rule.direction)) {
      mark("既存の推奨と矛盾"); continue;
    }
    if (weak && rules.some(r=>!r.weak && overlaps(r,rule))) { mark("既存の強い根拠を優先"); continue; }
    function corroboration({item,src}) {
      if (sites.size<2 || !item.kind || item.kind==="verified") return;
      return allSources.find(e=>e.src.site!==src.site).src.url;
    }
    const previous=existing && support.find(s=>s.url===existing.url)?.also[0];
    const unchanged=existing && !!existing.weak===weak && (
      allSources.some(entry=>entry.src.url===existing.url && previous===corroboration(entry) &&
        entry.item.rule.position===existing.position && entry.item.rule.reason===existing.reason) ||
      (isGroundingRedirect(existing.url) && allSources.some(e=>isGroundingRedirect(e.src.url)) &&
        group.some(c=>c.rule.position===existing.position && c.rule.reason===existing.reason))
    );
    if (unchanged) {
      mark("採用済み・変更なし"); continue;
    }
    // sourceId is a URL in the device format. Never displace an unrelated recommendation.
    const selected=allSources
      .filter(({item})=>sites.size>=2 || item.kind===(weak ? "practice":"verified"))
      .find(({src})=>!rules.some(r=>r.url===src.url && !overlaps(r,rule)));
    if (!selected) {
      mark("出典URLは別の条件で適用中"); continue;
    }
    rules=rules.filter(r=>!overlaps(r,rule));
    rules.push({...selected.item.rule,...(weak ? {weak:true}:{}),url:selected.src.url,title:selected.src.title,
      status:"approved",sourceId:selected.src.url,checkedAt:new Date(selected.item.checked).toISOString()});
    automatic=automatic.filter(url=>rules.some(r=>r.url===url));
    if (!automatic.includes(selected.src.url)) automatic.push(selected.src.url);
    support=support.filter(s=>s.url!==selected.src.url);
    const other=corroboration(selected);
    if (other) support.push({url:selected.src.url,also:[other]});
    report.results[selected.item.rowIndex].url=selected.src.url;
    report.results[selected.item.rowIndex].title=selected.src.title;
    report.adopted++;
    mark(sites.size>=2 ? "採用・複数サイトの出典が一致" : weak ? "採用・実践例（補正半分）" : "採用・単独の検証");
    report.results[selected.item.rowIndex].delta=(rule.direction==="recommend" ? 1:-1)*(weak ? 0.5:1);
  }
  if (report.adopted || report.withdrawn) report.edition=publishEdition(data,rules,automatic,support);
}

// API and worker share non-secret limits. Only the worker needs GEMINI_API_KEY.
export function automaticUpdates(db,env,send=fetch,clock=Date.now,provider=discovery) {
  const account=ledger(db);
  const engine=gemini(env,account,send);
  async function unavailable(revision,worker) {
    if (env.AUTO_ENABLED!=="1" || env.AI_ENABLED!=="1") return "外部AI・検索が無効です。";
    if (env.AUTO_RIGHTS_CONFIRMED!=="1") return "検索結果の利用条件が未確認です。";
    if (!/^[a-f0-9]{40}$/.test(revision) || revision!==env.AUTO_MASTER_VERSION) return "対象外のマスターです。";
    if (!parseBudget(env.AI_BUDGET_YEN)) return "予算が設定されていません。";
    if (engine.name!=="gemini" || !Number.isSafeInteger(provider.cost(engine)) || (worker && !env.GEMINI_API_KEY))
      return "検索・解析の設定が不足しています。";
    if (provider.disabled?.(env,worker)) return "記事・動画の検索設定を確認してください。";
    if (!await account.available(provider.cost(engine),engine.budget))
      return "更新開始に必要な最低額の予算が不足しています。";
  }

  return (master,repo,dispatch)=>{
    const revision=master.revision;
    const ref=db.collection("knowledge").doc(revision);
    const runs=ref.collection("automaticRuns");
    const expired=run=>clock()-Date.parse(run.started)>=lifetime;

    // Receipts outlive the single latest report so replayed keys never run twice.
    // Only the bounded, server-only discovery cache survives report replacement.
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
        if (timedOut && !create) {
          run={...run,status:"interrupted",reason:"タイムアウト"};
          tx.set(runs.doc(String(run.id)),run);
        }
        if (create) {
          const id=Math.max(clock(),(latest ?? 0)+1);
          run={cache:run?.cache ?? {},id,epoch:settings.epoch,requestKey:hash,started:new Date(clock()).toISOString(),
            status:"queued",budgetYen:engine.budget,modelVersion:engine.modelVersion,reservedYen:0,results:[]};
          for (const row of history) tx.delete(runs.doc(String(row.get("id"))));
          tx.set(runs.doc(String(id)),run);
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
      const {cache,removedUrls,results,requestKey,searchSuggestions,usage,budgetYen,modelVersion,...last}=state.run ?? {};
      return Response.json({master:revision,disabled,version:state.version,acceptedId:state.acceptedId,
        last:state.run ? last : undefined},{status:key ? state.acceptedId ? 202 : 422 : 200});
    }

    async function process(task) {
      const {id,requestKey}=task;
      const base=await modify(repo,revision,data=>{
        const run=data.automaticRuns[0];
        if (run?.id!==id || run.requestKey!==requestKey || run.status!=="queued") return false;
        run.status="running";
        run.progress="攻略情報を検索中";
        return true;
      });
      if (!base) return;
      const report=base.automaticRuns[0];
      const guard={revision,id,epoch:report.epoch,expired:()=>expired(report)};
      const key="refresh:"+revision+":"+id+":";
      const candidates=[];
      try {
        const reason=expired(report) ? "タイムアウト" :
          (report.budgetYen!==engine.budget || report.modelVersion!==engine.modelVersion) ? "configuration_changed" :
            await unavailable(revision,true);
        if (reason) report.reason=reason;
        else {
          const edition=base.editions[0];
          const activeUrls=[...(edition?.automatic ?? []),...(edition?.support ?? []).flatMap(s=>s.also)];
          await provider.collect({report,guard,key,candidates,clock,repo,revision,account,engine,master,
            modify,env,send,activeUrls});
        }
      } catch { report.reason="更新処理を完了できませんでした。"; }
      await modify(repo,revision,data=>{
        const live=data.automaticRuns[0];
        if (live?.id!==id || live.status!=="running" || data.automation.epoch!==guard.epoch) return false;
        const final=structuredClone(report);
        delete final.progress;
        if (expired(final)) final.reason="タイムアウト";
        if (final.reason) {
          // A removal must remain discoverable until it is committed with the edition.
          final.cache=live.cache ?? {};
          final.status="failed";
          for (const cand of candidates) final.results[cand.rowIndex].reason="更新中断のため見送り";
        } else {
          decide(data,final,candidates);
          final.status=final.edition ? "completed" : !final.results.length ? "empty" :
            final.results.some(r=>r.reason==="採用済み・変更なし") ? "unchanged" : "skipped";
        }
        for (const summary of final.providers ?? []) {
          const rows=final.results.filter(r=>r.source===summary.source);
          summary.adopted=rows.filter(r=>r.delta!==undefined).length;
          summary.held=rows.filter(r=>!r.reason.startsWith("採用")).length;
        }
        data.automaticRuns=[final];
        return true;
      });
    }

    return {request,process};
  };
}
