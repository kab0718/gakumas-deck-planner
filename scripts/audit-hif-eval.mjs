// Local evaluation audit for H.I.F personal data. Reads ../gakumas-research without bundling it.
// Usage:
//   node scripts/audit-hif-eval.mjs             # concise aggregate summary (safe for terminal)
//   node scripts/audit-hif-eval.mjs --json      # full JSON report (contains local card IDs/names)
//   node scripts/audit-hif-eval.mjs --markdown  # full Japanese Markdown report for ../gakumas-research/
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readPersonal } from "./personal.mjs";
import { cardFor, cards, eligible, forIdol, goals, idolFor, idols, installPersonal, plans } from "../src/catalog.ts";
import { active, search } from "../src/planner.ts";
import { initialProfile, toInput } from "../src/profile.ts";
import { actions, defaults, idolStats, scoring } from "../src/scenario.ts";

const TYPES = ["Vocal", "Dance", "Visual"];
const LABELS = ["Vo", "Da", "Vi"];

const MAPPED_ACTIONS = {
  "p_trigger-produce_start-initial": "start",
  "p_trigger-produce_start-no_description": "start",
  "p_trigger-end_audition": "audition",
  "p_trigger-get_produce_item": "item",
  "p_trigger-get_produce_drink": "drink",
  "p_trigger-change_produce_card": "change",
  "p_trigger-delete_produce_card-0000_0000-p_card_search-deck_all": "delete",
  "p_trigger-delete_produce_card-0000_0000-p_card_search-mental_skill-deck_all": "delete_mental",
  "p_trigger-delete_produce_card-0000_0000-p_card_search-active_skill-deck_all": "delete_active",
  "p_trigger-customize_produce_card": "customize",
  "p_trigger-start_customize": "customize",
  "p_trigger-start_shop": "shop",
  "p_trigger-buy_shop_item_produce_card": "buy",
  "p_trigger-end_step_event_activity": "activity",
  "p_trigger-start_present": "present",
  "p_trigger-end_step_event_school": "school",
  "p_trigger-end_lesson-lesson_sp": "sp_end",
  "p_trigger-end_lesson-lesson_vocal_sp": "sp_vo",
  "p_trigger-end_lesson-lesson_dance_sp": "sp_da",
  "p_trigger-end_lesson-lesson_visual_sp": "sp_vi",
  "p_trigger-end_lesson-lesson_sp-produce_card_count-0020_0000": "sp_deck20",
  "p_trigger-end_lesson-lesson_vocal": "lesson_vo",
  "p_trigger-end_lesson-lesson_dance": "lesson_da",
  "p_trigger-end_lesson-lesson_visual": "lesson_vi",
  "p_trigger-end_lesson-lesson_vocal_normal": "lesson_vo_normal",
  "p_trigger-end_lesson-lesson_dance_normal": "lesson_da_normal",
  "p_trigger-end_lesson-lesson_visual_normal": "lesson_vi_normal",
  "p_trigger-get_produce_card-0000_0000-p_card_search-deck_all": "card_get",
  "p_trigger-get_produce_card-p_card_search-ssr-deck_all-1": "card_get_ssr",
  "p_trigger-get_produce_card-0000_0000-p_card_search-mental_skill-deck_all": "card_get_mental",
  "p_trigger-get_produce_card-0000_0000-p_card_search-active_skill-deck_all": "card_get_active",
  "p_trigger-get_produce_card-0000_0000-p_card_search-deck_all-effect_group-visible-exam_review-000": "card_get_review",
  "p_trigger-get_produce_card-0000_0000-p_card_search-deck_all-effect_group-visible-exam_card_play_aggressive-000": "card_get_aggressive",
  "p_trigger-get_produce_card-0000_0000-p_card_search-deck_all-effect_group-visible-exam_block-000": "card_get_block",
  "p_trigger-get_produce_card-0000_0000-p_card_search-deck_all-effect_group-visible-exam_parameter_buff-000": "card_get_param_buff",
  "p_trigger-get_produce_card-0000_0000-p_card_search-deck_all-effect_group-visible-exam_lesson_buff-000": "card_get_lesson_buff",
  "p_trigger-get_produce_card-0000_0000-p_card_search-deck_all-effect_group-visible-exam_preservation-000": "card_get_preservation",
  "p_trigger-get_produce_card-produce_card_search_count-p_card_search-deck_all-effect_group-visible-exam_review-000-0008_0000": "card_get_review_8",
  "p_trigger-get_produce_card-produce_card_search_count-p_card_search-deck_all-effect_group-visible-exam_card_play_aggressive-000-0008_0000": "card_get_aggressive_8",
  "p_trigger-get_produce_card-produce_card_search_count-p_card_search-deck_all-effect_group-visible-exam_parameter_buff-000-0008_0000": "card_get_param_buff_8",
  "p_trigger-get_produce_card-produce_card_search_count-p_card_search-deck_all-effect_group-visible-exam_lesson_buff-000-0008_0000": "card_get_lesson_buff_8",
  "p_trigger-get_produce_card-produce_card_search_count-p_card_search-deck_all-effect_group-visible-exam_preservation-000-0008_0000": "card_get_preservation_8",
  "p_trigger-get_produce_card-produce_card_search_count-p_card_search-deck_all-effect_group-visible-exam_full_power-000-0008_0000": "card_get_full_power_8",
  "p_trigger-upgrade_produce_card-0000_0000-p_card_search-deck_all": "card_upgrade",
  "p_trigger-upgrade_produce_card-0000_0000-p_card_search-mental_skill-deck_all": "card_upgrade_mental",
  "p_trigger-upgrade_produce_card-0000_0000-p_card_search-active_skill-deck_all": "card_upgrade_active",
};

const ACTION_LABELS = {
  start: "開始時", event: "イベント", sp_end: "SP終了",
  sp_vo: "Vo SP終了", sp_da: "Da SP終了", sp_vi: "Vi SP終了",
  sp_deck20: "デッキ20枚SP",
  lesson_vo: "Voレッスン", lesson_da: "Daレッスン", lesson_vi: "Viレッスン",
  lesson_vo_normal: "Vo通常レッスン", lesson_da_normal: "Da通常レッスン", lesson_vi_normal: "Vi通常レッスン",
  card_get: "カード獲得", card_get_ssr: "SSR獲得", card_get_mental: "Mカード獲得", card_get_active: "Aカード獲得",
  card_get_review: "好印象獲得", card_get_aggressive: "やる気獲得", card_get_block: "元気獲得",
  card_get_param_buff: "好調獲得", card_get_lesson_buff: "集中獲得", card_get_preservation: "温存獲得",
  card_get_review_8: "好印象8枚獲得", card_get_aggressive_8: "やる気8枚獲得",
  card_get_param_buff_8: "好調8枚獲得", card_get_lesson_buff_8: "集中8枚獲得",
  card_get_preservation_8: "温存8枚獲得", card_get_full_power_8: "全力8枚獲得",
  card_upgrade: "カード強化", card_upgrade_mental: "Mカード強化", card_upgrade_active: "Aカード強化",
  delete_mental: "Mカード削除", delete_active: "Aカード削除",
  ...actions,
};

