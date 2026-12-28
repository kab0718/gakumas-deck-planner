import { validKnowledge, type Knowledge } from "./knowledge.ts";

// Immutable entries are committed before a profile can refer to them. A failed
// profile write leaves the previous entry addressable, even during JSON restore.
function transaction(key: string, mode: "get" | "add" | "delete" | "prune", value?: Knowledge, keep?:Set<string>, sample=false): Promise<Knowledge | undefined> {
  return new Promise((resolve,reject) => {
    const open = indexedDB.open("gakumas.hif",1);
    open.onupgradeneeded = () => open.result.createObjectStore("knowledge");
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(Error("IndexedDB blocked"));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("knowledge", mode === "get" ? "readonly" : "readwrite");
      const store = tx.objectStore("knowledge");
      const read = mode === "get" ? store.get(key) : undefined;
      if (mode === "add" && value) store.add(value,key);
      if (mode === "delete") store.delete(key);
      if (mode==="prune" && keep) {
        const scan=store.openCursor();
        scan.onsuccess=()=>{
          const cursor=scan.result;
          if (!cursor) return;
          if (belongsToCache(cursor.value?.master,sample) && !keep.has(String(cursor.key))) cursor.delete();
          cursor.continue();
        };
      }
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve(read?.result);
      db.close();
    };
  });
}

export async function cacheEdition(data: Knowledge) {
  if (!validKnowledge(data)) throw Error("攻略情報の形式またはマスター版が不正です。");
  const key = crypto.randomUUID();
  await transaction(key,"add",{ master:data.master, version:data.version, rules:data.rules });
  return key;
}

export async function cachedEdition(key: string) {
  const data = await transaction(key,"get");
  if (!data || !validKnowledge(data)) throw Error("登録済みの攻略情報を復元できません。");
  return data;
}

export async function deleteEdition(key: string) {
  await transaction(key,"delete");
}

export function belongsToCache(master:unknown,sample:boolean) {
  return typeof master==="string" && (sample ? master==="hif-test-1" : /^[a-f0-9]{40}$/.test(master));
}

export async function pruneEditions(keep:Set<string>,sample=false) {
  await transaction("","prune",undefined,keep,sample);
}
