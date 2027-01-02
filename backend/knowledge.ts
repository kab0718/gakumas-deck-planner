import { producerFields, validConditions, validProducer } from "../src/conditions.ts";
import type { Rule } from "../src/knowledge.ts";

type Memo = Omit<Rule,"status"|"checkedAt"|"sourceId">;
type Source = { id:number; url:string; title:string; goal:Rule["goal"]; kind:string; status:string;
  lastCheckedAt?:string; lastAppliedAt?:string; fingerprint?:string; errorKind?:string; error?:string };
type Draft = { id:number; requestKey:string; rule:Memo & {sourceId?:string}; status:string; checkedAt:string;
  problem?:string; errorKind?:string; sourceRecordId?:number; runId?:number };
export type Usage = {
  inputTokens?:number; outputTokens?:number; tavilyCredits?:number; youtubeQuota?:number;
  calculatedYen?:number; confirmedYen?:number; freeTierExceeded?:boolean;
};
type Outcome = { usage?:Usage; goal?:Rule["goal"]; sourceId:number; title:string; url:string; status:string; updateIds:number[];
  errorKind?:string; problem?:string; skipped?:boolean };
type Dispatch = (task:{master:string;id:number;requestKey:string;attempt:number})=>Promise<void>;
type Run = { budgetYen?:number|"unlimited"; claim?:{sourceId:number;started:string}; attempt?:number; dispatchedAt?:string; retryOf?:number; id:number; requestKey:string; sourceIds:number[]; status:string; force:boolean; results:Outcome[];
  createdAt:string; finishedAt?:string; extractor:string; modelVersion:string; promptVersion:string;
  usage:{apiCalls:number; estimatedYen:number} };
type Support = { url:string; also:string[] };
type Edition = { support?:Support[]; id:number; created_at:string; rules:Rule[]; automatic?:string[] };
type SearchSuggestion = { goal:Rule["goal"]; renderedContent:string };
type AutomaticRun = { cache?:unknown; removedUrls?:string[]; budgetYen?:number|"unlimited"; modelVersion?:string; usage?:(Usage & {goal:Rule["goal"]})[];
  id:number; epoch:number; started:string; goal?:Rule["goal"]; status:string; reservedYen:number; edition?:number;
  requestKey?:string; reason?:string; adopted?:number; progress?:string;
  searchSuggestions?:SearchSuggestion[];
  results:{goal?:Rule["goal"]; url?:string; domain?:string; domains?:string[]; title?:string; position?:string; reason:string; attempted?:boolean; evidence?:unknown}[];
};
export type Master = {
  revision:string; updatedAt:string;
  cards:Record<string,{name:string; plan:string; max:number; caps:number[]}>;
  idols:Record<string,{plan:string; trainingMax:number; awakeningMax:number}>;
};
export type Records = { sources:Source[]; updates:Draft[]; runs:Run[]; editions:Edition[]; sequence:number;
  automaticRuns:AutomaticRun[]; automation:{latestId?:number; epoch:number; blocked:string[]} };
export const empty = ():Records => ({sources:[],updates:[],runs:[],editions:[],sequence:0,
  automaticRuns:[],automation:{epoch:0,blocked:[]}});
export interface Repository {
  load(revision:string):Promise<Records>;
  save(revision:string, data:Records):Promise<void>;
}
export function memory():Repository {
  const rows = new Map<string,Records>();
  return {
    async load(key) { return structuredClone(rows.get(key) ?? empty()); },
    async save(key,value) { rows.set(key,structuredClone(value)); },
  };
}
export type Extractor = {
  name?:string; modelVersion?:string; promptVersion?:string;
  summary?:()=>Promise<Usage & {reservedYen:number}>;
  cost:number; budget:number|"unlimited";
  extract:(source:Readonly<Source>,master:Master,key?:string)=>Promise<{called?:boolean;usage?:Usage;reservedYen?:number;rule?:Memo; errorKind?:string; fingerprint?:string}>;
};
const examples = [
  {url:"https://www.youtube.com/watch?v=g72Mvj8o5fU",title:"検証用動画",goal:"qualifier_stable"},
  {url:"https://note.com/lively_ruff610/n/n4c6972bfeb38",title:"検証用記事",goal:"final_high"},
  {url:"https://example.com/hif/unknown-card",title:"未登録カード",goal:"qualifier_stable"},
  {url:"https://example.com/hif/fail-timeout",title:"タイムアウト",goal:"qualifier_stable"},
];
export const fixture:Extractor = {
  cost:0,budget:0,
  async extract(source,master) {
    const {url,title,goal} = source;
    const index = examples.findIndex(item=>item.url===url);
    if (url.endsWith("/fail-timeout")) return {errorKind:"timeout"};
    if (url.endsWith("/fail-rate")) return {errorKind:"rate_limit"};
    if (url.endsWith("/fail-fetch")) return {errorKind:"fetch_error"};
    if (index < 0) return {errorKind:"ai_disabled"};
    const cardId = index===2 ? "unknown" : master.cards.H1 ? (index ? "H2":"H1") :
      (index ? "s_card-3-0000":"s_card-2-0000");
    const plan = master.cards[cardId]?.plan;
    return {fingerprint:"fixture-v1-"+index+"-"+goal,rule:{url,title,goal,cardId,modeId:"hif",
      planId:plan && plan!=="any" ? plan:"sense", slot:"helper", minLevel:index ? 40:31,
      position:index ? "本戦の章":"0:42",direction:"recommend",reason:"オフライン検証用の推奨"}};
  },
};

