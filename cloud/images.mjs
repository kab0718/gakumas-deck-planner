import {createHash} from "node:crypto";

export const MAX_OBJECT_BYTES=512*1024;
export const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
const validHash=value=>typeof value==="string" && /^[a-f0-9]{64}$/.test(value);
export const validId=id=>typeof id==="string" && /^[a-z0-9][a-z0-9_-]{0,99}$/.test(id);
export const validBucket=bucket=>typeof bucket==="string" && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket);
export const objectUrl=(bucket,key)=>"https://storage.googleapis.com/storage/v1/b/"+bucket+"/o/"+encodeURIComponent(key)+"?alt=media";
export function imageType(bytes) {
  const buf=Buffer.isBuffer(bytes) ? bytes :
    bytes instanceof Uint8Array ? Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength) : undefined;
  if (!buf || buf.length>MAX_OBJECT_BYTES) return;
  if (buf.length>=16 && buf.toString("latin1",0,4)==="RIFF" &&
      buf.toString("latin1",8,12)==="WEBP" && buf.readUInt32LE(4)===buf.length-8 &&
      ["VP8 ","VP8L","VP8X"].includes(buf.toString("latin1",12,16))) return "image/webp";
  if (buf.length>=5 && buf[0]===255 && buf[1]===216 && buf[2]===255 &&
      buf.at(-2)===255 && buf.at(-1)===217) return "image/jpeg";
}

// The web service and worker use different IAM prefixes and pinned manifests.
export function imageReader(auth,bucket,revision,purpose,hash) {
  if (!validBucket(bucket) || typeof revision!=="string" || !/^[a-f0-9]{40}$/.test(revision) ||
      !["display","match"].includes(purpose) || !validHash(hash)) return;
  const prefix=purpose+"/"+revision+"/";
  async function get(key,expected) {
    const {data}=await auth.request({url:objectUrl(bucket,prefix+key),responseType:"arraybuffer",
      maxContentLength:MAX_OBJECT_BYTES,timeout:5000,redirect:"error",retry:false});
    const bytes=Buffer.from(data);
    if (bytes.length>MAX_OBJECT_BYTES || digest(bytes)!==expected) throw Error("Invalid private object");
    return bytes;
  }
  async function load() {
    const list=JSON.parse((await get(hash+".json",hash)).toString());
    if (!list || typeof list!=="object" || Array.isArray(list) ||
        list.revision!==revision || list.purpose!==purpose || !list.images || Array.isArray(list.images) ||
        typeof list.images!=="object" || !Object.entries(list.images).every(([id,h])=>validId(id) && validHash(h)))
      throw Error("Invalid private image manifest");
    return new Map(Object.entries(list.images));
  }
  let pending;
  const index=()=>pending ??= load().catch(error=>{pending=undefined;throw error;});
  return {
    ids:async()=>[...(await index()).keys()],
    async read(id) {
      const sha=(await index()).get(id);
      if (!sha) return;
      const bytes=await get(id+"/"+sha,sha);
      const type=imageType(bytes);
      if (!type) throw Error("Unsupported private image");
      return {bytes,type};
    },
  };
}
