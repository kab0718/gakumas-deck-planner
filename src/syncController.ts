import { validate, type Profile } from "./profile.ts";
import { merge, reconcile, same, values, type Change, type Conflict, type Snapshot } from "./sync.ts";

export type SyncPhase = "off" | "review" | "waiting" | "syncing" | "synced" | "conflict" | "error";

export type SyncReview = {
  fingerprint: string;
  remote: Snapshot;
  diff: ReturnType<typeof reconcile>;
};

export type SyncChoice = { item: Conflict; useLocal: boolean };

export type SyncState = {
  base?: Snapshot;
  phase: SyncPhase;
  busy: boolean;
  review?: SyncReview;
  staleReview?: boolean;
  lastSyncedAt?: number;
  knowledgeKept?: boolean;
  errorMessage?: string;
  notice?: string;
};

export type SyncDeps = {
  getProfile: () => Profile;
  isLocalReady: () => boolean;
  waitLocalIdle: () => Promise<void>;
  initialBase?: Snapshot;
  exchange: (changes?: Change[]) => Promise<Snapshot>;
  commitProfile: (before: Profile, next: Profile, base: Snapshot) => Promise<Profile>;
  persistBase: (base: Snapshot | null) => Promise<void>;
  onSynced?: () => Promise<void>;
  onState: (state: SyncState) => void;
  now?: () => number;
  debounceMs?: number;
};

export function syncFingerprint(profile: Profile) {
  return JSON.stringify(values(profile));
}

function buildPartialBase(base: Snapshot | undefined, send: Change[], saved: Snapshot): Snapshot {
  const partial: Snapshot = { ...(base ?? {}) };
  for (const { key } of send) {
    if (saved[key]) partial[key] = saved[key];
    else delete partial[key];
  }
  return partial;
}

