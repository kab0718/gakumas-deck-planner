import { useEffect, useMemo, useState } from "react";
import { cards, eligible, plans, personal, displayName, type Card } from "./catalog.ts";
import {
  applyLimitBreakChange,
  detectConfusableCards,
  filterAndSortCards,
  maxLevelFor,
  orderedRarities,
  orderedTypes,
  pruneExpandedCards,
  quickLevelsFor,
  shortCardId,
  summarizeCardTraits,
  typeTone,
  updateExpandedCards,
  type InventorySort,
} from "./inventory-helpers.ts";
import type { Owned, Profile } from "./profile.ts";
import { Cover, Icon, Level, LimitBreakOptions, hasLocalPersonalImages, usePrivateImages } from "./ui.tsx";

type Props = { profile: Profile; update: (next: Profile) => void; done: () => void };
type UndoState = { profile: Profile; label: string };

const IMAGE_PREF_KEY = "gakumas.ui.showCardImages";

function readImagePref(): boolean {
  try {
    return window.localStorage.getItem(IMAGE_PREF_KEY) !== "false";
  } catch {
    return true;
  }
}

export function Inventory({ profile, update, done }: Props) {
  const { owned, lastSelection: s } = profile;
  const privateImages = usePrivateImages();
  const privateImagesAvailable = useMemo(() => cards.some(c => privateImages.has(c.id)), [privateImages]);
  const localImagesAvailable = hasLocalPersonalImages();
  const [showImages, setShowImages] = useState(readImagePref);
  const [query, setQuery] = useState("");
  const [rarity, setRarity] = useState("");
  const [type, setType] = useState("");
  const [plan, setPlan] = useState("");
  const [status, setStatus] = useState<"" | "owned" | "other">("");
  const [sort, setSort] = useState<InventorySort>("default");
  const [expanded, setExpanded] = useState(new Set<string>());
  const [undo, setUndo] = useState<UndoState>();
  const [adjustedNotice, setAdjustedNotice] = useState<{ id: string; text: string }>();

  useEffect(() => {
    setExpanded(previous => pruneExpandedCards(previous, owned));
  }, [owned]);

  const confusableMap = useMemo(() => detectConfusableCards(cards), []);
  const traitMap = useMemo(() => new Map(cards.map(c => [c.id, summarizeCardTraits(c)])), []);
  const rarities = useMemo(() => orderedRarities(cards), []);
  const types = useMemo(() => orderedTypes(cards), []);

  const shown = useMemo(
    () => filterAndSortCards(cards, owned, { query, rarity, type, plan, status, sort }),
    [owned, query, rarity, type, plan, status, sort],
  );
  const registered = shown.filter(c => owned[c.id]);
  const unregistered = shown.filter(c => !owned[c.id]);
  const hasActiveFilter = Boolean(query || rarity || type || plan || status || sort !== "default");

  function showEditors(ids: string[], open: boolean) {
    setExpanded(previous => updateExpandedCards(previous, ids, open));
  }

  function toggleImages(next: boolean) {
    setShowImages(next);
    try { window.localStorage.setItem(IMAGE_PREF_KEY, String(next)); } catch { /* Ignore storage restrictions. */ }
  }

  function resetFilters() {
    setQuery("");
    setRarity("");
    setType("");
    setPlan("");
    setStatus("");
    setSort("default");
  }

  function change(next: Profile, undoLabel?: string) {
    setUndo(undoLabel ? { profile, label: undoLabel } : undefined);
    setAdjustedNotice(undefined);
    update({ ...next, lastSelection: { ...next.lastSelection, comparedTeam: undefined } });
  }

  function register(card: Card, value: Owned, opts?: { undoLabel?: string; notice?: string }) {
    if (!owned[card.id]) showEditors([card.id], true);
    const next: Profile = {
      ...profile,
      owned: { ...owned, [card.id]: { ...value, updatedAt: new Date().toISOString() } },
    };
    change(next, opts?.undoLabel);
    if (opts?.notice) setAdjustedNotice({ id: card.id, text: opts.notice });
  }

  function remove(ids: string[], undoLabel: string) {
    if (!ids.some(id => owned[id])) return;
    showEditors(ids, false);
    const next = { ...owned };
    ids.forEach(id => delete next[id]);
    change({
      ...profile,
      owned: next,
      lastSelection: {
        ...s,
        fixed: s.fixed.filter(id => !ids.includes(id)),
        excludeOwned: s.excludeOwned.filter(id => !ids.includes(id)),
      },
    }, undoLabel);
  }

  function setRole(id: string, role: string) {
    const fixed = s.fixed.filter(key => key !== id);
    const excludeOwned = s.excludeOwned.filter(key => key !== id);
    if (role === "fixed") fixed.push(id);
    if (role === "exclude") excludeOwned.push(id);
    change({ ...profile, lastSelection: { ...s, fixed, excludeOwned } });
  }

  return <main className="inventory">
    <div className="heading">
      <h1>手持ちサポカ <small>{Object.keys(owned).length} / {cards.length}枚</small></h1>
      <button className="primary" onClick={done}><Icon name="back"/>{personal ? "編成を探す" : "編成に戻る"}</button>
    </div>
    <p className="inventory-help">
      チェックを入れるとLv1で保存します。「編集」で現在Lvと編成条件を変更できます。
    </p>
    <div className="sheet">
      <div className="filters">
        <label className="search">
          <Icon name="search"/>
          <input
            aria-label="カード検索"
            placeholder={personal ? "カード名・ID・属性で検索（例: SSR Vo）" : "名称・別名・ID・属性で検索"}
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          {query && <button type="button" className="clear-search" aria-label="検索語をクリア" onClick={() => setQuery("")}>
            <Icon name="close"/>
          </button>}
        </label>
        <select aria-label="レアリティ" value={rarity} onChange={e => setRarity(e.target.value)}>
          <option value="">レアリティ</option>
          {rarities.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
        <select aria-label="タイプ" value={type} onChange={e => setType(e.target.value)}>
          <option value="">タイプ</option>
          {types.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        <select aria-label="プラン制限" value={plan} onChange={e => setPlan(e.target.value)}>
          <option value="">プラン制限</option>
          {Object.entries(plans).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="所持状態" value={status} onChange={e => setStatus(e.target.value as "" | "owned" | "other")}>
          <option value="">所持状態</option>
          <option value="owned">所持</option>
          <option value="other">未所持</option>
        </select>
        <select aria-label="並び順" value={sort} onChange={e => setSort(e.target.value as InventorySort)}>
          <option value="default">標準順</option>
          <option value="owned_first">所持を先頭</option>
          <option value="name">名前順</option>
        </select>
      </div>
      <div className="bulk">
        <span>{shown.length === cards.length ? `${shown.length}件表示` : `${shown.length} / ${cards.length}件表示`}</span>
        {hasActiveFilter && <button type="button" className="link" onClick={resetFilters}>絞り込みをクリア</button>}
        {(privateImagesAvailable || localImagesAvailable) && <label className="inline-check">
          <input type="checkbox" checked={showImages} onChange={e => toggleImages(e.target.checked)}/>
          画像を表示{localImagesAvailable && "（ローカル限定）"}
        </label>}
        <button type="button" className="link" disabled={!unregistered.length} onClick={() => {
          const next = { ...owned };
          const now = new Date().toISOString();
          for (const { id } of unregistered) next[id] = { level: 1, updatedAt: now };
          change({ ...profile, owned: next }, `未所持${unregistered.length}枚をLv1で登録しました`);
        }}>未所持{unregistered.length}枚をLv1で登録</button>
        <button type="button" className="link" disabled={!registered.length} onClick={() =>
          remove(registered.map(c => c.id), `所持${registered.length}枚を解除しました`)
        }>所持{registered.length}枚を解除</button>
      </div>
      {registered.length > 0 && <div className="editor-toolbar">
        <span>表示中の所持カード（{registered.length}枚）</span>
        <button type="button" className="link" disabled={registered.every(c => expanded.has(c.id))}
          onClick={() => showEditors(registered.map(c => c.id), true)}>すべて開く</button>
        <button type="button" className="link" disabled={registered.every(c => !expanded.has(c.id))}
          onClick={() => showEditors(registered.map(c => c.id), false)}>すべて閉じる</button>
      </div>}
      {undo && <div className="undo-bar" role="status">
        <span>{undo.label}</span>
        <button type="button" onClick={() => change(undo.profile)}>取り消す</button>
        <button type="button" className="link" aria-label="通知を閉じる" onClick={() => setUndo(undefined)}>
          <Icon name="close"/>
        </button>
      </div>}
      <div className="collection">
        {shown.map(card => {
          const { id, name, type: cardType, rarity: cardRarity, caps } = card;
          const item = owned[id];
          const checked = !!item;
          const max = maxLevelFor(card, item?.limitBreak);
          const fixed = s.fixed.includes(id);
          const role = fixed ? "fixed" : s.excludeOwned.includes(id) ? "exclude" : "";
          const open = expanded.has(id);
          const summary = item && `Lv${item.level} ・ ${fixed ? "固定" : role === "exclude" ? "除外" : "自動"}`;
          const confusable = confusableMap.get(id);
          const traits = traitMap.get(id) ?? [];
          const shortId = shortCardId(id);

          return <div className={"inventory-row"+(checked ? " checked" : "")} key={id}>
            <label className="identity">
              <input
                type="checkbox"
                checked={checked}
                aria-label={displayName(id)+" を所持"}
                onChange={e => e.target.checked
                  ? register(card, { level: 1 })
                  : remove([id], `「${name}」の所持を解除しました`)}
              />
              <Cover id={id} hideImage={!showImages}/>
              <span className="identity-body">
                <span className="card-title-row">
                  <b>{name}</b>
                  {confusable && <span
                    className={"confusable-tag "+confusable.kind}
                    title={confusable.kind === "same"
                      ? "同じ名称の候補があります。ID・属性を確認してください"
                      : "類似名候補: "+confusable.peerIds.map(pid => "#"+shortCardId(pid)).join(", ")}>
                    {confusable.kind === "same" ? "同名候補あり" : "類似名あり"}
                  </span>}
                </span>
                <span className="card-meta">
                  <span className="pill">{cardRarity}</span>
                  <span className={"pill tone-"+typeTone(cardType)}>{cardType}</span>
                  <span className="pill">{plans[card.plan]}</span>
                  <span className="pill id-tag">ID:{shortId}</span>
                  <span className="pill">最大Lv{card.max}</span>
                </span>
                {traits.length > 0 && <small className="card-traits">{traits.join(" ・ ")}</small>}
              </span>
            </label>
            {item && <div className="card-controls">
              <button type="button" className="link editor-toggle" aria-expanded={open}
                aria-label={`${displayName(id)} ${summary} ${open ? "閉じる" : "編集"}`}
                onClick={() => showEditors([id], !open)}>
                <span>{summary}</span>
                {open ? "閉じる" : "編集"}<Icon name="chevron"/>
              </button>
              {open && <>
                <div className="card-inputs">
                  <Level
                    label={displayName(id)+" の現在Lv"}
                    value={item.level}
                    max={max}
                    stepper
                    commitDelayMs={350}
                    onChange={level => register(card, { ...item, level })}
                  />
                  <label className="card-role">編成条件
                    <select aria-label={displayName(id)+" の編成条件"} aria-describedby={"role-help-"+id} value={role}
                      onChange={e => setRole(id, e.target.value)}>
                      <option value="">自動</option>
                      <option value="fixed" disabled={(!fixed && s.fixed.length >= 5) || !eligible(card, s.idolId)}>固定</option>
                      <option value="exclude">除外</option>
                    </select>
                  </label>
                </div>
                <div className="quick-levels" role="group" aria-label={displayName(id)+" のよく使うLv"}>
                  {quickLevelsFor(card, item.limitBreak).map(lv => <button
                    key={lv}
                    type="button"
                    className="chip"
                    aria-pressed={item.level === lv}
                    onClick={() => register(card, { ...item, level: lv })}>
                    Lv{lv}
                  </button>)}
                </div>
                <small id={"role-help-"+id}>
                  自動は候補に含め、固定は必ず編成に入れます（最大5枚）。除外は所持のまま候補から外します。
                </small>
                <LimitBreakOptions label={displayName(id)+" の上限解放"} caps={caps} value={item.limitBreak}
                  onChange={limitBreak => {
                    const { next, adjusted } = applyLimitBreakChange(item, card, limitBreak);
                    register(card, next, adjusted ? {
                      undoLabel: `「${name}」を上限に合わせてLv${next.level}に調整しました`,
                      notice: `上限に合わせてLv${next.level}に調整`,
                    } : undefined);
                  }}/>
                {adjustedNotice?.id === id && <small role="status" className="adjust-note">{adjustedNotice.text}</small>}
              </>}
            </div>}
          </div>;
        })}
      </div>
      {!shown.length && <p className="empty-state">
        該当するサポカがありません。
        {hasActiveFilter && <button type="button" className="link" onClick={resetFilters}>条件をクリア</button>}
      </p>}
    </div>
    <p>Lvの変更は自動で保存します（Enter・欄外タップでも即時反映）。固定 {s.fixed.length} / 5枚 ・ 固定枠を入れ替えるときは、先に1枚を「自動」に戻してください。</p>
  </main>;
}
