import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {sampleServer} from "./server.mjs";
import {createApi} from "./data.mjs";
import {digest,imageReader} from "./images.mjs";
import {plan,publish} from "../scripts/private-images.mjs";

const revision="a".repeat(40),bucket="private-test";
// Signature-only transport stubs. No real card assets are bundled.
const jpeg=Buffer.from([255,216,255,1,255,217]);
const webp=Buffer.from("RIFF\x08\0\0\0WEBPVP8L","latin1");
function release(files,purpose="display",patch={}) {
  const sources={},grants={};
  for (const [id,bytes] of Object.entries(files)) {
    sources[id]={url:"https://example.org/"+id,bytes:bytes.length};
    grants[id]={revision,url:sources[id].url,evidence:"test",storage:true,display:true,match:false,
      sha256:digest(bytes),...patch};
  }
  return plan(revision,new Set(Object.keys(files)),sources,grants,id=>files[id],purpose);
}
function storage() {
  const objects=new Map();
  return {objects,async request({url,method,data,validateStatus}) {
    const {pathname,searchParams}=new URL(url);
    if (pathname.endsWith("/b/"+bucket)) return {data:{iamConfiguration:{
      uniformBucketLevelAccess:{enabled:true},publicAccessPrevention:"enforced"}}};
    if (method==="POST") {
      assert.equal(searchParams.get("ifGenerationMatch"),"0");
      const name=searchParams.get("name");
      assert.ok(!objects.has(name));
      objects.set(name,data);
      return {status:200};
    }
    const key=decodeURIComponent(pathname.split("/o/")[1]);
    if (objects.has(key)) return {status:200,data:objects.get(key)};
    if (validateStatus?.(404)) return {status:404};
    throw Error("Missing object");
  }};
}

test("only approved uses, sources and hashes reach a protected bucket",async()=>{
  for (const patch of [{storage:false},{display:false},{storage:"true"},{evidence:""},{url:"other"},{revision:"old"}])
    assert.equal(release({card:jpeg},"display",patch).objects.size,1);
  assert.equal(release({card:jpeg},"match").objects.size,1);
  assert.throws(()=>release({card:jpeg},"display",{sha256:"bad"}));
  assert.throws(()=>release({card:Buffer.from("<svg/>")}));
  await assert.rejects(publish({request:async()=>({data:{}})},bucket,release({card:jpeg})),/Private bucket/);
  const auth=storage(),match=release({card:jpeg},"match",{match:true,display:false});
  await publish(auth,bucket,match);
  assert.deepEqual(await imageReader(auth,bucket,revision,"match",match.hash).ids(),["card"]);
  await assert.rejects(imageReader(auth,bucket,revision,"display",match.hash).ids());
});

test("idempotent insert, replacement, removal, rollback and corruption checks",async()=>{
  const auth=storage();
  const read=r=>imageReader(auth,bucket,revision,"display",r.hash);
  const first=release({card:webp,idol:jpeg}),next=release({card:jpeg,idol:jpeg}),removed=release({idol:jpeg});
  assert.equal(await publish(auth,bucket,first),3);
  assert.equal(await publish(auth,bucket,first),0);
  assert.equal(await publish(auth,bucket,next),2);
  assert.equal((await read(next).read("card")).type,"image/jpeg");
  assert.equal(await publish(auth,bucket,removed),1);
  assert.equal(await read(removed).read("card"),undefined);
  assert.equal((await read(first).read("card")).type,"image/webp");
  auth.objects.set([...first.objects.keys()][0],jpeg);
  await assert.rejects(read(first).read("card"),/Invalid private object/);
});

test("owner-only no-store images, version and master allowlist, unavailable after logout",async t=>{
  const raw=JSON.stringify({format:"hif-device-1",data:{version:revision,images:{},
    cards:[{id:"card",max:5,caps:[1,2,3,4,5],changes:[],modifiers:[]}],
    idols:[{id:"idol",person:"Test",stats:{},training:[],awakening:[]}]}});
  const sha=digest(raw);
  const meta=JSON.stringify({version:revision,format:"hif-device-1",sha256:sha,counts:{cards:1,idols:1}});
  const db={collection:()=>({doc:()=>({get:async()=>({data:()=>({raw,meta})})})})};
  const auth=storage(),current=release({card:webp,idol:jpeg,other:jpeg});
  await publish(auth,bucket,current);
  const reader=imageReader(auth,bucket,revision,"display",current.hash);
  const api=createApi(db,auth,revision,sha,null,undefined,undefined,reader);
  const server=sampleServer(jwt=>jwt==="owner",api).listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const base="http://127.0.0.1:"+server.address().port+"/api/images/private/";
  const get=(id,jwt="owner",site="same-origin",version=revision)=>fetch(base+version+"/"+id,{
    headers:{"X-Goog-IAP-JWT-Assertion":jwt,"Sec-Fetch-Site":site}});
  assert.deepEqual(await (await get("index.json")).json(),["card","idol"]);
  assert.equal((await get("other")).status,404);
  assert.equal((await get("card","owner","same-origin","b".repeat(40))).status,404);
  assert.equal((await get("card","owner","cross-site")).status,403);
  const response=await get("card");
  assert.equal(response.headers.get("content-type"),"image/webp");
  assert.equal(response.headers.get("cache-control"),"private, no-store");
  assert.equal(response.headers.get("cross-origin-resource-policy"),"same-origin");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),webp);
  for (const token of ["","other"]) assert.equal((await get("card",token)).status,403);
  auth.objects.clear();
  assert.equal((await get("card")).status,503);
});