export function createSyncController(deps: SyncDeps) {
  const now = deps.now ?? (() => Date.now());
  const debounceMs = deps.debounceMs ?? 450;

  let closed = false;
  let running = false;
  let pendingRetry = false;
  let reconfirmAfterRetry = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastScheduledFp: string | undefined;
  let inFlightFingerprint: string | undefined;
  let syncedFingerprint: string | undefined;
  let base: Snapshot | undefined = deps.initialBase;
  let state: SyncState = {
    base,
    phase: base ? "waiting" : "off",
    busy: false,
  };

  function emit(patch?: Partial<SyncState>) {
    if (closed) return;
    if (patch) state = { ...state, ...patch };
    deps.onState(state);
  }

  function clearTimer() {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    lastScheduledFp = undefined;
  }

  function scheduleSync(fp: string) {
    if (closed || !base || !deps.isLocalReady()) return;
    if (running) {
      pendingRetry = true;
      return;
    }
    if (timer !== undefined && lastScheduledFp === fp) return;
    clearTimer();
    lastScheduledFp = fp;
    emit({ phase: "waiting", errorMessage: undefined, notice: undefined });
    timer = setTimeout(() => {
      timer = undefined;
      lastScheduledFp = undefined;
      void sync();
    }, debounceMs);
  }

  async function sync(accepted?: SyncReview, choice?: SyncChoice): Promise<void> {
    if (closed || !deps.isLocalReady()) return;
    if (running) {
      if (!accepted && !choice) pendingRetry = true;
      return;
    }
    clearTimer();
    running = true;
    pendingRetry = false;

    let nextAccepted = accepted;
    let nextChoice = choice;
    let runOnSynced = false;

    try {
      for (let attempt = 0; attempt < 8; attempt++) {
        if (closed || !deps.isLocalReady()) break;

        emit({
          phase: "syncing",
          busy: true,
          errorMessage: undefined,
          notice: undefined,
          knowledgeKept: false,
        });

        await deps.waitLocalIdle();
        if (closed || !deps.isLocalReady()) {
          emit({ phase: base ? "waiting" : "off", busy: false });
          return;
        }

        const startProfile = deps.getProfile();
        const startFp = syncFingerprint(startProfile);
        inFlightFingerprint = startFp;

        // If an explicit confirmation or conflict choice became outdated before sending,
        // never submit stale data; re-fetch and ask the user to re-confirm.
        if (nextAccepted && nextAccepted.fingerprint !== startFp) {
          nextAccepted = undefined;
          nextChoice = undefined;
          if (!base) reconfirmAfterRetry = true;
        }

        const remote = nextAccepted ? nextAccepted.remote : await deps.exchange();
        if (closed) return;

        const afterGet = deps.getProfile();
        const afterGetFp = syncFingerprint(afterGet);

        // Synced fields changed while GET was in flight: re-reconcile with latest values.
        // Non-synced changes (e.g. lastSelection) keep the same fingerprint and continue cleanly.
        if (afterGetFp !== startFp) {
          if (!base && nextAccepted) reconfirmAfterRetry = true;
          nextAccepted = undefined;
          nextChoice = undefined;
          pendingRetry = true;
        } else {
          const diff = reconcile(afterGet, base ?? {}, remote);

          if (!nextAccepted && !base) {
            const staleNotice = reconfirmAfterRetry
              ? "入力が変更されたため、最新の差分で再確認してください。"
              : undefined;
            reconfirmAfterRetry = false;
            emit({
              base,
              phase: "review",
              busy: false,
              review: { fingerprint: afterGetFp, remote, diff },
              staleReview: !!staleNotice,
              notice: staleNotice,
            });
            return;
          }

          const send = [...diff.send];
          const receive = { ...diff.receive };
          const { conflicts } = diff;
          let resolvedKey: string | undefined;

          if (nextChoice) {
            const matching = conflicts.find(
              c =>
                c.key === nextChoice!.item.key &&
                c.remote.version === nextChoice!.item.remote.version &&
                same(c.local, nextChoice!.item.local) &&
                same(c.remote.value, nextChoice!.item.remote.value),
            );
            if (!matching) {
              // Conflict changed on remote or local; re-check without sending stale choice.
              nextAccepted = undefined;
              nextChoice = undefined;
              pendingRetry = true;
            } else {
              resolvedKey = matching.key;
              if (nextChoice.useLocal) {
                send.push({ key: matching.key, value: matching.local, base: matching.remote.version });
              } else {
                receive[matching.key] = matching.remote.value;
              }
            }
          }

          if (!pendingRetry) {
            validate(merge(afterGet, receive));
            const saved = send.length ? await deps.exchange(send) : remote;
            if (closed) return;

            const afterPost = deps.getProfile();
            const afterPostFp = syncFingerprint(afterPost);

            // Synced fields changed while POST was in flight:
            // record sent keys in base so they are never sent twice, do not overwrite local edits, and retry.
            if (afterPostFp !== afterGetFp) {
              if (send.length) {
                const partial = buildPartialBase(base, send, saved);
                await deps.persistBase(partial);
                base = partial;
                emit({ base });
              } else if (!base) {
                reconfirmAfterRetry = true;
              }
              nextAccepted = undefined;
              nextChoice = undefined;
              pendingRetry = true;
            } else {
              const confirmed: Snapshot = { ...remote };
              for (const { key } of send) {
                if (saved[key]) confirmed[key] = saved[key];
                else delete confirmed[key];
              }
              const pending = conflicts.filter(c => c.key !== resolvedKey);
              for (const { key } of pending) {
                if (base?.[key]) confirmed[key] = base[key];
                else delete confirmed[key];
              }

              const needsProfileCommit = !base || Object.keys(receive).length > 0;
              let resultProfile = afterPost;

              if (needsProfileCommit) {
                const nextProfile = merge(afterPost, receive);
                validate(nextProfile);
                try {
                  resultProfile = await deps.commitProfile(afterPost, nextProfile, confirmed);
                } catch (commitErr) {
                  const concurrent =
                    deps.getProfile() !== afterPost ||
                    (commitErr instanceof Error && commitErr.message.includes("入力が変わりました"));
                  if (concurrent) {
                    if (send.length) {
                      const partial = buildPartialBase(base, send, saved);
                      await deps.persistBase(partial);
                      base = partial;
                      emit({ base });
                    } else if (!base) {
                      reconfirmAfterRetry = true;
                    }
                    nextAccepted = undefined;
                    nextChoice = undefined;
                    pendingRetry = true;
                  } else {
                    throw commitErr;
                  }
                }
              } else {
                await deps.persistBase(confirmed);
              }

              if (!pendingRetry) {
                base = confirmed;
                syncedFingerprint = syncFingerprint(resultProfile);
                reconfirmAfterRetry = false;
                const nextReview = pending.length
                  ? {
                      fingerprint: syncedFingerprint,
                      remote: saved,
                      diff: { send: [], receive: {}, conflicts: pending },
                    }
                  : undefined;

                emit({
                  base,
                  phase: pending.length ? "conflict" : "synced",
                  busy: false,
                  review: nextReview,
                  staleReview: false,
                  lastSyncedAt: pending.length ? state.lastSyncedAt : now(),
                  knowledgeKept: false,
                  errorMessage: undefined,
                });

                if (!pending.length && deps.onSynced) {
                  runOnSynced = true;
                }
              }
            }
          }
        }

        if (!pendingRetry) break;
        pendingRetry = false;
        runOnSynced = false;
        nextAccepted = undefined;
        nextChoice = undefined;
      }
    } catch {
      reconfirmAfterRetry = false;
      emit({
        base,
        phase: "error",
        busy: false,
        review: undefined,
        staleReview: false,
        errorMessage: "通信と同期先の版を確認して再試行してください。",
      });
    } finally {
      running = false;
      inFlightFingerprint = undefined;
      if (!closed && state.busy) {
        emit({ busy: false, phase: base ? "synced" : "off" });
      }
      if (!closed && pendingRetry) {
        pendingRetry = false;
        void sync();
      }
    }

    if (runOnSynced && !closed && deps.onSynced) {
      try {
        await deps.onSynced();
      } catch {
        if (!closed && state.phase === "synced") {
          emit({ knowledgeKept: true });
        }
      }
    }
  }

  async function stop() {
    if (closed || running) return;
    clearTimer();
    try {
      await deps.persistBase(null);
    } catch {
      emit({ errorMessage: "同期停止を保存できませんでした。" });
      return;
    }
    base = undefined;
    syncedFingerprint = undefined;
    reconfirmAfterRetry = false;
    emit({
      base: undefined,
      phase: "off",
      busy: false,
      review: undefined,
      staleReview: false,
      lastSyncedAt: undefined,
      knowledgeKept: false,
      errorMessage: undefined,
      notice: "同期を停止しました。この端末の入力は保持しています。",
    });
  }

  function cancelReview() {
    if (closed || running || base) return;
    reconfirmAfterRetry = false;
    emit({
      phase: "off",
      review: undefined,
      staleReview: false,
      notice: undefined,
      errorMessage: undefined,
    });
  }

  function notifyProfile(profile: Profile) {
    if (closed) return;
    const fp = syncFingerprint(profile);
    if (!base) {
      if (state.review && state.review.fingerprint !== fp) {
        emit({
          phase: "off",
          review: undefined,
          staleReview: true,
          notice: "入力が変更されたため、もう一度「初回差分を確認」を押してください。",
        });
      }
      return;
    }
    if (fp === syncedFingerprint) return;
    if (running && inFlightFingerprint !== undefined && fp === inFlightFingerprint) return;
    if (state.review && state.review.fingerprint !== fp) {
      emit({ review: undefined, staleReview: true });
    }
    scheduleSync(fp);
  }

  function checkRemote() {
    if (closed || !base || !deps.isLocalReady()) return;
    void sync();
  }

  function close() {
    closed = true;
    clearTimer();
  }

  return {
    getState: () => state,
    sync,
    stop,
    cancelReview,
    notifyProfile,
    checkRemote,
    close,
  };
}
