import type { Card } from "./catalog.ts";
import type { Owned } from "./profile.ts";

export type InventoryCard = Pick<Card, "id" | "name" | "alias" | "type" | "rarity" | "plan" | "caps" | "max" | "changes" | "modifiers">;

export type InventorySort = "default" | "owned_first" | "name";

export type InventoryFilter = {
  query: string;
  rarity: string;
  type: string;
  plan: string;
  status: "" | "owned" | "other";
  sort?: InventorySort;
};

export type ConfusableInfo = {
  kind: "same" | "similar";
  peerIds: string[];
};

const TYPE_ALIASES: Record<string, readonly string[]> = {
  Vo: ["vo", "vocal", "ぼーかる"],
  Da: ["da", "dance", "だんす"],
  Vi: ["vi", "visual", "びじゅある"],
  アシスト: ["あしすと", "assist", "as"],
};

const PLAN_ALIASES: Record<string, readonly string[]> = {
  sense: ["sense", "せんす"],
  logic: ["logic", "ろじっく"],
  anomaly: ["anomaly", "あのまりー"],
  any: ["any", "全ぷらん", "ぜんぷらん", "共通", "きょうつう"],
};

const RARITY_ORDER: Record<string, number> = { SSR: 0, SR: 1, R: 2 };
const TYPE_ORDER: Record<string, number> = { Vo: 0, Da: 1, Vi: 2, アシスト: 3 };

/**
 * Normalize card names and search queries:
 * - NFKC (full-width ASCII/digits/symbols & half-width katakana -> standard form)
 * - lowercase
 * - katakana -> hiragana
 * - strip whitespace and decorative symbols/punctuation while keeping letters, digits, kanji, kana, ー, 々
 */
export function normalizeSearchText(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[^a-z0-9ぁ-ゖ一-龥ー々]/g, "");
}

/**
 * Split a search query into non-empty whitespace-delimited tokens (supports full-width space).
 */
export function tokenizeQuery(query: string): string[] {
  return query.trim().split(/[\s\u3000]+/).filter(Boolean);
}

/**
 * Short display identifier derived from a card or idol ID without prefix boilerplate.
 */
export function shortCardId(id: string): string {
  return id.replace(/^[a-z]+_card-/i, "");
}

function rawNormalize(input: string): string {
  return input.normalize("NFKC").toLowerCase();
}

function attributeTokensFor(card: InventoryCard): { exact: string[]; prefixable: string[] } {
  const rarity = card.rarity.toLowerCase();
  const typeList = TYPE_ALIASES[card.type] ?? [normalizeSearchText(card.type)];
  const planList = PLAN_ALIASES[card.plan] ?? [normalizeSearchText(card.plan)];
  const exact = [rarity, ...typeList, ...planList].filter(Boolean);
  // Only allow prefix matching on non-ASCII Japanese labels (len >= 2) to avoid "a" matching "Da" or "r" matching "SR".
  const prefixable = exact.filter(t => /[^a-z0-9]/.test(t) && t.length >= 2);
  return { exact, prefixable };
}

function matchSingleToken(card: InventoryCard, token: string): number {
  const normTok = normalizeSearchText(token);
  const rawTok = rawNormalize(token);
  if (!normTok) {
    const rawMatched = [card.name, card.alias, card.id].some(field => rawNormalize(field).includes(rawTok));
    return rawMatched ? 2 : -1;
  }

  const nameNorm = normalizeSearchText(card.name);
  const aliasNorm = normalizeSearchText(card.alias);
  const idNorm = normalizeSearchText(card.id);
  const shortNorm = normalizeSearchText(shortCardId(card.id));

  if (idNorm === normTok || shortNorm === normTok || nameNorm === normTok || (aliasNorm && aliasNorm === normTok)) {
    return 0;
  }
  if (nameNorm.startsWith(normTok) || (aliasNorm && aliasNorm.startsWith(normTok))) {
    return 1;
  }
  if (nameNorm.includes(normTok) || (aliasNorm && aliasNorm.includes(normTok))) {
    return 2;
  }
  if (shortNorm.includes(normTok) || (normTok.length >= 2 && idNorm.includes(normTok))) {
    return 3;
  }

  const attrs = attributeTokensFor(card);
  if (attrs.exact.includes(normTok)) return 3;
  if (normTok.length >= 2 && attrs.prefixable.some(label => label.startsWith(normTok))) return 3;

  return -1;
}