export function canonical(raw:unknown) {
  if (typeof raw!=="string" || raw.length>2048 || !/^https:\/\//i.test(raw)) return "";
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.port || !/^(?:[a-z0-9-]+\.)+[a-z]+$/.test(u.hostname) ||
        /\.(local|internal|localhost)$/.test(u.hostname)) return "";
    if (["youtu.be","youtube.com","www.youtube.com","m.youtube.com"].includes(u.hostname)) {
      const video = u.hostname==="youtu.be" ? u.pathname.slice(1) : u.searchParams.get("v");
      return video && /^[\w-]{11}$/.test(video) ? "https://www.youtube.com/watch?v="+video : "";
    }
    return u.search ? "" : u.origin+u.pathname;
  } catch { return ""; }
}
const now = () => new Date().toISOString();
const paymentProblem="Google AI Studio で Gemini API の前払い残高を確認し、残高の回復後に情報源を選んで更新してください。";
const goalOK = (g:unknown) => g==="qualifier_stable" || g==="final_high";
const text = (v:unknown,max=500) => typeof v==="string" && v.trim().length>0 && v.length<=max;
export function problem(rule:Memo,m:Master) {
  if (!Object.hasOwn(m.cards,rule.cardId) || (rule.partner && !Object.hasOwn(m.cards,rule.partner.cardId)))
    return ["unknown_card","未登録のカードです"];
  if (!validProducer(rule))
    return ["invalid_input","PLv・解放対象・メモリーレンタル条件が不正です"];
  if (rule.modeId!=="hif" || !goalOK(rule.goal) ||
      !["recommend","caution"].includes(rule.direction) ||
      !validConditions(rule,{card:id=>m.cards[id],idol:id=>m.idols[id]}))
    return ["invalid_input","対象または必要Lv・育成条件が不正です"];
  if (![rule.title,rule.position,rule.reason].every(v=>text(v)) || !canonical(rule.url))
    return ["invalid_input","出典と根拠を確認してください"];
}
const ruleFields = new Set([...producerFields,"url","title","position","reason","modeId","goal","planId","slot","cardId",
  "minLevel","direction","minTraining","minAwakening","idolId","minLimitBreak","partner"]);
const partnerFields = new Set(["cardId","slot","minLevel","minLimitBreak"]);
export function clean(input:unknown):Memo {
  if (!input || typeof input!=="object" || Array.isArray(input)) throw new Failure(422);
  const raw = input as Record<string,unknown>;
  const entries = Object.entries(raw).filter(([,v])=>v!==undefined);
  if (entries.some(([k])=>!ruleFields.has(k))) throw new Failure(422);
  const rule = Object.fromEntries(entries.filter(([k])=>k!=="url" && k!=="partner"));
  if (Object.values(rule).some(v=>typeof v!=="number" && typeof v!=="string")) throw new Failure(422);
  if (raw.partner!==undefined) {
    if (!raw.partner || typeof raw.partner!=="object" || Array.isArray(raw.partner)) throw new Failure(422);
    const partnerEntries = Object.entries(raw.partner).filter(([,v])=>v!==undefined);
    if (partnerEntries.some(([k])=>!partnerFields.has(k))) throw new Failure(422);
    rule.partner = Object.fromEntries(partnerEntries);
    if (Object.values(rule.partner as object).some(v=>typeof v!=="number" && typeof v!=="string")) throw new Failure(422);
  }
  return {...rule,url:canonical(raw.url)} as Memo;
}
export class Failure extends Error {
  status:number;
  constructor(status:number,message="入力または対象を確認してください。") { super(message); this.status=status; }
}
function requireItem<T>(value:T|undefined) {
  if (!value) throw new Failure(404);
  return value;
}
function requestKey(key:unknown) {
  if (typeof key!=="string" || !/^[\w-]{8,80}$/.test(key)) throw new Failure(422);
  return key;
}
function ids(value:unknown) {
  if (!Array.isArray(value) || !value.length || !value.every(n=>Number.isSafeInteger(n) && n>0))
    throw new Failure(422);
  return [...new Set<number>(value)];
}
function check(d:Draft,m:Master) {
  const error = problem(d.rule,m);
  d.checkedAt=now();
  d.status=error ? "failed":"pending";
  d.errorKind=error?.[0];
  d.problem=error?.[1];
  if (!error) d.rule.sourceId=d.rule.url;
}
function publicItem<T extends {requestKey:string}>({requestKey:_,...rest}:T) { return rest; }

