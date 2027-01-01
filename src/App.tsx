import { previewBackup, updatedEdition, terminal, persist, warning } from "./terminal.ts";
import { reconcile } from "./sync.ts";
import { SyncPanel } from "./SyncPanel.tsx";
import { Imports } from "./Imports.tsx";
import { refreshMonitor, type RefreshState } from "./knowledgeRefresh.ts";
import { createProfileCommitter } from "./profileCommit.ts";
import { KnowledgePanel } from "./KnowledgePanel.tsx";
import { type Knowledge } from "./knowledge.ts";
import { cacheEdition, cachedEdition, deleteEdition } from "./cache.ts";
import { useEffect, useRef, useState } from "react";
import { cardFor, cards, eligible, goals, idolFor, idols, plans, personal, displayName, type Goal } from "./catalog.ts";
import { load, initialProfile, parseProducerLevel, type Profile, type Selection } from "./profile.ts";
import { ScenarioPanel, Stats } from "./Scenario.tsx";
import { Inventory } from "./Inventory.tsx";
import { Results } from "./Results.tsx";
import { Cover, HelperBreakOptions, Icon, Level, Thumbnail } from "./ui.tsx";
import "./app.css";

function readProfile() {
  try {
    const profile = terminal()?.profile ?? load(window.localStorage);
    return { profile, locked: false };
  } catch {
    return { profile: initialProfile(), locked: true };
  }
}

function Backup({ profile, knowledge, restore, apply }: { profile: Profile; knowledge?: Knowledge;
  apply: (k: Knowledge) => Promise<void>;
  restore: (p: Profile, k?: Knowledge, keep?:boolean) => Promise<void> }) {
  const [from,setFrom]=useState<string>();
  const [imported,setImported] = useState<Knowledge>();
  const [pending, setPending] = useState<Profile>();
  const [error, setError] = useState("");
  const base=terminal()?.sync;
  const unsent=base ? reconcile(profile,base,base).send.length : undefined;
  const diff = (next: Profile) => {
    const ids = new Set([...Object.keys(next.owned), ...Object.keys(profile.owned)]);
    return [...ids].filter(id => next.owned[id]?.level !== profile.owned[id]?.level ||
      next.owned[id]?.limitBreak !== profile.owned[id]?.limitBreak);
  };
  return <main className="backup"><h1>保存と復元</h1>
    <Imports apply={apply}/>
    <div className="sheet">
      <h2>このブラウザの入力</h2>
      <p>PLv {profile.producerLevel ?? "未設定"} ・ 手持ち {Object.keys(profile.owned).length}枚 ・ Pアイドル {Object.keys(profile.idolStates).length}種類 ・ {profile.masterVersion.slice(0,12)}</p>
      <a className="primary" download={personal ? "gakumas-personal.json" : "gakumas-hif-profile.json"}
        href={"data:application/json;charset=utf-8,"+encodeURIComponent(JSON.stringify({ ...profile, knowledgeKey: undefined, knowledge, sync:terminal()?.sync },null,2))}>JSONを書き出す</a>
      {import.meta.env.MODE==="cloud" && personal && <section>
        <h2>この端末での利用を終了</h2>
        <p>{unsent===undefined ? "同期は停止中です。" : "未送信の変更 "+unsent+"件。"}
          未送信分は上のJSONに退避してください。ログアウトすると端末の個人データを消去し、IAPのログインCookieを解除します。Googleアカウントはログインしたままです。</p>
        <a href="?logout">ログアウトの確認へ</a>
      </section>}
      <hr/>
      <h2>バックアップを読み込む</h2>
      <p>PLv、手持ち、育成状態、編成条件、承認済みメモをこの端末だけに復元します。{personal && "同期は停止し、再開前に差分を確認します。"}</p>
      <input type="file" accept=".json,application/json" aria-label="バックアップ" onChange={async e => {
        const file = e.target.files?.[0];
        setPending(undefined);
        setError("");
        e.target.value = "";
        if (!file) return;
        try {
          const result=previewBackup(await file.text());
          setFrom(result.from);
          setImported(result.edition);
          setPending(result.profile);
        }
        catch (err) {
          const reason=err instanceof Error && !(err instanceof SyntaxError || err instanceof TypeError) ? err.message : "形式、版、ID、値を確認してください。";
          setError(reason+" 現在の保存内容は変更していません。");
        }
      }}/>
      {error && <p role="alert">{error}</p>}
      {pending && <div className="notice">
        {from && <p>旧版 {from.slice(0,12)} から {profile.masterVersion.slice(0,12)} へ移行します。旧版の攻略情報は適用せず、この端末の適用版を維持します。</p>}
        <p>変更対象 {diff(pending).length}枚（{diff(pending).join("、") || "変更なし"}）・ 復元後の所持 {Object.keys(pending.owned).length}枚</p>
        <p>PLv {profile.producerLevel === pending.producerLevel ? (pending.producerLevel ?? "未設定") : (profile.producerLevel ?? "未設定") + " → " + (pending.producerLevel ?? "未設定")} ・ Pアイドル {Object.keys(pending.idolStates).length}種類 ・ {idolFor(pending.lastSelection.idolId).title} ・ {goals[pending.lastSelection.goal]}</p>
        <p>育成状態 {JSON.stringify(pending.idolStates) === JSON.stringify(profile.idolStates) ? "変更なし" : "変更あり"} ・
          編成条件 {JSON.stringify(pending.lastSelection) === JSON.stringify(profile.lastSelection) ? "変更なし" : "変更あり"}</p>
        {!from && <p>攻略情報　{knowledge?.rules.length ?? 0}件 → {imported?.rules.length ?? 0}件（サーバーの承認履歴は変更しません）</p>}
        <button onClick={() => setPending(undefined)}>キャンセル</button>
        <button className="primary" onClick={() => restore(pending,imported,!!from).catch(() => setError("復元できません。現在の入力内容や空き容量を確認してから再試行してください。"))}>現在の保存内容を置き換える</button>
      </div>}
    </div>
  </main>;
}

