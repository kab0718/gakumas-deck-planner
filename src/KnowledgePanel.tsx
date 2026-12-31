import { useEffect, useRef, useState } from "react";
import { idols, cards, cardFor, goals, idolFor, plans, version, type Goal } from "./catalog.ts";
import { validKnowledge, type Knowledge, type Rule } from "./knowledge.ts";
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
type RunResult = {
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
  maxSourcesPerRun: number; maxCostYen: number; estimatedYenPerSource: number;
};
type ExampleSource = { url: string; title: string; goal: Goal };
type OtherMaster = { revision: string; editionVersion: number; ruleCount: number };
type State = Knowledge & {
  automation?: { paused:boolean; epoch:number; runs:{
    id:number; started:string; goal:Goal; status:string; reservedYen:number; edition?:number;
    results:{url?:string; position?:string; reason:string}[];
  }[] };
  previous: { id: number; created_at: string }[];
  updates: Draft[];
  sources?: SourceItem[];
  runs?: RunItem[];
  extractor?: ExtractorInfo;
  examples?: ExampleSource[];
  otherMasters?: OtherMaster[];
  publishedAt?: string;
};
type Props = { current?: Knowledge; selection: Selection; apply: (data: Knowledge) => Promise<void> };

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
  stopped:"停止中", unverified_source:"出典を確認できません", timeout: "タイムアウト", rate_limit: "利用上限", fetch_error: "取得失敗",
  payment_required: "Gemini API 前払い残高不足（HTTP 402）",
  invalid_input: "形式不備", unknown_card: "不明カード", ai_disabled: "AI無効",
  billing_unknown: "課金結果不明", budget_exceeded:"予算超過", estimate_unknown:"費用見積不能",
  configuration_changed:"解析設定変更", url_mismatch:"URL不一致", goal_mismatch:"目標不一致",
};

