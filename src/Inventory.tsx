import { useState } from "react";
import { cards, eligible, plans, personal, displayName, type Card } from "./catalog.ts";
import type { Owned, Profile } from "./profile.ts";
import { Cover, Icon, Level } from "./ui.tsx";

type Props = { profile: Profile; update: (next: Profile) => void; done: () => void };
const normalize = (s: string) => s.normalize("NFKC").toLowerCase()
  .replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96)).replace(/[\s、]/g, "");

export function Inventory({ profile, update, done }: Props) {
  const { owned, lastSelection: s } = profile;
  const [query, setQuery] = useState("");
  const [rarity, setRarity] = useState("");
  const [type, setType] = useState("");
  const [plan, setPlan] = useState("");
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState<string[]>([]);
  const [undo, setUndo] = useState<Profile>();
  const [capError, setCapError] = useState("");
  const shown = cards.filter(c =>
    [c.id, c.name, c.alias].some(t => normalize(t).includes(normalize(query))) &&
    (!rarity || c.rarity === rarity) && (!type || c.type === type) && (!plan || c.plan === plan) &&
    (!status || Boolean(owned[c.id]) === (status === "owned")));
  const registered = shown.filter(c => owned[c.id]);
  const unregistered = shown.filter(c => !owned[c.id]);

  function change(next: Profile, canUndo = false) {
    setUndo(canUndo ? profile : undefined);
    setCapError("");
    update({ ...next, lastSelection: { ...next.lastSelection, comparedTeam: undefined } });
  }
  function register(card: Card, value: Owned) {
    setPending(pending.filter(id => id !== card.id));
    change({ ...profile, owned: { ...owned, [card.id]: { ...value, updatedAt: new Date().toISOString() } } });
  }
  function remove(ids: string[]) {
    setPending(pending.filter(id => !ids.includes(id)));
    if (!ids.some(id => owned[id])) return;
    const next = { ...owned };
    ids.forEach(id => delete next[id]);
    change({ ...profile, owned: next, lastSelection: { ...s,
      fixed: s.fixed.filter(id => !ids.includes(id)), excludeOwned: s.excludeOwned.filter(id => !ids.includes(id)),
    } }, true);
  }
  function setRole(id: string, role: string) {
    const fixed = s.fixed.filter(key => key !== id);
    const excludeOwned = s.excludeOwned.filter(key => key !== id);
    if (role === "fixed") fixed.push(id);
    if (role === "exclude") excludeOwned.push(id);
    change({ ...profile, lastSelection: { ...s, fixed, excludeOwned } });
  }

  return <main className="inventory">
    <div className="heading"><h1>手持ちサポカ <small>{Object.keys(owned).length} / {cards.length}枚</small></h1>
      <button className="primary" onClick={done}><Icon name="back"/>{personal ? "編成を探す" : "編成に戻る"}</button></div>
    {personal && <p className="inventory-help">所持カードにチェックを入れ、現在のLvを入力してください。Enterまたは欄外のタップで保存します。</p>}
    <div className="sheet">
      <div className="filters">
        <label className="search"><Icon name="search"/><input aria-label="カード検索" placeholder={personal ? "カード名・IDで検索" : "名称・別名・IDで検索"}
          value={query} onChange={e => setQuery(e.target.value)}/></label>
        <select aria-label="レアリティ" value={rarity} onChange={e => setRarity(e.target.value)}>
          <option value="">レアリティ</option>{[...new Set(cards.map(c => c.rarity))].map(r => <option key={r}>{r}</option>)}</select>
        <select aria-label="タイプ" value={type} onChange={e => setType(e.target.value)}>
          <option value="">タイプ</option>{[...new Set(cards.map(c => c.type))].map(t => <option key={t}>{t}</option>)}</select>
        <select aria-label="プラン制限" value={plan} onChange={e => setPlan(e.target.value)}>
          <option value="">プラン制限</option>{Object.entries(plans).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select aria-label="所持状態" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">所持状態</option><option value="owned">所持</option><option value="other">未所持</option></select>
      </div>
      <div className="bulk"><span>{shown.length}件表示</span>
        <button className="link" disabled={!unregistered.length} onClick={() => {
          const next = { ...owned };
          for (const { id } of unregistered) next[id] = { level: 1, updatedAt: new Date().toISOString() };
          setPending([]);
          change({ ...profile, owned: next }, true);
        }}>未所持{unregistered.length}枚をLv1で登録</button>
        <button className="link" disabled={!registered.length} onClick={() => remove(registered.map(c => c.id))}>所持{registered.length}枚を解除</button>
        {undo && <button onClick={() => change(undo)}>取り消す</button>}
      </div>
      <div className="collection">
      {shown.map(card => {
        const { id, name, type, rarity, caps } = card;
        const item = owned[id];
        const checked = !!item || pending.includes(id);
        const max = item?.limitBreak == null ? card.max : caps[item.limitBreak];
        const fixed = s.fixed.includes(id);
        return <div className={"inventory-row"+(checked ? " checked" : "")} key={id}>
          <label className="identity"><input type="checkbox" checked={checked} aria-label={displayName(id)+" を所持"}
            onChange={e => e.target.checked ? setPending([...pending,id]) : remove([id])}/>
            <Cover id={id}/><span><b>{name}</b><small>{rarity} ・ {type} ・ {plans[card.plan]}</small></span>
          </label>
          {checked && <div className="card-inputs">
            <Level label={displayName(id)+" の現在Lv"} value={item?.level} max={max} onChange={level => register(card, { ...item, level })}/>
            <span><select disabled={!item} aria-label={displayName(id)+" の上限解放"} value={item?.limitBreak ?? ""}
              onChange={e => {
                const limitBreak = e.target.value === "" ? undefined : Number(e.target.value);
                if (limitBreak !== undefined && item.level > caps[limitBreak]) return setCapError(id);
                register(card, { level: item.level, limitBreak });
              }}>
              <option value="">上限未指定</option>{caps.map((lv,n) => <option value={n} key={n}>{n}凸・上限{lv}</option>)}
            </select>{capError === id && <small role="alert">先にLvを下げてください</small>}</span>
            <select disabled={!item} aria-label={displayName(id)+" の編成条件"} value={fixed ? "fixed" : s.excludeOwned.includes(id) ? "exclude" : ""}
              onChange={e => setRole(id, e.target.value)}>
              <option value="">自動</option><option value="fixed" disabled={(!fixed && s.fixed.length >= 5) || !eligible(card,s.idolId)}>固定</option>
              <option value="exclude">除外</option>
            </select>
          </div>}
        </div>;
      })}
      </div>
      {!shown.length && <p>該当するサポカがありません。絞り込み条件を変更してください。</p>}
    </div>
    <p>LvはEnterか欄外のタップで反映します。固定 {s.fixed.length} / 5枚 ・ 固定枠を入れ替えるときは、先に1枚を「自動」に戻してください。</p>
  </main>;
}
