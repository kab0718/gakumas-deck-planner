import type { Firestore } from "@google-cloud/firestore";
import type { Bundle } from "../src/master.ts";
import { verify } from "../src/master.ts";

export function masterStore(db:Firestore, name="gameMasters") {
  const root=db.collection(name);
  const active=async()=> (await root.doc("active").get()).data();
  async function body(version:string) {
    const ref=root.doc(version);
    const meta=(await ref.get()).data();
    if (!meta) return;
    async function rows(table:string) {
      const snapshot=await ref.collection(table).get();
      return snapshot.docs.map(d=>d.get("device")).filter(Boolean).sort();
    }
    const [cards,idols]=await Promise.all([rows("cards"),rows("idols")]);
    const raw=JSON.stringify({format:meta.format,data:{version,date:meta.date,
      cards:cards.map(s=>JSON.parse(s)),idols:idols.map(s=>JSON.parse(s)),images:{}}});
    await verify({meta,raw} as Bundle);
    return raw;
  }
  return {active,body};
}

export function masterHandler(store:Pick<ReturnType<typeof masterStore>,"active"|"body">) {
  return async (req:Request)=>{
    const url=new URL(req.url), h=req.headers;
    if (req.method!=="GET" || h.get("X-Gakumas")!=="local" ||
        ![null,"same-origin"].includes(h.get("Sec-Fetch-Site")) ||
        (h.has("Origin") && h.get("Origin")!==url.origin)) return new Response(null,{status:403});
    const key=url.pathname.slice("/api/master/".length);
    const content=key==="active" ? JSON.stringify(await store.active()) :
      /^[a-f0-9]{40}$/.test(key) ? await store.body(key) : undefined;
    return content ? new Response(content,{headers:{"Cache-Control":"no-store","Content-Type":"application/json"}})
      : new Response(null,{status:404});
  };
}