export function matchCardQuery(card: InventoryCard, query: string): { matched: boolean; rank: number } {
  const tokens = tokenizeQuery(query);
  if (!tokens.length) return { matched: true, rank: 0 };

  let worstTier = 0;
  for (const token of tokens) {
    const tier = matchSingleToken(card, token);
    if (tier < 0) return { matched: false, rank: Infinity };
    if (tier > worstTier) worstTier = tier;
  }

  const fullNorm = normalizeSearchText(query);
  if (fullNorm) {
    const nameNorm = normalizeSearchText(card.name);
    const aliasNorm = normalizeSearchText(card.alias);
    const idNorm = normalizeSearchText(card.id);
    const shortNorm = normalizeSearchText(shortCardId(card.id));
    if (idNorm === fullNorm || shortNorm === fullNorm || nameNorm === fullNorm || (aliasNorm && aliasNorm === fullNorm)) {
      return { matched: true, rank: 0 };
    }
    if (nameNorm.startsWith(fullNorm) || (aliasNorm && aliasNorm.startsWith(fullNorm))) {
      return { matched: true, rank: 1 };
    }
  }
  return { matched: true, rank: Math.max(1, worstTier) };
}

export function filterAndSortCards<T extends InventoryCard>(
  cards: readonly T[],
  owned: Readonly<Record<string, Owned>>,
  filter: InventoryFilter,
): T[] {
  const hasQuery = tokenizeQuery(filter.query).length > 0;
  const sortMode = filter.sort ?? "default";
  const scored: { card: T; index: number; rank: number }[] = [];

  for (let index = 0; index < cards.length; index++) {
    const card = cards[index];
    if (filter.rarity && card.rarity !== filter.rarity) continue;
    if (filter.type && card.type !== filter.type) continue;
    if (filter.plan && card.plan !== filter.plan) continue;
    if (filter.status && Boolean(owned[card.id]) !== (filter.status === "owned")) continue;
    const match = matchCardQuery(card, filter.query);
    if (!match.matched) continue;
    scored.push({ card, index, rank: match.rank });
  }

  scored.sort((a, b) => {
    if (hasQuery && a.rank !== b.rank) return a.rank - b.rank;
    if (sortMode === "owned_first") {
      const ao = owned[a.card.id] ? 0 : 1;
      const bo = owned[b.card.id] ? 0 : 1;
      if (ao !== bo) return ao - bo;
    } else if (sortMode === "name") {
      const cmp = a.card.name.localeCompare(b.card.name, "ja");
      if (cmp !== 0) return cmp;
    }
    return a.index - b.index;
  });

  return scored.map(item => item.card);
}

export function orderedRarities(cards: readonly Pick<InventoryCard, "rarity">[]): string[] {
  return [...new Set(cards.map(c => c.rarity))].sort(
    (a, b) => (RARITY_ORDER[a] ?? 99) - (RARITY_ORDER[b] ?? 99) || a.localeCompare(b),
  );
}

export function orderedTypes(cards: readonly Pick<InventoryCard, "type">[]): string[] {
  return [...new Set(cards.map(c => c.type))].sort(
    (a, b) => (TYPE_ORDER[a] ?? 99) - (TYPE_ORDER[b] ?? 99) || a.localeCompare(b, "ja"),
  );
}

