import { useEffect, useRef, useState } from "react";
import { cardFor, goals, idolFor, personal, displayName, forIdol, type Change } from "./catalog.ts";
import type { Requirement } from "./conditions.ts";
import { applicability, withheldRules, type Knowledge } from "./knowledge.ts";
import { errors, type Deck, type Result } from "./planner.ts";
import { toInput, type Input, type Profile, type Selection } from "./profile.ts";
import { Cover, HelperBreakOptions, Level } from "./ui.tsx";

const isPercentAxis = (axis: string) => axis === "SP補正" || axis === "レッスンボーナス";
const value = (n: number, axis: string) => isPercentAxis(axis) ? n / 10 + "%" : String(n);
const points = (n: number) => String(Number(n.toFixed(4)));

function effectText(rows: Change[], axes: string[]) {
  return rows.filter(row => row[2].some(Boolean)).map(([lv,slot, vector]) => "Lv" + lv + "〜 " + (slot.includes("×") ? slot+" " : "") +
    vector.map((n,i) => n && axes[i] + " +" + value(n,axes[i])).filter(Boolean).join("・")).join(" / ") || "対象項目の加算なし";
}

function condition(r: Requirement) {
  return (r.slot === "helper" ? "助っ人 " : "自前 ") + displayName(r.cardId) + " Lv" + r.minLevel + "〜" +
    (r.minLimitBreak === undefined ? "" : "・"+r.minLimitBreak+"凸以上");
}

function Breakdown({ deck, input, selection }: { deck: Deck; input: Input; selection: Selection }) {
  const { axes, targets, weights } = deck;
  const withheld = withheldRules(input, deck.own.map(c => c.id), deck.helper.id);
  return <details>
    <summary>採点内訳と解放条件</summary>
    <table>
      <thead><tr><th>評価項目</th><th>自前</th><th>6枚</th><th>目標</th><th>得点 / 配点</th></tr></thead>
      <tbody>{axes.map((axis,i) => <tr key={axis}><th>{axis}</th>
        <td>{value(deck.before[i],axis)}</td><td>{value(deck.after[i],axis)}</td><td>{value(targets[i],axis)}</td>
        <td>{points(deck.points[i])} / {weights[i]}</td></tr>)}</tbody>
    </table>
    <p>基本点 {points(deck.basic)}点 ・ 攻略補正 {deck.bonus > 0 ? "+" : ""}{deck.bonus}点 ・ 目標を超えた分は加点しません。</p>
    {deck.claims.map(({sources,delta,rule},i) => {
      const plv = rule.minPLv !== undefined ? applicability(rule, input) : undefined;
      return <div key={i} className="attribution">
        <b>{displayName(rule.cardId)}　{delta ? (delta > 0 ? "+1点" : "−1点") : "矛盾のため保留"}</b>　{rule.reason}
        <small>{condition(rule)}{rule.partner && " ＋ "+condition(rule.partner)}
          {rule.idolId && " ・ "+idolFor(rule.idolId).title}
          {rule.minTraining !== undefined && " ・ 特訓"+rule.minTraining+"以上"}
          {rule.minAwakening !== undefined && " ・ 才能開花"+rule.minAwakening+"以上"}
          {plv && " ・ PLv判定 "+plv.status+"（"+plv.reason+"）"}</small>
        {sources.map(source => <a href={source.sourceId} key={source.sourceId} target="_blank" rel="noreferrer">
          {source.title} ・ {source.position} ・ {delta ? condition(source) : (source.direction==="caution" ? "注意" : "推奨")+"　"+source.reason}</a>)}
      </div>;
    })}
    {withheld.map(({rule,result},i) => <div key={"held-"+i} className="attribution">
      <b>{displayName(rule.cardId)}　補正なし（PLv判定: {result.status}）</b>　{result.reason}
      <small>{condition(rule)}{rule.partner && " ＋ "+condition(rule.partner)}
        {rule.idolId && " ・ "+idolFor(rule.idolId).title}
        {rule.minTraining !== undefined && " ・ 特訓"+rule.minTraining+"以上"}
        {rule.minAwakening !== undefined && " ・ 才能開花"+rule.minAwakening+"以上"}
        {rule.authorPLv !== undefined && " ・ 投稿者PLv"+rule.authorPLv}
        {rule.minPLv !== undefined && " ・ "+(rule.unlockName ? rule.unlockName+" " : "")+"最低PLv"+rule.minPLv+(rule.rentalPLv !== undefined ? "（レンタル時 PLv"+rule.rentalPLv+"）" : "")}</small>
      <a href={rule.sourceId} target="_blank" rel="noreferrer">{rule.title} ・ {rule.position} ・ {rule.reason}</a>
    </div>)}
    <p>特訓・才能開花の効果　{[...deck.training,...deck.awakening].map(([n,,v]) =>
      n+"段階 "+v.map((amount,i) => amount && axes[i]+" +"+value(amount,axes[i])).filter(Boolean).join("・")).join(" / ") || "未解放"}</p>
    {deck.own.map(c => <div key={c.id}>{displayName(c.id)}　{effectText(c.effects,axes)}</div>)}
    <div>助っ人 {displayName(deck.helper.id)}　{effectText(deck.helper.effects,axes)}</div>
    <div>助っ人の解放段階　{effectText(forIdol(cardFor(deck.helper.id).changes, selection.idolId), personal ? ["SP終了時", "SP補正", "レッスンボーナス"] : axes)}</div>
    {deck.unevaluated.length > 0 && <p>未評価　{deck.unevaluated.join("、")}</p>}
    <small>データ版 {deck.masterVersion.slice(0,12)} ・ 採点 {deck.logicVersion} ・ 攻略情報 {deck.knowledgeVersion}</small>
  </details>;
}

