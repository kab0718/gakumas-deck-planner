import { axes, targets, weights, type Change, type Goal, type Idol } from "./catalog.ts";

export const actions = {
  audition: "試験終了", item: "Pアイテム獲得", drink: "ドリンク獲得",
  delete: "スキルカード削除", change: "スキルカード変更", customize: "カスタマイズ",
  shop: "相談開始", buy: "カード購入",
};
export type Action = keyof typeof actions;
export type Scenario = {
  gainTarget: number; staminaTarget: number; spLessons?: number; events: boolean;
  counts: Record<Action, number>;
};
export type Modifier = [number, string, Action | "start" | "event", number, number[]];
export const defaults: Scenario = {
  gainTarget: 400, staminaTarget: 25, spLessons: 4, events: false,
  counts: { audition: 0, item: 0, drink: 0, delete: 0, change: 0, customize: 0, shop: 0, buy: 0 },
};

export const spMultiplier = (scenario?: Scenario) => scenario ? (scenario.spLessons ?? 1) : 1;

export function validScenario(value: unknown): value is Scenario {
  const s = value as Scenario;
  const valid = (n: number, low: number, high: number) => Number.isInteger(n) && n >= low && n <= high;
  return !!s && typeof s.events === "boolean" && valid(s.gainTarget,1,2000) && valid(s.staminaTarget,1,100)
    && (s.spLessons === undefined || valid(s.spLessons,1,10))
    && !!s.counts && Object.keys(actions).every(key => valid(s.counts[key as Action],0,key === "audition" ? 3 : 10));
}

export function rubric(goal: Goal, scenario?: Scenario) {
  if (!scenario) return { axes, targets, weights: weights[goal] };
  return { axes: ["主力加算","SP補正","体力支援"], targets: [scenario.gainTarget,800,scenario.staminaTarget],
    weights: goal === "qualifier_stable" ? [25,25,25] : [35,20,10] };
}

export function extraEffects(modifiers: Modifier[], level: number, main: number, scenario: Scenario): Change[] {
  const slots = new Map<string,Modifier>();
  for (const row of modifiers) if (row[0] <= level && row[0] >= (slots.get(row[1])?.[0] ?? 0)) slots.set(row[1],row);
  const effects: Change[] = [];
  for (const [lv,,when,limit,values] of slots.values()) {
    if (!limit || !values.length) continue;
    const count = when === "start" ? 1 : when === "event" ? Number(scenario.events) : scenario.counts[when];
    const n = Math.min(limit,count);
    if (!n || !(values[main] || values[3])) continue;
    const label = when === "start" ? "開始時" : when === "event" ? "イベント" : actions[when];
    effects.push([lv,label+"×"+n,[values[main]*n,0,values[3]*n]]);
  }
  return effects;
}

export function idolStats(idol: Idol, training: number, awakening: number) {
  const stats = idol.stats;
  if (!stats) return;
  const add = (base: number[], steps: number[][]) =>
    base.map((value,index) => steps.reduce((n,row) => n+row[index],value));
  const t = stats.training.slice(0,training), a = stats.awakening.slice(0,awakening);
  return { initial: add(stats.initial,t), growth: add(stats.growth,a),
    stamina: [...t,...a].reduce((sum,step) => sum+step[3],stats.stamina) };
}

export function scoring(goal: Goal, scenario?: Scenario, legacy = false) {
  const base = rubric(goal,scenario);
  if (legacy) return base;
  const caps = goal === "qualifier_stable" ? [6,6,7,3,2] : [9,5,3,3,5];
  return { ...base, weights: caps.slice(0,base.axes.length) };
}
