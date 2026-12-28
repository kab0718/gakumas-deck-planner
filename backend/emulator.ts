import { Firestore } from "@google-cloud/firestore";
import { empty, type Records, type Repository } from "./knowledge.ts";

export function connect() {
  if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8787")
    throw Error("試験用Firestoreだけを指定してください。");
  return new Firestore({projectId:"demo-gakumas",ignoreUndefinedProperties:true});
}

const tables = ["sources","runs","updates","editions"] as const;
export function repository(db:Firestore, collection="rehearsal"):Repository {
  const root=db.collection(collection);
  const snapshots=new WeakMap<Records,{generation:number; previous:Records}>();
  return {
    async load(revision) {
      const ref=root.doc(revision);
      const data=empty();
      const generation=await db.runTransaction(async tx=>{
        const meta=await tx.get(ref);
        data.sequence=meta.get("sequence") ?? 0;
        for (const key of tables) {
          const rows=await tx.get(ref.collection(key).orderBy("id","desc"));
          Object.assign(data,{[key]:rows.docs.map(row=>row.data())});
        }
        return meta.get("generation") ?? 0;
      });
      snapshots.set(data,{generation,previous:structuredClone(data)});
      return data;
    },
    async save(revision,data) {
      const ref=root.doc(revision);
      const snapshot=snapshots.get(data);
      if (!snapshot) throw Error("保存前に対象版を取得してください。");
      await db.runTransaction(async tx=>{
        const meta=await tx.get(ref);
        if ((meta.get("generation") ?? 0)!==snapshot.generation) throw Error("試験用DBが変更されました。");
        for (const key of tables) {
          const old=new Map(snapshot.previous[key].map(row=>[row.id,row]));
          for (const row of data[key]) {
            if (JSON.stringify(row)!==JSON.stringify(old.get(row.id)))
              tx.set(ref.collection(key).doc(String(row.id)),row);
            old.delete(row.id);
          }
          for (const id of old.keys()) tx.delete(ref.collection(key).doc(String(id)));
        }
        tx.set(ref,{revision,sequence:data.sequence,generation:snapshot.generation+1,
          current:data.editions[0]?.id ?? 0},{merge:true});
      });
      snapshots.set(data,{generation:snapshot.generation+1,previous:structuredClone(data)});
    },
  };
}
