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
const scenario = { ...defaults, events:true, counts:{...defaults.counts,item:3,shop:1,audition:2,drink:4} };
for (const mode of ["sp","scenario"]) {
  const input = toInput(profile);
  if (mode === "scenario") input.scenario = scenario;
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
