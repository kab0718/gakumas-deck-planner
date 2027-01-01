export type Requirement = {
  cardId: string; slot: "owned" | "helper"; minLevel: number; minLimitBreak?: number;
};
export const producerFields = ["authorPLv","minPLv","unlockKind","unlockName","rentalPLv","targetMaster"] as const;
export type ProducerConditions = {
  authorPLv?: number; minPLv?: number; rentalPLv?: number;
  unlockKind?: "skill" | "drink"; unlockName?: string; targetMaster?: string;
};
export function validProducer(r: ProducerConditions) {
  if (!r || typeof r!=="object" || Array.isArray(r)) return false;
  const level = (n: unknown) => typeof n==="number" && Number.isSafeInteger(n) && n>0;
  const name = (s: unknown) => typeof s==="string" && !!s.trim() && s.length<=100;
  if (r.authorPLv!==undefined && !level(r.authorPLv)) return false;
  if (r.minPLv===undefined)
    return [r.unlockKind,r.unlockName,r.rentalPLv,r.targetMaster].every(v=>v===undefined);
  return level(r.minPLv) && name(r.targetMaster) &&
    ((r.unlockKind===undefined && r.unlockName===undefined) ||
      ((r.unlockKind==="skill" || r.unlockKind==="drink") && name(r.unlockName))) &&
    (r.rentalPLv===undefined || (r.unlockKind==="skill" && level(r.rentalPLv) && r.rentalPLv<r.minPLv));
}

export type Conditions = Requirement & ProducerConditions & {
  idolId?: string; minAwakening?: number; minTraining?: number; partner?: Requirement;
};

type Lookup = {
  card: (id: string) => { max: number; plan: string } | undefined;
  idol: (id: string) => { plan: string; trainingMax: number; awakeningMax: number } | undefined;
};
export function validConditions(r: Conditions & {planId: string}, lookup: Lookup) {
  if (!validProducer(r) || !["sense","logic","anomaly","any"].includes(r.planId) ||
      (r.planId==="any" && r.idolId!==undefined)) return false;
  const within = (n: number | undefined, max: number) =>
    n === undefined || (Number.isInteger(n) && n >= 0 && n <= max);
  const valid = (item: Requirement) => {
    const card = item && lookup.card(item.cardId);
    return !!card && (card.plan === "any" || card.plan === r.planId) &&
      ["owned","helper"].includes(item.slot) && Number.isInteger(item.minLevel) &&
      item.minLevel >= 1 && item.minLevel <= card.max && within(item.minLimitBreak,4);
  };
  const idol = r.idolId === undefined ? undefined : lookup.idol(r.idolId);
  return (r.idolId === undefined || idol?.plan === r.planId) &&
    within(r.minAwakening,idol?.awakeningMax ?? 4) && within(r.minTraining,idol?.trainingMax ?? 7) &&
    valid(r) && (r.partner === undefined || (valid(r.partner) && r.partner.cardId !== r.cardId &&
      !(r.partner.slot === "helper" && r.slot === "helper")));
}