// A manual correction takes precedence even if it changes the slot or level.
export function overlaps(a:Memo,b:Memo) {
  const cards=(r:Memo)=>JSON.stringify([r.cardId,r.partner?.cardId].sort());
  return a.goal===b.goal && cards(a)===cards(b) &&
    (a.planId===b.planId || a.planId==="any" || b.planId==="any") &&
    (!a.idolId || !b.idolId || a.idolId===b.idolId);
}
export function recommendationKey(rule:Memo) {
  const terms=[rule,...(rule.partner ? [rule.partner]:[])].map(r=>
    JSON.stringify([r.cardId,r.slot,r.minLevel,r.minLimitBreak])).sort();
  // Preserve persisted exclusion keys for recommendations without PLv conditions.
  const key:(string|number|null|undefined|string[])[]=[rule.goal,rule.planId,rule.idolId,rule.minTraining,rule.minAwakening,terms,rule.direction];
  if (rule.minPLv!==undefined) {
    key.push(rule.minPLv,rule.unlockKind,rule.unlockName?.normalize("NFKC").trim(),rule.rentalPLv,rule.targetMaster);
  } else if (rule.authorPLv!==undefined) {
    key.push(null,rule.authorPLv);
  }
  return JSON.stringify(key);
}
export function publishEdition(data:Records,rules:Rule[],automatic:string[],support:Support[]=[]) {
  if (!data.editions.length) data.editions.push({id:++data.sequence,created_at:now(),rules:[]});
  data.editions.unshift({id:++data.sequence,created_at:now(),rules,automatic,
    support:support.filter(s=>automatic.includes(s.url))});
  data.editions=data.editions.slice(0,4);
  return data.sequence;
}