function ProducerLevelInput({ value, onChange }: { value?: number; onChange: (value?: number) => void }) {
  const [draft, setDraft] = useState<string>();
  const shown = draft ?? (value === undefined ? "" : String(value));
  const parsed = parseProducerLevel(shown);
  const invalid = parsed === null;
  useEffect(() => {
    setDraft(prev => {
      if (prev === undefined) return prev;
      return parseProducerLevel(prev) === value ? prev : undefined;
    });
  }, [value]);
  return <label>PLv（全アイドル共通）
    <input type="text" inputMode="numeric" placeholder="未設定" aria-invalid={invalid} value={shown}
      onChange={e => {
        const raw = e.target.value;
        setDraft(raw);
        const next = parseProducerLevel(raw);
        if (next !== null && next !== value) onChange(next);
      }}
      onBlur={() => { if (parsed !== null) setDraft(undefined); }}
      onKeyDown={e => { if (e.key === "Escape") setDraft(undefined); }}/>
    {invalid && <small role="alert">1以上の整数で入力してください（空欄で未設定）
      <button type="button" className="link" onClick={() => setDraft(undefined)}>戻す</button></small>}
  </label>;
}

const showKnowledge = import.meta.env.DEV || import.meta.env.MODE === "cloud";
const tabs = ["編成を探す","手持ち","保存と復元","攻略情報"] as const;
export function App() {
  const [initial] = useState(readProfile);
  const [restores,setRestores] = useState(0);
  const latest = useRef(initial.profile);
  const [knowledge,setKnowledge] = useState<Knowledge>();
  const knowledgeRef = useRef<Knowledge | undefined>(undefined);
  const [cacheWarning,setCacheWarning] = useState("");
  useEffect(() => {
    const key = initial.profile.knowledgeKey;
    if (!key) return;
    let live = true;
    const stillCurrent = () => live && latest.current.knowledgeKey === key;
    cachedEdition(key).then(edition => { if (stillCurrent()) { knowledgeRef.current = edition; setKnowledge(edition); } })
      .catch(() => { if (stillCurrent()) setCacheWarning("攻略情報を復元できないため補正なしで表示しています。攻略情報から再取得できます。"); });
    return () => { live = false; };
  },[initial]);
  const [profile, setProfile] = useState(initial.profile);
  const [locked, setLocked] = useState(initial.locked);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [tab, setTab] = useState<typeof tabs[number]>(personal && !Object.keys(profile.owned).length ? "手持ち" : tabs[0]);
  const team = profile.lastSelection.comparedTeam;
  const s = profile.lastSelection;
  const idol = idolFor(s.idolId);
  const stages = profile.idolStates[idol.id];
  const fixed = team ?? s.fixed;

  const committer = useRef<ReturnType<typeof createProfileCommitter> | undefined>(undefined);
  committer.current ??= createProfileCommitter({
    getLatest: () => latest.current,
    setLatest: next => { latest.current = next; },
    persist,
  });

  async function commitEdition(next: Profile, edition?: Knowledge, restore = false, keep = false) {
    if (locked && !restore) throw Error("先に保存データを復元してください。");
    const knowledgeKey = keep ? undefined : edition ? await cacheEdition(edition) : undefined;
    // Serialize edition, sync, and edit commits so background refresh cannot overwrite synced inventory.
    const { previousKey, updated } = await committer.current!.edition(restore ? profile : next, knowledgeKey, restore, next, keep);
    if (!terminal() && previousKey && previousKey !== updated.knowledgeKey) void deleteEdition(previousKey).catch(() => {});
    if (!keep) {
      const nextKnowledge = edition && { master:edition.master, version:edition.version, rules:edition.rules };
      knowledgeRef.current = nextKnowledge;
      setKnowledge(nextKnowledge);
    }
    setProfile(updated);
    if (!keep) setCacheWarning("");
    setError("");
    setLocked(false);
    setSaved(true);
    if (restore) {
      setRestores(v=>v+1);
      navigate(tabs[0]);
    }
  }
  const [refreshState,setRefreshState]=useState<RefreshState>({});
  const monitor=useRef<ReturnType<typeof refreshMonitor> | undefined>(undefined);
  const applyCurrent=useRef<()=>Promise<void>>(async()=>{});
  applyCurrent.current=async()=>{
    const before=latest.current;
    const edition=await updatedEdition(before);
    if (latest.current.knowledgeKey!==before.knowledgeKey) throw Error("適用版が変わりました。");
    if (edition) await commitEdition(before,edition);
  };
  useEffect(()=>{
    if (import.meta.env.MODE!=="cloud" || !personal || locked) return;
    const watcher=refreshMonitor(initial.profile.masterVersion,()=>applyCurrent.current(),setRefreshState,
      fetch,()=>knowledgeRef.current?.version);
    monitor.current=watcher;
    void watcher.check();
    window.addEventListener("online",watcher.check);
    return ()=>{
      window.removeEventListener("online",watcher.check);
      watcher.close();
      monitor.current=undefined;
    };
  },[initial,locked]);

  async function update(next: Profile) {
    if (locked) { latest.current = next; setProfile(next); return; }
    const { profile: merged, committed } = committer.current!.edit(next);
    setProfile(merged);
    setSaved(false);
    try {
      if (!await committed) return;
      setSaved(true);
      setError("");
    } catch {
      if (latest.current===merged)
        setError("保存できませんでした。空き容量とブラウザの設定を確認してください。直前の保存内容は保持しています。");
    }
  }

  function navigate(next: typeof tab) {
    if (next==="攻略情報") void monitor.current?.check();
    setTab(next);
    window.scrollTo(0,0);
  }
  const select = (patch: Partial<Selection>) => {
    update({ ...profile, lastSelection: { ...s, ...patch } });
  };
  function switchIdol(id: string) {
    update({ ...profile, lastSelection: { ...s, idolId: id, comparedTeam: undefined }, idolStates: {
      ...profile.idolStates, [id]: profile.idolStates[id] ?? { training: null, awakening: null },
    } });
  }

  return <>
    <header>
      <div className="bar">
        <div className="brand"><span><Icon name="deck"/></span>学マス編成プランナー</div>
        <nav>{tabs.filter(t => showKnowledge || t !== "攻略情報").map(t => <button key={t} aria-current={t === tab ? "page" : undefined} onClick={() => navigate(t)}>
          {t}{t === "手持ち" && <small>{Object.keys(profile.owned).length}</small>}</button>)}</nav>
        {import.meta.env.MODE !== "cloud" && <a href="?spec" target="_blank" rel="noreferrer"><Icon name="book"/>仕様書</a>}
      </div>
    </header>
    <div className={personal ? "shell personal" : "shell"}>
      <div className="meta"><span>{import.meta.env.MODE==="cloud" && !personal && terminal() && <img src="/api/images/sample.svg" alt="" width="16" height="16"/>} H.I.F　/　{personal ? "個人用 ・ 調査版 "+personal.date : "検証用の架空データ"}</span>
        <span role="status">{locked || error ? "未保存" : saved ? <><Icon name="check"/>端末に保存済み</> : "この端末に自動保存"}</span>
      </div>
      {warning && <p className="notice" role="alert">{warning} <button onClick={()=>location.reload()}>再試行</button></p>}
      {(import.meta.env.MODE === "cloud" || (import.meta.env.DEV && import.meta.env.MODE === "rehearsal")) && terminal() && !locked && !error &&
        <SyncPanel key={restores} profile={profile} onSynced={async ()=>{
          const before=latest.current;
          const edition=await updatedEdition(before);
          if (edition && latest.current.knowledgeKey===before.knowledgeKey) await commitEdition(before,edition);
        }} commit={async (next,base)=>{
          const merged=await committer.current!.sync(profile,next,base);
          setProfile(merged);
          setSaved(true);
        }}/>}
      {locked && <p className="notice" role="alert">保存データを読み込めません。元の値を保護するため自動保存を停止し、初期状態で表示しています。「保存と復元」から正常なバックアップを読み込めます。</p>}
      {error && <p className="notice" role="alert">{error} <button onClick={() => update(profile)}>再試行</button></p>}
      {cacheWarning && <p className="notice">{cacheWarning}</p>}
      {showKnowledge && tab === "攻略情報" ? <KnowledgePanel
        refreshState={import.meta.env.MODE==="cloud" && personal ? refreshState : undefined}
        startRefresh={()=>void monitor.current?.start()} checkRefresh={()=>void monitor.current?.check()}
        current={knowledge} producerLevel={profile.producerLevel} selection={s} apply={data => commitEdition(profile,data)}/> :
        tab === "保存と復元" ? <Backup profile={profile} knowledge={knowledge} apply={k=>commitEdition(profile,k)} restore={(p,k,keep) => commitEdition(p,k,true,keep)}/> :
        tab === "手持ち" ? <Inventory profile={profile} update={update} done={() => navigate(tabs[0])}/> :
        <main className="planner">
          <aside className="sheet">
            <h1><Icon name="tune"/>編成条件</h1>
            <fieldset>
              <legend>H.I.Fの目標</legend>
              <div className="toggle">{(Object.keys(goals) as Goal[]).map(goal =>
                <button key={goal} aria-pressed={s.goal === goal} onClick={() => select({ goal })}>{goals[goal]}</button>)}</div>
              <small>{s.scenario ? (s.goal === "qualifier_stable" ? "主力5点・SP6点・体力5点・選抜リソース3点で比較" : "主力8点・SP4点・体力2点・第2属性6点で比較（選抜限定効果は非計上）") : personal ? (s.goal === "qualifier_stable" ? "SP終了時5点・SP補正6点・レッスンボーナス3点・選抜リソース4点で比較" : "SP終了時7点・SP補正4点・レッスンボーナス6点・第2属性5点で比較") : s.goal === "qualifier_stable" ? "SPレッスンと体力維持を重視" : "パラメータとH.I.F固有効果を重視"}</small>
            </fieldset>
            <fieldset className="profile-fields">
              <legend>プロフィール</legend>
              <ProducerLevelInput value={profile.producerLevel} onChange={producerLevel => update({...profile, producerLevel})}/>
              <label>メモリーレンタル（スキルカード名）
                <input maxLength={100} placeholder="借りない" value={s.memoryRental ?? ""}
                  onChange={e => select({memoryRental:e.target.value || undefined})}
                  onBlur={e => {
                    const trimmed = e.target.value.trim();
                    if (trimmed !== (s.memoryRental ?? "")) select({memoryRental:trimmed || undefined});
                  }}/>
              </label>
              <small>サポカの助っ人とは別枠です。</small>
            </fieldset>
            <fieldset>
              <legend>Pアイドル</legend>
              {personal && <div className="portrait"><Thumbnail key={idol.id} id={idol.id} name={idol.person+"「"+idol.title+"」"}/>
                <span><b>{idol.person}</b><small>{idol.rarity} ・ {idol.title}</small></span></div>}
              <select aria-label="アイドル名" value={idol.person} onChange={e => switchIdol(idols.find(i => i.person === e.target.value)!.id)}>
                {[...new Set(idols.map(i => i.person))].map(person => <option key={person}>{person}</option>)}
              </select>
              <select aria-label="楽曲" value={idol.id} onChange={e => switchIdol(e.target.value)}>
                {idols.filter(i => i.person === idol.person).map(i => <option key={i.id} value={i.id}>{i.rarity ? i.rarity+"　" : ""}{i.title}</option>)}
              </select>
              <small>{plans[idol.plan]}　/　{idol.focus}</small>
              <div className="stages">
                {(["training","awakening"] as const).map(field => <label key={field}>{field === "training" ? "特訓" : "才能開花"}
                  <select value={stages[field] ?? ""} onChange={e => update({ ...profile, idolStates: {
                    ...profile.idolStates, [idol.id]: { ...stages, [field]: e.target.value === "" ? null : Number(e.target.value) },
                  } })}>
                    <option value="">未設定</option>
                    {Array.from({ length: idol[field === "training" ? "trainingMax" : "awakeningMax"] + 1 }, (_,n) =>
                      <option value={n} key={n}>{n}{field === "training" ? "段階" : "凸"}</option>)}
                  </select>
                </label>)}
              </div>
              <Stats idol={idol} stages={stages}/>
            </fieldset>
            <fieldset>
              <legend>助っ人</legend>
              <select aria-label="助っ人指定" value={s.helperId ?? ""} onChange={e => select({ helperId: e.target.value || null })}>
                <option value="">おすすめを探す</option>
                {(() => {
                  const option = (c: typeof cards[number], disabled: boolean) =>
                    <option key={c.id} value={c.id} disabled={disabled}>{personal ? c.rarity+" "+c.type : c.id}　{c.name}</option>;
                  const matching = cards.filter(c => eligible(c, idol.id));
                  const other = cards.filter(c => !eligible(c, idol.id));
                  return <>
                    <optgroup label="このプランで使用可能">{matching.map(c => option(c, s.excludeHelpers.includes(c.id)))}</optgroup>
                    {other.length > 0 && <optgroup label="プラン外">{other.map(c => option(c, true))}</optgroup>}
                  </>;
                })()}
              </select>
              {s.helperId ? (() => {
                const helperCard = cardFor(s.helperId);
                const helperLevel = s.helperLevels[s.helperId] ?? helperCard.caps[s.helperBreaks?.[s.helperId] ?? 4];
                return <>
                  <Level key={s.helperId} label="指定助っ人のLv" value={helperLevel}
                    max={helperCard.caps[s.helperBreaks?.[s.helperId] ?? 4]} onChange={lv => select({ helperLevels: { ...s.helperLevels, [s.helperId!]: lv } })}/>
                  <HelperBreakOptions key={"break-"+s.helperId} id={s.helperId} level={helperLevel} selection={s} select={select}/>
                </>;
              })() :
                !personal && <select aria-label="助っ人候補の範囲" value={s.samplePool ? "sample" : "all"} onChange={e => select({ samplePool: e.target.value === "sample" })}>
                  <option value="sample">検証例の3枚</option><option value="all">全サポカから探す</option>
                </select>}
              <small>Lvは入力後にEnterか欄外のタップで反映します。手持ちのLvは変わりません。</small>
              {s.excludeHelpers.map(id => <button className="link" key={id} onClick={() =>
                select({ excludeHelpers: s.excludeHelpers.filter(key => key !== id) })}>{displayName(id)} の除外を解除</button>)}
            </fieldset>
          </aside>
          <div className="workspace">
            <div className="heading">
              <h2>自前のサポカ <small>{fixed.length} / 5枚</small></h2>
              <button className="link" onClick={() => navigate("手持ち")}><Icon name="edit"/>手持ちを編集</button>
            </div>
            <div className="slots">{Array.from({ length: 5 }, (_,n) => {
              const id = fixed[n];
              if (!id) return <button key={n} className="empty" onClick={() => navigate("手持ち")}><Icon name="plus"/>自動選択</button>;
              const card = cardFor(id);
              return <div className="slot" key={id}>
                <Cover id={id}/>
                {!team && <button aria-label={displayName(id)+" の固定を解除"} onClick={() => select({ fixed: s.fixed.filter(key => key !== id) })}><Icon name="close"/></button>}
                <b>{card.name}</b>
                <small>{card.rarity} ・ {card.type}<span className="slot-level">Lv{profile.owned[id].level}</span></small>
              </div>;
            })}</div>
            <div className="mode">
              {team ? <button className="link" onClick={() => select({ comparedTeam: undefined })}><Icon name="back"/>編成全体に戻る</button> :
                <span>{fixed.length === 5 ? "自前5枚を固定して助っ人だけを比較中" : fixed.length+"枚を固定し、空き枠を手持ちから自動選択"}</span>}
              {!team && fixed.length > 0 && <button className="link" onClick={() => select({ fixed: [] })}>固定をすべて解除</button>}
            </div>
            {personal && <ScenarioPanel value={s.scenario} change={scenario => select({ scenario })}/>}
            <Results profile={profile} knowledge={knowledge} select={select} edit={() => navigate("手持ち")}/>
          </div>
        </main>}
      <footer>
        <span>{personal ? "個人用 ・ 非公式 ・ ゲーム内未照合　©Bandai Namco Entertainment Inc." : "検証用の架空データ"}</span>
        <a href={personal ? "?sample" : "./"}>{personal ? "サンプルを開く" : "通常表示に戻る"}</a>
      </footer>
    </div>
  </>;
}
