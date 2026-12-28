import type { Firestore } from "@google-cloud/firestore";
import type { Master } from "./knowledge.ts";
import { createSync } from "./syncCore.ts";
export { applyChanges, validChange } from "./syncCore.ts";

export function syncHandler(masters:Master[],db?:Firestore) {
  return createSync(masters,db,"local",headers=>headers.get("X-Gakumas")==="local");
}
