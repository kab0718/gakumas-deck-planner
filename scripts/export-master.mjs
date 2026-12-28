import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { readPersonal } from "./personal.mjs";

const root = resolve(import.meta.dirname,"..");
const data = readPersonal(resolve(root,".."));
data.images = {};
// Stable ordering for the approved snapshot, independent of the OS locale.
for (const rows of [data.cards,data.idols]) rows.sort((a,b) => a.id < b.id ? -1 : 1);
const json = JSON.stringify({format:"hif-device-1",data});
const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(json));
const hash = Buffer.from(digest).toString("hex");
const path = resolve(root,".local","device-"+hash+".json");
mkdirSync(resolve(root,".local"),{recursive:true,mode:0o700});
writeFileSync(path,json,{mode:0o600});
console.log(data.version,data.cards.length,data.idols.length,path);