// Curated major support cards: recent-hif probe cards + representative H.I.F strategy cards
// spanning SP rate, SP gain, Lesson Bonus, Assist/stamina, 20-card SP, plan-synergy card acquisition,
// activity/present/shop/delete triggers, and P-item/skill card events.
export const FEATURED_CARD_IDS = [
  // Vo
  "s_card-3-0001", "s_card-3-0023", "s_card-3-0034", "s_card-3-0066", "s_card-3-0012", "s_card-3-0098",
  "s_card-2-0001", "s_card-2-0026", "s_card-2-0040",
  // Da
  "s_card-3-0017", "s_card-3-0046", "s_card-3-0069", "s_card-3-0004", "s_card-3-0085",
  "s_card-2-0007", "s_card-2-0009", "s_card-2-0025", "s_card-2-0038",
  // Vi
  "s_card-3-0025", "s_card-3-0003", "s_card-3-0038", "s_card-3-0039", "s_card-3-0058",
  "s_card-2-0000", "s_card-2-0039", "s_card-2-0043",
  // Assist
  "s_card-3-0019", "s_card-3-0020", "s_card-3-0100", "s_card-2-0014",
];

// Realistic H.I.F selection scenario assumptions (explicitly marked as unverified assumptions).
export const HIF_AUDIT_SCENARIO = {
  ...defaults,
  events: true,
  counts: {
    audition: 3, item: 4, drink: 4, delete: 2, change: 1, customize: 2, shop: 2, buy: 2,
    activity: 3, present: 3, school: 2, normalLesson: 2, spDeck20: 2, cardGet: 12, cardUpgrade: 4,
  },
};

export function classifyUnevaluatedSlot(skill, parts) {
  const when = parts[0]?.when ?? "";
  const kinds = [...new Set(parts.map(p => p.kind))];
  const isMeta = kinds.every(k => [
    "SupportCardProduceCardUpgradeProbabilityUp",
    "SupportCardEventParameterAdditionValueUp",
    "SupportCardEventStaminaRecoverUp",
    "SupportCardEventProducePointAdditionValueUp",
  ].includes(k));
  if (isMeta) return { category: "meta_event_mod", label: "イベント強化・カード強化確率" };
  if (kinds.some(k => k.endsWith("GrowthRateAddition"))) return { category: "lesson_bonus", label: "レッスンボーナス（成長率）" };
  if (kinds.some(k => ["ProducePointAdditionDisableTrigger", "LessonPresentProducePointUp", "ShopProduceDrinkPriceDiscountMultiple"].includes(k))) {
    return { category: "produce_point", label: "Pポイント・割引（選抜限定）" };
  }
  if (kinds.some(k => ["StaminaRecoverFix", "MaxStaminaAddition"].includes(k))) {
    return { category: "uneval_stamina", label: "未評価の体力支援（SP終了時回復等）" };
  }
  if (when.includes("produce_card_count-0020")) {
    return { category: "hif_deck20_sp", label: "H.I.F寄り：デッキ20枚以上SP終了時" };
  }
  if (when.includes("effect_group") || when.includes("mental_skill") || when.includes("active_skill") || when.includes("-ssr-")) {
    return { category: "plan_synergy", label: "プラン相性・特定カード獲得/強化/削除" };
  }
  if (when in MAPPED_ACTIONS && skill.countRaw <= 0) {
    return { category: "mapped_zero_count", label: "対応済み行動だが回数上限0（無制限想定）で除外" };
  }
  if (when === "p_trigger-end_step_event_activity") return { category: "hif_activity", label: "おでかけ終了時（H.I.F頻出行動）" };
  if (when === "p_trigger-start_present") return { category: "hif_present", label: "活動支給/差し入れ選択時" };
  if (when === "p_trigger-end_step_event_school") return { category: "school_event", label: "授業終了時" };
  if (when.startsWith("p_trigger-get_produce_card")) return { category: "card_get_generic", label: "スキルカード獲得時（全般）" };
  if (when.startsWith("p_trigger-upgrade_produce_card")) return { category: "card_upgrade", label: "スキルカード強化時" };
  if (when.startsWith("p_trigger-end_lesson-lesson_")) return { category: "end_lesson_other", label: "通常/全レッスン終了時" };
  if (when === "p_trigger-start_refresh") return { category: "refresh", label: "休む選択時" };
  if (when === "p_trigger-start_customize") return { category: "customize_start", label: "カスタマイズ開始時" };
  if (when === "p_trigger-buy_shop_item_produce_drink") return { category: "buy_drink", label: "ドリンク購入時" };
  return { category: "other", label: "その他未評価効果" };
}

function humanTrigger(when) {
  const table = {
    "p_trigger-produce_start-no_description": "開始時（常時）",
    "p_trigger-produce_start-initial": "開始時",
    "p_trigger-end_lesson-lesson_vocal_sp": "Vo SPレッスン終了時",
    "p_trigger-end_lesson-lesson_dance_sp": "Da SPレッスン終了時",
    "p_trigger-end_lesson-lesson_visual_sp": "Vi SPレッスン終了時",
    "p_trigger-end_lesson-lesson_sp": "全SPレッスン終了時",
    "p_trigger-end_lesson-lesson_vocal": "Voレッスン終了時",
    "p_trigger-end_lesson-lesson_dance": "Daレッスン終了時",
    "p_trigger-end_lesson-lesson_visual": "Viレッスン終了時",
    "p_trigger-end_lesson-lesson_sp-produce_card_count-0020_0000": "デッキ20枚以上SP終了時",
    "p_trigger-end_audition": "試験終了時",
    "p_trigger-get_produce_item": "Pアイテム獲得時",
    "p_trigger-get_produce_drink": "ドリンク獲得時",
    "p_trigger-start_shop": "相談開始時",
    "p_trigger-buy_shop_item_produce_card": "カード購入時",
    "p_trigger-buy_shop_item_produce_drink": "ドリンク購入時",
    "p_trigger-change_produce_card": "カード変更時",
    "p_trigger-customize_produce_card": "カスタマイズ時",
    "p_trigger-start_customize": "カスタマイズ開始時",
    "p_trigger-start_present": "活動支給/差し入れ時",
    "p_trigger-end_step_event_school": "授業終了時",
    "p_trigger-end_step_event_activity": "おでかけ終了時",
    "p_trigger-start_refresh": "休む選択時",
    "p_trigger-end_lesson_before_present-lesson": "レッスン差し入れ前",
    "p_trigger-end_lesson_before_present-lesson_vocal_sp": "Vo SP差し入れ前",
    "p_trigger-end_lesson_before_present-lesson_dance_sp": "Da SP差し入れ前",
    "p_trigger-end_lesson_before_present-lesson_visual_sp": "Vi SP差し入れ前",
  };
  if (table[when]) return table[when];
  if (when.startsWith("p_trigger-delete_produce_card")) {
    if (when.includes("active_skill")) return "アクティブカード削除時";
    if (when.includes("mental_skill")) return "メンタルカード削除時";
    return "スキルカード削除時";
  }
  if (when.startsWith("p_trigger-upgrade_produce_card")) {
    if (when.includes("active_skill")) return "アクティブカード強化時";
    if (when.includes("mental_skill")) return "メンタルカード強化時";
    return "スキルカード強化時";
  }
  if (when.startsWith("p_trigger-get_produce_card")) {
    const tags = [];
    if (when.includes("-ssr-")) tags.push("SSR");
    if (when.includes("active_skill")) tags.push("アクティブ");
    if (when.includes("mental_skill")) tags.push("メンタル");
    if (when.includes("exam_review")) tags.push("好印象");
    if (when.includes("exam_lesson_buff")) tags.push("集中");
    if (when.includes("exam_parameter_buff")) tags.push("好調");
    if (when.includes("exam_preservation")) tags.push("温存");
    if (when.includes("exam_full_power")) tags.push("全力");
    if (when.includes("exam_card_play_aggressive")) tags.push("やる気");
    if (when.includes("exam_block")) tags.push("元気");
    if (when.includes("0008_0000")) tags.push("8枚以上");
    return (tags.length ? tags.join("・") : "スキル") + "カード獲得時";
  }
  return when;
}

