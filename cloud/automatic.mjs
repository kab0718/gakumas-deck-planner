import {createHash} from "node:crypto";
import {Failure,overlaps,publishEdition,recommendationKey} from "./shared/backend/knowledge.ts";
import {gemini,isGroundingRedirect,ledger,parseBudget} from "./gemini.mjs";

const digest=value=>createHash("sha256").update(value).digest("hex");
const goals=["qualifier_stable","final_high"];
const goalLabel={qualifier_stable:"選抜安定",final_high:"本戦高評価"};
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
  const manual=rules.filter(r=>!automatic.includes(r.url));
  const activeCandidates=[];
  for (const cand of candidates) {
    const usableSources=cand.sources.filter(s=>!manual.some(r=>r.url===s.url && r.goal===cand.rule.goal));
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
    if (sites.size<2) {
      mark("独立した出典が不足"); continue;
    }
    const domains=[...new Set(allSources.map(entry=>entry.src.domain))];
    group.forEach(v=>{report.results[v.rowIndex].domains=domains;});

    const existing=rules.find(r=>recommendationKey(r)===key);
    const unchanged=existing && (
      group.some(c=>c.usableSources.some(s=>s.url===existing.url) &&
        c.rule.position===existing.position && c.rule.reason===existing.reason) ||
      (isGroundingRedirect(existing.url) && allSources.some(e=>isGroundingRedirect(e.src.url)) &&
        group.some(c=>c.rule.position===existing.position && c.rule.reason===existing.reason))
    );
    if (unchanged) {
      mark("採用済み・変更なし"); continue;
    }
    // sourceId is a URL in the device format. Never displace an unrelated recommendation.
    const selected=allSources.find(({src})=>!rules.some(r=>r.url===src.url && !overlaps(r,rule)));
    if (!selected) {
      mark("出典URLは別の条件で適用中"); continue;
    }
    rules=rules.filter(r=>!overlaps(r,rule));
    rules.push({...selected.item.rule,url:selected.src.url,title:selected.src.title,
      status:"approved",sourceId:selected.src.url,checkedAt:new Date(selected.item.checked).toISOString()});
    automatic=automatic.filter(url=>rules.some(r=>r.url===url));
    if (!automatic.includes(selected.src.url)) automatic.push(selected.src.url);
    report.results[selected.item.rowIndex].url=selected.src.url;
    report.results[selected.item.rowIndex].title=selected.src.title;
    report.adopted++;
    mark("採用・複数サイトの出典が一致");
  }
  if (report.adopted) report.edition=publishEdition(data,rules,automatic);
}

// API and worker share non-secret limits. Only the worker needs GEMINI_API_KEY.
export function automaticUpdates(db,env,send=fetch,clock=Date.now) {
  const account=ledger(db);
  const engine=gemini(env,account,send);
  async function unavailable(revision,worker) {
    if (env.AUTO_ENABLED!=="1" || env.AI_ENABLED!=="1") return "外部AI・検索が無効です。";
    if (env.AUTO_RIGHTS_CONFIRMED!=="1") return "検索結果の利用条件が未確認です。";
    if (!/^[a-f0-9]{40}$/.test(revision) || revision!==env.AUTO_MASTER_VERSION) return "対象外のマスターです。";
    if (!parseBudget(env.AI_BUDGET_YEN)) return "予算が設定されていません。";
    if (engine.name!=="gemini" || !engine.groundingConfigured || (worker && !env.GEMINI_API_KEY))
      return "検索・解析の設定が不足しています。";
    if (!await account.available(engine.groundingCost*goals.length,engine.budget))
      return "検索2回分の予算が不足しています。";
  }

  return (master,repo,dispatch)=>{
    const revision=master.revision;
    const ref=db.collection("knowledge").doc(revision);
    const runs=ref.collection("automaticRuns");
    const expired=run=>clock()-Date.parse(run.started)>=lifetime;

    // Receipts outlive the single latest report so replayed keys never run twice.
    // Retain only the latest button-triggered result; never cache or accumulate search URLs across runs.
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
          run={id,epoch:settings.epoch,requestKey:hash,started:new Date(clock()).toISOString(),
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
      const {results,requestKey,searchSuggestions,usage,budgetYen,modelVersion,...last}=state.run ?? {};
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
        else await collect(report,guard,key,candidates);
      } catch { report.reason="更新処理を完了できませんでした。"; }
      await modify(repo,revision,data=>{
        const live=data.automaticRuns[0];
        if (live?.id!==id || live.status!=="running" || data.automation.epoch!==guard.epoch) return false;
        const final=structuredClone(report);
        delete final.progress;
        if (expired(final)) final.reason="タイムアウト";
        if (final.reason) {
          final.status="failed";
          for (const cand of candidates) final.results[cand.rowIndex].reason="更新中断のため見送り";
        } else {
          decide(data,final,candidates);
          final.status=final.adopted ? "completed" : !final.results.length ? "empty" :
            final.results.some(r=>r.reason==="採用済み・変更なし") ? "unchanged" : "skipped";
        }
        data.automaticRuns=[final];
        return true;
      });
    }

    async function collect(report,guard,key,candidates) {
      const now=clock();
      const suggestions=[];
      for (const [i,goal] of goals.entries()) {
        const saved=await modify(repo,revision,data=>{
          const live=data.automaticRuns[0];
          if (live?.id!==report.id || live.status!=="running") return false;
          live.progress="攻略情報を検索中 "+(i+1)+" / "+goals.length+"（"+goalLabel[goal]+"）";
          live.reservedYen=report.reservedYen;
          return true;
        });
        if (!saved || !await account.current(guard)) { report.reason="stopped"; return; }
        const grounded=await engine.ground(goal,master,key+goal,guard);
        report.reservedYen+=grounded.reservedYen ?? 0;
        if (grounded.usage) (report.usage ??= []).push({goal,...grounded.usage});
        if (grounded.searchSuggestion) suggestions.push({goal,renderedContent:grounded.searchSuggestion});
        if (grounded.errorKind) {
          report.results.push({goal,reason:grounded.errorKind});
          report.reason=grounded.errorKind;
          if (suggestions.length) report.searchSuggestions=suggestions;
          return;
        }
        for (const item of grounded.items) {
          if (item.reason) {
            report.results.push({goal,...(item.url ? {url:item.url}:{}),
              ...(item.domain ? {domain:item.domain}:{}),
              ...(item.title ? {title:item.title}:{}),
              ...(item.position ? {position:item.position}:{}),reason:item.reason});
          } else {
            const rowIndex=report.results.length;
            const domains=[...new Set(item.sources.map(s=>s.domain))];
            report.results.push({goal,url:item.sources[0].url,domain:item.sources[0].domain,
              domains,title:item.sources[0].title,position:item.rule.position,reason:"見送り"});
            candidates.push({rowIndex,rule:item.rule,sources:item.sources,checked:now});
          }
        }
      }
      if (suggestions.length) report.searchSuggestions=suggestions;
    }

    return {request,process};
  };
}
