import { axes, personal, targets, weights, type Change, type Goal, type Idol } from "./catalog.ts";

export const actions = {
  audition: "試験終了", item: "Pアイテム獲得", drink: "ドリンク獲得",
  delete: "スキルカード削除", change: "スキルカード変更", customize: "カスタマイズ",
  shop: "相談開始", buy: "カード購入",
};
export type Action = keyof typeof actions;
export type ModifierTrigger = Action | "start" | "event" | "sp_end" | "sp_vo" | "sp_da" | "sp_vi";
export type Scenario = {
  gainTarget: number; staminaTarget: number; spLessons?: number; events: boolean;
  counts: Record<Action, number>;
};
export type Modifier = [number, string, ModifierTrigger, number, number[]];
export const defaults: Scenario = {
  gainTarget: 500, staminaTarget: 30, spLessons: 4, events: false,
  counts: { audition: 0, item: 0, drink: 0, delete: 0, change: 0, customize: 0, shop: 0, buy: 0 },
};

// Assumed base main-attribute gain per SP lesson for converting Lesson Bonus (‰) into parameter gain (unverified in-game).
export const lessonBasePerSp = 150;
export const spMultiplier = (scenario?: Scenario) => scenario ? (scenario.spLessons ?? 1) : 1;
export const growthGain = (permil: number, spCount: number) => Math.round(permil * lessonBasePerSp * spCount / 1000);

export function validScenario(value: unknown): value is Scenario {
  const s = value as Scenario;
  const valid = (n: number, low: number, high: number) => Number.isInteger(n) && n >= low && n <= high;
  return !!s && typeof s.events === "boolean" && valid(s.gainTarget,1,2000) && valid(s.staminaTarget,1,100)
    && (s.spLessons === undefined || valid(s.spLessons,1,10))
    && !!s.counts && Object.keys(actions).every(key => valid(s.counts[key as Action],0,key === "audition" ? 3 : 10));
}

export function rubric(goal: Goal, scenario?: Scenario, legacy = false) {
  if (!scenario) {
    if (legacy && personal) return { axes: axes.slice(0,2), targets: targets.slice(0,2), weights: weights[goal] };
    return { axes, targets, weights: weights[goal] };
  }
  return { axes: ["主力加算","SP補正","体力支援"], targets: [scenario.gainTarget,800,scenario.staminaTarget],
    weights: goal === "qualifier_stable" ? [25,25,25] : [35,20,10] };
}

const spTriggerAttr: Record<string, number> = { sp_vo: 0, sp_da: 1, sp_vi: 2 };

export function extraEffects(modifiers: Modifier[], level: number, main: number, scenario: Scenario): Change[] {
  const slots = new Map<string,Modifier>();
  for (const row of modifiers) if (row[0] <= level && row[0] >= (slots.get(row[1])?.[0] ?? 0)) slots.set(row[1],row);
  const effects: Change[] = [];
  const spCount = spMultiplier(scenario);
  for (const [lv,,when,limit,values] of slots.values()) {
    if (!limit || !values.length) continue;
    let count = 0;
    let label = "";
    if (when === "start") {
      count = 1;
      label = "開始時";
    } else if (when === "event") {
      count = Number(scenario.events);
      label = "イベント";
    } else if (when === "sp_end") {
      count = spCount;
      label = "SP終了";
    } else if (when === "sp_vo" || when === "sp_da" || when === "sp_vi") {
      if (spTriggerAttr[when] !== main) continue;
      count = spCount;
      label = "主力SP終了";
    } else {
      count = scenario.counts[when];
      label = actions[when];
    }
    const n = limit < 0 ? count : Math.min(limit, count);
    if (!n || !(values[main] || values[3])) continue;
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
  const base = rubric(goal,scenario,legacy);
  if (legacy) return base;
  if (personal && !scenario) {
    return { ...base, weights: goal === "qualifier_stable" ? [6,6,3] : [9,5,6] };
  }
  const caps = goal === "qualifier_stable" ? [6,6,7,3,2] : [9,5,3,3,5];
  return { ...base, weights: caps.slice(0,base.axes.length) };
}
