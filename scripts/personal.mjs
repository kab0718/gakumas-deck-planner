// Read only on the local development server. Never import the snapshot into Vite's client graph.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

export const personalSchema = "hif-0.6.3";
export const deriveVersion = (revision, schema = personalSchema) =>
  createHash("sha1").update(`${revision}:${schema}`).digest("hex");

const types = ["Vocal", "Dance", "Visual"];
const labels = ["Vo", "Da", "Vi"];
const focusLabels = {
  ExamParameterBuff: "好調", ExamConcentration: "強気", ExamReview: "好印象",
  ExamLessonBuff: "集中", ExamFullPower: "全力", ExamCardPlayAggressive: "やる気",
};

export function readPersonal(root) {
  const snapshot = resolve(root, "gakumas-research");
  const imageDir = resolve(root, "gakumas-personal/images");
  const load = name => JSON.parse(readFileSync(resolve(snapshot, name + ".json"), "utf8"));
  return convertResearch(load,imageDir);
}

export function convertResearch(load,imageDir) {
  const { supports, meta } = load("support");
  const revision = meta.revision;
  const [idol, effects, hif] = ["idol","effects","hif"].map(name => {
    const data = load(name);
    if (!revision || data.meta.revision !== revision) throw Error("調査データの版が一致しません");
    return data;
  });

  // Each slot is replaced independently. Keep zero transitions if an earlier rank contributed.
  // Vector layout (length 13):
  //   [0..2] Vo gain/sp/growth, [3..5] Da gain/sp/growth, [6..8] Vi gain/sp/growth,
  //   [9] selection-only P-point/discount equiv (all-attr), [10..12] Vo/Da/Vi SP present P-point equiv.
  // Conversion rates for permil P-point/discount effects are unverified in-game assumptions.
  function changes(rows) {
    const slots = new Map();
    const out = [];
    for (const [lv, slot, key] of rows.sort((a,b) => a[0]-b[0])) {
      const parts = effects.skills[key].parts;
      const attrVec = types.flatMap(type => {
        let gain = 0, sp = 0, growth = 0;
        for (const part of parts) {
          if (part.min !== part.max || part.min < 0) continue;
          if (part.phase === "ProduceStart" && part.when === "p_trigger-produce_start-no_description") {
            if (["LessonSpChangeRatePermilAddition", "Lesson"+type+"SpChangeRatePermilAddition"].includes(part.kind))
              sp += part.min;
            if (part.kind === type+"GrowthRateAddition")
              growth += part.min;
          }
          if (part.kind === type+"Addition" && part.when === "p_trigger-end_lesson-lesson_"+type.toLowerCase()+"_sp")
            gain += part.min;
        }
        return [gain, sp, growth];
      });
      let allPpt = 0;
      const spPpt = [0, 0, 0];
      for (const part of parts) {
        if (part.min !== part.max || part.min <= 0) continue;
        if (part.kind === "ProducePointAdditionDisableTrigger" && part.when === "p_trigger-produce_start-initial")
          allPpt += part.min;
        else if (part.kind === "LessonPresentProducePointUp" && part.when === "p_trigger-end_lesson_before_present-lesson")
          allPpt += Math.round(part.min * 200 / 1000);
        else if (part.kind === "ShopProduceDrinkPriceDiscountMultiple" && part.when === "p_trigger-start_shop-no_description")
          allPpt += Math.round(part.min * 200 / 1000);
        else if (part.kind === "LessonPresentProducePointUp") {
          for (let i = 0; i < 3; i++) {
            if (part.when === "p_trigger-end_lesson_before_present-lesson_" + types[i].toLowerCase() + "_sp")
              spPpt[i] += Math.round(part.min * 100 / 1000);
          }
        }
      }
      const vector = [...attrVec, allPpt, ...spPpt];
      const old = slots.get(slot) ?? [0,0,0,0,0,0,0,0,0,0,0,0,0];
      if (vector.some((n,i) => n !== old[i])) out.push([lv,String(slot),vector]);
      slots.set(slot,vector);
    }
    return out;
  }
  const ranked = (steps, includeGrowth = false) => {
    const out = changes(steps.flatMap(step =>
      step.skills.map(([slot,key]) => [step.rank,slot,key])));
    if (includeGrowth) {
      const cum = [0, 0, 0];
      for (const step of [...steps].sort((a,b) => a.rank - b.rank)) {
        if (step.delta.some(Boolean)) {
          for (let i = 0; i < 3; i++) cum[i] += step.delta[i];
          out.push([step.rank, "growth", [0,0,cum[0], 0,0,cum[1], 0,0,cum[2], 0,0,0,0]]);
        }
      }
    }
    return out;
  };
  // Triggers supported by scenario estimates. countRaw === 0 is treated as unlimited (-1, unverified in-game).
  // Event multiplier skills (SupportCardEvent*Up) are intentionally NOT applied pending in-game verification (#5).
  const actions = new Map(Object.entries({
    "p_trigger-produce_start-initial": "start", "p_trigger-produce_start-no_description": "start",
    "p_trigger-end_audition": "audition", "p_trigger-get_produce_item": "item",
    "p_trigger-get_produce_drink": "drink", "p_trigger-change_produce_card": "change",
    "p_trigger-delete_produce_card-0000_0000-p_card_search-deck_all": "delete",
    "p_trigger-delete_produce_card-0000_0000-p_card_search-mental_skill-deck_all": "delete_mental",
    "p_trigger-delete_produce_card-0000_0000-p_card_search-active_skill-deck_all": "delete_active",
    "p_trigger-customize_produce_card": "customize", "p_trigger-start_customize": "customize",
    "p_trigger-start_shop": "shop", "p_trigger-buy_shop_item_produce_card": "buy",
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
  }));
  function modifiers(card) {
    const out = [], seen = new Map();
    const values = (parts, staminaOnly = false, includeEventPpt = false) => {
      const vec = [...types.map(t => t+"Addition"), "stamina"].map(kind =>
        staminaOnly && kind !== "stamina" ? 0 :
        parts.filter(p => p.min === p.max && p.min > 0 &&
          (kind === "stamina" ? ["MaxStaminaAddition","StaminaRecoverFix"].includes(p.kind) : p.kind === kind))
          .reduce((total,p) => total+p.min,0));
      if (includeEventPpt) {
        const ppt = parts.filter(p => p.min === p.max && p.min > 0 && p.kind === "ProducePointAddition")
          .reduce((total,p) => total+p.min,0);
        if (ppt) vec.push(ppt);
      }
      return vec;
    };
    for (const [lv,slot,key] of [...card.rows].sort((a,b) => a[0]-b[0])) {
      const {parts,countRaw,scope,split} = effects.skills[key];
      const action = actions.get(parts[0].when);
      const spStamina = action === "sp_end" || action === "sp_vo" || action === "sp_da" || action === "sp_vi";
      const allowed = action && scope === "Unknown" && split === "Unknown" && countRaw >= 0 &&
        parts.every(p => p.when === parts[0].when && p.rateRaw === 0);
      const vector = allowed ? values(parts, spStamina) : [];
      const limit = countRaw === 0 ? -1 : countRaw;
      const change = vector.some(Boolean) ? [action,limit,vector] : ["start",0,[]];
      const signature = JSON.stringify(change);
      if ((seen.has(slot) || change[1]) && seen.get(slot) !== signature) out.push([lv,String(slot),...change]);
      seen.set(slot,signature);
    }
    for (const event of card.events) {
      const vector = values(event.effects, false, true);
      if (!event.choices.length && vector.some(Boolean)) out.push([event.lv,"event"+event.no,"event",1,vector]);
    }
    return out;
  }
  const stages = steps => steps.map(step => [...step.delta,step.kinds.includes("ProduceStamina") ? step.raw : 0]);
  const cards = supports.map(c => ({
    id: c.id, name: c.name, alias: "", plan: c.plan, rarity: c.rarity,
    type: labels[types.indexOf(c.type)] ?? "アシスト",
    caps: c.cap, max: c.cap.at(-1), changes: changes(c.rows), modifiers: modifiers(c),
  })).sort((a,b) => b.id.localeCompare(a.id));
  const idols = idol.idols.filter(i => i.eligible && !hif.excluded.includes(i.character)).map(i => {
    const order = arr => [0,1,2].sort((a,b) => arr[b] - arr[a]);
    const main = new Set(hif.stages[i.examGroup].map(e => order(e.voDaVi)[0]));
    const sec = new Set(hif.stages[i.examGroup].map(e => order(e.voDaVi)[1]));
    if (main.size !== 1 || sec.size !== 1) throw Error("試験ごとに主力または第2属性が異なります");
    const [index] = main;
    const [second] = sec;
    return {
      id: i.id, person: i.person, title: i.title, plan: i.plan, rarity: i.rarity,
      main: index, second, focusKey: i.focus,
      focus: (focusLabels[i.focus] ?? "未確認")+" ・ 主力 "+labels[index]+" / 第2 "+labels[second],
      stats: { initial: i.initial, growth: i.growthPermil, stamina: i.stamina,
        training: stages(i.training), awakening: stages(i.awakening) },
      trainingMax: i.trainingMax, awakeningMax: 4, training: ranked(i.training), awakening: ranked(i.awakening, true),
    };
  }).sort((a,b) => a.person.localeCompare(b.person,"ja") || b.id.localeCompare(a.id));
  const ids = new Set([...cards,...idols].map(c => c.id));
  if (!cards.length || !idols.length || ids.size !== cards.length+idols.length) throw Error("IDが不正です");
  const images = {};
  let entries = [];
  if (imageDir) try { entries = readdirSync(imageDir,{ withFileTypes:true }); }
  catch (err) { if (err.code !== "ENOENT") throw err; }
  for (const entry of entries) {
    const match = /^([si]_card-[a-z0-9-]+)\.(webp|jpg|png)$/.exec(entry.name);
    if (entry.isFile() && match && ids.has(match[1])) images[match[1]] = entry.name;
  }
  return { version: deriveVersion(revision), date: meta.date, cards, idols, images };
}
