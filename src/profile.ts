import { validScenario, type Scenario } from "./scenario.ts";
import type { Knowledge } from "./knowledge.ts";
import fixture from "../fixtures/hif-v1.json" with { type: "json" };
import { cards, catalog, cardFor, goals, idols, personal, idolFor, inRange, version, type Goal } from "./catalog.ts";

export const storageKey = "gakumas.hif.profile.v1";
export type Owned = { level: number; limitBreak?: number; updatedAt?: string };
export type Stages = { training: number | null; awakening: number | null };
export type Selection = {
  memoryRental?: string;
  idolId: string;
  goal: Goal;
  fixed: string[];
  excludeOwned: string[];
  excludeHelpers: string[];
  helperId: string | null;
  helperLevels: Record<string, number>;
  helperBreaks?: Record<string, number>;
  samplePool: boolean;
  comparedTeam?: string[];
  scenario?: Scenario;
};
export type Profile = {
  producerLevel?: number;
  knowledgeKey?: string;
  schemaVersion: 1;
  masterVersion: string;
  owned: Record<string, Owned>;
  idolStates: Record<string, Stages>;
  lastSelection: Selection;
};

export function sample(): Profile {
  const { idolId, training, awakening, owned, fixed, helperPool } = fixture.input;
  return {
    schemaVersion: 1, masterVersion: version,
    owned: Object.fromEntries(Object.entries(owned).map(([id, level]) => [id, { level }])),
    idolStates: { [idolId]: { training, awakening } },
    lastSelection: {
      idolId, goal: "qualifier_stable", fixed: [...fixed], excludeOwned: [],
      excludeHelpers: [], helperId: null, helperLevels: { ...helperPool }, samplePool: true,
    },
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ids(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(id => catalog.has(id)) && new Set(value).size === value.length;
}

export function validate(value: unknown): asserts value is Profile {
  if (!record(value) || value.schemaVersion !== 1 || value.masterVersion !== version ||
      !record(value.owned) || !record(value.idolStates) || !record(value.lastSelection))
    throw Error("形式またはデータ版が一致しません。");
  if (value.knowledgeKey !== undefined && (typeof value.knowledgeKey !== "string" ||
      !/^[0-9a-f-]{36}$/.test(value.knowledgeKey))) throw Error("攻略情報の参照が不正です。");
  const s = value.lastSelection;
  if (value.producerLevel !== undefined && !inRange(value.producerLevel,1,Number.MAX_SAFE_INTEGER))
    throw Error("PLvが不正です。");
  if (s.memoryRental !== undefined && (typeof s.memoryRental !== "string" || s.memoryRental.length > 100))
    throw Error("メモリーレンタルが不正です。");
  if (s.scenario !== undefined && (!personal || !validScenario(s.scenario))) throw Error("試算条件が不正です。");
  if (s.helperBreaks !== undefined && (!record(s.helperBreaks) ||
      !Object.entries(s.helperBreaks).every(([id,n]) => catalog.has(id) && inRange(n,0,4))))
    throw Error("助っ人の上限解放が不正です。");
  const helperBreaks = s.helperBreaks as Selection["helperBreaks"];
  const owned = value.owned;
  const team = s.comparedTeam;
  for (const [id, item] of Object.entries(value.owned)) {
    const card = catalog.get(id);
    if (!card || !record(item) ||
        (item.limitBreak !== undefined && !inRange(item.limitBreak, 0, 4)) ||
        !inRange(item.level, 1, item.limitBreak === undefined ? card.max : card.caps[item.limitBreak]) ||
        (item.updatedAt !== undefined && typeof item.updatedAt !== "string"))
      throw Error("不明なサポカ、または不正な所持Lvです。");
  }
  for (const [id, stages] of Object.entries(value.idolStates)) {
    const idol = idolFor(id);
    if (!idol || !record(stages) ||
        !(stages.training === null || inRange(stages.training, 0, idol.trainingMax)) ||
        !(stages.awakening === null || inRange(stages.awakening, 0, idol.awakeningMax)))
      throw Error("Pアイドルまたは育成段階が不正です。");
  }
  if (typeof s.idolId !== "string" || !idolFor(s.idolId) || !Object.hasOwn(value.idolStates, s.idolId) ||
      typeof s.goal !== "string" || !Object.hasOwn(goals, s.goal) ||
      !ids(s.fixed) || s.fixed.length > 5 || !ids(s.excludeOwned) || !ids(s.excludeHelpers) ||
      ![...s.fixed, ...s.excludeOwned].every(id => Object.hasOwn(owned, id)) ||
      (team !== undefined && (!ids(team) || team.length !== 5 ||
        !team.every(id => Object.hasOwn(owned, id)) ||
        !s.fixed.every(id => team.includes(id)))) ||
      !(s.helperId === null || (typeof s.helperId === "string" && catalog.has(s.helperId))) ||
      (personal && s.samplePool) || typeof s.samplePool !== "boolean" || !record(s.helperLevels) ||
      !Object.entries(s.helperLevels).every(([id, lv]) => catalog.has(id) && inRange(lv, 1, cardFor(id).caps[helperBreaks?.[id] ?? 4])))
    throw Error("編成条件に不明なID、重複、または不正な値があります。");
}

export function parseProducerLevel(raw: string): number | undefined | null {
  const normalized = raw.normalize("NFKC").trim();
  if (!normalized) return undefined;
  if (!/^\d+$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

export function decode(json: string): Profile {
  const value: unknown = JSON.parse(json);
  validate(value);
  return value;
}

export function initialProfile(): Profile {
  if (!personal) return sample();
  const idolId = idols[0].id;
  return {
    schemaVersion: 1, masterVersion: version, owned: {},
    idolStates: { [idolId]: { training: null, awakening: null } },
    lastSelection: {
      idolId, goal: "qualifier_stable", fixed: [], excludeOwned: [], excludeHelpers: [],
      helperId: null, helperLevels: {}, samplePool: false,
    },
  };
}

export const personalStorageKey = "gakumas.hif.personal.v1";
const profileKey = () => personal ? personalStorageKey : storageKey;

export function load(store: Pick<Storage, "getItem">) {
  const raw = store.getItem(profileKey());
  return raw === null ? initialProfile() : decode(raw);
}

export function save(store: Pick<Storage, "setItem">, profile: Profile) {
  validate(profile);
  store.setItem(profileKey(), JSON.stringify(profile));
}

export function helperBreakChange(selection: Selection, id: string, level: number, value?: number) {
  const helperBreaks = { ...selection.helperBreaks };
  if (value === undefined) delete helperBreaks[id];
  else helperBreaks[id] = value;
  // Keep the displayed level even when it was defaulted from the previous cap.
  return { helperBreaks, helperLevels: { ...selection.helperLevels, [id]: level } };
}

export function toInput(profile: Profile, knowledge?: Knowledge) {
  const { idolId, goal, fixed, excludeHelpers, excludeOwned, helperId, helperLevels, samplePool } = profile.lastSelection;
  const { training, awakening } = profile.idolStates[idolId];
  const pool = cards.filter(card => helperId ? card.id === helperId : !samplePool || ["H1","H2","H3"].includes(card.id));
  return {
    producerLevel: profile.producerLevel, memoryRental: profile.lastSelection.memoryRental,
    idolId, goal, knowledge, scenario: profile.lastSelection.scenario, training, awakening, fixed: profile.lastSelection.comparedTeam ?? fixed, excludeOwned, excludeHelpers, helperId,
    ownedBreaks: Object.fromEntries(Object.entries(profile.owned).map(([id,item]) => [id,item.limitBreak])),
    helperBreaks: profile.lastSelection.helperBreaks,
    owned: Object.fromEntries(Object.entries(profile.owned).map(([id, item]) => [id, item.level])),
    helperPool: Object.fromEntries(pool.map(({ id, max }) => [id, helperLevels[id] ?? (profile.lastSelection.helperBreaks?.[id] !== undefined ? cardFor(id).caps[profile.lastSelection.helperBreaks[id]] : max)])),
  };
}
export type Input = ReturnType<typeof toInput> & { legacy?: boolean };
