import { useEffect, useRef, useState } from "react";
import { idols, cards, cardFor, goals, idolFor, plans, version, type Goal } from "./catalog.ts";
import { applicability, validKnowledge, type Knowledge, type Rule } from "./knowledge.ts";
import { suggestionSrcDoc, validSearchSuggestion } from "./groundingSuggestion.ts";
import { inProgress, type RefreshRun, type RefreshState } from "./knowledgeRefresh.ts";
import {
  destructiveActionCopy,
  sameDestructiveAction,
  type DestructiveKnowledgeAction,
} from "./knowledgeConfirm.ts";
import type { Usage } from "../backend/knowledge.ts";
import type { Selection } from "./profile.ts";

type Draft = {
  id: number; status: "queued" | "failed" | "pending"; rule: Rule;
  problem?: string; errorKind?: string; runId?: number; checkedAt: string;
};
type SourceItem = {
  id: number; url: string; title: string; kind: "youtube" | "article"; goal: Goal;
  status: "unfetched" | "queued" | "ok" | "unchanged" | "failed";
  errorKind?: string; error?: string; fingerprint?: string;
  lastCheckedAt?: string; lastAppliedAt?: string;
};

const formatAmount = (value: number) => Number.isFinite(value) ? String(Number(value.toFixed(6))) : "不明";

function UsageDetails({usage}: {usage: Usage}) {
  return <small>
    {usage.freeTierExceeded && "無料枠超過の記録あり ・ "}
    {usage.tavilyCredits!==undefined && "Tavily "+formatAmount(usage.tavilyCredits)+"クレジット ・ "}
    {usage.youtubeQuota!==undefined && "YouTube "+usage.youtubeQuota+"回 ・ "}
    {(usage.inputTokens!==undefined || usage.outputTokens!==undefined) &&
      "Gemini 入力 "+(usage.inputTokens ?? "不明")+" / 出力 "+(usage.outputTokens ?? "不明")+" トークン ・ "}
    単価換算 {usage.calculatedYen===undefined ? "不明" : Number.isFinite(usage.calculatedYen) ? formatAmount(usage.calculatedYen)+"円" : "不明"} ・
    確認済み請求額 {usage.confirmedYen===undefined ? "未確認" : Number.isFinite(usage.confirmedYen) ? formatAmount(usage.confirmedYen)+"円" : "未確認"}
  </small>;
}

type RunResult = {
  usage?:Usage;
  sourceId: number; url: string; title: string; status: string;
  errorKind?: string; problem?: string; skipped?: boolean; updateIds: number[];
};
type RunItem = {
  id: number; status: "queued" | "running" | "completed" | "partial" | "failed";
  retryable?:number[]; extractor: string; modelVersion: string; promptVersion: string; force: boolean;
  sourceIds: number[]; results: RunResult[];
  usage: { apiCalls?: number; inputTokens?: number; outputTokens?: number; estimatedYen?: number };
  createdAt: string; finishedAt?: string; stalled?: boolean;
};
type ExtractorInfo = {
  mode: string; aiEnabled: boolean; modelVersion: string; promptVersion: string;
  maxSourcesPerRun: number; maxCostYen: number | "unlimited"; estimatedYenPerSource: number;
};
type ExampleSource = { url: string; title: string; goal: Goal };
type OtherMaster = { revision: string; editionVersion: number; ruleCount: number };
type State = Knowledge & {
  metering?:Usage & {reservedYen:number};
  automation?: { runs:(RefreshRun & {
    goal?:Goal; reservedYen:number; usage?:(Usage & {goal:Goal})[];
    searchSuggestions?:{goal:Goal; renderedContent:string}[];
    withdrawn?:number;
    providers?:{source:string; discovered:number; duplicates:number; analyzed:number; held?:number; adopted?:number;
      errorKind?:string; usage:Usage; diagnostics?:{elapsedMs:number; searchCalls:number; videoCalls:number; matched:number};
      searchCredits?:number; extractCredits?:number}[];
    results:{source?:string; delta?:number; detail?:string; cardId?:string; planId?:string; minPLv?:number;
      publishedAt?:string; goal?:Goal; url?:string; domain?:string; domains?:string[]; title?:string; position?:string; reason:string}[];
  })[] };
  previous: { id: number; created_at: string }[];
  updates: Draft[];
  sources?: SourceItem[];
  runs?: RunItem[];
  extractor?: ExtractorInfo;
  examples?: ExampleSource[];
  otherMasters?: OtherMaster[];
  publishedAt?: string;
};
type Props = { producerLevel?:number; refreshState?:RefreshState; startRefresh:()=>void; checkRefresh:()=>void; current?: Knowledge; selection: Selection; apply: (data: Knowledge) => Promise<void> };

const date = (stamp: string) => new Date(stamp).toLocaleString("ja-JP");
const stale = (stamp?: string) => !!stamp && Date.now() - Date.parse(stamp) > 30 * 86400000;
const cloud = import.meta.env.MODE === "cloud";
const path = "/api/knowledge";