function charBigrams(text: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i < text.length - 1; i++) set.add(text.slice(i, i + 2));
  return set;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const item of a) if (b.has(item)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Identify cards with identical (exact or normalized) names or confusingly similar names
 * so the UI can highlight distinguishing attributes without requiring card images.
 */
export function detectConfusableCards(cards: readonly Pick<InventoryCard, "id" | "name">[]): Map<string, ConfusableInfo> {
  const norms = cards.map(c => ({
    id: c.id,
    norm: normalizeSearchText(c.name) || rawNormalize(c.name),
  }));
  const bigrams = norms.map(item => charBigrams(item.norm));

  const samePeers = new Map<string, Set<string>>();
  const similarPeers = new Map<string, Set<string>>();

  const link = (map: Map<string, Set<string>>, a: string, b: string) => {
    if (!map.has(a)) map.set(a, new Set());
    map.get(a)!.add(b);
  };

  for (let i = 0; i < norms.length; i++) {
    for (let j = i + 1; j < norms.length; j++) {
      const a = norms[i];
      const b = norms[j];
      if (!a.norm || !b.norm) continue;
      if (a.norm === b.norm) {
        link(samePeers, a.id, b.id);
        link(samePeers, b.id, a.id);
        continue;
      }
      if (a.norm.length >= 3 && b.norm.length >= 3) {
        const similar =
          a.norm.includes(b.norm) ||
          b.norm.includes(a.norm) ||
          a.norm.slice(0, 3) === b.norm.slice(0, 3) ||
          a.norm.slice(-3) === b.norm.slice(-3) ||
          jaccard(bigrams[i], bigrams[j]) >= 0.35;
        if (similar) {
          link(similarPeers, a.id, b.id);
          link(similarPeers, b.id, a.id);
        }
      }
    }
  }

  const result = new Map<string, ConfusableInfo>();
  for (const { id } of norms) {
    const same = samePeers.get(id);
    if (same?.size) {
      result.set(id, { kind: "same", peerIds: [...same] });
      continue;
    }
    const sim = similarPeers.get(id);
    if (sim?.size) {
      result.set(id, { kind: "similar", peerIds: [...sim] });
    }
  }
  return result;
}

/**
 * Extract up to 3 concise effect/role traits from card data so cards remain distinguishable
 * even without images or when attributes overlap.
 */
export function summarizeCardTraits(card: Pick<InventoryCard, "changes" | "modifiers">): string[] {
  const traits: string[] = [];
  const add = (label: string) => {
    if (!traits.includes(label)) traits.push(label);
  };

  for (const [, , values] of card.changes) {
    if (values.length >= 9) {
      if (values[1] > 0 || values[4] > 0 || values[7] > 0) add("SP率");
      if (values[0] > 0 || values[3] > 0 || values[6] > 0) add("SP終了");
      if (values[2] > 0 || values[5] > 0 || values[8] > 0) add("レッスン+");
    } else if (values.length === 6) {
      // Older personal masters store gain and SP rate only for each attribute.
      if (values[1] > 0 || values[3] > 0 || values[5] > 0) add("SP率");
      if (values[0] > 0 || values[2] > 0 || values[4] > 0) add("SP終了");
    } else if (values.length === 5) {
      if (values[1] > 0) add("SP補正");
      if (values[0] > 0) add("パラメータ");
      if (values[2] > 0) add("体力");
      if (values[4] > 0) add("H.I.F");
    }
  }

  for (const mod of card.modifiers) {
    const [, , action, , values] = mod;
    if (values[3] > 0) add("体力");
    if (action === "start" && (values[0] > 0 || values[1] > 0 || values[2] > 0)) add("初期値");
    if (action === "audition") add("試験後");
    if (action === "item" || action === "drink") add("獲得時");
    if (action === "shop" || action === "buy") add("相談");
    if (action === "change" || action === "delete" || action === "customize") add("カード操作");
  }

  return traits.slice(0, 3);
}

/**
 * Parse a user-typed Lv string (accepting full-width digits and surrounding spaces).
 * Returns an integer in [1, max], or null if invalid.
 */
export function parseLevelInput(raw: string, max: number): number | null {
  const normalized = raw.normalize("NFKC").trim();
  if (!/^\d+$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isInteger(value) || value < 1 || value > max) return null;
  return value;
}

export function updateExpandedCards(previous: ReadonlySet<string>, ids: string[], open: boolean) {
  const next = new Set(previous);
  for (const id of ids) {
    if (open) next.add(id);
    else next.delete(id);
  }
  return next;
}

export function pruneExpandedCards(previous: Set<string>, owned: Readonly<Record<string, unknown>>): Set<string> {
  for (const id of previous) {
    if (!Object.hasOwn(owned, id)) {
      const next = new Set<string>();
      for (const key of previous) if (Object.hasOwn(owned, key)) next.add(key);
      return next;
    }
  }
  return previous;
}

export function maxLevelFor(card: Pick<InventoryCard, "caps" | "max">, limitBreak?: number): number {
  return limitBreak == null ? card.max : card.caps[limitBreak];
}

export function quickLevelsFor(card: Pick<InventoryCard, "caps" | "max">, limitBreak?: number): number[] {
  const max = maxLevelFor(card, limitBreak);
  return [...new Set([1, ...card.caps.filter(lv => lv >= 1 && lv <= max)])].sort((a, b) => a - b);
}

export function stepLevel(current: number, delta: number, max: number): number {
  return Math.max(1, Math.min(max, current + delta));
}

export function applyLimitBreakChange(
  current: Owned,
  card: Pick<InventoryCard, "caps" | "max">,
  limitBreak: number | undefined,
): { next: Owned; adjusted: boolean } {
  const max = maxLevelFor(card, limitBreak);
  if (current.level > max) {
    return { next: { ...current, level: max, limitBreak }, adjusted: true };
  }
  return { next: { ...current, limitBreak }, adjusted: false };
}

export function typeTone(type: string): "vo" | "da" | "vi" | "assist" {
  if (type === "Vo") return "vo";
  if (type === "Da") return "da";
  if (type === "Vi") return "vi";
  return "assist";
}
