import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { readPersonal } from "../scripts/personal.mjs";
import { prepare, research } from "../scripts/master.mjs";
import { verify } from "../src/master.ts";
import { readLegacy } from "../src/device.ts";
import { installPersonal } from "../src/catalog.ts";
import { initialProfile, validate } from "../src/profile.ts";
const root = resolve(import.meta.dirname,"../..");
test("端末用マスターの版と全内容を保存前に照合する", {skip:!existsSync(resolve(root,"gakumas-research"))}, async () => {
  const data = readPersonal(root);
  data.images = {};
  for (const rows of [data.cards,data.idols]) rows.sort((a,b)=>a.id < b.id ? -1:1);
  const raw = JSON.stringify({format:"hif-device-1",data});
  const {meta}=prepare(research());
  const backup={version:meta.version,device:raw,saved:null,base:null};
  for (const device of [raw.slice(1),raw.replace(data.version,"other"),raw.replace(data.cards[0].id,"unknown")])
    await assert.rejects(readLegacy(meta,{...backup,device}));
  for (const saved of ['{"masterVersion":"other"}',"{broken"])
    await assert.rejects(readLegacy(meta,{...backup,saved}));
  await assert.rejects(readLegacy(meta,{...backup,base:"{}"}));
  const restored=await verify({meta,raw});
  installPersonal(restored);
  const profile = initialProfile();
  profile.owned[restored.cards[0].id]={level:1};
  validate(profile);
  assert.throws(()=>validate({...profile,owned:{A:{level:1}}}));
});
