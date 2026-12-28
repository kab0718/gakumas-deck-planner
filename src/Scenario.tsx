import { useState } from "react";
import { actionMax, actions, defaults, idolStats, spMultiplier, type Action, type Scenario } from "./scenario.ts";
import type { Idol } from "./catalog.ts";
import type { Stages } from "./profile.ts";

export function Stats({ idol, stages }: { idol: Idol; stages: Stages }) {
  if (stages.training === null || stages.awakening === null) return null;
  const stats = idolStats(idol, stages.training, stages.awakening);
  if (!stats) return null;
  return <details className="stats"><summary>初期値と成長率 ・ 体力{stats.stamina}</summary>
    <table><thead><tr><th>属性</th><th>初期値</th><th>成長率</th></tr></thead>
      <tbody>{["Vo","Da","Vi"].map((label,i) => <tr key={label}>
        <th>{label}</th><td>{stats.initial[i]}</td><td>{stats.growth[i]/10}%</td>
      </tr>)}</tbody>
    </table><small>Pアイドル単体の参考値。加点対象外です。</small>
  </details>;
}

export function ScenarioPanel({ value, change }: {
  value?: Scenario; change: (s?: Scenario) => void;
}) {
  const [editing,setEditing] = useState(false);
  const scenario = value ?? defaults;
  return <section className="scenario">
    <div className="heading">
      <h3>試算条件</h3>
      <button className="link" onClick={() => setEditing(!editing)}>{editing ? "閉じる" : "条件を変更"}</button>
    </div>
    <div className="toggle">
      <button aria-pressed={!value} onClick={() => { change(); setEditing(false); }}>通常評価</button>
      <button aria-pressed={!!value} onClick={() => { if (!value) { change(defaults); setEditing(true); } }}>行動・体力を含む</button>
    </div>
    {value && <p>主力加算の目標 +{value.gainTarget} ・ 体力支援 +{value.staminaTarget} ・
      想定SP {spMultiplier(value)}回 ・ イベント{value.events ? "あり" : "なし"}{Object.entries(value.counts).filter(([,n])=>n)
        .map(([key,n])=>" ・ "+actions[key as Action]+n+"回").join("")}</p>}
    {editing && <form key={JSON.stringify(value)} onSubmit={e => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      const counts = { ...defaults.counts, ...scenario.counts };
      for (const key of Object.keys(actions) as Action[]) counts[key] = Number(data.get(key));
      change({ gainTarget: Number(data.get("gain")), staminaTarget: Number(data.get("stamina")),
        spLessons: Number(data.get("spLessons")), events: data.has("events"), counts });
      setEditing(false);
    }}>
      <p>SP終了時上昇・SP回復・レッスンボーナス（1SP基礎150仮定）に想定SP回数を掛け、おでかけ・活動支給・授業・デッキ20枚SP・通常レッスン・プラン相性（方針一致のカード獲得/強化/削除）などの効果を足します。選抜安定ではPポイント・割引を選抜リソースとして加点し、本戦高評価では選抜リソースを除き第2属性を加点します。</p>
      <div className="counts">
        <label>主力加算の目標<input name="gain" required type="number" min={1} max={2000} defaultValue={scenario.gainTarget}/></label>
        <label>体力支援の目標<input name="stamina" required type="number" min={1} max={100} defaultValue={scenario.staminaTarget}/></label>
        <label>想定SPレッスン回数<input name="spLessons" required type="number" min={1} max={10} defaultValue={spMultiplier(scenario)}/></label>
      </div>
      <b>選抜での想定回数</b>
      <div className="counts">{(Object.keys(actions) as Action[]).map(key =>
        <label key={key}>{actions[key]}<input type="number" required name={key} defaultValue={scenario.counts[key] ?? 0}
          min={0} max={actionMax(key)}/></label>)}</div>
      <label className="event-option"><input type="checkbox" name="events" defaultChecked={scenario.events}/>
        解放済みの選択肢なしイベントを各1回と仮定（イベント強化倍率は実機確認待ちのため未適用）</label>
      <small>デッキ20枚SPは想定SP回数が上限です。効果の回数上限を適用（回数0の対応済み行動は回数無制限、カード種別・方針一致の発動比率と第2属性SP回数は試算用の仮定・実機未照合）。固有Pアイテム/カードは承認済み攻略ルールで反映します。</small>
      <button className="primary">この条件で試算</button>
    </form>}
  </section>;
}
