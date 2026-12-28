// Write only to a private directory: the second result contains local master IDs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readPersonal } from "./personal.mjs";
import { installPersonal, version } from "../src/catalog.ts";
import { decode, initialProfile, sample, toInput } from "../src/profile.ts";
import { validKnowledge } from "../src/knowledge.ts";
import { search } from "../src/planner.ts";

const root = resolve(process.argv[2] ?? resolve(import.meta.dirname,"../.."));
const read = path => JSON.parse(readFileSync(resolve(root,path),"utf8"));
const checks = {};
function record(name, profile, helper, lower) {
  const input = toInput(decode(JSON.stringify(profile)));
  const fixed = search(input);
  assert.equal(fixed.decks.length,3);
  const excluded = fixed.decks[0].helper.id;
  const cases = {
    fixed: input,
    level: {...input, helperPool: {...input.helperPool,[helper]: lower}},
    excluded: {...input, excludeHelpers: [excluded]},
    all: {...input, fixed: []},
  };
  checks[name] = { master: version, cases: {} };
  for (const [key, data] of Object.entries(cases)) {
    const result = search(data);
    assert.ok(result.count > 0);
    assert.deepEqual(search(structuredClone(data)),result);
    if (key === "excluded") assert.equal(result.count, fixed.count - 1);
    checks[name].cases[key] = { input: data, result };
  }
}
if (process.argv[3]) {
  const editions = JSON.parse(readFileSync(process.argv[3],"utf8"));
  for (const e of editions.filter(e => e.master_id === 1))
    assert.ok(validKnowledge({master: version, version: e.id, rules: e.rules}));
}
record("sample",sample(),"H1",30);
if (process.env.FIRESTORE_EMULATOR_HOST) {
  const {connect}=await import("../backend/emulator.ts");
  const {masterStore}=await import("../backend/master.ts");
  const {verify}=await import("../src/master.ts");
  const db=connect();
  try {
    const store=masterStore(db), meta=await store.active();
    installPersonal(await verify({meta,raw:await store.body(meta.version)}));
  } finally { await db.terminate(); }
} else installPersonal(readPersonal(root));
const r = read("gakumas-research/recent-results.json").results[0];
const p = initialProfile();
p.idolStates = {[r.id]: {training:r.training, awakening:r.awakening}};
p.owned = Object.fromEntries([...r.owned,r.ranking[1]].map(c => [c.id,{level:c.lv}]));
Object.assign(p.lastSelection,{idolId:r.id, fixed:r.owned.map(c => c.id), goal:r.goal});
record("personal",p,r.ranking[0].id,1);
console.log(JSON.stringify(checks,null,2));
