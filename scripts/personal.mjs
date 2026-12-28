// Read only on the local development server. Never import the snapshot into Vite's client graph.
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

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
  function changes(rows) {
    const slots = new Map();
    const out = [];
    for (const [lv, slot, key] of rows.sort((a,b) => a[0]-b[0])) {
      const parts = effects.skills[key].parts;
      const vector = types.flatMap(type => {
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
      const old = slots.get(slot) ?? [0,0,0,0,0,0,0,0,0];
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
          out.push([step.rank, "growth", [0,0,cum[0], 0,0,cum[1], 0,0,cum[2]]]);
        }
      }
    }
    return out;
  };
  // Triggers supported by scenario estimates. countRaw === 0 is treated as unlimited (-1, unverified in-game).
  const actions = new Map(Object.entries({
    "p_trigger-produce_start-initial": "start", "p_trigger-produce_start-no_description": "start",
    "p_trigger-end_audition": "audition", "p_trigger-get_produce_item": "item",
    "p_trigger-get_produce_drink": "drink", "p_trigger-change_produce_card": "change",
    "p_trigger-delete_produce_card-0000_0000-p_card_search-deck_all": "delete",
    "p_trigger-customize_produce_card": "customize", "p_trigger-start_shop": "shop",
    "p_trigger-buy_shop_item_produce_card": "buy",
    "p_trigger-end_lesson-lesson_sp": "sp_end",
    "p_trigger-end_lesson-lesson_vocal_sp": "sp_vo",
    "p_trigger-end_lesson-lesson_dance_sp": "sp_da",
    "p_trigger-end_lesson-lesson_visual_sp": "sp_vi",
  }));
  function modifiers(card) {
    const out = [], seen = new Map();
    const values = (parts, staminaOnly = false) => [...types.map(t => t+"Addition"), "stamina"].map(kind =>
      staminaOnly && kind !== "stamina" ? 0 :
      parts.filter(p => p.min === p.max && p.min > 0 &&
        (kind === "stamina" ? ["MaxStaminaAddition","StaminaRecoverFix"].includes(p.kind) : p.kind === kind))
        .reduce((total,p) => total+p.min,0));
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
      const vector = values(event.effects);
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
    const main = new Set(hif.stages[i.examGroup].map(e => e.voDaVi.indexOf(Math.max(...e.voDaVi))));
    if (main.size !== 1) throw Error("試験ごとに主力が異なります");
    const [index] = main;
    return {
      id: i.id, person: i.person, title: i.title, plan: i.plan, rarity: i.rarity,
      main: index, focus: (focusLabels[i.focus] ?? "未確認")+" ・ 主力 "+labels[index],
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
  return { version: revision, date: meta.date, cards, idols, images };
}
