import { updatedEdition, terminal, persist, warning } from "./terminal.ts";
import { SaveStatusBadge, SyncAlerts, useSync } from "./SyncPanel.tsx";
import { SettingsDialog, type SettingsFocus } from "./SettingsDialog.tsx";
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
const tabs = ["編成を探す","手持ち","攻略情報"] as const;
const syncAvailable = () =>
  (import.meta.env.MODE === "cloud" || (import.meta.env.DEV && import.meta.env.MODE === "rehearsal")) && !!terminal();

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
      .catch(() => { if (stillCurrent()) setCacheWarning("攻略情報を復元できないため攻略情報なしで表示しています。攻略情報から再取得できます。"); });
    return () => { live = false; };
  },[initial]);
  const [profile, setProfile] = useState(initial.profile);
  const [locked, setLocked] = useState(initial.locked);
  const [error, setError] = useState("");
  const [localSaving, setLocalSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [tab, setTab] = useState<typeof tabs[number]>(personal && !Object.keys(profile.owned).length ? "手持ち" : tabs[0]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<SettingsFocus>(undefined);
  const settingsReturnFocus = useRef<HTMLElement | null>(null);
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

  function openSettings(section?: SettingsFocus) {
    settingsReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSettingsFocus(section);
    setSettingsOpen(true);
  }
  function closeSettings() {
    setSettingsOpen(false);
    setSettingsFocus(undefined);
    const target = settingsReturnFocus.current;
    settingsReturnFocus.current = null;
    if (target && target.isConnected) target.focus();
  }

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
    setLocalSaving(false);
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

  const sync = useSync({
    enabled: syncAvailable(),
    resetKey: restores,
    profile,
    getLatest: () => latest.current,
    isLocalReady: () => !locked && !error,
    waitLocalIdle: () => committer.current!.whenIdle(),
    commitProfile: async (before, next, base) => {
      const merged = await committer.current!.sync(before, next, base);
      setProfile(merged);
      setLocalSaving(false);
      setSaved(true);
      setError("");
      return merged;
    },
    persistBase: base => committer.current!.syncBase(base),
    onSynced: async () => {
      const before = latest.current;
      const edition = await updatedEdition(before);
      if (edition && latest.current.knowledgeKey === before.knowledgeKey) await commitEdition(before, edition);
    },
  });

  async function update(next: Profile) {
    if (locked) { latest.current = next; setProfile(next); return; }
    const { profile: merged, committed } = committer.current!.edit(next);
    setProfile(merged);
    setLocalSaving(true);
    setSaved(false);
    try {
      if (!await committed) return;
      setLocalSaving(false);
      setSaved(true);
      setError("");
    } catch {
      if (latest.current===merged) {
        setLocalSaving(false);
        setSaved(false);
        setError("保存できませんでした。空き容量とブラウザの設定を確認してください。直前の保存内容は保持しています。");
      }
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

  const settingsNeedsAttention = locked || !!error || sync.state.phase === "conflict" || sync.state.phase === "error";

  return <>
    <header>
      <div className="bar">
        <div className="brand"><span><Icon name="deck"/></span>学マス編成プランナー</div>
        <nav aria-label="メインナビゲーション">{tabs.filter(t => showKnowledge || t !== "攻略情報").map(t => <button key={t} aria-current={t === tab ? "page" : undefined} onClick={() => navigate(t)}>
          {t}{t === "手持ち" && <small>{Object.keys(profile.owned).length}</small>}</button>)}</nav>
        <div className="bar-utilities">
          <button
            type="button"
            className={"settings-trigger" + (settingsNeedsAttention ? " attention" : "")}
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
            onClick={() => openSettings()}
          >
            <Icon name="settings"/>設定・データ管理
          </button>
          {import.meta.env.MODE !== "cloud" && <a href="?spec" target="_blank" rel="noreferrer"><Icon name="book"/>仕様書</a>}
        </div>
      </div>
    </header>
    <div className={personal ? "shell personal" : "shell"}>
      <div className="meta">
        <span>{import.meta.env.MODE==="cloud" && !personal && terminal() && <img src="/api/images/sample.svg" alt="" width="16" height="16"/>} H.I.F　/　{personal ? "個人用 ・ 調査版 "+personal.date : "検証用の架空データ"}</span>
        <SaveStatusBadge
          locked={locked}
          saveError={error}
          localSaving={localSaving}
          localSaved={saved}
          sync={sync}
          onRetrySave={() => void update(profile)}
          onOpenSettings={openSettings}
        />
      </div>
      {warning && <p className="notice" role="alert">{warning} <button onClick={()=>location.reload()}>再試行</button></p>}
      {locked && <div className="notice" role="alert">
        <p>保存データを読み込めません。元の値を保護するため自動保存を停止し、初期状態で表示しています。「設定・データ管理」から正常なバックアップを読み込めます。</p>
        <button type="button" className="primary" onClick={() => openSettings("backup")}>バックアップから復元する</button>
      </div>}
      {error && <div className="notice" role="alert">
        <p>{error}</p>
        <button type="button" onClick={() => void update(profile)}>再試行</button>
      </div>}
      {!locked && !error && <SyncAlerts profile={profile} sync={sync}/>}
      {cacheWarning && <p className="notice">{cacheWarning}</p>}
      {showKnowledge && tab === "攻略情報" ? <KnowledgePanel
        refreshState={import.meta.env.MODE==="cloud" && personal ? refreshState : undefined}
        startRefresh={()=>void monitor.current?.start()} checkRefresh={()=>void monitor.current?.check()}
        current={knowledge} producerLevel={profile.producerLevel} selection={s} apply={data => commitEdition(profile,data)}/> :
        tab === "手持ち" ? <Inventory profile={profile} update={update} done={() => navigate(tabs[0])}/> :
        <main className="planner">
          <aside className="sheet">
            <h1><Icon name="tune"/>編成条件</h1>
            <fieldset>
              <legend>H.I.Fの目標</legend>
              <div className="toggle">{(Object.keys(goals) as Goal[]).map(goal =>
                <button key={goal} aria-pressed={s.goal === goal} onClick={() => select({ goal })}>{goals[goal]}</button>)}</div>
              <small>{s.goal === "qualifier_stable" ? "選抜突破に向けて、SPレッスンと体力維持・選抜向け支援を重視" : "本戦の高評価に向けて、主力の伸びと本戦に活きる効果を重視"}</small>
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
    <SettingsDialog
      open={settingsOpen}
      focusSection={settingsFocus}
      onClose={closeSettings}
      profile={profile}
      knowledge={knowledge}
      sync={sync}
      locked={locked}
      saveError={error}
      apply={k => commitEdition(profile, k)}
      restore={(p, k, keep) => commitEdition(p, k, true, keep)}
    />
  </>;
}
