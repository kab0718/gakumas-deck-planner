export type Requirement = {
  cardId: string; slot: "owned" | "helper"; minLevel: number; minLimitBreak?: number;
};
export type Conditions = Requirement & {
  idolId?: string; minAwakening?: number; minTraining?: number; partner?: Requirement;
};

type Lookup = {
  card: (id: string) => { max: number; plan: string } | undefined;
  idol: (id: string) => { plan: string; trainingMax: number; awakeningMax: number } | undefined;
};
export function validConditions(r: Conditions & {planId: string}, lookup: Lookup) {
  if (!["sense","logic","anomaly","any"].includes(r.planId) ||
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