function humanKind(kind, val) {
  const map = {
    VocalAddition: `Vo+${val}`,
    DanceAddition: `Da+${val}`,
    VisualAddition: `Vi+${val}`,
    VocalGrowthRateAddition: `Voレッスンボーナス+${val / 10}%`,
    DanceGrowthRateAddition: `Daレッスンボーナス+${val / 10}%`,
    VisualGrowthRateAddition: `Viレッスンボーナス+${val / 10}%`,
    LessonVocalSpChangeRatePermilAddition: `Vo SP率+${val / 10}%`,
    LessonDanceSpChangeRatePermilAddition: `Da SP率+${val / 10}%`,
    LessonVisualSpChangeRatePermilAddition: `Vi SP率+${val / 10}%`,
    LessonSpChangeRatePermilAddition: `全SP率+${val / 10}%`,
    StaminaRecoverFix: `体力回復+${val}`,
    MaxStaminaAddition: `最大体力+${val}`,
    ProducePointAdditionDisableTrigger: `Pポイント+${val}`,
    LessonPresentProducePointUp: `差し入れPポイント+${val / 10}%`,
    ShopProduceDrinkPriceDiscountMultiple: `相談ドリンク割引${val / 10}%`,
    SupportCardEventParameterAdditionValueUp: `サポイベ上昇+${val / 10}%`,
    SupportCardEventStaminaRecoverUp: `サポイベ回復+${val / 10}%`,
    SupportCardEventProducePointAdditionValueUp: `サポイベPpt+${val / 10}%`,
    SupportCardProduceCardUpgradeProbabilityUp: `強化確率+${val / 10}%`,
    ProduceReward: "固有Pアイテム/カード獲得",
    ProduceCardUpgrade: `カード強化×${val}`,
    ProduceCardChange: `カードチェンジ×${val}`,
    ProduceCardDelete: "カード削除",
    ProducePointAddition: `Pポイント+${val}`,
  };
  return map[kind] ?? `${kind}(${val})`;
}

function isEvaluatedNormalPart(part) {
  if (part.min !== part.max || part.min < 0) return false;
  if (part.phase === "ProduceStart" && part.when === "p_trigger-produce_start-no_description" &&
      ["LessonSpChangeRatePermilAddition",
        ...TYPES.map(t => `Lesson${t}SpChangeRatePermilAddition`),
        ...TYPES.map(t => `${t}GrowthRateAddition`)].includes(part.kind)) {
    return true;
  }
  if (part.min > 0) {
    if (part.kind === "ProducePointAdditionDisableTrigger" && part.when === "p_trigger-produce_start-initial") return true;
    if (part.kind === "LessonPresentProducePointUp" &&
        (part.when === "p_trigger-end_lesson_before_present-lesson" ||
          TYPES.some(t => part.when === `p_trigger-end_lesson_before_present-lesson_${t.toLowerCase()}_sp`))) return true;
    if (part.kind === "ShopProduceDrinkPriceDiscountMultiple" && part.when === "p_trigger-start_shop-no_description") return true;
  }
  return TYPES.some(t => part.kind === `${t}Addition` && part.when === `p_trigger-end_lesson-lesson_${t.toLowerCase()}_sp`);
}

function isEvaluatedScenarioSlot(skill) {
  const parts = skill.parts;
  const action = MAPPED_ACTIONS[parts[0]?.when];
  if (!action || skill.scope !== "Unknown" || skill.split !== "Unknown" || skill.countRaw < 0) return false;
  if (!parts.every(p => p.when === parts[0].when && p.rateRaw === 0)) return false;
  const spStamina = action === "sp_end" || action === "sp_vo" || action === "sp_da" || action === "sp_vi";
  return parts.some(p => p.min === p.max && p.min > 0 &&
    (spStamina
      ? ["MaxStaminaAddition", "StaminaRecoverFix"].includes(p.kind)
      : ["VocalAddition", "DanceAddition", "VisualAddition", "MaxStaminaAddition", "StaminaRecoverFix"].includes(p.kind)));
}

function formatAxisValue(val, axis) {
  return axis === "SP補正" || axis === "レッスンボーナス" ? `${val / 10}%` : String(val);
}

function formatNum(n) {
  return String(Number(n.toFixed(4)));
}

function deckReasons(deck, first) {
  const { axes, targets } = deck;
  const changes = axes.flatMap((axis, i) => {
    const before = deck.before[i], after = deck.after[i];
    if (before === after) return [];
    const tag = before >= targets[i] ? "（加点なし）" : after >= targets[i] ? "（目標達成）" : "";
    return [`${axis} ${formatAxisValue(before, axis)}→${formatAxisValue(after, axis)}${tag}`];
  });
  const gains = axes.flatMap((axis, i) => deck.after[i] > first.after[i]
    ? [`${axis}+${formatAxisValue(deck.after[i] - first.after[i], axis)}`] : []);
  const lost = axes.flatMap((axis, i) => first.after[i] > deck.after[i]
    ? [`${axis}-${formatAxisValue(first.after[i] - deck.after[i], axis)}`] : []);
  return {
    helperEffect: changes.join(" / ") || "このLvでは対象項目の加算なし",
    vsFirst: [...gains, ...lost].join("、") || "1位と数値同一",
  };
}

