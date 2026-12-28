import { axes, personal, targets, weights, type Change, type Goal, type Idol } from "./catalog.ts";

export const baseActions = {
  audition: "試験終了", item: "Pアイテム獲得", drink: "ドリンク獲得",
  delete: "スキルカード削除", change: "スキルカード変更", customize: "カスタマイズ",
  shop: "相談開始", buy: "カード購入",
};
export const extraActions = {
  activity: "おでかけ終了", present: "活動支給", school: "授業終了",
  normalLesson: "通常レッスン", spDeck20: "デッキ20枚SP",
  cardGet: "カード獲得", cardUpgrade: "カード強化",
};
export const actions = { ...baseActions, ...extraActions };
export type BaseAction = keyof typeof baseActions;
export type ExtraAction = keyof typeof extraActions;
export type Action = keyof typeof actions;

export type ModifierTrigger =
  | BaseAction | "activity" | "present" | "school"
  | "start" | "event" | "sp_end" | "sp_vo" | "sp_da" | "sp_vi" | "sp_deck20"
  | "lesson_vo" | "lesson_da" | "lesson_vi"
  | "lesson_vo_normal" | "lesson_da_normal" | "lesson_vi_normal"
  | "card_get" | "card_get_ssr" | "card_get_mental" | "card_get_active"
  | "card_get_review" | "card_get_aggressive" | "card_get_block"
  | "card_get_param_buff" | "card_get_lesson_buff" | "card_get_preservation"
  | "card_get_review_8" | "card_get_aggressive_8" | "card_get_param_buff_8"
  | "card_get_lesson_buff_8" | "card_get_preservation_8" | "card_get_full_power_8"
  | "card_upgrade" | "card_upgrade_mental" | "card_upgrade_active"
  | "delete_mental" | "delete_active";

export type ScenarioCounts = Record<BaseAction, number> & Partial<Record<ExtraAction, number>>;
export type Scenario = {
  gainTarget: number; staminaTarget: number; spLessons?: number; events: boolean;
  counts: ScenarioCounts;
};
export type Modifier = [number, string, ModifierTrigger, number, number[]];
export const defaults: Scenario = {
  gainTarget: 700, staminaTarget: 40, spLessons: 4, events: false,
  counts: {
    audition: 0, item: 0, drink: 0, delete: 0, change: 0, customize: 0, shop: 0, buy: 0,
    activity: 0, present: 0, school: 0, normalLesson: 0, spDeck20: 0, cardGet: 0, cardUpgrade: 0,
  },
};

export const actionMax = (key: Action) => key === "audition" ? 3 : key === "cardGet" ? 20 : 10;

// Unverified in-game assumptions for Lesson Bonus & 2nd-attribute conversions (documented in docs/evaluation-audit.md Ch.6).
export const lessonBasePerSp = 150;
export const selectionResourceTarget = 120;
export const secondNormalTarget = 160;
export const spMultiplier = (scenario?: Scenario) => scenario ? (scenario.spLessons ?? 1) : 1;
export const secondSpMultiplier = (scenario?: Scenario) => Math.max(1, Math.round(spMultiplier(scenario) / 2));
export const growthGain = (permil: number, spCount: number) => Math.round(permil * lessonBasePerSp * spCount / 1000);
export const secondNormalValue = (gain: number, spPermil: number, growthPermil: number) =>
  gain * 2 + Math.round(spPermil / 5) + Math.round(growthPermil * 2 / 3);
export const secondSpRateGain = (spPermil: number) => Math.round(spPermil * lessonBasePerSp / 1000);

