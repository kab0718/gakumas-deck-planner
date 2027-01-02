// Local only. The source ledger and permission evidence stay outside the build.
import {readFileSync,readdirSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {prepare,research} from "./master.mjs";
import {MAX_OBJECT_BYTES,digest,imageType,objectUrl,validBucket,validId} from "../cloud/images.mjs";

const isPlainObject=value=>Boolean(value) && typeof value==="object" && !Array.isArray(value);

export function findImageFile(entries,id) {
  if (!validId(id)) return;
  const prefix=id+".";
  const matches=entries.filter(e=>e.isFile() && e.name.startsWith(prefix) &&
    /^(webp|jpe?g)$/i.test(e.name.slice(prefix.length)));
  return matches.length===1 ? matches[0].name : undefined;
}

export function plan(revision,ids,sources,permissions,files,purpose) {
  if (typeof revision!=="string" || !/^[a-f0-9]{40}$/.test(revision) || !["display","match"].includes(purpose))
    throw Error("Invalid image scope");
  if (!isPlainObject(sources) || !isPlainObject(permissions))
    throw Error("Invalid image metadata");
  const prefix=purpose+"/"+revision+"/";
  const objects=new Map(), images=Object.create(null);
  for (const id of Object.keys(sources).sort()) {
    const grant=Object.hasOwn(permissions,id) ? permissions[id] : undefined;
    const source=sources[id];
    if (!validId(id) || !ids.has(id) || !isPlainObject(source) || !isPlainObject(grant) ||
        grant.storage!==true || grant[purpose]!==true ||
        grant.revision!==revision || typeof source.url!=="string" || !source.url.trim() ||
        grant.url!==source.url || typeof grant.evidence!=="string" || !grant.evidence.trim()) continue;
    const raw=files(id);
    const bytes=Buffer.isBuffer(raw) ? raw :
      raw instanceof Uint8Array ? Buffer.from(raw.buffer,raw.byteOffset,raw.byteLength) : undefined;
    if (!bytes || bytes.length!==source.bytes || !imageType(bytes) || grant.sha256!==digest(bytes))
      throw Error("画像の内容または許可記録が一致しません "+id);
    images[id]=grant.sha256;
    objects.set(prefix+id+"/"+grant.sha256,bytes);
  }
  const manifest=Buffer.from(JSON.stringify({revision,purpose,images}));
  if (manifest.length>MAX_OBJECT_BYTES) throw Error("Manifest exceeds maximum size");
  const hash=digest(manifest);
  objects.set(prefix+hash+".json",manifest);
  return {hash,objects};
}

// Publish the pinned index last. A failed upload never changes a running service.
export async function publish(auth,bucket,release) {
  if (!validBucket(bucket)) throw Error("Invalid bucket");
  const {data}=await auth.request({url:"https://storage.googleapis.com/storage/v1/b/"+bucket,
    timeout:5000,redirect:"error"});
  if (data.iamConfiguration?.publicAccessPrevention!=="enforced" ||
      data.iamConfiguration?.uniformBucketLevelAccess?.enabled!==true) throw Error("Private bucket required");
  let added=0;
  for (const [key,bytes] of release.objects) {
    const existing=await auth.request({url:objectUrl(bucket,key),responseType:"arraybuffer",
      maxContentLength:MAX_OBJECT_BYTES,timeout:5000,redirect:"error",
      validateStatus:status=>status===200 || status===404});
    if (existing.status===200) {
      if (!Buffer.from(existing.data).equals(bytes)) throw Error("Stored object mismatch");
      continue;
    }
    if (existing.status!==404) throw Error("Object lookup failed");
    await auth.request({method:"POST",url:"https://storage.googleapis.com/upload/storage/v1/b/"+bucket+
      "/o?uploadType=media&ifGenerationMatch=0&name="+encodeURIComponent(key),
      headers:{"Content-Type":"application/octet-stream"},data:bytes,timeout:15000,redirect:"error",retry:false});
    added++;
  }
  return added;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [purpose="display",policyFile,flag,expected,...extra]=process.argv.slice(2);
  const root=new URL("../../gakumas-personal/",import.meta.url);
  const sources=JSON.parse(readFileSync(new URL("sources.json",root)));
  const permissions=policyFile ? JSON.parse(readFileSync(policyFile)) : {};
  const {meta,raw}=prepare(research());
  const {cards,idols}=JSON.parse(raw).data;
  const ids=new Set([...cards,...idols].map(item=>item.id));
  const entries=readdirSync(new URL("images/",root),{withFileTypes:true});
  const files=id=>{
    const match=findImageFile(entries,id);
    if (match) return readFileSync(new URL("images/"+match,root));
  };
  const release=plan(meta.version,ids,sources,permissions,files,purpose);
  const bucket=process.env.PRIVATE_IMAGE_BUCKET;
  console.log({purpose,bucket,revision:meta.version,total:Object.keys(sources).length,
    eligible:release.objects.size-1,manifest:release.hash});
  if (flag) {
    if (flag!=="--apply" || expected!==release.hash || extra.length) throw Error("確認した版を指定してください");
    const {GoogleAuth}=await import("google-auth-library");
    const auth=new GoogleAuth({scopes:["https://www.googleapis.com/auth/devstorage.read_write"]});
    console.log({added:await publish(auth,bucket,release)});
  }
}