export function runAudit(root) {
  const researchDir = resolve(root, "gakumas-research");
  const load = name => JSON.parse(readFileSync(resolve(researchDir, `${name}.json`), "utf8"));
  const supportRaw = load("support");
  const idolRaw = load("idol");
  const effectsRaw = load("effects");
  const hifRaw = load("hif");
  const recentRaw = load("recent-hif");

  const personalData = readPersonal(root);
  installPersonal(personalData);

  const rawCardMap = new Map(supportRaw.supports.map(c => [c.id, c]));
  const rawIdolMap = new Map(idolRaw.idols.map(i => [i.id, i]));

  // 1. Catalog-wide coverage statistics (all 222 support cards at max Lv)
  const coverage = {
    revision: supportRaw.meta.revision,
    totalCards: supportRaw.supports.length,
    eligibleIdols: idols.length,
    normalZeroCards: 0,
    scenarioDefaultZeroCards: 0,
    scenarioAuditZeroCards: 0,
    staminaEvaluatedCards: 0,
    staminaUnevaluatedCards: 0,
    unevaluatedSlotCounts: {},
    unevaluatedEventCounts: {},
    mappedActionZeroCountSlots: 0,
  };

  for (const rawCard of supportRaw.supports) {
    const pCard = cardFor(rawCard.id);
    const hasNormal = pCard.changes.some(r => r[2].some(Boolean));
    if (!hasNormal) coverage.normalZeroCards++;
    const hasScenarioDefault = hasNormal || pCard.modifiers.some(m => m[2] === "start" && m[3] !== 0 && m[4].some(Boolean));
    if (!hasScenarioDefault) coverage.scenarioDefaultZeroCards++;
    const hasScenarioAudit = hasNormal || pCard.modifiers.some(m => m[3] !== 0 && m[4].some(Boolean));
    if (!hasScenarioAudit) coverage.scenarioAuditZeroCards++;

    const latestSlots = new Map();
    for (const [lv, slot, key] of [...rawCard.rows].sort((a, b) => a[0] - b[0])) {
      latestSlots.set(slot, { lv, key });
    }
    let hasEvalStamina = false;
    let hasUnevalStamina = false;
    for (const { key } of latestSlots.values()) {
      const sk = effectsRaw.skills[key];
      const norm = sk.parts.some(isEvaluatedNormalPart);
      const scen = isEvaluatedScenarioSlot(sk);
      const hasStam = sk.parts.some(p => ["MaxStaminaAddition", "StaminaRecoverFix"].includes(p.kind) && p.min === p.max && p.min > 0);
      if (hasStam) {
        if (scen) hasEvalStamina = true;
        else hasUnevalStamina = true;
      }
      if (!norm && !scen) {
        const cls = classifyUnevaluatedSlot(sk, sk.parts);
        coverage.unevaluatedSlotCounts[cls.category] = (coverage.unevaluatedSlotCounts[cls.category] ?? 0) + 1;
        if (cls.category === "mapped_zero_count") coverage.mappedActionZeroCountSlots++;
      }
    }
    for (const ev of rawCard.events) {
      for (const p of ev.effects) {
        if (["MaxStaminaAddition", "StaminaRecoverFix"].includes(p.kind) && !ev.choices.length) hasEvalStamina = true;
        if (!["VocalAddition", "DanceAddition", "VisualAddition", "MaxStaminaAddition", "StaminaRecoverFix", "ProducePointAddition"].includes(p.kind)) {
          coverage.unevaluatedEventCounts[p.kind] = (coverage.unevaluatedEventCounts[p.kind] ?? 0) + 1;
        }
      }
    }
    if (hasEvalStamina) coverage.staminaEvaluatedCards++;
    if (hasUnevalStamina) coverage.staminaUnevaluatedCards++;
  }

  // 2. Representative P-idols (7 idols from recent-hif covering Sense/Logic/Anomaly x Vo/Da/Vi)
  const idolAudit = recentRaw.profiles.map(([id]) => {
    const idol = idolFor(id);
    const raw = rawIdolMap.get(id);
    const stages = hifRaw.stages[raw.examGroup];
    const selFinal = stages.find(s => s.phase === "selection" && s.exam === "AuditionFinal");
    const mainFinal = stages.find(s => s.phase === "final" && s.exam === "AuditionFinal");
    const st62 = idolStats(idol, 6, 2);
    const st63 = idolStats(idol, 6, 3);
    const spTrain = idol.training.map(([lv, , v]) => ({
      stage: lv,
      spPermil: v[idol.main * 3 + 1],
    })).filter(x => x.spPermil);
    const spAwake = idol.awakening.map(([lv, , v]) => ({
      stage: lv,
      spPermil: v[idol.main * 3 + 1],
    })).filter(x => x.spPermil);
    return {
      id,
      person: idol.person,
      title: idol.title,
      plan: idol.plan,
      main: LABELS[idol.main],
      focus: idol.focus,
      selectionFinalVoDaVi: selFinal?.voDaVi,
      mainFinalVoDaVi: mainFinal?.voDaVi,
      evaluatedTrainingSp: spTrain,
      evaluatedAwakeningSp: spAwake,
      statsAt6_2: st62,
      statsAt6_3: st63,
      awake3GrowthDelta: raw.awakening[2]?.delta,
      primaCount: raw.prima.length,
    };
  });

  // 3. Featured major support cards audit (evaluated normal/scenario vs unevaluated)
  const cardAudit = FEATURED_CARD_IDS.map(id => {
    const raw = rawCardMap.get(id);
    const card = cardFor(id);
    // Collect Lv milestones for evaluated normal & scenario effects
    const normalEffects = [];
    const scenarioEffects = [];
    const unevaluatedEffects = [];

    const slotHistory = new Map();
    for (const [lv, slot, key] of [...raw.rows].sort((a, b) => a[0] - b[0])) {
      if (!slotHistory.has(slot)) slotHistory.set(slot, []);
      slotHistory.get(slot).push({ lv, key });
    }

    for (const [slot, history] of [...slotHistory.entries()].sort((a, b) => a[0] - b[0])) {
      const latest = history.at(-1);
      const sk = effectsRaw.skills[latest.key];
      const normParts = sk.parts.filter(isEvaluatedNormalPart);
      if (normParts.length) {
        const thresholds = [];
        let prev = "";
        for (const h of history) {
          const text = effectsRaw.skills[h.key].parts.filter(isEvaluatedNormalPart).map(p => humanKind(p.kind, p.min)).join("・");
          if (text && text !== prev) {
            thresholds.push(`Lv${h.lv}: ${text}`);
            prev = text;
          }
        }
        normalEffects.push({
          slot,
          when: humanTrigger(sk.parts[0].when),
          maxLv: latest.lv,
          thresholds,
          maxText: normParts.map(p => humanKind(p.kind, p.min)).join("・"),
        });
      } else if (isEvaluatedScenarioSlot(sk)) {
        const act = MAPPED_ACTIONS[sk.parts[0].when];
        const thresholds = [];
        let prev = "";
        for (const h of history) {
          const hSk = effectsRaw.skills[h.key];
          if (!isEvaluatedScenarioSlot(hSk)) continue;
          const text = hSk.parts.map(p => humanKind(p.kind, p.min)).join("・") +
            (hSk.countRaw === 0 ? " (上限なし仮定)" : hSk.countRaw > 1 ? ` (上限${hSk.countRaw}回)` : "");
          if (text !== prev) {
            thresholds.push(`Lv${h.lv}: ${text}`);
            prev = text;
          }
        }
        scenarioEffects.push({
          slot,
          action: ACTION_LABELS[act],
          when: humanTrigger(sk.parts[0].when),
          limit: sk.countRaw,
          maxLv: latest.lv,
          thresholds,
          maxText: sk.parts.map(p => humanKind(p.kind, p.min)).join("・"),
        });
      } else {
        const cls = classifyUnevaluatedSlot(sk, sk.parts);
        if (cls.category === "meta_event_mod") continue; // summarized globally to keep card table readable
        unevaluatedEffects.push({
          slot,
          category: cls.category,
          categoryLabel: cls.label,
          when: humanTrigger(sk.parts[0].when),
          countRaw: sk.countRaw,
          maxLv: latest.lv,
          text: sk.parts.map(p => humanKind(p.kind, p.min)).join("・"),
        });
      }
    }

    for (const ev of raw.events) {
      const evalParts = ev.effects.filter(p => ["VocalAddition", "DanceAddition", "VisualAddition", "MaxStaminaAddition", "StaminaRecoverFix", "ProducePointAddition"].includes(p.kind));
      const unevalParts = ev.effects.filter(p => !["VocalAddition", "DanceAddition", "VisualAddition", "MaxStaminaAddition", "StaminaRecoverFix", "ProducePointAddition"].includes(p.kind));
      if (!ev.choices.length && evalParts.length) {
        scenarioEffects.push({
          slot: `ev${ev.no}`,
          action: "イベント",
          when: "選択肢なしイベント",
          limit: 1,
          maxLv: ev.lv,
          thresholds: [`Lv${ev.lv}: ${evalParts.map(p => humanKind(p.kind, p.min)).join("・")}`],
          maxText: evalParts.map(p => humanKind(p.kind, p.min)).join("・"),
        });
      }
      if (unevalParts.length) {
        unevaluatedEffects.push({
          slot: `ev${ev.no}`,
          category: "event_reward",
          categoryLabel: "イベント報酬（固有アイテム/強化/変更等）",
          when: `イベント#${ev.no}`,
          countRaw: 1,
          maxLv: ev.lv,
          text: unevalParts.map(p => humanKind(p.kind, p.min)).join("・"),
        });
      }
    }

    return {
      id: card.id,
      name: card.name,
      rarity: card.rarity,
      type: card.type,
      plan: card.plan,
      maxLv: card.max,
      normalEffects,
      scenarioEffects,
      unevaluatedEffects,
    };
  });

  // 4. Same-inventory, same-growth goal comparisons: qualifier_stable vs final_high
  //    Pick 3 representative P-idols from recent-hif covering all 3 plans & all 3 main attributes.
  const comparisonTargets = [
    { idolId: recentRaw.profiles[0][0], attr: recentRaw.profiles[0][5], training: 6, awakening: 2 },
    { idolId: recentRaw.profiles[4][0], attr: recentRaw.profiles[4][5], training: 6, awakening: 2 },
    { idolId: recentRaw.profiles[5][0], attr: recentRaw.profiles[5][5], training: 6, awakening: 2 },
  ];

  function summarizeSearch(input) {
    const res = search(input);
    const first = res.decks[0];
    return {
      count: res.count,
      top: res.decks.map((deck, idx) => ({
        rank: idx + 1,
        own: deck.own.map(c => ({ id: c.id, name: cardFor(c.id).name, level: c.level, type: cardFor(c.id).type })),
        helper: { id: deck.helper.id, name: cardFor(deck.helper.id).name, level: deck.helper.level, type: cardFor(deck.helper.id).type },
        offAttrCards: [...deck.own, deck.helper]
          .map(c => cardFor(c.id))
          .filter(c => {
            const idl = idolFor(input.idolId);
            if (c.type === LABELS[idl.main] || c.type === "アシスト") return false;
            if (input.goal === "final_high" && idl.second !== undefined && c.type === LABELS[idl.second]) return false;
            return true;
          })
          .map(c => `${c.name}(${c.type})`),
        axes: deck.axes,
        before: deck.before,
        after: deck.after,
        targets: deck.targets,
        weights: deck.weights,
        points: deck.points,
        basic: deck.basic,
        bonus: deck.bonus,
        total: deck.total,
        gap: deck.gap,
        reasons: deckReasons(deck, first),
        unevaluated: deck.unevaluated,
      })),
    };
  }

  const comparisons = comparisonTargets.map(({ idolId, attr, training, awakening }) => {
    const idol = idolFor(idolId);
    const deckDef = recentRaw.decks[attr];

    // (A) Fixed-5 helper comparison using recent-hif owned 5 & all 3 probe helpers
    const fixedOwned = Object.fromEntries(deckDef.owned.map(([short, lv]) => [`s_card-${short}`, lv]));
    const probeHelpers = Object.fromEntries(deckDef.helpers.map(([short, lv]) => [`s_card-${short}`, lv]));
    const fixedIds = Object.keys(fixedOwned);

    // (B) Full deck search using a realistic shared owned pool of eligible featured cards (max Lv) + all eligible featured helpers (max Lv)
    const eligibleFeatured = FEATURED_CARD_IDS.filter(id => eligible(cardFor(id), idolId));
    const sharedPool = Object.fromEntries(eligibleFeatured.map(id => [id, cardFor(id).max]));

    // (C) Awakening 2 vs 3 sensitivity check (proves 3凸 growth rate delta has 0 effect)
    const baseInput = {
      ...toInput(initialProfile()),
      idolId,
      training,
      awakening,
      owned: fixedOwned,
      fixed: fixedIds,
      helperPool: probeHelpers,
    };

    const runPair = (makeInput) => {
      const stable = summarizeSearch(makeInput("qualifier_stable"));
      const finalHigh = summarizeSearch(makeInput("final_high"));
      const sameTop1 = stable.top[0]?.helper.id === finalHigh.top[0]?.helper.id &&
        JSON.stringify(stable.top[0]?.own.map(c => c.id)) === JSON.stringify(finalHigh.top[0]?.own.map(c => c.id));
      const sameTop3 = JSON.stringify(stable.top.map(d => [...d.own.map(c => c.id), d.helper.id])) ===
        JSON.stringify(finalHigh.top.map(d => [...d.own.map(c => c.id), d.helper.id]));
      return { qualifier_stable: stable, final_high: finalHigh, sameTop1, sameTop3 };
    };

    const fixedNormal = runPair(goal => ({ ...baseInput, goal }));
    const fixedScenario = runPair(goal => ({ ...baseInput, goal, scenario: HIF_AUDIT_SCENARIO }));
    const fullNormal = runPair(goal => ({
      ...toInput(initialProfile()),
      idolId, training, awakening, goal,
      owned: sharedPool, fixed: [], helperPool: sharedPool,
    }));
    const fullScenario = runPair(goal => ({
      ...toInput(initialProfile()),
      idolId, training, awakening, goal,
      owned: sharedPool, fixed: [], helperPool: sharedPool,
      scenario: HIF_AUDIT_SCENARIO,
    }));

    // Awakening 2 vs 3 delta check
    const atAwake3 = summarizeSearch({
      ...toInput(initialProfile()),
      idolId, training, awakening: 3, goal: "final_high",
      owned: sharedPool, fixed: [], helperPool: sharedPool,
      scenario: HIF_AUDIT_SCENARIO,
    });
    const awake2vs3Identical = JSON.stringify(fullScenario.final_high.top.map(d => [d.own.map(c => c.id), d.helper.id, d.total])) ===
      JSON.stringify(atAwake3.top.map(d => [d.own.map(c => c.id), d.helper.id, d.total]));

    // Check scores of featured cards in full-pool scenario (who gets 0 points / never picked?)
    const zeroNormalFeatured = eligibleFeatured.filter(id => {
      const c = cardFor(id);
      return !forIdol(active(c.changes, c.max), idolId).some(r => r[2].some(Boolean));
    }).map(id => cardFor(id).name);

    return {
      idol: { id: idolId, person: idol.person, title: idol.title, plan: idol.plan, main: LABELS[idol.main], training, awakening },
      poolSize: eligibleFeatured.length,
      zeroNormalFeatured,
      awake2vs3Identical,
      fixedNormal,
      fixedScenario,
      fullNormal,
      fullScenario,
    };
  });

  return {
    meta: {
      revision: supportRaw.meta.revision,
      dataDate: supportRaw.meta.date,
      logicVersion: "hif-0.6.3",
      auditScenario: HIF_AUDIT_SCENARIO,
    },
    scoringSpec: {
      normal: {
        qualifier_stable: scoring("qualifier_stable"),
        final_high: scoring("final_high"),
        weights_legacy: { qualifier_stable: scoring("qualifier_stable", undefined, true).weights, final_high: scoring("final_high", undefined, true).weights },
      },
      scenario: {
        qualifier_stable: scoring("qualifier_stable", HIF_AUDIT_SCENARIO),
        final_high: scoring("final_high", HIF_AUDIT_SCENARIO),
        weights_legacy: {
          qualifier_stable: scoring("qualifier_stable", HIF_AUDIT_SCENARIO, true).weights,
          final_high: scoring("final_high", HIF_AUDIT_SCENARIO, true).weights,
        },
      },
    },
    coverage,
    idolAudit,
    cardAudit,
    comparisons,
  };
}

