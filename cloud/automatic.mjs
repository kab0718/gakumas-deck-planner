import {Failure,overlaps,problem,publishEdition,recommendationKey} from "./shared/backend/knowledge.ts";
import {day,digest,discover,fresh,normalized} from "./discovery.mjs";

const positive=value=>/^[1-9]\d*$/.test(value ?? "") && Number.isSafeInteger(Number(value));
const result=(source,reason)=>({url:source.url,reason});
const providers=["article","youtube"];
const stopErrors=new Set(["payment_required","billing_unknown","budget_exceeded","rate_limit","timeout","stopped"]);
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
  const cache=new Map(), attempts=new Map();
  for (const run of data.automaticRuns) {
    if (run.goal!==goal || !["completed","failed"].includes(run.status) || run.epoch!==data.automation.epoch) continue;
    for (const {url,evidence,attempted} of run.results) {
      if (!url || (!attempted && !evidence) || attempts.has(url)) continue;
      attempts.set(url,evidence?.checked ?? Date.parse(run.started));
      if (evidence && now-evidence.checked<7*day && fresh(evidence.published,now))
        cache.set(url,evidence);
    }
  }
  return {cache,attempts};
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
  let changed=false;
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
    changed=true;
    mark("採用・独立した複数の出典が一致");
  }
  if (changed) report.edition=publishEdition(data,rules,automatic);
}

export function scheduledUpdate(env,account,engine,send=fetch) {
  const cost=Number(env.AUTO_SEARCH_YEN);
  const hosts=(env.AI_ALLOWED_HOSTS ?? "").split(",").map(h=>h.trim()).filter(Boolean);
  if (env.AUTO_ENABLED!=="1" || env.AUTO_RIGHTS_CONFIRMED!=="1" || engine.name!=="gemini" ||
      !engine.configured || !/^[a-f0-9]{40}$/.test(env.AUTO_MASTER_VERSION ?? "") ||
      !env.BRAVE_SEARCH_API_KEY || !env.YOUTUBE_API_KEY || !env.GEMINI_API_KEY || !hosts.length ||
      !positive(env.AUTO_SEARCH_YEN) || !engine.budget) return null;

  return async (master,repo,now)=>{
    const id=Math.floor(now/day);
    const goal=id%2 ? "final_high":"qualifier_stable";
    if (master.revision!==env.AUTO_MASTER_VERSION) return;
    const base=await modify(repo,master.revision,data=>{
      if (data.automation.paused || data.automaticRuns[0]?.id>=id) return false;
      const claim={id,started:new Date(now).toISOString(),goal,epoch:data.automation.epoch,
        status:"running",reservedYen:0,results:[]};
      for (const run of data.automaticRuns) if (run.status==="running") run.status="interrupted";
      data.automaticRuns=[claim,...data.automaticRuns].slice(0,14);
      return true;
    });
    if (!base) return;
    const report=base.automaticRuns[0];
    const guard={revision:master.revision,epoch:report.epoch};
    const key="scheduled:"+master.revision+":"+id+":";
    const sources=new Map();
    const {cache,attempts}=recent(base,goal,now);
    let failed=false;
    for (const kind of providers) {
      const blocked=await account.reserve(key+kind,cost,engine.budget,guard);
      if (blocked) { report.results.push({reason:blocked}); failed=true; break; }
      report.reservedYen+=cost;
      try {
        const rows=await discover(env,kind,goal,now,send);
        for (const row of rows) {
          if (row.reason) { report.results.push(row); continue; }
          if (sources.has(row.url)) { report.results.push(result(row,"重複URL")); continue; }
          sources.set(row.url,row);
        }
      } catch { report.results.push({reason:kind+" 検索失敗"}); failed=true; break; }
    }
    const candidates=[];
    if (!failed) {
      const queue=[];
      for (const source of sources.values()) {
        const saved=cache.get(source.url);
        if (saved && saved.change===source.change) candidates.push(saved);
        else queue.push(source);
      }
      // Prefer changed, then unseen, then due rechecks. Alternate media within a priority.
      const rank=s=>cache.has(s.url) ? -1 : attempts.get(s.url) ?? 0;
      const order=queue.map((s,i)=>{
        const tier=rank(s);
        return {s,tier,index:queue.slice(0,i).filter(v=>v.kind===s.kind && rank(v)===tier).length};
      });
      order.sort((a,b)=>a.tier-b.tier || a.index-b.index);
      for (const [i,{s}] of order.entries()) {
        if (i>=6) { report.results.push(result(s,"件数上限")); continue; }
        if (!await account.current(guard)) {
          report.results.push({reason:"stopped"});
          failed=true;
          break;
        }
        const extracted=await engine.extract(s,master,key+digest(s.url),guard);
        report.reservedYen+=extracted.reservedYen ?? 0;
        const checked=verify(s,extracted,master,now);
        if (typeof checked==="string") {
          report.results.push({...result(s,checked),...(unattemptedErrors.has(checked) ? {} : {attempted:true})});
          if (stopErrors.has(checked)) { failed=true; break; }
        } else candidates.push(checked);
      }
    }
    const rows=candidates.map(evidence=>({url:evidence.rule.url,position:evidence.rule.position,
      evidence,reason:failed ? "更新中断のため見送り" : "見送り"}));
    report.results.unshift(...rows);
    report.status=failed ? "failed" : sources.size ? "completed":"empty";
    // Merge against the latest owner edits. A stop/restore invalidates in-flight work.
    await modify(repo,master.revision,data=>{
      if (data.automaticRuns[0]?.id!==id) return false;
      const final=structuredClone(report);
      if (data.automation.epoch!==guard.epoch) {
        final.status="stopped";
        for (const item of final.results) if (item.evidence) item.reason="停止のため見送り";
      } else if (!failed) decide(data,final,final.results.filter(v=>v.evidence));
      data.automaticRuns[0]=final;
      return true;
    });
  };
}
