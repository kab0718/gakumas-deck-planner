import { Firestore } from "@google-cloud/firestore";
export { repository } from "./repository.ts";

export function connect() {
  if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8787")
    throw Error("試験用Firestoreだけを指定してください。");
  return new Firestore({projectId:"demo-gakumas",ignoreUndefinedProperties:true});
}
