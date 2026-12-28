import { verify, type Manifest } from "./master.ts";
import type { Profile } from "./profile.ts";
import type { Snapshot } from "./sync.ts";

export const deviceKey="gakumas.hif.device.v1";
export const legacySync=(version:string)=>"gakumas.hif.rehearsal."+version;
export type Migration={version:string;saved:string|null;base:string|null;device:string|null;checked?:boolean};

export async function readLegacy(meta:Manifest,backup:Migration) {
  if (backup.device!==null) await verify({meta,raw:backup.device});
  let profile:Profile|undefined, sync:Snapshot|undefined;
  if (backup.saved!==null) {
    profile=JSON.parse(backup.saved) as Profile;
    if (profile.masterVersion!==meta.version) throw Error("旧端末のマスター版が異なります。");
    if (backup.base!==null) {
      sync=JSON.parse(backup.base);
      if (!sync || typeof sync!=="object" || Array.isArray(sync)) throw Error("同期状態が不正です。");
    }
  } else if (backup.base!==null) throw Error("同期元の手持ちがありません。");
  return {profile,sync};
}