export function createApi(masters:Master[], repo:Repository=memory(),
    enqueue:(task:()=>Promise<void>)=>void=task=>queueMicrotask(()=>{
      void task().catch(()=>console.error("試験用ジョブを完了できません。受付IDで状態を確認してください。"));
    }), extractor:Extractor=fixture, cloud=false, dispatch?:Dispatch,
    refresh?:(key?:string)=>Promise<Response>) {
  // Local single-process transaction queue. Always read fresh state before an approval or job.
  let tail = Promise.resolve();
  const scheduledRuns = new Set<string>();
  const promptVersion=extractor.promptVersion ?? "extract-v1";
  function serial<T>(task:()=>Promise<T>) {
    const pending=tail.then(task);
    tail=pending.then(()=>{},()=>{});
    return pending;
  }
  async function inspect(m:Master) {
    const current=(await repo.load(m.revision)).editions[0];
    return { revision:m.revision,cardCount:Object.keys(m.cards).length,editionVersion:current?.id ?? 0,
      ruleCount:current?.rules.length ?? 0,updatedAt:m.updatedAt };
  }
  function schedule(m:Master,kind:"manual"|"run",id:number) {
    if (kind==="manual") {
      enqueue(()=>serial(async()=>{
        const data=await repo.load(m.revision);
        const d=data.updates.find(v=>v.id===id);
        if (!d || d.status!=="queued") return;
        check(d,m);
        await repo.save(m.revision,data);
      }));
      return;
    }
    const runKey=m.revision+":"+id;
    if (scheduledRuns.has(runKey)) return;
    scheduledRuns.add(runKey);
    enqueue(()=>execute(m,id));
  }

  async function execute(m:Master,id:number) {
    const runKey=m.revision+":"+id;
    try {
        const remaining=await serial(async()=>{
          const data=await repo.load(m.revision);
          const run=data.runs.find(v=>v.id===id);
          if (!run || !["queued","running"].includes(run.status)) return undefined;
          if (run.status!=="running" || (cloud && !run.dispatchedAt)) {
            run.status="running";
            if (cloud) run.dispatchedAt=now();
            await repo.save(m.revision,data);
          }
          const done=new Set(run.results.map(r=>r.sourceId));
          return run.sourceIds.filter(sid=>!done.has(sid));
        });
        if (!remaining) return;
        for (const sid of remaining) {
          const target=await serial(async()=>{
            const data=await repo.load(m.revision);
            const run=data.runs.find(v=>v.id===id);
            if (!run || run.status!=="running") return "stop" as const;
            if (run.results.some(r=>r.sourceId===sid)) return "skip" as const;
            const source=data.sources.find(s=>s.id===sid);
            if (!source) {
              run.results.push({sourceId:sid,url:"",title:"削除済みの情報源",status:"failed",
                errorKind:"fetch_error",problem:"情報源が見つかりません。",updateIds:[]});
              await repo.save(m.revision,data);
              return "skip" as const;
            }
            if (cloud) {
              if (run.claim) {
                if (Date.now()-Date.parse(run.claim.started)<300000) throw new Failure(409);
                // A process stopped after claiming the source. Never repeat a possibly billed call.
                const claimedId=run.claim.sourceId;
                const claimed=data.sources.find(s=>s.id===claimedId);
                if (!run.results.some(r=>r.sourceId===claimedId)) {
                  run.results.push({sourceId:claimedId,goal:claimed?.goal,url:claimed?.url ?? "",
                    title:claimed?.title ?? "削除済みの情報源",status:"failed",
                    errorKind:"billing_unknown",problem:"呼び出しの完了を確認できません。",updateIds:[]});
                }
                delete run.claim;
                if (claimed) {
                  claimed.status="failed";
                  claimed.errorKind="billing_unknown";
                  claimed.error="呼び出しの完了を確認できません。";
                }
                await repo.save(m.revision,data);
                if (claimedId===sid) return "skip" as const;
              }
              if (run.modelVersion!==(extractor.modelVersion ?? "offline-fixture-v1") ||
                  run.extractor!==(extractor.name ?? "fixture") ||
                  (run.extractor==="gemini" && (run.budgetYen!==extractor.budget || run.promptVersion!==promptVersion))) {
                source.status="failed";
                source.errorKind="configuration_changed";
                source.error="解析設定が変更されました。設定を確認し、新しく更新を開始してください。";
                run.results.push({sourceId:sid,url:source.url,goal:source.goal,title:source.title,status:"failed",
                  errorKind:source.errorKind,problem:source.error,updateIds:[]});
                await repo.save(m.revision,data);
                return "skip" as const;
              }
              if (run.results.some(r=>r.errorKind==="payment_required")) {
                source.status="failed";
                source.errorKind="payment_required";
                source.error="同じ更新で残高不足が発生したため未送信です。"+paymentProblem;
                run.results.push({sourceId:sid,url:source.url,goal:source.goal,title:source.title,status:"failed",
                  errorKind:source.errorKind,problem:source.error,updateIds:[]});
                await repo.save(m.revision,data);
                return "skip" as const;
              }
              run.claim={sourceId:sid,started:now()};
              if (!run.dispatchedAt) run.dispatchedAt=now();
              await repo.save(m.revision,data);
            }
            return {source:{...source},jobKey:JSON.stringify([m.revision,run.requestKey,sid])};
          });
          if (target==="stop") return;
          if (target==="skip") continue;
          const {source:targetSource,jobKey}=target;
          let outcome:Awaited<ReturnType<Extractor["extract"]>>;
          try {
            outcome=await extractor.extract({...targetSource},m,jobKey);
          } catch { outcome={errorKind:"billing_unknown"}; }
          const commit=()=>serial(async()=>{
            const data=await repo.load(m.revision);
            const run=data.runs.find(v=>v.id===id);
            if (cloud && run?.claim?.sourceId!==sid) return;
            if (!run || run.status!=="running" || run.results.some(r=>r.sourceId===sid)) return;
            const source=data.sources.find(s=>s.id===sid);
            delete run.claim;
            run.usage.estimatedYen=(run.usage.estimatedYen ?? 0)+(outcome.reservedYen ?? 0);
            if (outcome.called || extractor.cost>0) run.usage.apiCalls=(run.usage.apiCalls ?? 0)+1;
            const item:Outcome={sourceId:sid,goal:targetSource.goal,url:targetSource.url,title:targetSource.title,status:"failed",updateIds:[]};
            if (outcome.usage) item.usage=outcome.usage;
            run.results.push(item);
            if (source) source.lastCheckedAt=now();
            if (outcome.errorKind || !outcome.rule) {
              item.errorKind=outcome.errorKind ?? "fetch_error";
              item.problem=item.errorKind==="payment_required" ? paymentProblem+
                (outcome.reservedYen ? "予算予約の解除を確認できませんでした。" : "") : "解析を完了できませんでした。";
            } else if (cloud && outcome.rule.url!==targetSource.url) {
              item.errorKind="url_mismatch";
              item.problem="対象URLが一致しません。";
            } else if (!run.force && outcome.fingerprint && outcome.fingerprint===source?.fingerprint) {
              item.status="unchanged";
              item.skipped=true;
            } else {
              let rule:Memo|undefined;
              try { rule=clean({...outcome.rule,url:targetSource.url}); }
              catch {
                item.errorKind="invalid_input";
                item.problem="抽出結果の形式を確認してください。";
              }
              if (rule) {
                if (rule.goal!==targetSource.goal) {
                  item.errorKind="invalid_input";
                  item.problem="指定した目標と抽出結果の目標が一致しません。";
                } else {
                  const d:Draft={id:++data.sequence,requestKey:"run-"+id+"-s-"+sid,sourceRecordId:sid,runId:id,
                    rule,status:"queued",checkedAt:now()};
                  check(d,m);
                  data.updates.unshift(d);
                  item.updateIds.push(d.id);
                  item.status=d.status;
                  item.errorKind=d.errorKind;
                  item.problem=d.problem;
                  if (!d.problem && source) source.fingerprint=outcome.fingerprint;
                }
              }
            }
            if (source) {
              source.status=item.status==="pending" ? "ok":item.status;
              source.errorKind=item.errorKind;
              source.error=item.problem;
            }
            await repo.save(m.revision,data);
          });
          // Keep the known result across unrelated writes. Never call the extractor twice.
          for (let attempt=0;;attempt++) {
            try { await commit(); break; }
            catch (error) { if (!(error instanceof Failure && error.status===409 && attempt<4)) throw error; }
          }
        }
        await serial(async()=>{
          const data=await repo.load(m.revision);
          const run=data.runs.find(v=>v.id===id);
          if (!run || run.status!=="running") return;
          const failed=run.results.filter(r=>r.status==="failed").length;
          run.status=failed===run.sourceIds.length ? "failed":failed ? "partial":"completed";
          run.finishedAt=now();
          await repo.save(m.revision,data);
        });
      } finally {
        scheduledRuns.delete(runKey);
      }
  }

  async function route(method:string,url:URL,b:Record<string,unknown>) {
    const path=url.pathname;
    if (method==="GET" && path==="/api/masters") return Response.json({masters:await Promise.all(masters.map(inspect))});
    if (method==="GET" && path.startsWith("/api/masters/")) {
      const m=requireItem(masters.find(v=>v.revision===path.slice("/api/masters/".length)));
      const {cardCount:_,...info}=await inspect(m);
      return Response.json({...info,cards:Object.fromEntries(Object.entries(m.cards).map(([id,{caps,...c}])=>[id,c]))});
    }
    if (!/^\/api\/knowledge(\/|$)/.test(path)) throw new Failure(404);
    const revision=url.searchParams.get("master") ?? b.master;
    if (!revision) throw new Failure(422);
    const m=requireItem(masters.find(v=>v.revision===revision));
    if (cloud && (path.endsWith("/migrate") || (!dispatch && path.startsWith("/api/knowledge/runs"))))
      throw new Failure(404);
    const action=path.slice("/api/knowledge".length);
    if (action==="/refresh" && refresh && cloud && m.revision!=="hif-test-1") {
      if (method==="GET") return refresh();
      if (method==="POST") return refresh(requestKey(b.requestKey));
    }
    const data=await repo.load(m.revision);
    const active=data.editions[0];
    const jobs:Array<["manual"|"run",number]>=[];
    const activeRun=(r:Run)=>["queued","running"].includes(r.status);
    const stalled=(r:Run)=>activeRun(r) && (cloud ?
      !r.dispatchedAt || Date.now()-Date.parse(r.dispatchedAt)>15*60*1000 :
      !scheduledRuns.has(m.revision+":"+r.id) && !jobs.some(([k,id])=>k==="run" && id===r.id));
    function retryable(run:Run) {
      return run.results.filter(v=>v.status==="failed" &&
        (cloud ? ["timeout","rate_limit","fetch_error"].includes(v.errorKind ?? "") : v.errorKind!=="billing_unknown") &&
        data.sources.some(s=>s.id===v.sourceId && (!cloud || s.goal===v.goal)) &&
        !data.runs.some(r=>r.retryOf===run.id && r.sourceIds.includes(v.sourceId))).map(v=>v.sourceId);
    }
    async function state() {
      const visible=data.runs.filter((r,i)=>i<15 || activeRun(r) || String(r.id)===url.searchParams.get("run"));
      const linked=new Set(visible.flatMap(r=>r.sourceIds));
      const otherMasters=(await Promise.all(masters.filter(v=>v!==m).map(inspect))).filter(v=>v.ruleCount);
      return {master:m.revision,version:data.editions[0]?.id ?? 0,rules:data.editions[0]?.rules ?? [],
        automation:cloud && m.revision!=="hif-test-1" ? {
          runs:data.automaticRuns.slice(0,1).map(({results,requestKey:_,cache:_cache,removedUrls:_removed,...run})=>({...run,results:results.map(({evidence:_,attempted:__,...item})=>item)})),
        } : undefined,
        publishedAt:data.editions[0]?.created_at ?? null, previous:data.editions.slice(1,4).map(({id,created_at})=>({id,created_at})),
        updates:data.updates.filter(v=>v.status!=="approved").filter((v,i)=>i<50 || visible.some(r=>r.id===v.runId)).map(publicItem),
        sources:data.sources.filter((v,i)=>i<100 || linked.has(v.id)),runs:visible.map(r=>({
          ...publicItem(r),
          stalled:stalled(r),retryable:activeRun(r) ? [] : retryable(r),
        })),otherMasters,examples:cloud ? [] : examples,
        metering:await extractor.summary?.().catch(()=>undefined),
        extractor:{mode:dispatch ? "tasks" : cloud ? "manual":"fixture",aiEnabled:extractor.name==="gemini",maxSourcesPerRun:5,maxCostYen:extractor.budget,
          estimatedYenPerSource:extractor.cost,modelVersion:extractor.modelVersion ?? "offline-fixture-v1",promptVersion}};
    }
    if (method==="GET" && !action) return Response.json(await state());
    if (method!=="POST") throw new Failure(404);
    function createDraft(key:string,rule:unknown) {
      const existing=data.updates.find(d=>d.requestKey===key);
      if (existing) return existing;
      const draft:Draft={id:++data.sequence,requestKey:key,rule:clean(rule),status:"queued",checkedAt:now()};
      data.updates.unshift(draft);
      if (cloud) check(draft,m);
      else jobs.push(["manual",draft.id]);
      return draft;
    }
    function requireMatchingSource(d:Draft) {
      if (cloud && d.runId!==undefined && !data.sources.some(s=>s.id===d.sourceRecordId &&
          s.url===d.rule.url && s.goal===d.rule.goal)) throw new Failure(409,"情報源が削除されたか、目標が変わりました。再解析してください。");
    }
    let status=200, body:unknown;
    const match=/^\/(\d+)\/(approve|dismiss|retry)$/.exec(action);
    const sourceRemove=/^\/sources\/(\d+)\/remove$/.exec(action);
    const retry=/^\/runs\/(\d+)\/retry_failed$/.exec(action);
    const resume=/^\/runs\/(\d+)\/resume$/.exec(action);
    if (!action) {
      if (new TextEncoder().encode(JSON.stringify(b.rule)).length>8192) throw new Failure(413);
      body=publicItem(createDraft(requestKey(b.requestKey),b.rule));
      status=202;
    } else if (action==="/sources") {
      const url=canonical(b.url), goal=b.goal ?? "qualifier_stable";
      if (!url || !goalOK(goal) || !text(b.title,120)) throw new Failure(422);
      const title=String(b.title).trim();
      const existing=data.sources.find(s=>s.url===url);
      if (existing) {
        if (cloud && data.runs.some(r=>activeRun(r) && r.sourceIds.includes(existing.id))) throw new Failure(409);
        if (existing.goal!==goal) {
          delete existing.fingerprint;
          if (cloud) {
            existing.status="unfetched";
            delete existing.error;
            delete existing.errorKind;
            for (const d of data.updates) if (d.sourceRecordId===existing.id && d.status==="pending") {
              d.status="failed";
              d.errorKind="goal_mismatch";
              d.problem="目標変更前の候補です。新しい目標で再解析してください。";
            }
          }
        }
        Object.assign(existing,{title,goal});
      } else data.sources.unshift({id:++data.sequence,title,url,goal,status:"unfetched",
        kind:url.startsWith("https://www.youtube.com/") ? "youtube":"article"});
      status=201;
    } else if (sourceRemove) {
      const source=requireItem(data.sources.find(s=>s.id===Number(sourceRemove[1])));
      if (data.runs.some(r=>["queued","running"].includes(r.status) && r.sourceIds.includes(source.id))) throw new Failure(409);
      data.sources=data.sources.filter(s=>s!==source);
      for (const d of data.updates) if (d.sourceRecordId===source.id) {
        delete d.sourceRecordId;
        if (cloud && d.status==="pending") {
          d.status="failed"; d.errorKind="fetch_error"; d.problem="削除済みの情報源です。";
        }
      }
    } else if (resume) {
      const run=requireItem(data.runs.find(v=>v.id===Number(resume[1])));
      if (!["queued","running"].includes(run.status)) throw new Failure(409);
      if (dispatch && !stalled(run)) throw new Failure(409);
      if (dispatch) { run.attempt=(run.attempt ?? 0)+1; delete run.dispatchedAt; }
      if (!scheduledRuns.has(m.revision+":"+run.id)) jobs.push(["run",run.id]);
      body={...await state(),acceptedRun:publicItem(run)};
      status=202;
    } else if (action==="/runs" || retry) {
      const key=requestKey(b.requestKey);
      let run=data.runs.find(r=>r.requestKey===key);
      if (run) {
        if (dispatch && (run.retryOf!==(retry ? Number(retry[1]):undefined) ||
            ((b.sourceIds!==undefined || !retry) && JSON.stringify(ids(b.sourceIds))!==JSON.stringify(run.sourceIds)) ||
            (!retry && (b.force ?? false)!==run.force)))
          throw new Failure(409);
        if (dispatch && (!activeRun(run) || run.dispatchedAt)) return Response.json({...await state(),acceptedRun:publicItem(run)},{status:202});
        if (activeRun(run) && !scheduledRuns.has(m.revision+":"+run.id))
          jobs.push(["run",run.id]);
      } else {
        if (dispatch && retry && activeRun(requireItem(data.runs.find(v=>v.id===Number(retry[1]))))) throw new Failure(409);
        const allowed=retry ? retryable(requireItem(data.runs.find(v=>v.id===Number(retry[1])))) : [];
        const selected=retry && b.sourceIds===undefined ? allowed : ids(b.sourceIds);
        if (retry && selected.some(id=>!allowed.includes(id))) throw new Failure(422);
        if (!selected.length || selected.length>5) throw new Failure(422);
        if (b.force!==undefined && typeof b.force!=="boolean") throw new Failure(422);
        const reserved=data.runs.reduce((n,r)=>n+(Number.isFinite(r.usage?.estimatedYen) ? r.usage.estimatedYen : 0),0);
        const estimatedYen=selected.length*extractor.cost;
        if (!cloud && extractor.budget!=="unlimited" &&
            (!(Number.isFinite(extractor.budget) && extractor.budget>=0) || reserved+estimatedYen>extractor.budget))
          throw new Failure(422,"更新費用が上限を超えます。");
        if (dispatch && data.runs.some(r=>activeRun(r) && r.sourceIds.some(id=>selected.includes(id)))) throw new Failure(409);
        for (const id of selected) requireItem(data.sources.find(s=>s.id===id)).status="queued";
        run={id:++data.sequence,requestKey:key,...(retry ? {retryOf:Number(retry[1])}:{}),status:"queued",sourceIds:selected,force:!!retry || b.force===true,
          results:[],createdAt:now(),budgetYen:extractor.budget,extractor:extractor.name ?? "fixture",modelVersion:extractor.modelVersion ?? "offline-fixture-v1",
          promptVersion,usage:{apiCalls:0,estimatedYen}};
        data.runs.unshift(run);
        jobs.push(["run",run.id]);
      }
      body={...await state(),acceptedRun:publicItem(run)};
      status=202;
    } else if (action==="/migrate") {
      const from=requireItem(masters.find(v=>v.revision===b.fromMaster));
      const rules=(await repo.load(from.revision)).editions[0]?.rules;
      const key=requestKey(b.requestKey);
      if (from===m || !rules?.length || key.length>50) throw new Failure(422);
      rules.forEach(({status:_s,sourceId:_id,checkedAt:_c,weak:_w,...r},i)=>createDraft(key+"-m"+i,r));
      status=202;
    } else if (match && match[2]!=="approve") {
      const d=requireItem(data.updates.find(x=>x.id===Number(match[1])));
      if (match[2]==="dismiss") {
        if (!["pending","failed"].includes(d.status)) throw new Failure(404);
        data.updates=data.updates.filter(x=>x!==d);
      } else {
        if (d.status==="failed") {
          requireMatchingSource(d);
          d.status="queued"; delete d.problem; delete d.errorKind;
          if (cloud) check(d,m);
          else jobs.push(["manual",d.id]);
        }
        status=202;
        body=publicItem(d);
      }
    } else if (match || ["/approve_batch","/restore","/remove"].includes(action)) {
      if (b.base!==(active?.id ?? 0)) throw new Failure(409);
      let rules=active?.rules ?? [];
      let automatic=active?.automatic ?? [];
      let support=active?.support;
      const block=(rule:Rule)=>{
        const key=recommendationKey(rule);
        if (!data.automation.blocked.includes(key)) data.automation.blocked.push(key);
      };
      if (action==="/restore") {
        const restored=requireItem(data.editions.find(e=>e.id===b.edition));
        for (const r of rules) if (automatic.includes(r.url) &&
          !restored.rules.some(v=>recommendationKey(r)===recommendationKey(v) &&
            r.url===v.url && r.position===v.position && r.reason===v.reason)) block(r);
        rules=restored.rules;
        automatic=restored.automatic ?? [];
        support=restored.support;
        const running=data.automaticRuns[0];
        if (running && ["queued","running"].includes(running.status)) {
          running.status="stopped";
          running.reason="旧版に戻したため中断";
        }
        data.automation.epoch++;
      } else if (action==="/remove") {
        const removed=requireItem(rules.find(r=>r.sourceId===b.sourceId));
        if (automatic.includes(removed.url)) block(removed);
        rules=rules.filter(r=>r.sourceId!==b.sourceId);
      } else {
        const selected=match ? [Number(match[1])] : ids(b.ids).sort((a,b)=>a-b);
        for (const id of selected) {
          const d=requireItem(data.updates.find(v=>v.id===id && v.status==="pending"));
          requireMatchingSource(d);
          if (problem(d.rule,m)) throw new Failure(422);
          d.status="approved";
          const source=data.sources.find(s=>s.id===d.sourceRecordId);
          if (source) source.lastAppliedAt=now();
          rules=[...rules.filter(r=>r.sourceId!==d.rule.url && !(automatic.includes(r.url) && overlaps(r,d.rule))),{...d.rule,status:"approved",sourceId:d.rule.url,checkedAt:d.checkedAt}];
          automatic=automatic.filter(url=>url!==d.rule.url);
        }
      }
      publishEdition(data,rules,automatic.filter(url=>rules.some(r=>r.url===url)),support);
    } else throw new Failure(404);
    await repo.save(m.revision,data);
    for (const [kind,id] of jobs) {
      if (!dispatch || kind!=="run") { schedule(m,kind,id); continue; }
      const run=requireItem(data.runs.find(r=>r.id===id));
      try {
        await dispatch({master:m.revision,id,requestKey:run.requestKey,attempt:run.attempt ?? 0});
      } catch {
        throw new Failure(503,"受付 #"+id+" を保存しました。状態を確認し、中断分を再開してください。");
      }
      // The worker may already have advanced the generation. Never overwrite its progress.
      run.dispatchedAt=now();
      try { await repo.save(m.revision,data); }
      catch (error) {
        if (!(error instanceof Failure && error.status===409)) throw error;
        Object.assign(data,await repo.load(m.revision));
      }
      body={...await state(),acceptedRun:publicItem(data.runs.find(r=>r.id===id) ?? run)};
    }
    return Response.json(body ?? await state(),{status});
  }

  const handle=async (request:Request) => {
    try {
      const url=new URL(request.url), headers=request.headers;
      if ((cloud ? headers.get("X-Planner")!=="knowledge" : headers.get("X-Gakumas")!=="local") || ![null,"same-origin"].includes(headers.get("Sec-Fetch-Site")) ||
          (headers.has("Origin") && headers.get("Origin")!==url.origin) ||
          (request.method!=="GET" && headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()!=="application/json")) throw new Failure(403);
      const b=request.method==="GET" ? {} : await request.json().catch(()=>null);
      if (!b || typeof b!=="object" || Array.isArray(b)) throw new Failure(422);
      return await serial(()=>route(request.method,url,b));
    } catch (err) {
      if (err instanceof Failure) return Response.json({error:err.message},{status:err.status});
      throw err;
    }
  };
  return Object.assign(handle,{async processTask(task:Parameters<Dispatch>[0]) {
    const m=requireItem(masters.find(v=>v.revision===task.master));
    const run=requireItem((await repo.load(m.revision)).runs.find(r=>r.id===task.id && r.requestKey===task.requestKey));
    if (task.attempt!==(run.attempt ?? 0) || !["queued","running"].includes(run.status)) return;
    await execute(m,run.id);
  }});
}
