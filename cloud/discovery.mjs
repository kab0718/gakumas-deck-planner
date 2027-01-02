import {canonical,clean,problem} from "./shared/backend/knowledge.ts";
import {discoverArticles} from "./articles.mjs";
import {discoverVideos} from "./videos.mjs";

// The worker receives only vetted #49 results, never the frames or a user-supplied URL.
export function matchesFor(env,master,id) {
  if (!env.VIDEO_MATCHES_JSON) return [];
  const batch=JSON.parse(env.VIDEO_MATCHES_JSON);
  if (batch?.revision!==master.revision || !Array.isArray(batch.videos?.[id])) return [];
  // Keep ambiguous positions so the time/region check cannot turn two hits into one.
  return batch.videos[id].map(m=>m && Object.hasOwn(master.cards,m.id) ? m : {...m,id:null});
}

function append(item,source,ctx) {
  const {report,candidates,master,clock}=ctx;
  const url=canonical(item.url);
  const title=typeof item.title==="string" ? item.title.slice(0,500):"";
  const rowIndex=report.results.length;
  const row={source,reason:item.reason || "根拠・条件を確認できません",...(url ? {url,title}:{})};
  report.results.push(row);
  if (item.reason || !url || !item.site || !item.rule ||
      !["recommendation","verified","practice"].includes(item.kind)) return;
  let rule;
  try { rule=clean({...item.rule,url,title}); } catch { return; }
  if (problem(rule,master) || (rule.targetMaster && rule.targetMaster!==master.revision)) return;
  Object.assign(row,{goal:rule.goal,position:rule.position,cardId:rule.cardId,planId:rule.planId,
    detail:rule.reason,...(rule.minPLv ? {minPLv:rule.minPLv}:{}),
    ...(item.publishedAt ? {publishedAt:item.publishedAt}:{})});
  if (item.event || item.corrected || (item.validUntil!==undefined && !(Date.parse(item.validUntil)>clock())) ||
      (item.validFrom!==undefined && !(Date.parse(item.validFrom)<=clock()))) {
    row.reason="訂正または適用期間外"; return;
  }
  if (rule.authorPLv!==undefined && rule.minPLv===undefined) {
    row.reason="参考・投稿者のPLvのみ"; return;
  }
  if (item.kind==="practice" && rule.minPLv===undefined) {
    row.reason="参考・実践の最低PLv不明"; return;
  }
  candidates.push({rowIndex,rule,kind:item.kind,checked:clock(),
    sources:[{url,title,site:item.site,domain:new URL(url).hostname}]});
}

async function collect(ctx) {
  const {report,guard,key,clock,repo,revision,account,engine,master,modify,env,send}=ctx;
  const current=()=>account.current(guard);
  report.providers=[];
  report.removedUrls=[];
  for (const [source,discover] of [["Tavily",discoverArticles],["YouTube",discoverVideos]]) {
    const saved=await modify(repo,revision,data=>{
      const live=data.automaticRuns[0];
      if (live?.id!==report.id || live.status!=="running" || data.automation.epoch!==guard.epoch) return false;
      live.progress=source+" で攻略情報を検索・解析中";
      live.reservedYen=report.reservedYen;
      live.providers=structuredClone(report.providers);
      return true;
    });
    if (!saved || !await current()) { report.reason="stopped"; return; }
    const prefix=key+source;
    const summary={source,discovered:0,duplicates:0,analyzed:0,usage:{}};
    report.providers.push(summary);
    let count=0;
    async function analyze(input) {
      if (!await current()) throw Error("stopped");
      const result=await engine.analyze(input,prefix+":gemini:"+count++,guard);
      report.reservedYen+=result.reservedYen ?? 0;
      for (const [field,value] of Object.entries(result.usage ?? {}))
        summary.usage[field]=(summary.usage[field] ?? 0)+value;
      if (result.errorKind) throw Object.assign(Error(result.errorKind),{errorKind:result.errorKind});
      return result.value;
    }
    try {
      if (source==="YouTube" && !await account.quotaReceipt(prefix,guard)) throw Error();
      const result=await discover({env,master,send,previous:report.cache[source],analyze,current,now:clock(),
        activeUrls:ctx.activeUrls,account,guard,key:prefix,matchesFor:({id})=>matchesFor(env,master,id)});
      const {discovered,duplicates,analyzed,usage,errorKind,items,cache}=result;
      Object.assign(summary,{discovered,duplicates,analyzed});
      if (result.candidates!==undefined) summary.candidates=result.candidates;
      if (result.diagnostics) summary.diagnostics=result.diagnostics;
      if (result.searchCredits!==undefined) summary.searchCredits=result.searchCredits;
      if (result.extractCredits!==undefined) summary.extractCredits=result.extractCredits;
      Object.assign(summary.usage,usage);
      report.reservedYen+=result.reservedYen ?? 0;
      if (source==="YouTube" && !await account.record(prefix,usage)) throw Error();
      if (errorKind) summary.errorKind=errorKind;
      if (cache) report.cache[source]=cache;
      for (const item of items) append(item,source,ctx);
      report.removedUrls.push(...(result.removedUrls ?? []).map(canonical).filter(Boolean));
    } catch { summary.errorKind="fetch_error"; }
  }
  if (report.providers.every(p=>p.errorKind)) report.reason=report.providers[0].errorKind;
}

export const discovery={
  collect,cost:engine=>engine.analysisCost,
  disabled:env=>env.ARTICLE_RIGHTS_CONFIRMED!=="1" && env.YOUTUBE_RIGHTS_CONFIRMED!=="1",
};
