import type { Modifier } from "./scenario.ts";
import fixture from "../fixtures/hif-v1.json" with { type: "json" };

export type Goal = keyof typeof fixture.weights;
export type Change = [number, string, number[]];
export let { targets, weights, version } = fixture;
export let axes = ["パラメータ", "SP補正", "体力", "プラン相性", "H.I.F固有"];
export const plans: Record<string, string> = {
  sense: "センス", logic: "ロジック", anomaly: "アノマリー", any: "全プラン",
};
export const goals = { qualifier_stable: "選抜安定", final_high: "本戦高評価" };

// Display metadata for the synthetic IDs only. No research data is bundled.
const labels: Record<string, [string, string, string]> = {
  A: ["朝の合図", "あさのあいず", "Vo"],
  B: ["軽やかな一歩", "かろやかないっぽ", "Da"],
  C: ["光のリボン", "ひかりのりぼん", "Vi"],
  D: ["リズムに乗って", "りずむにのって", "Da"],
  E: ["きらめく瞬間", "きらめくしゅんかん", "Vi"],
  F: ["風を追いかけて", "かぜをおいかけて", "Vo"],
  H1: ["放課後のステップ", "ほうかごのすてっぷ", "Da"],
  H2: ["響け、歌声", "ひびけうたごえ", "Vo"],
  H3: ["ひと休みの午後", "ひとやすみのごご", "Vi"],
  X: ["夢の続き", "ゆめのつづき", "Vo"],
};

export let cards = fixture.cards.map(card => {
  const [name, alias, type] = labels[card.id];
  return {
    ...card, name, alias, type, modifiers: [] as Modifier[], changes: card.changes as Change[],
    rarity: ({ 20: "R", 30: "SR", 40: "SSR" } as Record<number, string>)[card.caps[0]],
    max: card.caps.at(-1)!,
  };
});
export type Card = typeof cards[number];
export const catalog = new Map(cards.map(card => [card.id, card]));
export const cardFor = (id: string) => catalog.get(id)!;

const template = {
  ...fixture.idol, training: fixture.idol.training as Change[],
  awakening: fixture.idol.awakening as Change[],
};
export type Idol = typeof template & { person: string; title: string; focus: string; main?: number; second?: number; focusKey?: string; rarity?: string;
  stats?: { initial: number[]; growth: number[]; stamina: number; training: number[][]; awakening: number[][] } };
export let idols: Idol[] = [
  { ...template, person: "星野 あおい", title: "はじまりの空", focus: "集中" },
  { ...template, person: "星野 あおい", title: "月明かり", focus: "好印象", id: "demo-logic", plan: "logic" },
  { ...template, person: "七瀬 りん", title: "新しい風", focus: "全力", id: "demo-anomaly", plan: "anomaly" },
];
export const idolFor = (id: string) => idols.find(idol => idol.id === id)!;
export const eligible = (card: Card, idolId: string) =>
  card.plan === "any" || card.plan === idolFor(idolId).plan;

export function inRange(n: unknown, min: number, max: number): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
}

export type PersonalData = {
  version: string; date: string; cards: Card[]; idols: Idol[]; images: Record<string, string>;
};
export let personal: PersonalData | undefined;

// Install once at startup, before the profile or the worker's calculation is initialized.
export function installPersonal(data: PersonalData) {
  if (!data.cards.length || !data.idols.length || !data.version) throw Error("個人データが不完全です");
  personal = data;
  version = data.version;
  cards = data.cards;
  idols = data.idols;
  catalog.clear();
  for (const card of cards) catalog.set(card.id, card);
  axes = ["SP終了時", "SP補正", "レッスンボーナス"];
  targets = [68, 800, 300];
  weights = { qualifier_stable: [25,25], final_high: [35,20] };
}

export function forIdol(rows: Change[], idolId: string): Change[] {
  const main = idolFor(idolId).main;
  if (main === undefined) return rows;
  return rows.map(([lv, slot, values]) => [
    lv, slot,
    values.length >= 9 ? values.slice(main*3, main*3+3) : [...values.slice(main*2, main*2+2), 0],
  ]);
}

export const displayName = (id: string) => personal ? cardFor(id).name : id;