function Reason({ deck, first }: { deck: Deck; first: Deck }) {
  const { axes, targets } = deck;
  const changes = axes.flatMap((axis, i) => {
    const before = deck.before[i], after = deck.after[i];
    if (before === after) return [];
    return [axis + " " + value(before,axis) + " → " + value(after,axis) +
      (before >= targets[i] ? "（加点なし）" : after >= targets[i] ? "（目標達成）" : "")];
  });
  const lost = axes.flatMap((axis,i) => first.after[i] > deck.after[i] ?
    [axis+" −"+value(first.after[i]-deck.after[i], axis)] : []);
  const gains = axes.flatMap((axis,i) => deck.after[i] > first.after[i] ?
    [axis+" ＋"+value(deck.after[i]-first.after[i], axis)] : []);
  const missing = first.claims.filter(c => c.delta > 0 &&
    !deck.claims.some(d => d.delta > 0 && d.rule.sourceId === c.rule.sourceId));
  return <>
    <div className="effect">{changes.join("  /  ") || "このLvでは対象項目の加算なし"}</div>
    {deck.claims.filter(c => c.delta).map(c => <small key={c.rule.sourceId}>
      {c.delta > 0 ? "推奨" : "注意"}　{c.rule.reason}</small>)}
    {(!!lost.length || !!gains.length) && <small>1位と比べて {[...gains,...lost].join("、")}</small>}
    {missing.map(c => <small key={c.rule.sourceId}>1位から外れる推奨　{c.rule.reason}</small>)}
  </>;
}