function renderComparisonTable(label, pair) {
  const lines = [`#### ${label}`, ""];
  for (const goalKey of ["qualifier_stable", "final_high"]) {
    const res = pair[goalKey];
    lines.push(`**${goals[goalKey]}**（比較 ${res.count.toLocaleString("ja-JP")}通り）`);
    lines.push("");
    lines.push("| 順位 | 自前5枚 | 助っ人 | 適性点 (1位比) | 採点内訳（自前→6枚 / 目標 = 得点/配点） | 推薦理由（助っ人寄与 / 1位差） |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const d of res.top) {
      const ownStr = d.own.map(c => `${c.name}(Lv${c.level})`).join("・");
      const helperStr = `${d.helper.name}(Lv${d.helper.level})`;
      const scoreStr = `${formatNum(d.total)}点 (${d.rank === 1 ? "±0" : formatNum(d.gap)})`;
      const bd = d.axes.map((ax, i) =>
        `${ax}: ${formatAxisValue(d.before[i], ax)}→${formatAxisValue(d.after[i], ax)}/${formatAxisValue(d.targets[i], ax)} (${formatNum(d.points[i])}/${d.weights[i]})`
      ).join("<br>");
      const reason = `${d.reasons.helperEffect}${d.rank > 1 ? `<br>1位比: ${d.reasons.vsFirst}` : ""}`;
      lines.push(`| ${d.rank}位 | ${ownStr} | ${helperStr} | ${scoreStr} | ${bd} | ${reason} |`);
    }
    lines.push("");
  }
  lines.push(`- 目標切替での変化: 1位${pair.sameTop1 ? "**同一**" : "**変化あり**"} / 上位3案${pair.sameTop3 ? "**完全同一**" : "**変化あり**"}`);
  const offAttrs = [...new Set([...pair.qualifier_stable.top, ...pair.final_high.top].flatMap(d => d.offAttrCards))];
  if (offAttrs.length) {
    lines.push(`- **注意（主力外・アシスト外カードの上位混入）**: ${offAttrs.join("、")}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function renderMarkdown(report) {
  const { meta, scoringSpec, coverage, idolAudit, cardAudit, comparisons } = report;
  const catLabels = {
    lesson_bonus: "レッスンボーナス（成長率 `*GrowthRateAddition`）",
    produce_point: "Pポイント獲得・割引（選抜限定）",
    uneval_stamina: "未評価の体力支援（SP終了時回復・休む回復等）",
    mapped_zero_count: "対応済みアクションだが `countRaw=0`（無制限想定）で除外",
    hif_deck20_sp: "H.I.F寄り：デッキ20枚以上SP終了時上昇",
    plan_synergy: "プラン相性・特定カード（好印象/集中/温存/SSR等）獲得・強化・削除",
    hif_activity: "おでかけ終了時（H.I.F頻出行動）",
    hif_present: "活動支給/差し入れ選択時",
    school_event: "授業終了時",
    card_get_generic: "スキルカード獲得時（全般）",
    card_upgrade: "スキルカード強化時（全般）",
    end_lesson_other: "通常/全レッスン終了時上昇",
    refresh: "休む選択時",
    customize_start: "カスタマイズ開始時",
    buy_drink: "ドリンク購入時",
    meta_event_mod: "サポイベ上昇率/強化確率（基礎メタ効果）",
    other: "その他未評価効果",
  };

  const lines = [
    "# H.I.F 編成評価ロジック棚卸し記録（Issue #1・個人用実データ版）",
    "",
    `- 調査データ版: \`${meta.revision.slice(0, 12)}\`（${meta.dataDate}） / 採点ロジック: \`${meta.logicVersion}\``,
    "- **取り扱い注意**: 本記録は非公式の調査データ（実カード名・数値）を含むため、`gakumas-research/` にのみ保存し、公開リポジトリ・配布ビルドには含めない。",
    "- 再生成コマンド: `node scripts/audit-hif-eval.mjs --markdown > ../gakumas-research/eval-audit-issue-15.md`（旧版記録 `eval-audit-p0.md` 等を上書きしないこと）",
    "",
    "## 1. 現行の採点対象・必要Lv・発動条件・配点（通常時 vs 条件付き試算 / 選抜安定 vs 本戦高評価）",
    "",
    "| モード・目標 | 評価項目（軸） | 目標上限 | 配点 | 採点対象とする効果・発動条件 |",
    "| --- | --- | --- | --- | --- |",
    `| 通常時・選抜安定 | ${scoringSpec.normal.qualifier_stable.axes.join(" / ")} | ${scoringSpec.normal.qualifier_stable.targets.map((t, i) => formatAxisValue(t, scoringSpec.normal.qualifier_stable.axes[i])).join(" / ")} | ${scoringSpec.normal.qualifier_stable.weights.join(" / ")}（計${scoringSpec.normal.qualifier_stable.weights.reduce((a, b) => a + b, 0)}点） | 主力SP発生率・SP終了時上昇・レッスンボーナス（3凸差含む）＋**選抜リソース**（初期Ppt・差し入れPpt増・相談割引換算）。第2属性は含めない |`,
    `| 通常時・本戦高評価 | ${scoringSpec.normal.final_high.axes.join(" / ")} | ${scoringSpec.normal.final_high.targets.map((t, i) => formatAxisValue(t, scoringSpec.normal.final_high.axes[i])).join(" / ")} | ${scoringSpec.normal.final_high.weights.join(" / ")}（計${scoringSpec.normal.final_high.weights.reduce((a, b) => a + b, 0)}点） | 主力SP発生率・SP終了時上昇・レッスンボーナス（3凸差含む）＋**第2属性**（SP終了時・SP補正・レッスンボーナス換算）。**選抜限定Ppt・割引は非計上** |`,
    `| 条件付き試算・選抜安定 | ${scoringSpec.scenario.qualifier_stable.axes.join(" / ")} | ${scoringSpec.scenario.qualifier_stable.targets.map((t, i) => formatAxisValue(t, scoringSpec.scenario.qualifier_stable.axes[i])).join(" / ")} | ${scoringSpec.scenario.qualifier_stable.weights.join(" / ")}（計${scoringSpec.scenario.qualifier_stable.weights.reduce((a, b) => a + b, 0)}点） | 上記（SP終了時上昇・レッスンボーナス換算に${meta.auditScenario.spLessons ?? 1}回分を適用）＋開始時・H.I.F頻出行動（おでかけ・活動支給・授業・デッキ20枚SP・通常/全レッスン・相談/削除/購入等）・プラン相性（方針一致カード獲得/強化/削除）・SP/活動支給体力回復・選択肢なしイベント（Ppt含む） |`,
    `| 条件付き試算・本戦高評価 | ${scoringSpec.scenario.final_high.axes.join(" / ")} | ${scoringSpec.scenario.final_high.targets.map((t, i) => formatAxisValue(t, scoringSpec.scenario.final_high.axes[i])).join(" / ")} | ${scoringSpec.scenario.final_high.weights.join(" / ")}（計${scoringSpec.scenario.final_high.weights.reduce((a, b) => a + b, 0)}点） | 上記の主力加算・SP補正・体力支援（配点減）に加え、**第2属性**（第2属性SP・レッスンボーナス・行動・プラン相性・イベント）を加点。**選抜限定Pポイント・割引は非計上（二重計上なし）** |`,
    "",
    `- 今回の条件付き試算の前提（ゲーム内未確認の仮定）: 主力加算目標 \`+${meta.auditScenario.gainTarget}\`、体力支援目標 \`+${meta.auditScenario.staminaTarget}\`、想定SP \`${meta.auditScenario.spLessons ?? 1}回\`、イベントあり（イベント強化倍率は#5待ちで未適用）、試験終了${meta.auditScenario.counts.audition}・Pアイテム${meta.auditScenario.counts.item}・ドリンク${meta.auditScenario.counts.drink}・削除${meta.auditScenario.counts.delete}・変更${meta.auditScenario.counts.change}・カスタム${meta.auditScenario.counts.customize}・相談${meta.auditScenario.counts.shop}・購入${meta.auditScenario.counts.buy}・おでかけ${meta.auditScenario.counts.activity}・活動支給${meta.auditScenario.counts.present}・授業${meta.auditScenario.counts.school}・通常レッスン${meta.auditScenario.counts.normalLesson}・デッキ20枚SP${meta.auditScenario.counts.spDeck20}・カード獲得${meta.auditScenario.counts.cardGet}・カード強化${meta.auditScenario.counts.cardUpgrade}。`,
    "- 必要Lvルール: サポカ効果は同一効果枠ごとに「指定Lv以下で最後に解放された行」のみ採用。Pアイドルの特訓・才能開花も同様に段階ごとに同一枠を置換。",
    "",
    "## 2. 全222枚に対する評価カバレッジと未評価効果の分類",
    "",
    `- 対象サポカ: **${coverage.totalCards}枚** / H.I.F対象Pアイドル: **${coverage.eligibleIdols}種**`,
    `- 通常時（SPのみ）で主力・全属性とも加点0のカード: **${coverage.normalZeroCards}枚 / ${coverage.totalCards}枚**`,
    `- 条件付き試算（既定：開始時のみ）で加点0のカード: **${coverage.scenarioDefaultZeroCards}枚 / ${coverage.totalCards}枚**`,
    `- 条件付き試算（全8行動＋イベントON）でも加点0のカード: **${coverage.scenarioAuditZeroCards}枚 / ${coverage.totalCards}枚**`,
    `- **体力支援の偏り**: 体力効果を持つカードのうち評価されるのは **${coverage.staminaEvaluatedCards}枚のみ**、未評価（主にSP終了時回復）が **${coverage.staminaUnevaluatedCards}枚**。`,
    `- **対応済み行動の除外**: \`delete\` / \`shop\` / \`drink\` の計 **${coverage.mappedActionZeroCountSlots}枠** が \`countRaw = 0\` を理由に除外されている。`,
    "",
    "### 未評価スキル枠の内訳（最大Lv時点・全222枚集計）",
    "",
    "| 未評価カテゴリ | 該当枠数 | 備考 |",
    "| --- | --- | --- |",
    ...Object.entries(coverage.unevaluatedSlotCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([cat, count]) => `| ${catLabels[cat] ?? cat} | ${count} | ${cat === "meta_event_mod" ? "サポイベ上昇率(+100%等)はイベント加算の倍率に影響し得る（未確認）" : ""} |`),
    "",
    "### 未評価イベント効果の内訳（全222枚集計）",
    "",
    "| イベント効果種別 | 件数 | 内容 |",
    "| --- | --- | --- |",
    ...Object.entries(coverage.unevaluatedEventCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([kind, count]) => `| \`${kind}\` | ${count} | ${humanKind(kind, 1)} |`),
    "",
    "## 3. 対象Pアイドル（7種）の採点対象と未評価項目",
    "",
    "| Pアイドル | プラン | 主力（選抜最終Vo/Da/Vi比） | 採点対象（特訓SP / 才能開花SP） | 未評価（初期値・3凸成長率差・初期体力・Prima） |",
    "| --- | --- | --- | --- | --- |",
    ...idolAudit.map(i => {
      const tr = i.evaluatedTrainingSp.map(x => `特訓${x.stage}:+${x.spPermil / 10}%`).join("・") || "なし";
      const aw = i.evaluatedAwakeningSp.map(x => `${x.stage}凸:+${x.spPermil / 10}%`).join("・") || "なし";
      const ratio = i.selectionFinalVoDaVi ? `${i.main} (${i.selectionFinalVoDaVi.join("/")})` : i.main;
      const delta3 = i.awake3GrowthDelta ? i.awake3GrowthDelta.map((v, idx) => v ? `${LABELS[idx]}+${v / 10}%` : "").filter(Boolean).join("・") : "なし";
      return `| ${i.person}「${i.title}」 | ${plans[i.plan]} | ${ratio} | ${tr} / ${aw} | 3凸成長率(${delta3})・体力${i.statsAt6_2?.stamina ?? "?"}・Prima ${i.primaCount}件 |`;
    }),
    "",
    "## 4. 主要サポカ（30枚）の採点対象・必要Lv・未評価効果一覧",
    "",
    "| サポカ | 属性/プラン | 通常時（SPのみ）対象・解放Lv | 条件付き試算で追加される対象・解放Lv | 主な未評価効果（基礎メタ効果除く） |",
    "| --- | --- | --- | --- | --- |",
    ...cardAudit.map(c => {
      const norm = c.normalEffects.map(e => `${e.when}: ${e.thresholds.join(" → ")}`).join("<br>") || "**なし（0点）**";
      const scen = c.scenarioEffects.map(e => `${e.action}: ${e.thresholds.join(" → ")}`).join("<br>") || "なし";
      const uneval = c.unevaluatedEffects.map(e =>
        `[${e.categoryLabel}] Lv${e.maxLv} ${e.when}${e.countRaw > 1 ? `(上限${e.countRaw})` : ""}: ${e.text}`
      ).join("<br>") || "なし";
      return `| ${c.name} (${c.rarity}) | ${c.type}/${plans[c.plan]} | ${norm} | ${scen} | ${uneval} |`;
    }),
    "",
    "## 5. 同一手持ち・育成条件での「選抜安定」vs「本戦高評価」比較",
    "",
    ...comparisons.flatMap(comp => [
      `### ${comp.idol.person}「${comp.idol.title}」（${plans[comp.idol.plan]}・主力${comp.idol.main}・特訓${comp.idol.training}・${comp.idol.awakening}凸）`,
      "",
      `- 全体探索の共通手持ちプール: 主要サポカのうち編成可能な **${comp.poolSize}枚**（最大Lv統一・助っ人も同条件）`,
      `- 通常時（SPのみ）で対象外（0点）になる主要カード（${comp.zeroNormalFeatured.length}枚）: ${comp.zeroNormalFeatured.join("、") || "なし"}`,
      `- **2凸→3凸（成長率上昇）での順位・得点変化**: ${comp.awake2vs3Identical ? "**完全同一（0.0000点差・成長率が未評価のため反映されない）**" : "変化あり"}`,
      "",
      renderComparisonTable("A. 自前5枚固定・助っ人比較（通常時：SPのみ）", comp.fixedNormal),
      renderComparisonTable("B. 自前5枚固定・助っ人比較（条件付き試算：行動・体力を含む）", comp.fixedScenario),
      renderComparisonTable("C. 全体探索（通常時：SPのみ）", comp.fullNormal),
      renderComparisonTable("D. 全体探索（条件付き試算：行動・体力を含む）", comp.fullScenario),
    ]),
    "## 6. 攻略上の推奨編成との差分切り分け・改修状況・未確認の仮定",
    "",
    "### 差分の切り分け（条件差 / 反映済み効果 / 役割分担・未確認項目）",
    "",
    "1. **P0〜P2（`hif-0.6.1`〜`hif-0.6.3`）で反映済みの項目**",
    "   - **配点・上限・タイブレーク（P0）**: 想定SP回数（既定4回）を適用し、同点時は基本点→属性適合度→上限適用前の加重得点→ID順で比較。全体探索では同一6枚の自前/助っ人入替を重複抑止。",
    "   - **レッスンボーナス・SP体力回復・回数0行動（P1）**: レッスンボーナス（96枠＋Pアイドル3凸成長率差）、SP終了時体力回復、対応済み行動の `countRaw=0`（回数無制限仮定）を反映。",
    `   - **H.I.F頻出行動・プラン相性・第2属性・選抜/本戦分離（P2 / #15）**: おでかけ・活動支給（体力回復含む）・授業・デッキ20枚以上SP・通常/全レッスン・特定カード獲得/強化/削除（方針一致・種別比率）を反映し、アシストカードの属性非対称を解消。評価対象の体力支援カードは**${coverage.staminaEvaluatedCards}枚**（未評価**${coverage.staminaUnevaluatedCards}枚**）。選抜安定ではPポイント・割引（選抜リソース）を評価し、本戦高評価では選抜限定リソースを計上せず第2属性・レッスンボーナス重視へ分離。`,
    "2. **役割分担・意図的に未適用としている項目（P3 / #2・#5 連携）**",
    `   - **固有Pアイテム/スキルカード（\`ProduceReward\` ${coverage.unevaluatedEventCounts.ProduceReward ?? 0}件、イベント強化/変更/削除）**: 使用数追加+1や圧縮等の文脈依存価値は自動数値化せず、Issue #2 の**承認済み攻略ルール**（単体推奨・相性ペア）で根拠付き反映する役割分担とする。`,
    `   - **イベント強化倍率（\`meta_event_mod\` ${coverage.unevaluatedSlotCounts.meta_event_mod ?? 0}枠: サポイベ上昇率・回復増・Ppt増・強化確率増）**: 実機での乗算有無・適用式が未照合のため、**Issue #5（実機照合）待ち**として未適用に保つ。`,
    `   - **残るニッチ行動枠**: 休む（${coverage.unevaluatedSlotCounts.refresh ?? 0}枠）・ドリンク購入（${coverage.unevaluatedSlotCounts.buy_drink ?? 0}枠）・その他特殊条件（${(coverage.unevaluatedSlotCounts.other ?? 0) + (coverage.unevaluatedSlotCounts.card_upgrade ?? 0)}枠）は未評価のまま残している。`,
    "3. **条件差（入力・攻略前提の違い）**",
    "   - 今回の比較は承認済み攻略ルール0件で実施。固定比較は調査時の個別Lv、全体探索は最大Lvを使用。実プレイでは所持凸数/Lv差（例：Lv30→31、Lv45→46、Lv50→51の解放境界）、育成方針（おでかけ型/ドリンク型/22枚調整）、H.I.Fボーナス解放状況が差を生む。",
    "",
    "### 改修状況（P0〜P3）",
    "",
    "1. **P0（対応済み・`hif-0.6.1`）**: 上限設計・タイブレーク・同一6枚重複抑止・SP回数係数の導入。",
    "2. **P1（対応済み・`hif-0.6.2`）**: レッスンボーナス（96枠＋3凸成長率差）・SP終了時体力回復・対応済み行動 `countRaw=0`（40枠）の反映。",
    "3. **P2（対応済み・`hif-0.6.3` / #15）**: H.I.F頻出行動（おでかけ・活動支給・授業・デッキ20枚SP・通常レッスン）・プラン相性（特定カード獲得/強化/削除）・第2属性・選抜/本戦の評価分離（選抜限定Ppt/割引の非二重計上）を反映。",
    "4. **P3（役割分担・実機照合待ち）**: 固有Pアイテム/スキルカード（`ProduceReward`）は #2 の承認済み攻略ルール運用へ委ね、イベント強化倍率（サポイベ上昇率・回復増）の適用要否は #5 の実機照合結果に基づいて判断する。",
    "",
    "### ゲーム内未確認の仮定（要実機照合・#5）",
    "",
    "- `effects.json` の `countRaw === 0` が「プロデュース中回数無制限」を意味するか（一部が1回限定や特殊条件でないか）。",
    "- `SupportCardEventParameterAdditionValueUp`（218枚）や `SupportCardEventStaminaRecoverUp`（2枚）が、`support.json` の `events` 基礎値にそのまま乗算（例：+1000‰＝2倍）されるか（現在は未適用・#5待ち）。",
    "- H.I.FのSP発生率の合算式・上限（80%で頭打ちか、100%超に意味があるか、基礎確率がいくらか）。",
    "- H.I.Fの実際のレッスン回数・SPレッスン回数・おでかけ/活動支給/授業/相談/カード獲得/強化回数、およびデッキ20枚以上条件が何回目のSPから有効になるか。",
    "- プラン相性トリガー（方針一致カード獲得・8枚条件・メンタル/アクティブ/SSR種別）の実際の発動比率。",
    "- 選抜リソース（差し入れPポイント増・相談ドリンク割引）のPポイント換算係数、および選抜から本戦への持ち越し範囲（Pポイント・ドリンク非持ち越し前提）。",
    "- 第1属性と第2属性のスコア係数（`hif.json` の `coefficients` 補間・丸め）、第2属性の想定SP/通常レッスン回数（主力の半分仮定）、およびスター性倍率の適用式。",
    "- 既存 `verification.md` の未確認項目（所持済みカードの借用可否、同ID併用可否、Lv境界30→31、特訓・凸数の表示値一致）。",
  ];
  return lines.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(import.meta.dirname, "../..");
  const report = runAudit(root);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else if (process.argv.includes("--markdown")) {
    console.log(renderMarkdown(report));
  } else {
    const { coverage, comparisons } = report;
    console.log(JSON.stringify({
      revision: report.meta.revision.slice(0, 12),
      logicVersion: report.meta.logicVersion,
      coverage,
      comparisonsSummary: comparisons.map(c => ({
        idol: `${c.idol.person}「${c.idol.title}」(${c.idol.plan}/${c.idol.main})`,
        poolSize: c.poolSize,
        zeroNormalFeaturedCount: c.zeroNormalFeatured.length,
        awake2vs3Identical: c.awake2vs3Identical,
        fixedNormalDiff: { sameTop1: c.fixedNormal.sameTop1, sameTop3: c.fixedNormal.sameTop3 },
        fixedScenarioDiff: { sameTop1: c.fixedScenario.sameTop1, sameTop3: c.fixedScenario.sameTop3 },
        fullNormalDiff: { sameTop1: c.fullNormal.sameTop1, sameTop3: c.fullNormal.sameTop3 },
        fullScenarioDiff: { sameTop1: c.fullScenario.sameTop1, sameTop3: c.fullScenario.sameTop3 },
      })),
    }, null, 2));
  }
}