export function validScenario(value: unknown): value is Scenario {
  const s = value as Scenario;
  const valid = (n: number, low: number, high: number) => Number.isInteger(n) && n >= low && n <= high;
  if (!s || typeof s.events !== "boolean" || !valid(s.gainTarget,1,2000) || !valid(s.staminaTarget,1,100) ||
      (s.spLessons !== undefined && !valid(s.spLessons,1,10)) || !s.counts) return false;
  if (!Object.keys(baseActions).every(key => valid(s.counts[key as BaseAction], 0, actionMax(key as Action))))
    return false;
  return Object.keys(extraActions).every(key => {
    const v = s.counts[key as ExtraAction];
    return v === undefined || valid(v, 0, actionMax(key as Action));
  });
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
const lessonAllAttr: Record<string, number> = { lesson_vo: 0, lesson_da: 1, lesson_vi: 2 };
const lessonNormalAttr: Record<string, number> = { lesson_vo_normal: 0, lesson_da_normal: 1, lesson_vi_normal: 2 };

// Plan/focus synergy rules (unverified trigger ratios; see docs/evaluation-audit.md Ch.6).
const focusTriggerMatch: Record<string, { label: string; isEight: boolean; match: (plan?: string, focusKey?: string) => boolean }> = {
  card_get_review: { label: "好印象獲得", isEight: false, match: (_, f) => f === "ExamReview" },
  card_get_aggressive: { label: "やる気獲得", isEight: false, match: (_, f) => f === "ExamCardPlayAggressive" },
  card_get_block: { label: "元気獲得", isEight: false, match: (_, f) => f === "ExamCardPlayAggressive" },
  card_get_param_buff: { label: "好調獲得", isEight: false, match: (_, f) => f === "ExamParameterBuff" },
  card_get_lesson_buff: { label: "集中獲得", isEight: false, match: (_, f) => f === "ExamLessonBuff" },
  card_get_preservation: { label: "温存獲得", isEight: false, match: (p) => p === "anomaly" },
  card_get_review_8: { label: "好印象8枚獲得", isEight: true, match: (_, f) => f === "ExamReview" },
  card_get_aggressive_8: { label: "やる気8枚獲得", isEight: true, match: (_, f) => f === "ExamCardPlayAggressive" },
  card_get_param_buff_8: { label: "好調8枚獲得", isEight: true, match: (_, f) => f === "ExamParameterBuff" },
  card_get_lesson_buff_8: { label: "集中8枚獲得", isEight: true, match: (_, f) => f === "ExamLessonBuff" },
  card_get_preservation_8: { label: "温存8枚獲得", isEight: true, match: (p) => p === "anomaly" },
  card_get_full_power_8: { label: "全力8枚獲得", isEight: true, match: (_, f) => f === "ExamFullPower" },
};

export type EffectContext = {
  goal: Goal;
  second?: number;
  plan?: string;
  focusKey?: string;
  legacy?: boolean;
};

function triggerInfo(when: ModifierTrigger, main: number, scenario: Scenario, ctx?: EffectContext): { count: number; label: string; secondOnly?: boolean } {
  const spCount = spMultiplier(scenario);
  const secSpCount = secondSpMultiplier(scenario);
  const normalCount = scenario.counts.normalLesson ?? 0;
  const secNormalCount = Math.round(normalCount / 2);
  const cardGet = scenario.counts.cardGet ?? 0;
  const cardUpgrade = scenario.counts.cardUpgrade ?? 0;
  const delCount = scenario.counts.delete ?? 0;
  const isFinal = ctx?.goal === "final_high" && !ctx.legacy;
  const second = isFinal ? ctx.second : undefined;

  if (when === "start") return { count: 1, label: "開始時" };
  if (when === "event") return { count: Number(scenario.events), label: "イベント" };
  if (when === "sp_end") return { count: spCount, label: "SP終了" };
  if (when in spTriggerAttr) {
    const attr = spTriggerAttr[when];
    if (attr === main) return { count: spCount, label: "主力SP終了" };
    if (second !== undefined && attr === second) return { count: secSpCount, label: "第2SP終了" };
    return { count: 0, label: "" };
  }
  if (when === "sp_deck20") return { count: Math.min(spCount, scenario.counts.spDeck20 ?? 0), label: "デッキ20枚SP" };
  if (when in lessonAllAttr) {
    const attr = lessonAllAttr[when];
    if (attr === main) return { count: spCount + normalCount, label: "主力レッスン" };
    if (second !== undefined && attr === second) return { count: secSpCount + secNormalCount, label: "第2レッスン", secondOnly: true };
    return { count: 0, label: "" };
  }
  if (when in lessonNormalAttr) {
    const attr = lessonNormalAttr[when];
    if (attr === main) return { count: normalCount, label: "主力通常レッスン" };
    if (second !== undefined && attr === second) return { count: secNormalCount, label: "第2通常レッスン", secondOnly: true };
    return { count: 0, label: "" };
  }
  if (when === "card_get") return { count: cardGet, label: "カード獲得" };
  if (when === "card_get_ssr") return { count: Math.round(cardGet / 3), label: "SSR獲得" };
  if (when === "card_get_mental") {
    return { count: ctx?.plan === "logic" ? Math.round(cardGet * 2 / 3) : Math.round(cardGet / 3), label: "Mカード獲得" };
  }
  if (when === "card_get_active") {
    return { count: ctx?.plan === "logic" ? Math.round(cardGet / 3) : Math.round(cardGet * 2 / 3), label: "Aカード獲得" };
  }
  if (when in focusTriggerMatch) {
    const rule = focusTriggerMatch[when];
    if (!rule.match(ctx?.plan, ctx?.focusKey)) return { count: 0, label: "" };
    return { count: rule.isEight ? Math.floor(cardGet / 3) : Math.round(cardGet / 2), label: rule.label };
  }
  if (when === "card_upgrade") return { count: cardUpgrade, label: "カード強化" };
  if (when === "card_upgrade_mental") {
    return { count: ctx?.plan === "logic" ? Math.round(cardUpgrade * 2 / 3) : Math.round(cardUpgrade / 3), label: "Mカード強化" };
  }
  if (when === "card_upgrade_active") {
    return { count: ctx?.plan === "logic" ? Math.round(cardUpgrade / 3) : Math.round(cardUpgrade * 2 / 3), label: "Aカード強化" };
  }
  // Split one shared deletion budget. Assign an odd remainder by plan.
  const mentalDeletes = ctx?.plan === "logic" ? Math.ceil(delCount / 2) : Math.floor(delCount / 2);
  if (when === "delete_mental") return { count: mentalDeletes, label: "Mカード削除" };
  if (when === "delete_active") return { count: delCount - mentalDeletes, label: "Aカード削除" };
  if (when in actions) {
    return { count: scenario.counts[when as Action] ?? 0, label: actions[when as Action] };
  }
  return { count: 0, label: "" };
}

export function extraEffects(modifiers: Modifier[], level: number, main: number, scenario: Scenario, ctx?: EffectContext): Change[] {
  const slots = new Map<string,Modifier>();
  for (const row of modifiers) if (row[0] <= level && row[0] >= (slots.get(row[1])?.[0] ?? 0)) slots.set(row[1],row);
  const effects: Change[] = [];
  const fourAxis = !!ctx && !ctx.legacy;
  const isFinal = fourAxis && ctx.goal === "final_high";
  const second = isFinal ? ctx.second : undefined;

  for (const [lv,,when,limit,values] of slots.values()) {
    if (!limit || !values.length) continue;
    const info = triggerInfo(when, main, scenario, ctx);
    const n = limit < 0 ? info.count : Math.min(limit, info.count);
    if (!n) continue;
    const mainAdd = info.secondOnly ? 0 : (values[main] ?? 0) * n;
    const stamina = (values[3] ?? 0) * n;
    if (!fourAxis) {
      if (!(mainAdd || stamina)) continue;
      effects.push([lv, info.label + "×" + n, [mainAdd, 0, stamina]]);
    } else if (isFinal) {
      const secAdd = second !== undefined ? (values[second] ?? 0) * n : 0;
      if (!(mainAdd || stamina || secAdd)) continue;
      effects.push([lv, info.label + "×" + n, [mainAdd, 0, stamina, secAdd]]);
    } else {
      const ppt = (values[4] ?? 0) * n;
      if (!(mainAdd || stamina || ppt)) continue;
      effects.push([lv, info.label + "×" + n, [mainAdd, 0, stamina, ppt]]);
    }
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
    if (goal === "qualifier_stable") {
      return {
        axes: ["SP終了時", "SP補正", "レッスンボーナス", "選抜リソース"],
        targets: [68, 800, 300, selectionResourceTarget],
        weights: [5, 6, 3, 4],
      };
    }
    return {
      axes: ["SP終了時", "SP補正", "レッスンボーナス", "第2属性"],
      targets: [68, 800, 300, secondNormalTarget],
      weights: [7, 4, 6, 5],
    };
  }
  if (personal && scenario) {
    if (goal === "qualifier_stable") {
      return {
        axes: ["主力加算", "SP補正", "体力支援", "選抜リソース"],
        targets: [scenario.gainTarget, 800, scenario.staminaTarget, selectionResourceTarget],
        weights: [5, 6, 5, 3],
      };
    }
    return {
      axes: ["主力加算", "SP補正", "体力支援", "第2属性"],
      targets: [scenario.gainTarget, 800, scenario.staminaTarget, Math.max(1, Math.round(scenario.gainTarget * 0.7))],
      weights: [8, 4, 2, 6],
    };
  }
  const caps = goal === "qualifier_stable" ? [6,6,7,3,2] : [9,5,3,3,5];
  return { ...base, weights: caps.slice(0,base.axes.length) };
}
