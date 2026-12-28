import { readPersonal } from "./personal.mjs";
import { resolve } from "node:path";
import { cards, installPersonal, idols } from "../src/catalog.ts";
import { initialProfile, toInput } from "../src/profile.ts";
import { defaults } from "../src/scenario.ts";
import { search } from "../src/planner.ts";
import assert from "node:assert/strict";

installPersonal(readPersonal(resolve(import.meta.dirname,"../..")));
const profile = initialProfile();
const idol = idols.find(i => i.plan === "logic");
profile.lastSelection.idolId = idol.id;
profile.idolStates[idol.id] = { training: 6, awakening: 3 };
profile.owned = Object.fromEntries(cards.map(c => [c.id,{level:c.max}]));
const scenario = {
  ...defaults,
  events: true,
  counts: {
    ...defaults.counts,
    audition: 3, item: 4, drink: 4, delete: 2, change: 1, customize: 2, shop: 2, buy: 2,
    activity: 3, present: 3, school: 2, normalLesson: 2, spDeck20: 2, cardGet: 12, cardUpgrade: 4,
  },
};
const cases = [
  { mode: "sp-qualifier", goal: "qualifier_stable", useScenario: false },
  { mode: "sp-final", goal: "final_high", useScenario: false },
  { mode: "scenario-qualifier", goal: "qualifier_stable", useScenario: true },
  { mode: "scenario-final", goal: "final_high", useScenario: true },
];
for (const { mode, goal, useScenario } of cases) {
  const input = { ...toInput(profile), goal };
  if (useScenario) input.scenario = scenario;
  const reference = search(input);
  assert.ok(reference.decks.length === 3);
  const runs = Array.from({length:20}, () => {
    const start = performance.now();
    const result = search(input);
    const ms = performance.now()-start;
    assert.deepEqual(result,reference);
    return ms;
  }).sort((a,b)=>a-b);
  console.log({mode, owned:cards.length, plan:idol.plan, combinations:reference.count,
    medianMs:Math.round((runs[9]+runs[10])/2), p95Ms:Math.round(runs[18]), maxMs:Math.round(runs[19])});
}
