import { useEffect, useRef, useState } from "react";
import { displayName, idolFor, personal, version } from "./catalog.ts";
import type { Profile } from "./profile.ts";
import type { Change, Conflict, Snapshot, Value } from "./sync.ts";
import {
  createSyncController,
  syncFingerprint,
  type SyncChoice,
  type SyncReview,
  type SyncState,
} from "./syncController.ts";
import { terminal } from "./terminal.ts";
import { Icon } from "./ui.tsx";

const cloud = import.meta.env.MODE === "cloud";
const endpoint = "/api/sync?master=" + encodeURIComponent(version);

async function exchange(changes?: Change[]): Promise<Snapshot> {
  const response = await fetch(endpoint, {
    headers: {
      ...(cloud ? { "X-Planner": "sync" } : { "X-Gakumas": "local" }),
      "Content-Type": "application/json",
    },
    method: changes ? "POST" : "GET",
    body: changes ? JSON.stringify(changes) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error("同期できません。");
  return response.json();
}

export function syncItemLabel(key: string) {
  if (key === "profile:producerLevel") return "PLv";
  const [kind, id] = key.split(":");
  if (kind === "card") return displayName(id);
  const idol = idolFor(id);
  return idol ? idol.person + "「" + idol.title + "」" : id;
}

export function syncValueLabel(v: Value) {
  if (!v) return "削除";
  if ("producerLevel" in v) return "PLv" + v.producerLevel;
  if ("level" in v) return "Lv" + v.level + "・" + (v.limitBreak ?? "未設定") + "凸";
  return "特訓" + (v.training ?? "未設定") + "・才能開花" + (v.awakening ?? "未設定");
}

function formatTime(ms: number) {
  return new Date(ms).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
}

export type SyncHandle = {
  enabled: boolean;
  state: SyncState;
  sync: (accepted?: SyncReview, choice?: SyncChoice) => Promise<void>;
  stop: () => Promise<void>;
  cancelReview: () => void;
};

export function useSync(options: {
  enabled: boolean;
  resetKey: number;
  profile: Profile;
  getLatest: () => Profile;
  isLocalReady: () => boolean;
  waitLocalIdle: () => Promise<void>;
  commitProfile: (before: Profile, next: Profile, base: Snapshot) => Promise<Profile>;
  persistBase: (base: Snapshot | null) => Promise<void>;
  onSynced?: () => Promise<void>;
}): SyncHandle {
  const { enabled, resetKey, profile } = options;
  const refs = useRef(options);
  refs.current = options;

  const [state, setState] = useState<SyncState>(() => {
    const base = enabled ? terminal()?.sync : undefined;
    return { base, phase: base ? "waiting" : "off", busy: false };
  });

  const controllerRef = useRef<ReturnType<typeof createSyncController> | undefined>(undefined);

  useEffect(() => {
    if (!enabled) {
      controllerRef.current?.close();
      controllerRef.current = undefined;
      setState({ base: undefined, phase: "off", busy: false });
      return;
    }

    const initialBase = terminal()?.sync;
    const controller = createSyncController({
      getProfile: () => refs.current.getLatest(),
      isLocalReady: () => refs.current.isLocalReady(),
      waitLocalIdle: () => refs.current.waitLocalIdle(),
      initialBase,
      exchange,
      commitProfile: (before, next, base) => refs.current.commitProfile(before, next, base),
      persistBase: base => refs.current.persistBase(base),
      onSynced: cloud ? () => refs.current.onSynced?.() ?? Promise.resolve() : undefined,
      onState: next => setState(next),
    });
    controllerRef.current = controller;
    setState(controller.getState());
    controller.notifyProfile(refs.current.getLatest());

    return () => {
      controller.close();
      if (controllerRef.current === controller) controllerRef.current = undefined;
    };
  }, [enabled, resetKey]);

  useEffect(() => {
    if (!enabled) return;
    controllerRef.current?.notifyProfile(profile);
  }, [enabled, profile, resetKey]);

  const activeBase = !!state.base;
  useEffect(() => {
    if (!enabled || !activeBase) return;
    const check = () => controllerRef.current?.checkRemote();
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
    return () => {
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
    };
  }, [enabled, activeBase]);

  return {
    enabled,
    state,
    sync: (accepted, choice) => controllerRef.current?.sync(accepted, choice) ?? Promise.resolve(),
    stop: () => controllerRef.current?.stop() ?? Promise.resolve(),
    cancelReview: () => controllerRef.current?.cancelReview(),
  };
}

export function SaveStatusBadge({
  locked,
  saveError,
  localSaving,
  localSaved,
  sync,
  onRetrySave,
  onOpenSettings,
}: {
  locked: boolean;
  saveError: string;
  localSaving: boolean;
  localSaved: boolean;
  sync: SyncHandle;
  onRetrySave: () => void;
  onOpenSettings: (section?: "sync" | "backup") => void;
}) {
  let tone: "ok" | "pending" | "warn" | "error" | "neutral" = "neutral";
  let icon: "check" | "device" | "cloud" | "cloudOff" | "sync" | "alert" = "device";
  let spin = false;
  let text = "この端末に自動保存";
  let action: { label: string; onClick: () => void } | undefined;

  if (locked) {
    tone = "error";
    icon = "alert";
    text = "自動保存を停止中";
    action = { label: "復元を開く", onClick: () => onOpenSettings("backup") };
  } else if (saveError) {
    tone = "error";
    icon = "alert";
    text = "未保存";
    action = { label: "再試行", onClick: onRetrySave };
  } else if (localSaving) {
    tone = "pending";
    icon = "sync";
    spin = true;
    text = "保存中…";
  } else if (!sync.enabled) {
    if (localSaved) {
      tone = "ok";
      icon = "check";
      text = "この端末に保存済み";
    } else {
      tone = "neutral";
      icon = "device";
      text = "この端末に自動保存";
    }
  } else {
    const { phase, lastSyncedAt } = sync.state;
    if (phase === "syncing") {
      tone = "pending";
      icon = "sync";
      spin = true;
      text = "同期中…";
    } else if (phase === "conflict") {
      tone = "warn";
      icon = "alert";
      text = "要確認・競合あり";
    } else if (phase === "review") {
      tone = "warn";
      icon = "alert";
      text = "端末に保存済み・同期確認待ち";
      action = { label: "確認する", onClick: () => onOpenSettings("sync") };
    } else if (phase === "error") {
      tone = "error";
      icon = "alert";
      text = "端末に保存済み・未同期";
      action = { label: "再試行", onClick: () => void sync.sync() };
    } else if (phase === "waiting") {
      tone = "pending";
      icon = "sync";
      text = "同期待ち";
    } else if (phase === "synced") {
      tone = "ok";
      icon = "cloud";
      text = (cloud ? "クラウド同期済み" : "同期済み（試験用）") +
        (lastSyncedAt ? " " + formatTime(lastSyncedAt) : "");
    } else {
      tone = "neutral";
      icon = "cloudOff";
      text = "端末に保存済み・同期オフ";
    }
  }

  return <span className="status-wrap">
    <span className={"status-pill tone-" + tone} role="status" aria-live="polite">
      <Icon name={icon} className={spin ? "spin" : undefined}/>
      <span>{text}</span>
    </span>
    {action && <button type="button" className="status-action" onClick={action.onClick}>{action.label}</button>}
  </span>;
}

function ConflictList({
  review,
  busy,
  onResolve,
}: {
  review: SyncReview;
  busy: boolean;
  onResolve: (choice: SyncChoice) => void;
}) {
  return <div className="conflict-list">
    {review.diff.conflicts.map(item => <div className="conflict-item" key={item.key}>
      <div className="conflict-target">
        <b>{syncItemLabel(item.key)}</b>
        <small>端末: {syncValueLabel(item.local)} ／ 同期先: {syncValueLabel(item.remote.value)}</small>
      </div>
      <div className="inline-actions">
        <button type="button" disabled={busy} onClick={() => onResolve({ item, useLocal: true })}>
          端末の値を使う（{syncValueLabel(item.local)}）
        </button>
        <button type="button" disabled={busy} onClick={() => onResolve({ item, useLocal: false })}>
          同期先の値を使う（{syncValueLabel(item.remote.value)}）
        </button>
      </div>
    </div>)}
  </div>;
}

export function SyncAlerts({
  profile,
  sync,
}: {
  profile: Profile;
  sync: SyncHandle;
}) {
  if (!sync.enabled) return null;
  const { state } = sync;
  const fp = syncFingerprint(profile);
  const activeConflicts = state.base && state.review?.fingerprint === fp && state.review.diff.conflicts.length > 0
    ? state.review
    : undefined;

  return <>
    {state.phase === "error" && state.errorMessage && <div className="notice" role="alert">
      <p><b>同期に失敗しました。</b>この端末の入力は保存済みです。{state.errorMessage}</p>
      <button type="button" disabled={state.busy} onClick={() => void sync.sync()}>再試行</button>
    </div>}
    {activeConflicts && <div className="notice" role="alert">
      <p><b>同期の競合があります。</b>対象を確認して残す値を選んでください。</p>
      <ConflictList review={activeConflicts} busy={state.busy} onResolve={choice => void sync.sync(activeConflicts, choice)}/>
    </div>}
    {state.phase === "synced" && state.knowledgeKept && <div className="notice info-notice" role="status">
      <p>PLv・手持ち・育成段階の同期は完了しました。攻略情報の最新確認に失敗したため、この端末の攻略情報を維持しています。</p>
      <button type="button" disabled={state.busy} onClick={() => void sync.sync()}>攻略情報を再確認</button>
    </div>}
  </>;
}

export function SyncSettingsSection({
  profile,
  sync,
  disabled,
}: {
  profile: Profile;
  sync: SyncHandle;
  disabled: boolean;
}) {
  if (!sync.enabled) return null;
  const { state } = sync;
  const fp = syncFingerprint(profile);
  const activeReview = state.review?.fingerprint === fp ? state.review : undefined;
  const statusLabel = state.busy
    ? (state.base ? "同期中…" : "差分を確認中…")
    : state.phase === "synced"
      ? (cloud ? "クラウド同期済み" : "同期済み（試験用）") + (state.lastSyncedAt ? "（" + formatTime(state.lastSyncedAt) + "）" : "")
      : state.phase === "waiting"
        ? "同期待ち"
        : state.phase === "conflict"
          ? "要確認・競合あり"
          : state.phase === "review"
            ? "初回差分の確認待ち"
            : state.phase === "error"
              ? "未同期（通信エラー）"
              : "同期オフ（この端末のみ保存）";

  return <section className="settings-section" id="settings-sync">
    <h2>クラウド同期</h2>
    <p>状態: <b>{statusLabel}</b></p>
    <p>
      同期を有効にすると、{personal ? "" : "サンプルの"}PLv・手持ち・育成段階だけを同期します。
      編成条件（目標・固定・除外・助っ人設定・メモリーレンタル）はこの端末のみに保存します。
    </p>
    {!cloud && <p className="muted-note">ローカル試験用です。試験用データは一時保存です。</p>}
    <div className="inline-actions">
      {state.base ? <>
        <button type="button" className="primary" disabled={disabled || state.busy} onClick={() => void sync.sync()}>
          {state.busy ? "同期中…" : "今すぐ同期"}
        </button>
        <button type="button" disabled={disabled || state.busy} onClick={() => void sync.stop()}>
          同期を停止
        </button>
      </> : <button type="button" className="primary" disabled={disabled || state.busy} onClick={() => void sync.sync()}>
        {state.busy ? "確認中…" : "初回差分を確認"}
      </button>}
    </div>
    {state.notice && <p role="status" className="settings-feedback">{state.notice}</p>}
    {state.errorMessage && <p role="alert" className="settings-feedback">{state.errorMessage}</p>}
    {state.phase === "synced" && state.knowledgeKept && <p role="status" className="settings-feedback">
      同期は完了しました。攻略情報の取得に失敗したため、端末の攻略情報を維持しています。
    </p>}
    {!state.base && activeReview && <div className="notice">
      <p><b>同期開始前の確認</b></p>
      <p>
        送信 {activeReview.diff.send.length}件 ・ 受信 {Object.keys(activeReview.diff.receive).length}件 ・ 競合 {activeReview.diff.conflicts.length}件
      </p>
      <p>
        同期対象は PLv・手持ち・育成段階です。競合した項目は選択するまで保留します。
        {!cloud && " ローカル試験用データは一時保存です。"}
      </p>
      <div className="inline-actions">
        <button type="button" disabled={disabled || state.busy} onClick={() => sync.cancelReview()}>キャンセル</button>
        <button type="button" className="primary" disabled={disabled || state.busy} onClick={() => void sync.sync(activeReview)}>
          {state.busy ? "同期中…" : "同期を開始"}
        </button>
      </div>
    </div>}
    {state.base && activeReview && activeReview.diff.conflicts.length > 0 && <div className="notice" role="alert">
      <p><b>競合している項目</b></p>
      <ConflictList review={activeReview} busy={disabled || state.busy} onResolve={choice => void sync.sync(activeReview, choice)}/>
    </div>}
  </section>;
}