const sourceStatusLabel: Record<SourceItem["status"], string> = {
  unfetched: "未取得", queued: "更新待ち", ok: "取得済み", unchanged: "変更なし", failed: "失敗",
};
const runStatusLabel: Record<RunItem["status"], string> = {
  queued: "受付済み", running: "解析中", completed: "完了", partial: "一部失敗", failed: "失敗",
};
const errorKindLabel: Record<string, string> = {
  stopped:"停止中", unverified_source:"出典を確認できません", timeout: "タイムアウト", rate_limit: "API利用制限（429）", fetch_error: "取得失敗",
  payment_required: "Gemini API 前払い残高不足（HTTP 402）",
  missing_search_suggestions: "検索サジェストが取得できません", invalid_search_suggestions: "検索サジェストが不正です",
  quota_exceeded:"割当上限に到達", invalid_input: "形式不備", unknown_card: "不明カード", ai_disabled: "AI無効",
  billing_unknown: "課金結果不明", budget_exceeded:"予算超過", estimate_unknown:"費用見積不能",
  configuration_changed:"解析設定変更", url_mismatch:"URL不一致", goal_mismatch:"目標不一致",
};

async function request(route = "", body?: object) {
  const response = await fetch(path + route + "?master=" + encodeURIComponent(version), {
    method: body ? "POST" : "GET",
    headers: { ...(cloud ? { "X-Planner": "knowledge" } : { "X-Gakumas": "local" }), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (response.status === 409) throw Error("他の画面で更新されました。最新の版を確認してください。");
  if (!response.ok) {
    let detail = "";
    try { detail = (await response.json())?.error ?? ""; } catch { /* ignore */ }
    throw Error(detail || "更新サーバーに接続できないか、入力が不正です。");
  }
  return response.json();
}

const unlockKindLabel = (kind?: string) => kind === "skill" ? "スキルカード" : kind === "drink" ? "Pドリンク" : kind;

function Citation({ rule, producerLevel, memoryRental }: { rule: Rule; producerLevel?:number; memoryRental?:string }) {
  const result = applicability(rule,{producerLevel,memoryRental});
  const hasPLvFields = [rule.minPLv,rule.unlockKind,rule.unlockName,rule.rentalPLv,rule.targetMaster].some(v=>v!==undefined);
  return <div className="citation">
    <b>{cardFor(rule.cardId)?.name ?? "不明なカード"} Lv{rule.minLevel}〜　{rule.direction === "recommend" ? "推奨" : "注意"}</b>
    <small>{plans[rule.planId] ?? rule.planId} ・ {goals[rule.goal] ?? rule.goal} ・ {rule.slot === "helper" ? "助っ人" : "自前"}</small>
    {rule.idolId && <small>{idolFor(rule.idolId)?.title ?? rule.idolId}</small>}
    {rule.minAwakening !== undefined && <small>才能開花 {rule.minAwakening}以上</small>}
    {rule.minTraining !== undefined && <small>特訓 {rule.minTraining}以上</small>}
    {rule.minLimitBreak !== undefined && <small>上限解放 {rule.minLimitBreak}以上</small>}
    {rule.partner && <small>相方　{rule.partner.slot === "helper" ? "助っ人" : "自前"} {cardFor(rule.partner.cardId)?.name ?? rule.partner.cardId}
     　Lv{rule.partner.minLevel}以上 {rule.partner.minLimitBreak !== undefined && rule.partner.minLimitBreak+"凸以上"}</small>}
    {rule.authorPLv!==undefined && <small>投稿者の実践 PLv{rule.authorPLv}</small>}
    {hasPLvFields && (() => {
      const detail = [unlockKindLabel(rule.unlockKind), rule.unlockName, rule.minPLv!==undefined ? "最低PLv"+rule.minPLv : undefined].filter(Boolean).join(" ") +
        (rule.rentalPLv!==undefined ? "（メモリーレンタル時 PLv"+rule.rentalPLv+"）" : "");
      return <small>
        {detail}
        {rule.targetMaster && <span title={rule.targetMaster}>{detail ? " ・ " : ""}対象版 {rule.targetMaster.slice(0,12)}</span>}
      </small>;
    })()}
    <small>PLv判定　{result.status} ・ {result.reason}{!result.applies && "（未適用）"}</small>
    <p>{rule.reason}</p>
    <small>{rule.sourceId ? <a href={rule.sourceId} target="_blank" rel="noreferrer">{rule.title}</a> : rule.title} ・ {rule.position}</small>
    {rule.sourceId && <small>{rule.sourceId}</small>}
    {rule.checkedAt && <small>確認 {date(rule.checkedAt)}{stale(rule.checkedAt) && " ・ 要確認"}</small>}
  </div>;
}

function ConfirmBox({
  action,
  busy,
  onCancel,
  onConfirm,
}: {
  action: DestructiveKnowledgeAction;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const copy = destructiveActionCopy(action);
  return <div className="confirm-box" role="region" aria-label={copy.heading}>
    <p><b>{copy.heading}</b></p>
    <p>{copy.detail}</p>
    <div className="inline-actions">
      <button type="button" disabled={busy} onClick={onCancel}>キャンセル</button>
      <button type="button" className="danger" disabled={busy} onClick={onConfirm}>
        {busy ? "処理中…" : copy.confirmLabel}
      </button>
    </div>
  </div>;
}

function refreshLabel(run:RefreshRun) {
  const labels:Record<string,string>={
    queued:"受付済み",running:run.progress ?? "更新中",interrupted:"中断",failed:"更新失敗",stopped:"中断",
    completed:run.edition ? "v"+run.edition+" を配信"+(run.adopted ? " ・ "+run.adopted+"件採用":"") : "確認済み",
    empty:"変更なし ・ 検索結果0件",skipped:"変更なし ・ 全件見送り",unchanged:"変更なし ・ 採用済み",
  };
  return (labels[run.status] ?? run.status)+(run.reason ? " ・ "+(errorKindLabel[run.reason] ?? run.reason) : "");
}

export function KnowledgePanel({ producerLevel, current, selection, apply, refreshState, startRefresh, checkRefresh }: Props) {
  const [data, setData] = useState<State>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [card, setCard] = useState(selection.helperId ?? cards[0].id);
  const [plan, setPlan] = useState(idolFor(selection.idolId).plan);
  const [slot, setSlot] = useState<"helper" | "owned">("helper");
  const [partnerId, setPartnerId] = useState("");
  const [partnerSlot, setPartnerSlot] = useState<"owned" | "helper">("owned");
  const [minPLvInput, setMinPLvInput] = useState("");
  const [unlockKind, setUnlockKind] = useState("");
  const [message, setMessage] = useState("");
  const [confirmAction, setConfirmAction] = useState<DestructiveKnowledgeAction>();
  const [selectedSources, setSelectedSources] = useState<number[]>([]);
  const [forceRun, setForceRun] = useState(false);
  const requestId = useRef(crypto.randomUUID());
  const runRequestId = useRef(crypto.randomUUID());
  const retryKeys = useRef(new Map<string, string>());
  const inFlight = useRef(false);
  const candidates = cards.filter(c => c.plan === "any" || c.plan === plan);
  const chosen = candidates.find(c => c.id === card) ?? candidates[0];
  const partnerCandidates = candidates.filter(c => c.id !== chosen.id);
  const activePartner = partnerCandidates.find(c => c.id === partnerId);

  const automation = data?.automation;
  const latestRun = automation?.runs[0];
  const suggestions = (latestRun?.searchSuggestions ?? []).filter(s => validSearchSuggestion(s.renderedContent));
  const last=refreshState?.last;
  const running=inProgress(last);
  const sources = data?.sources ?? [];
  const runs = data?.runs ?? [];
  const extractor = data?.extractor;
  const canRun=!cloud || extractor?.mode==="tasks";
  const maxPerRun = extractor?.maxSourcesPerRun ?? 5;
  const activeSelected = selectedSources.filter(id => sources.some(s => s.id === id));
  const pendingDrafts = (data?.updates ?? []).filter(item => item.status === "pending");

  async function refresh() {
    const state: State = await request();
    if (!validKnowledge(state)) throw Error("マスター版と攻略情報が一致しません。");
    setData(state);
  }

  async function run(fn: () => Promise<void>) {
    if (inFlight.current) return false;
    inFlight.current = true;
    setError(""); setMessage(""); setBusy(true);
    try { await fn(); return true; }
    catch (err) { setError((err instanceof Error ? err.message : "更新に失敗しました。") + " 端末の適用版は維持しています。"); return false; }
    finally { inFlight.current = false; setBusy(false); }
  }

  useEffect(() => { void run(refresh); }, []);
  // Refresh detailed history and the manual approval base once a background run finishes.
  const history=automation?.runs[0];
  useEffect(()=>{
    if (last && !running && data && !busy && !error &&
        (!history || last.id>history.id || (last.id===history.id && inProgress(history)))) void run(refresh);
  },[last?.id,last?.status,busy,error,history?.id,history?.status]);
  useEffect(() => {
    const polling = data?.updates.some(item => item.status === "queued") ||
      data?.runs?.some(r => (r.status === "queued" || r.status === "running") && !r.stalled);
    if (busy || error || !polling) return;
    const timer = setTimeout(() => void run(refresh), 1500);
    return () => clearTimeout(timer);
  }, [data, busy, error]);

  function publish(route: string, patch = {}) {
    return run(async () => {
      const next: State = await request(route, { base: data?.version, ...patch });
      if (!validKnowledge(next)) throw Error("取得したデータを検証できませんでした。");
      setData(next);
      try { await apply(next); } finally { checkRefresh(); }
      setMessage("承認済みの版を端末に保存しました。");
    });
  }

  async function executeConfirmed(action: DestructiveKnowledgeAction) {
    const copy = destructiveActionCopy(action);
    if (action.kind === "remove-rule") {
      const ok = await publish(copy.route, { sourceId: action.sourceId });
      if (ok) setConfirmAction(undefined);
      return;
    }
    const ok = await run(async () => {
      const next: State = await request(copy.route, {});
      if (!validKnowledge(next)) throw Error("取得したデータを検証できませんでした。");
      setData(next);
      if (action.kind === "remove-source") {
        setSelectedSources(prev => prev.filter(id => id !== action.sourceId));
        setMessage(`情報源「${action.title}」を削除しました。`);
      } else {
        setMessage(`受付 #${action.draftId} を取り下げました。`);
      }
    });
    if (ok) setConfirmAction(undefined);
  }

  function toggleSource(id: number) {
    runRequestId.current = crypto.randomUUID();
    setSelectedSources(prev => {
      if (prev.includes(id)) return prev.filter(x => x !== id);
      if (prev.length >= maxPerRun) return prev;
      return [...prev, id];
    });
  }

  return <main className="knowledge">
    <div className="heading"><h1>攻略情報</h1><button disabled={busy} onClick={() => {checkRefresh();void run(refresh);}}>状態を確認</button></div>
    <p>
      端末で適用中　{current ? "v" + current.version + " ・ " + current.rules.length + "件" : "未適用"}
      　／　{!canRun ? "手入力のみ（外部AI無効）" : extractor?.aiEnabled
        ? `Gemini API有効（${extractor.modelVersion} ・ ${extractor.maxCostYen==="unlimited" ? "累積上限なし" : "累積上限 ¥"+extractor.maxCostYen} ・ 1回${maxPerRun}件まで）`
        : `外部AI無効（オフライン検証 ・ 上限0円 ・ 1回${maxPerRun}件まで）`}
    </p>
    {data?.metering && <div className="metering">
      <small>累積予約額 {data.metering.reservedYen}円 ・ 以下は記録済みの利用分のみ</small>
      <UsageDetails usage={data.metering}/>
    </div>}
    {error && <p role="alert" className="notice">{error}</p>}
    {message && <p role="status">{message}</p>}

    {refreshState && <section className="sheet">
      <div className="heading">
        <h2>H.I.F 選抜・本戦</h2>
        <button className="primary" disabled={!refreshState.master || !!refreshState.disabled || running ||
          refreshState.checking || refreshState.sending || refreshState.saving || !!refreshState.warning} onClick={startRefresh}>攻略情報を更新</button>
      </div>
      <p>Tavily と YouTube で選抜安定・本戦高評価の攻略情報を探し、根拠と条件を確認できたものを次の編成に反映します。</p>
      <p role="status">{refreshState.sending ? "受付中…" : refreshState.warning ? refreshState.warning :
        refreshState.saving ? "配信版を端末で確認中…" :
        !refreshState.master ? "更新状況を確認中…" : !last ? "まだ更新していません。" :
        last.edition && current?.version===last.edition ? "反映完了 ・ v"+last.edition+(last.adopted ? " ・ "+last.adopted+"件採用":"") :
        refreshLabel(last)}</p>
      {refreshState.disabled && !running && <p>更新できません。{refreshState.disabled}</p>}
      {!!suggestions.length && <div className="search-suggestions">
        <small>Google 検索サジェスト</small>
        {suggestions.map((s, i) => <div className="search-suggestion" key={s.goal + "-" + i}>
          <small>{goals[s.goal] ?? s.goal}</small>
          <iframe
            className="suggestion-frame"
            title={"Google 検索サジェスト（" + (goals[s.goal] ?? s.goal) + "）"}
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
            srcDoc={suggestionSrcDoc(s.renderedContent)}
          />
        </div>)}
      </div>}
      {latestRun && <details className="refresh-results">
        <summary>直近の更新結果・出典と判定理由（{date(latestRun.started)} ・ 予約額 {latestRun.reservedYen}円）</summary>
        {!!latestRun.withdrawn && <p>出典の訂正・削除などにより {latestRun.withdrawn} 件の補正を解除しました。</p>}
        {latestRun.providers?.map(p=><div key={p.source}>
          <strong>{p.source}</strong> ・ 発見 {p.discovered} ・ 重複 {p.duplicates} ・ 解析 {p.analyzed}
          {p.held!==undefined && <> ・ 保留 {p.held} ・ 採用 {p.adopted}</>}
          {p.errorKind && <> ・ {errorKindLabel[p.errorKind] ?? p.errorKind}</>}
          {p.diagnostics && <div>検索 {p.diagnostics.searchCalls}回 ・ 動画情報 {p.diagnostics.videoCalls}回 ・ 照合済み {p.diagnostics.matched}件 ・ {p.diagnostics.elapsedMs}ms</div>}
          {p.searchCredits!==undefined && <div>検索 {p.searchCredits} ・ 本文取得 {p.extractCredits ?? 0} クレジット</div>}
          <div><UsageDetails usage={p.usage}/></div>
        </div>)}
        {latestRun.usage?.map(usage=><div key={usage.goal}>{(goals[usage.goal] ?? usage.goal)+" ・ "}<UsageDetails usage={usage}/></div>)}
        {!latestRun.results.length && <p>該当する候補はありませんでした。</p>}
        {latestRun.results.map((v,i)=><p key={i}>{v.goal && goals[v.goal]+" ・ "}{errorKindLabel[v.reason] ?? v.reason}
          {v.domains?.length ? " ・ "+v.domains.join(" / ") : v.domain ? " ・ "+v.domain : ""}
          {v.url && <> ・ <a href={v.url} target="_blank" rel="noreferrer">{v.title ?? v.url}</a></>}
          {v.publishedAt && " ・ "+date(v.publishedAt)}
          {v.position && " ・ "+v.position}
          {v.cardId && <> ・ {cards.find(c=>c.id===v.cardId)?.name ?? v.cardId} ・ {v.planId && plans[v.planId]}</>}
          {v.minPLv && " ・ PLv"+v.minPLv+"以上"}
          {v.detail && " ・ "+v.detail}
          {v.delta!==undefined && <> ・ 条件一致時 {v.delta>0 ? "+":""}{v.delta}</>}</p>)}
      </details>}
    </section>}

    <section className="sheet sources-sheet">
      <div className="heading">
        <h2>情報源{canRun && "と一括更新"} <small>{sources.length}件登録</small></h2>
        {canRun && <div className="inline-actions">
          <label className="inline-check"><input type="checkbox" checked={forceRun} onChange={e => {
            setForceRun(e.target.checked);
            runRequestId.current = crypto.randomUUID();
          }}/>強制再解析</label>
          <button className="primary" disabled={busy || !data || !activeSelected.length} onClick={() => run(async () => {
            const next: State = await request("/runs", {
              requestKey: runRequestId.current,
              sourceIds: activeSelected,
              force: forceRun,
            });
            if (!validKnowledge(next)) throw Error("取得したデータを検証できませんでした。");
            setData(next);
            runRequestId.current = crypto.randomUUID();
            setMessage(`${activeSelected.length}件の更新を受け付けました。`);
          })}>選択して更新（{activeSelected.length} / {maxPerRun}件）</button>
        </div>}
      </div>

      <form className="source-form" onSubmit={e => {
        e.preventDefault();
        const form = e.currentTarget;
        const fields = Object.fromEntries(new FormData(form));
        void run(async () => {
          const next: State = await request("/sources", {
            url: fields.url, title: fields.title, goal: fields.goal,
          });
          if (!validKnowledge(next)) throw Error("取得したデータを検証できませんでした。");
          setData(next);
          form.reset();
          setMessage("情報源を登録しました（同一URLは統合します）。");
        });
      }}>
        <input name="title" required maxLength={120} placeholder="情報源タイトル" aria-label="情報源タイトル"/>
        <input name="url" required type="url" pattern="https://.+" maxLength={500} placeholder="https://（公開記事・クエリなし、またはYouTube）" aria-label="情報源URL"/>
        <select name="goal" defaultValue={selection.goal} aria-label="対象の目標">
          {(Object.keys(goals) as Goal[]).map(g => <option key={g} value={g}>{goals[g]}</option>)}
        </select>
        <button disabled={busy || !data}>情報源を追加</button>
      </form>

      {!cloud && !sources.length && !!data?.examples?.length && <div className="examples">
        <p>初回は下の検証用サンプルURLを登録して、一括更新・失敗時の保留・承認・旧版復帰を試せます（外部通信なし）。</p>
        <button disabled={busy} onClick={() => run(async () => {
          let latest: State | undefined;
          for (const ex of data.examples ?? []) {
            latest = await request("/sources", ex);
          }
          if (latest && validKnowledge(latest)) {
            setData(latest);
            setSelectedSources((latest.sources ?? []).slice(0, maxPerRun).map(s => s.id));
            setMessage("検証用の情報源を登録しました。「選択して更新」で一括処理を確認できます。");
          }
        })}>サンプル情報源をまとめて登録（{data.examples.length}件）</button>
      </div>}

      {!!sources.length && <div className="source-list">
        {sources.map(src => {
          const checked = activeSelected.includes(src.id);
          const sourceAction: DestructiveKnowledgeAction = { kind: "remove-source", sourceId: src.id, title: src.title };
          const confirming = sameDestructiveAction(confirmAction, sourceAction);
          return <div className={"source-row" + (checked ? " checked" : "")} key={src.id}>
            <div className="source-row-main">
              <label className="source-pick">
                {canRun && <input type="checkbox" checked={checked}
                  disabled={!checked && activeSelected.length >= maxPerRun}
                  onChange={() => toggleSource(src.id)}/>}
                <span>
                  <b>{src.title}</b>
                  <small>{src.kind === "youtube" ? "YouTube" : "記事"} ・ {goals[src.goal]} ・ 状態: {sourceStatusLabel[src.status]}{src.errorKind ? `（${errorKindLabel[src.errorKind] ?? src.errorKind}）` : ""}</small>
                  <small><a href={src.url} target="_blank" rel="noreferrer">{src.url}</a></small>
                  <small>
                    確認: {src.lastCheckedAt ? date(src.lastCheckedAt) : "未確認"}{stale(src.lastCheckedAt) && "（要確認）"}
                    　/　反映: {src.lastAppliedAt ? date(src.lastAppliedAt) : "未反映"}
                    {!src.fingerprint && src.lastCheckedAt && " ・ 変更検知不明"}
                  </small>
                  {src.error && <small role="alert">{src.error}</small>}
                </span>
              </label>
              {!confirming && <button type="button" className="link" disabled={busy} onClick={() => setConfirmAction(sourceAction)}>削除</button>}
            </div>
            {confirming && <ConfirmBox action={sourceAction} busy={busy} onCancel={() => setConfirmAction(undefined)} onConfirm={() => void executeConfirmed(sourceAction)}/>}
          </div>;
        })}
      </div>}
    </section>

    <div className="knowledge-grid">
      <div>
        <form className="sheet" onChange={() => { requestId.current = crypto.randomUUID(); }} onSubmit={e => {
          e.preventDefault();
          const form = e.currentTarget;
          const fields = Object.fromEntries(new FormData(form));
          const { authorPLv,minPLv,rentalPLv,unlockKind,unlockName,partnerId,partnerSlot,partnerLevel,partnerBreak,idolId,minAwakening,minTraining,minLimitBreak,...basic } = fields;
          const rule = { ...basic, modeId:"hif", minLevel:Number(fields.minLevel),
            authorPLv:authorPLv ? Number(authorPLv):undefined,
            minPLv:minPLv ? Number(minPLv):undefined, targetMaster:minPLv ? version:undefined,
            rentalPLv:unlockKind==="skill" && rentalPLv ? Number(rentalPLv):undefined,
            unlockKind:unlockKind || undefined, unlockName:unlockKind ? String(unlockName ?? "").trim() || undefined : undefined,
            idolId:idolId || undefined, minAwakening:minAwakening ? Number(minAwakening):undefined,
            minTraining:minTraining ? Number(minTraining):undefined,
            minLimitBreak:minLimitBreak ? Number(minLimitBreak):undefined,
            partner:partnerId ? {cardId:partnerId,slot:partnerSlot,minLevel:Number(partnerLevel),
              minLimitBreak:partnerBreak ? Number(partnerBreak):undefined} : undefined };
          void run(async () => {
            await request("", { requestKey: requestId.current, rule });
            await refresh();
            form.reset();
            setPartnerId("");
            setPartnerSlot("owned");
            setMinPLvInput("");
            setUnlockKind("");
            requestId.current = crypto.randomUUID();
          });
        }}>
          <h2>出典付きメモを手入力で追加</h2>
          <small>自動取得を使わない場合や、取得できない情報源の補完に使えます。同じURLは承認時に置き換えます。</small>
          <label>タイトル<input name="title" required maxLength={120}/></label>
          <label>記事・動画のURL<input name="url" required type="url" pattern="https://.+" placeholder="https://" maxLength={500}/></label>
          <label>参照位置<input name="position" required placeholder="例　2:15、選抜試験の章" maxLength={100}/></label>
          <div className="pair">
            <label>プラン<select name="planId" value={plan} onChange={e => setPlan(e.target.value)}>
              {["sense", "logic", "anomaly"].map(p => <option key={p} value={p}>{plans[p]}</option>)}</select></label>
            <label>目標<select name="goal" defaultValue={selection.goal}>
              {(Object.keys(goals) as Goal[]).map(g => <option key={g} value={g}>{goals[g]}</option>)}</select></label>
          </div>
          <label>サポカ<select name="cardId" value={chosen.id} onChange={e => setCard(e.target.value)}>
            {candidates.map(c => <option key={c.id} value={c.id}>{c.name}（{c.rarity}）</option>)}</select></label>
          <div className="pair">
            <label>必要Lv<input name="minLevel" type="number" min={1} max={chosen.max} defaultValue={1} required/></label>
            <label>対象<select name="slot" value={slot} onChange={e => {
              const next = e.target.value as "helper" | "owned";
              setSlot(next);
              if (next === "helper" && partnerSlot === "helper") setPartnerSlot("owned");
            }}><option value="helper">助っ人</option><option value="owned">自前</option></select></label>
          </div>
          {(cloud || import.meta.env.MODE === "rehearsal") && <details>
            <summary>PLv・育成段階と相方の条件（任意）</summary>
            <label>Pアイドル<select name="idolId"><option value="">指定なし</option>
              {idols.filter(i=>i.plan===plan).map(i=><option key={i.id} value={i.id}>{i.person}「{i.title}」</option>)}
            </select></label>
            <small title={version}>PLv条件の根拠を参照位置と理由に記入してください。対象版は {version.slice(0,12)} です。</small>
            <label>投稿者の実践PLv<input type="number" name="authorPLv" min={1}/></label>
            <label>攻略に必要な最低PLv<input type="number" name="minPLv" min={1} value={minPLvInput}
              required={!!unlockKind} onChange={e => setMinPLvInput(e.target.value)}/></label>
            <label>解放対象<select name="unlockKind" value={unlockKind} onChange={e => setUnlockKind(e.target.value)}><option value="">指定なし</option>
              <option value="skill">スキルカード</option><option value="drink">Pドリンク</option>
            </select></label>
            <label>解放対象の名前<input name="unlockName" maxLength={100} pattern=".*\S.*" disabled={!unlockKind} required={!!unlockKind}/></label>
            {(() => {
              const minPLvNum = Number(minPLvInput);
              const canRent = unlockKind === "skill" && Number.isSafeInteger(minPLvNum) && minPLvNum > 1;
              return <label>メモリーレンタル時の最低PLv（スキルカードのみ）<input type="number" name="rentalPLv" min={1}
                max={canRent ? minPLvNum - 1 : undefined} disabled={!canRent}/></label>;
            })()}
            <label>最低特訓<input type="number" name="minTraining" min={0} max={7}/></label>
            <label>最低才能開花<input type="number" name="minAwakening" min={0} max={4}/></label>
            <label>最低上限解放<input type="number" name="minLimitBreak" min={0} max={4}/></label>
            <label>相方<select name="partnerId" value={activePartner?.id ?? ""} onChange={e => setPartnerId(e.target.value)}><option value="">指定なし</option>
              {partnerCandidates.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
            </select></label>
            <label>相方の枠<select name="partnerSlot" value={slot === "helper" ? "owned" : partnerSlot} onChange={e => setPartnerSlot(e.target.value as "owned" | "helper")}>
              <option value="owned">自前</option>
              <option value="helper" disabled={slot === "helper"}>助っ人</option>
            </select></label>
            <label>相方の最低Lv<input type="number" name="partnerLevel" min={1} max={activePartner?.max ?? 60} defaultValue={1} required={!!activePartner}/></label>
            <label>相方の最低上限解放<input type="number" name="partnerBreak" min={0} max={4}/></label>
          </details>}
          <label>評価<select name="direction"><option value="recommend">推奨</option><option value="caution">注意</option></select></label>
          <label>根拠<textarea name="reason" required maxLength={500} rows={3}/></label>
          <button className="primary" disabled={busy || !data}>下書きを検査</button>
        </form>

        {!!runs.length && <details className="sheet">
          <summary>登録URLの更新履歴・再試行</summary>
          {runs.map(item => {
            const eligible=item.retryable ?? item.results.filter(r=>r.status==="failed" && r.errorKind!=="billing_unknown" && sources.some(s=>s.id===r.sourceId)).map(r=>r.sourceId);
            const failedCount=eligible.length;
            const retrySources=async (sourceIds:number[])=>{
              const slotKey=item.id+":"+sourceIds.join(",");
              const key=retryKeys.current.get(slotKey) ?? crypto.randomUUID();
              retryKeys.current.set(slotKey,key);
              const next: State = await request("/runs/" + item.id + "/retry_failed", { requestKey: key,sourceIds });
              if (!validKnowledge(next)) throw Error("取得したデータを検証できませんでした。");
              retryKeys.current.delete(slotKey);
              setData(next);
              setMessage(`失敗した${sourceIds.length}件の再試行を受け付けました。`);
            };
            return <div className="observation" key={item.id}>
              <small>バッチ #{item.id} ・ {item.stalled ? "中断" : runStatusLabel[item.status]} ・ {item.sourceIds.length}件 ・ {date(item.createdAt)}</small>
              <small>{item.extractor}（{item.modelVersion} / {item.promptVersion}） ・ API呼出 {item.usage.apiCalls ?? 0}回 ・ 予約額 ¥{item.usage.estimatedYen ?? 0}</small>
              {item.sourceIds.filter(id=>!item.results.some(r=>r.sourceId===id)).map(id=>
                <small key={id}>{sources.find(s=>s.id===id)?.title ?? "削除済みの情報源"} ・ 処理待ち</small>)}
              {item.results.map((r, i) => <div className="run-detail" key={i}>
                <span>{r.title}</span>
                {r.usage && <UsageDetails usage={r.usage}/>}
                {cloud && eligible.includes(r.sourceId) && <button disabled={busy} onClick={()=>run(()=>retrySources([r.sourceId]))}>この情報源を再試行</button>}
                <small>{r.status === "pending" ? "承認待ち作成" : r.status === "unchanged" ? "変更なし（スキップ）" : `失敗（${errorKindLabel[r.errorKind ?? ""] ?? r.errorKind ?? "エラー"}）`}{r.problem ? ` — ${r.problem}` : ""}</small>
              </div>)}
              {item.stalled && <button disabled={busy} onClick={() => run(async () => {
                const next: State = await request("/runs/" + item.id + "/resume", {});
                if (!validKnowledge(next)) throw Error("取得したデータを検証できませんでした。");
                setData(next);
                setMessage(`バッチ #${item.id} の未処理分を再開しました。`);
              })}>中断分を再開</button>}
              {!["queued","running"].includes(item.status) && failedCount > (cloud ? 1 : 0) &&
                <button disabled={busy} onClick={()=>run(()=>retrySources(eligible))}>失敗分のみ再試行（{failedCount}件）</button>}
            </div>;
          })}
        </details>}
      </div>

      <div>
        <section className="sheet">
          <div className="heading">
            <h2>承認待ち・検査状況</h2>
            {pendingDrafts.length >= 2 && <button className="primary" disabled={busy} onClick={() =>
              publish("/approve_batch", { ids: pendingDrafts.map(d => d.id) })
            }>承認待ち{pendingDrafts.length}件をまとめて反映</button>}
          </div>
          {!data?.updates.length && <p>下書きはありません。</p>}
          {data?.updates.map(item => {
            const previous = data.rules.find(r => r.sourceId === item.rule.sourceId);
            const cardName = cardFor(item.rule.cardId)?.name ?? item.rule.cardId;
            const dismissAction: DestructiveKnowledgeAction | undefined =
              item.status === "failed" || item.status === "pending"
                ? { kind: "dismiss-draft", draftId: item.id, status: item.status, title: item.rule.title, cardName }
                : undefined;
            const confirmingDismiss = dismissAction ? sameDestructiveAction(confirmAction, dismissAction) : false;
            return <div className="observation" key={item.id}>
              <small>受付 #{item.id}{item.runId ? `（バッチ #${item.runId}）` : ""} ・ {date(item.checkedAt)}</small>
              {!previous && item.status==="pending" && <p>追加候補</p>}
              {previous && <><p>この出典の登録内容を置き換えます。</p><Citation producerLevel={producerLevel} memoryRental={selection.memoryRental} rule={previous}/><b>変更後</b></>}
              <Citation producerLevel={producerLevel} memoryRental={selection.memoryRental} rule={item.rule}/>
              {item.status === "queued" ? <p>検査待ち</p> : item.status === "failed" ?
                <><p role="alert">{item.errorKind ? `[${errorKindLabel[item.errorKind] ?? item.errorKind}] ` : ""}{item.problem}</p>
                  <div className="inline-actions">
                    <button type="button" disabled={busy} onClick={() => void run(async () => {
                      await request("/" + item.id + "/retry", {}); await refresh();
                    })}>再試行</button>
                    {!confirmingDismiss && dismissAction && <button type="button" disabled={busy} onClick={() => setConfirmAction(dismissAction)}>取り下げる</button>}
                  </div>
                  {confirmingDismiss && dismissAction && <ConfirmBox action={dismissAction} busy={busy} onCancel={() => setConfirmAction(undefined)} onConfirm={() => void executeConfirmed(dismissAction)}/>}
                </> :
                <>
                  <div className="inline-actions">
                    <button type="button" disabled={busy} className="primary" onClick={() => void publish("/" + item.id + "/approve")}>採用して反映</button>
                    {!confirmingDismiss && dismissAction && <button type="button" disabled={busy} onClick={() => setConfirmAction(dismissAction)}>取り下げる</button>}
                  </div>
                  {confirmingDismiss && dismissAction && <ConfirmBox action={dismissAction} busy={busy} onCancel={() => setConfirmAction(undefined)} onConfirm={() => void executeConfirmed(dismissAction)}/>}
                </>}
            </div>;
          })}
        </section>

        <section className="sheet">
          <h2>{data ? "承認済み v" + data.version : "端末の承認済みメモ"}</h2>
          {data && <small>{data.publishedAt && "反映 " + date(data.publishedAt)}</small>}
          {data && data.version !== (current?.version ?? 0) &&
            <button disabled={busy} onClick={() => void run(() => apply(data))}>この版を端末に保存</button>}
          {!(data ?? current)?.rules.length && <p>攻略情報なしで比較できます。</p>}
          {(data ?? current)?.rules.map(r => {
            const removeAction: DestructiveKnowledgeAction = {
              kind: "remove-rule",
              sourceId: r.sourceId,
              title: r.title,
              cardName: cardFor(r.cardId)?.name ?? r.cardId,
            };
            const confirmingRemove = sameDestructiveAction(confirmAction, removeAction);
            return <div className="observation" key={r.sourceId}>
              <Citation producerLevel={producerLevel} memoryRental={selection.memoryRental} rule={r}/>
              {data && (!confirmingRemove ?
                <button type="button" disabled={busy} onClick={() => setConfirmAction(removeAction)}>適用から外す</button> :
                <ConfirmBox action={removeAction} busy={busy} onCancel={() => setConfirmAction(undefined)} onConfirm={() => void executeConfirmed(removeAction)}/>)}
            </div>;
          })}
          {!!data?.otherMasters?.length && !data.rules.length && <div className="observation">
            <small>他マスター版の承認済みメモを再検査して引き継ぎ下書きを作成できます（互換性のないカードは保留されます）。</small>
            <div className="inline-actions">{data.otherMasters.map(m => <button key={m.revision} disabled={busy} onClick={() => run(async () => {
              const next: State = await request("/migrate", { fromMaster: m.revision, requestKey: crypto.randomUUID().slice(0, 36) });
              if (!validKnowledge(next)) throw Error("取得したデータを検証できませんでした。");
              setData(next);
              setMessage(`${m.revision.slice(0, 12)} の ${m.ruleCount}件を引き継ぎ検査に登録しました。`);
            })}>{m.revision.slice(0, 12)} から引き継ぐ（{m.ruleCount}件）</button>)}</div>
          </div>}
        </section>

        {!!data?.previous.length && <section className="sheet">
          <h2>以前の版に戻す</h2>
          <p>選んだ版の内容を新しい版として反映します。</p>
          <div className="inline-actions">{data.previous.map(prev => <button key={prev.id} disabled={busy}
            onClick={() => publish("/restore", { edition: prev.id })}>v{prev.id} ・ {date(prev.created_at)} に戻す</button>)}</div>
        </section>}
      </div>
    </div>
  </main>;
}
