import type { Profile } from "./profile.ts";
import type { Snapshot } from "./sync.ts";

export function sameProfileData(a: Profile, b: Profile) {
  return JSON.stringify({ ...a, knowledgeKey: undefined }) ===
    JSON.stringify({ ...b, knowledgeKey: undefined });
}

export function createProfileCommitter(hooks: {
  getLatest: () => Profile;
  setLatest: (next: Profile) => void;
  persist: (profile?: Profile, sync?: Snapshot | null) => Promise<void>;
}) {
  let queue = Promise.resolve();
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task);
    queue = next.then(() => {}, () => {});
    return next;
  }

  return {
    whenIdle() {
      return queue;
    },
    syncBase(base: Snapshot | null) {
      return enqueue(() => hooks.persist(undefined, base));
    },
    edit(next: Profile) {
      const key = hooks.getLatest().knowledgeKey;
      const merged: Profile = next.knowledgeKey === key ? next : { ...next, knowledgeKey: key };
      hooks.setLatest(merged);
      const committed = enqueue(async () => {
        if (hooks.getLatest() !== merged) return false;
        await hooks.persist(merged);
        return hooks.getLatest() === merged;
      });
      return { profile: merged, committed };
    },
    sync(before: Profile, next: Profile, base: Snapshot) {
      return enqueue(async () => {
        const current = hooks.getLatest();
        if (!sameProfileData(current, before)) throw Error("保存中に入力が変わりました。");
        const merged: Profile = { ...next, knowledgeKey: current.knowledgeKey };
        await hooks.persist(merged, base);
        if (hooks.getLatest() !== current) throw Error("保存中に入力が変わりました。");
        hooks.setLatest(merged);
        return merged;
      });
    },
    edition(expected: Profile, knowledgeKey: string | undefined, restore: boolean, restored?: Profile, keep = false) {
      return enqueue(async () => {
        const current = hooks.getLatest();
        if (restore ? current !== expected : current.knowledgeKey !== expected.knowledgeKey)
          throw Error("保存内容が変更されました。最新の状態を確認してください。");
        const key = keep ? current.knowledgeKey : knowledgeKey;
        const updated: Profile = { ...(restore ? restored! : current), knowledgeKey: key };
        await hooks.persist(updated, restore ? null : undefined);
        if (hooks.getLatest() !== current) throw Error("保存中に入力が変わりました。");
        hooks.setLatest(updated);
        return { previousKey: current.knowledgeKey, updated };
      });
    },
  };
}