async function request(route = "", body?: object, lookup="") {
  const response = await fetch(path + route + "?master=" + encodeURIComponent(version)+(lookup ? "&run="+encodeURIComponent(lookup):""), {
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

function Citation({ rule }: { rule: Rule }) {
  return <div className="citation">
    <b>{cardFor(rule.cardId)?.name ?? "不明なカード"} Lv{rule.minLevel}〜　{rule.direction === "recommend" ? "推奨 +1" : "注意 −1"}</b>
    <small>{plans[rule.planId] ?? rule.planId} ・ {goals[rule.goal] ?? rule.goal} ・ {rule.slot === "helper" ? "助っ人" : "自前"}</small>
    {rule.idolId && <small>{idolFor(rule.idolId)?.title ?? rule.idolId}</small>}
    {rule.minAwakening !== undefined && <small>才能開花 {rule.minAwakening}以上</small>}
    {rule.minTraining !== undefined && <small>特訓 {rule.minTraining}以上</small>}
    {rule.minLimitBreak !== undefined && <small>上限解放 {rule.minLimitBreak}以上</small>}
    {rule.partner && <small>相方　{rule.partner.slot === "helper" ? "助っ人" : "自前"} {cardFor(rule.partner.cardId)?.name ?? rule.partner.cardId}
     　Lv{rule.partner.minLevel}以上 {rule.partner.minLimitBreak !== undefined && rule.partner.minLimitBreak+"凸以上"}</small>}
    <p>{rule.reason}</p>
    <small>{rule.sourceId ? <a href={rule.sourceId} target="_blank" rel="noreferrer">{rule.title}</a> : rule.title} ・ {rule.position}</small>
    {rule.sourceId && <small>{rule.sourceId}</small>}
    {rule.checkedAt && <small>確認 {date(rule.checkedAt)}{stale(rule.checkedAt) && " ・ 要確認"}</small>}
  </div>;
}

export function KnowledgePanel({ current, selection, apply }: Props) {
  const [lookup,setLookup]=useState("");
  const [data, setData] = useState<State>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [card, setCard] = useState(selection.helperId ?? cards[0].id);
  const [plan, setPlan] = useState(idolFor(selection.idolId).plan);
  const [slot, setSlot] = useState<"helper" | "owned">("helper");
  const [partnerId, setPartnerId] = useState("");
  const [partnerSlot, setPartnerSlot] = useState<"owned" | "helper">("owned");
  const [message, setMessage] = useState("");
  const [removeId,setRemoveId]=useState("");
  const [selectedSources, setSelectedSources] = useState<number[]>([]);
  const [forceRun, setForceRun] = useState(false);
  const requestId = useRef(crypto.randomUUID());
  const runRequestId = useRef(crypto.randomUUID());
  const retryKeys = useRef(new Map<string, string>());
  const candidates = cards.filter(c => c.plan === "any" || c.plan === plan);
  const chosen = candidates.find(c => c.id === card) ?? candidates[0];
  const partnerCandidates = candidates.filter(c => c.id !== chosen.id);
  const activePartner = partnerCandidates.find(c => c.id === partnerId);

  const automation = data?.automation;
  const sources = data?.sources ?? [];
  const runs = data?.runs ?? [];
  const extractor = data?.extractor;
  const canRun=!cloud || extractor?.mode==="tasks";
  const maxPerRun = extractor?.maxSourcesPerRun ?? 5;
  const activeSelected = selectedSources.filter(id => sources.some(s => s.id === id));
  const pendingDrafts = (data?.updates ?? []).filter(item => item.status === "pending");

  async function refresh(runId = "") {
    const state: State = await request("",undefined,runId);
    if (!validKnowledge(state)) throw Error("マスター版と攻略情報が一致しません。");
    setData(state);
    if (runId) setMessage(state.runs?.some(r=>String(r.id)===runId) ? "受付 #"+runId+" を更新履歴に表示しました。" : "該当する受付IDがありません。");
  }

  async function run(fn: () => Promise<void>) {
    setError(""); setMessage(""); setBusy(true);
    try { await fn(); }
    catch (err) { setError((err instanceof Error ? err.message : "更新に失敗しました。") + " 端末の適用版は維持しています。"); }
    finally { setBusy(false); }
  }

  useEffect(() => { void run(refresh); }, []);
  useEffect(() => {
    const polling = data?.updates.some(item => item.status === "queued") ||
      data?.runs?.some(r => (r.status === "queued" || r.status === "running") && !r.stalled);
    if (busy || error || !polling) return;
    const timer = setTimeout(() => void run(refresh), 1500);
    return () => clearTimeout(timer);
  }, [data, busy, error]);

  function publish(route: string, patch = {}) {
    void run(async () => {
      const next: State = await request(route, { base: data?.version, ...patch });
      if (!validKnowledge(next)) throw Error("取得したデータを検証できませんでした。");
      setData(next);
      await apply(next);
      setMessage("承認済みの版を端末に保存しました。");
    });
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
    <div className="heading"><h1>攻略情報</h1><button disabled={busy} onClick={() => run(() => refresh())}>状態を確認</button></div>
    <p>
      端末で適用中　{current ? "v" + current.version + " ・ " + current.rules.length + "件" : "補正なし"}
      　／　{!canRun ? "手入力のみ（外部AI無効）" : extractor?.aiEnabled
        ? `Gemini API有効（${extractor.modelVersion} ・ 上限 ¥${extractor.maxCostYen} ・ 1回${maxPerRun}件まで）`
        : `外部AI無効（オフライン検証 ・ 上限0円 ・ 1回${maxPerRun}件まで）`}
    </p>
    {error && <p role="alert" className="notice">{error}</p>}
    {message && <p role="status">{message}</p>}

    {automation && <details className="sheet">
      <summary>自動更新の履歴と設定{automation.paused && " ・ 停止中"}</summary>
      <p>サーバーで設定した定期検索に適用します。手動修正を優先し、旧版に戻すと自動更新を停止します。</p>
      <button disabled={busy} onClick={()=>run(async ()=>{
        const next: State=await request("/automation",{paused:!automation.paused,epoch:automation.epoch});
        if (!validKnowledge(next)) throw Error("攻略情報を確認できません。");
        setData(next);
        setMessage(next.automation?.paused ? "定期更新を停止しました。" : "定期更新の停止を解除しました。");
      })}>{automation.paused ? "定期更新の停止を解除":"定期更新を停止"}</button>
      {!automation.runs.length && <p>実行履歴はありません。外部サービスは初期設定では無効です。</p>}
      {automation.runs.map(item=><details key={item.id} className="observation">
        <summary>{date(item.started)} ・ {goals[item.goal]} ・ {({
          running:"実行中",interrupted:"中断",failed:"更新失敗",completed:"確認済み",empty:"対象なし",stopped:"停止",
        } as Record<string,string>)[item.status] ?? item.status}{item.edition ? " ・ v"+item.edition : ""} ・ 予約額 {item.reservedYen}円</summary>
        {!item.results.length && <p>該当する候補はありません。</p>}
        {item.results.map((v,i)=><p key={i}>{errorKindLabel[v.reason] ?? v.reason}
          {v.url && <> ・ <a href={v.url} target="_blank" rel="noreferrer">{v.url}</a></>}
          {v.position && " ・ "+v.position}</p>)}
      </details>)}
    </details>}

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
          return <div className={"source-row" + (checked ? " checked" : "")} key={src.id}>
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
            <button className="link" disabled={busy} onClick={() => run(async () => {
              const next: State = await request("/sources/" + src.id + "/remove", {});
              if (!validKnowledge(next)) throw Error("取得したデータを検証できませんでした。");
              setData(next);
            })}>削除</button>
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
          const { partnerId,partnerSlot,partnerLevel,partnerBreak,idolId,minAwakening,minTraining,minLimitBreak,...basic } = fields;
          const rule = { ...basic, modeId:"hif", minLevel:Number(fields.minLevel),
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
            <summary>育成段階と相方の条件（任意）</summary>
            <label>Pアイドル<select name="idolId"><option value="">指定なし</option>
              {idols.filter(i=>i.plan===plan).map(i=><option key={i.id} value={i.id}>{i.person}「{i.title}」</option>)}
            </select></label>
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
          <label>評価<select name="direction"><option value="recommend">推奨 +1</option><option value="caution">注意 −1</option></select></label>
          <label>根拠<textarea name="reason" required maxLength={500} rows={3}/></label>
          <button className="primary" disabled={busy || !data}>下書きを検査</button>
        </form>

        {cloud && canRun && <form className="sheet" onSubmit={e=>{e.preventDefault();void run(()=>refresh(lookup));}}>
          <label>受付ID（バッチ番号）<input type="number" min="1" required value={lookup} onChange={e=>setLookup(e.target.value)}/></label>
          <button disabled={busy}>進捗を照会</button>
        </form>}
        {!!runs.length && <section className="sheet">
          <h2>更新履歴</h2>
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
              <small>{item.extractor}（{item.modelVersion} / {item.promptVersion}） ・ API呼出 {item.usage.apiCalls ?? 0}回 ・ 見積 ¥{item.usage.estimatedYen ?? 0}</small>
              {item.sourceIds.filter(id=>!item.results.some(r=>r.sourceId===id)).map(id=>
                <small key={id}>{sources.find(s=>s.id===id)?.title ?? "削除済みの情報源"} ・ 処理待ち</small>)}
              {item.results.map((r, i) => <div className="run-detail" key={i}>
                <span>{r.title}</span>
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
        </section>}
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
            return <div className="observation" key={item.id}>
              <small>受付 #{item.id}{item.runId ? `（バッチ #${item.runId}）` : ""} ・ {date(item.checkedAt)}</small>
              {!previous && item.status==="pending" && <p>追加候補</p>}
              {previous && <><p>この出典の登録内容を置き換えます。</p><Citation rule={previous}/><b>変更後</b></>}
              <Citation rule={item.rule}/>
              {item.status === "queued" ? <p>検査待ち</p> : item.status === "failed" ?
                <><p role="alert">{item.errorKind ? `[${errorKindLabel[item.errorKind] ?? item.errorKind}] ` : ""}{item.problem}</p>
                  <div className="inline-actions">
                    <button disabled={busy} onClick={() => run(async () => {
                      await request("/" + item.id + "/retry", {}); await refresh();
                    })}>再試行</button>
                    <button disabled={busy} onClick={() => run(async () => {
                      const next: State = await request("/" + item.id + "/dismiss", {});
                      if (!validKnowledge(next)) throw Error("取得したデータを検証できませんでした。");
                      setData(next);
                    })}>取り下げる</button>
                  </div></> :
                <div className="inline-actions">
                  <button disabled={busy} className="primary" onClick={() => publish("/" + item.id + "/approve")}>採用して反映</button>
                  <button disabled={busy} onClick={() => run(async () => {
                    const next: State = await request("/" + item.id + "/dismiss", {});
                    if (!validKnowledge(next)) throw Error("取得したデータを検証できませんでした。");
                    setData(next);
                  })}>取り下げる</button>
                </div>}
            </div>;
          })}
        </section>

        <section className="sheet">
          <h2>{data ? "承認済み v" + data.version : "端末の承認済みメモ"}</h2>
          {data && <small>{data.publishedAt && "反映 " + date(data.publishedAt)}</small>}
          {data && data.version !== (current?.version ?? 0) &&
            <button disabled={busy} onClick={() => run(() => apply(data))}>この版を端末に保存</button>}
          {!(data ?? current)?.rules.length && <p>攻略補正なしで比較できます。</p>}
          {(data ?? current)?.rules.map(r => <div className="observation" key={r.sourceId}>
            <Citation rule={r}/>
            {data && (cloud && removeId!==r.sourceId ?
              <button disabled={busy} onClick={()=>setRemoveId(r.sourceId)}>削除候補にする</button> :
              <div>{cloud && <button disabled={busy} onClick={()=>setRemoveId("")}>削除を取り消す</button>}
                <button disabled={busy} onClick={() => {setRemoveId("");publish("/remove", { sourceId: r.sourceId });}}>適用から外す</button></div>)}
          </div>)}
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