type Props = {
  profile: Profile; knowledge?: Knowledge;
  select: (patch: Partial<Selection>) => void; edit: () => void;
};
export function Results({ profile, knowledge, select, edit }: Props) {
  const s = profile.lastSelection;
  const team = s.comparedTeam;
  const input = toInput(profile,knowledge);
  const helperOnly = input.fixed.length === 5;
  const [state, setState] = useState<{ key: string; result?: Result; message?: string }>();
  const [retry, setRetry] = useState(0);
  const worker = useRef<Worker | null>(null);
  const request = useRef(0);
  const pendingKey = useRef("");
  const busy = useRef(false);
  const key = JSON.stringify(input);
  const current = state?.key === key ? state : undefined;
  const result = current?.result;
  const idol = idolFor(s.idolId);
  useEffect(() => () => {
    worker.current?.terminate();
    worker.current = null;
    busy.current = false;
  }, []);
  useEffect(() => {
    const requestId = ++request.current;
    pendingKey.current = key;
    const fail = () => {
      busy.current = false;
      worker.current?.terminate();
      worker.current = null;
      if (request.current === requestId) setState({ key, message: "計算できませんでした。" });
    };
    try {
      if (busy.current) {
        worker.current?.terminate();
        worker.current = null;
      }
      let job = worker.current;
      const fresh = !job;
      if (!job) {
        job = new Worker(new URL("./search.worker.ts", import.meta.url), { type: "module" });
        worker.current = job;
      }
      job.onmessage = ({ data }) => {
        busy.current = false;
        if (request.current === data.requestId) setState({ key: pendingKey.current, result: data.result });
      };
      job.onerror = fail;
      busy.current = true;
      job.postMessage({ requestId, ...(fresh && personal ? { personal } : {}), input: JSON.parse(key) });
      return () => { request.current++; };
    } catch { fail(); }
  }, [key, retry]);

  return <section className="results">
    <div className="heading"><h2>{helperOnly ? "この5枚に合う助っ人" : "おすすめ編成"}</h2>
      {result && <small>{result.count.toLocaleString("ja-JP")}通りを比較</small>}</div>
    <p className="context">{idol.person}「{idol.title}」・ 特訓{input.training ?? "未設定"} ・
      {input.awakening === null ? " 凸未設定" : " "+input.awakening+"凸"} ・ PLv {input.producerLevel ?? "未設定"}
      {input.memoryRental?.trim() && " ・ メモリーレンタル: "+input.memoryRental.trim()} ・ {goals[s.goal]}</p>
    {personal && <p className="partial-note"><b>部分評価 ・ {idol.focus.split("主力 ")[1]}</b>　{s.scenario ? (s.goal === "qualifier_stable" ? "主力加算・SP補正・体力支援・選抜リソース（Pポイント/割引）をH.I.F頻出行動とプラン相性込みで試算。固有Pアイテム/カードは攻略ルール、イベント強化倍率は実機確認待ちです。" : "主力加算・SP補正・体力支援・第2属性をH.I.F頻出行動とプラン相性込みで試算（選抜限定Pポイント/割引は非計上）。固有Pアイテム/カードは攻略ルール、イベント強化倍率は実機確認待ちです。") : (s.goal === "qualifier_stable" ? "SP終了時・SP補正・レッスンボーナス・選抜リソース（Pポイント/割引）を評価。体力・行動・プラン相性は「行動・体力を含む」で試算できます。" : "SP終了時・SP補正・レッスンボーナス・第2属性を評価（選抜限定Pポイント/割引は非計上）。行動・プラン相性は「行動・体力を含む」で試算できます。")}</p>}
    {!current && <p role="status">再計算中… <button onClick={() => {
      worker.current?.terminate();
      worker.current = null;
      busy.current = false;
      request.current++;
      setState({ key, message: "計算を中止しました。" });
    }}>キャンセル</button></p>}
    {current?.message && <p>{current.message} <button onClick={() => { setState(undefined); setRetry(retry+1); }}>再計算</button></p>}
    {result?.error && <div className="notice" role="alert">
      {result.missing ? "自前のサポカがあと"+result.missing+"枚必要です。プランと除外設定を確認してください。" : errors[result.error]}
      <button onClick={edit}>手持ちを編集</button>
    </div>}
    {result?.decks.length && result.decks.every(d => !d.basic && !d.claims.some(c => c.delta)) ?
      <p role="status">評価できる情報がありません。</p> : null}
    {result?.decks.map((deck, i) => {
      const { helper, own } = deck;
      const card = cardFor(helper.id);
      const first = result.decks[0];
      const ids = own.map(c => c.id);
      const changed = first.own.filter(c => !ids.includes(c.id)).map(c => c.id);
      const added = ids.filter(id => !first.own.some(c => c.id === id));
      const confirmed = helperOnly && !!s.helperId;
      return <article key={ids.join("-")+"-"+helper.id}>
        {!helperOnly && <div className="lineup">
          {i > 0 && <small>1位からの変更　{changed.length ? changed.map(displayName).join("・")+" → "+added.map(displayName).join("・") : "自前は同じ"}
            {first.helper.id !== helper.id && " / 助っ人 "+displayName(first.helper.id)+" → "+displayName(helper.id)}</small>}
          <b>自前</b> {own.map(c => <span key={c.id}>{personal && <Cover id={c.id}/>}{displayName(c.id)} Lv{c.level}</span>)}
        </div>}
        <div className="candidate">
          <b className="rank">{i+1}<small>位</small></b>
          <Cover id={helper.id}/>
          <div className="description">
            <div className="name"><h3>{card.name}</h3><small>{card.rarity} ・ {card.type} ・ {profile.owned[card.id] ? "所持 Lv"+profile.owned[card.id].level : "未所持"}</small></div>
            <Reason deck={deck} first={first}/>
          </div>
          {helperOnly && <Level label={displayName(helper.id)+" の想定Lv"} value={helper.level} max={card.caps[s.helperBreaks?.[helper.id] ?? 4]}
            onChange={lv => select({ helperLevels: { ...s.helperLevels, [helper.id]: lv } })}/>}
          {!helperOnly && <b>Lv{helper.level}</b>}
          <div className="score"><strong>{points(deck.total)}</strong> 点
            {deck.bonus !== 0 && <small>攻略 {deck.bonus > 0 ? "+" : ""}{deck.bonus}点</small>}
            <small>{i ? "1位比 "+(deck.gap ? "−"+points(-deck.gap) : "±0")+"点" : "適性点"}</small></div>
        </div>
        <div className="actions">
          <Breakdown deck={deck} input={input} selection={s}/>
          {helperOnly && <HelperBreakOptions id={helper.id} level={helper.level} selection={s} select={select}/>}
          {helperOnly ? <>
            <button className="link" onClick={() => select({ helperId: null, excludeHelpers: [...s.excludeHelpers,helper.id] })}>借りられない</button>
            {confirmed ? <button onClick={() => select({ helperId: null })}>確定を解除</button> :
              <button className={i === 0 ? "primary" : ""} onClick={() => select({ helperId: helper.id })}>この助っ人を使う</button>}
          </> : <button className={i === 0 ? "primary" : ""} onClick={() => {
            select({ helperId: null, comparedTeam: ids });
          }}>この5枚で助っ人を比較</button>}
        </div>
        {confirmed && <p className="confirmed">6枚を確定しました　{ids.map(displayName).join("・")} ＋ {displayName(helper.id)} Lv{helper.level}</p>}
        {(!helperOnly || team) && <button className="link rebuild" onClick={() => {
          select({ helperId: helper.id, comparedTeam: undefined });
        }}>この助っ人で自前を組み直す</button>}
      </article>;
    })}
    <p className="context">{knowledge?.rules.length ? "攻略情報 v"+knowledge.version : "攻略補正なし"} ・ {personal ? "試算用の部分点です。" : "架空の5項目を採点しています。"}実際の試験スコアや貸出状況は対象外です。</p>
  </section>;
}
