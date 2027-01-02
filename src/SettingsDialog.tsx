import { useEffect, useRef, useState } from "react";
import { goals, idolFor, personal } from "./catalog.ts";
import { Imports } from "./Imports.tsx";
import type { Knowledge } from "./knowledge.ts";
import type { Profile } from "./profile.ts";
import { reconcile } from "./sync.ts";
import { SyncSettingsSection, type SyncHandle } from "./SyncPanel.tsx";
import { previewBackup, terminal } from "./terminal.ts";
import { Icon } from "./ui.tsx";

export type SettingsFocus = "sync" | "backup" | undefined;

export function SettingsDialog({
  open,
  focusSection,
  onClose,
  profile,
  knowledge,
  sync,
  locked,
  saveError,
  apply,
  restore,
}: {
  open: boolean;
  focusSection?: SettingsFocus;
  onClose: () => void;
  profile: Profile;
  knowledge?: Knowledge;
  sync: SyncHandle;
  locked: boolean;
  saveError: string;
  apply: (k: Knowledge) => Promise<void>;
  restore: (p: Profile, k?: Knowledge, keep?: boolean) => Promise<void>;
}) {
  const [from, setFrom] = useState<string>();
  const [imported, setImported] = useState<Knowledge>();
  const [pending, setPending] = useState<Profile>();
  const [error, setError] = useState("");
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);
  const syncSectionRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        )].filter(el => el.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    if (focusSection === "backup") {
      backupInputRef.current?.scrollIntoView({ block: "center" });
      backupInputRef.current?.focus();
    } else if (focusSection === "sync" && syncSectionRef.current) {
      syncSectionRef.current.scrollIntoView({ block: "start" });
      closeButtonRef.current?.focus();
    } else {
      closeButtonRef.current?.focus();
    }
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, focusSection, onClose]);

  if (!open) return null;

  const base = sync.state.base ?? terminal()?.sync;
  const unsent = base ? reconcile(profile, base, base).send.length : undefined;
  const diff = (next: Profile) => {
    const ids = new Set([...Object.keys(next.owned), ...Object.keys(profile.owned)]);
    return [...ids].filter(
      id =>
        next.owned[id]?.level !== profile.owned[id]?.level ||
        next.owned[id]?.limitBreak !== profile.owned[id]?.limitBreak,
    );
  };

  return <div
    className="modal-backdrop"
    onMouseDown={e => {
      if (e.target === e.currentTarget) onClose();
    }}
  >
    <div ref={dialogRef} className="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="settings-dialog-title">
      <div className="modal-header">
        <h1 id="settings-dialog-title"><Icon name="settings"/>設定・データ管理</h1>
        <button type="button" ref={closeButtonRef} onClick={onClose}>
          <Icon name="close"/>閉じる
        </button>
      </div>

      <div className="modal-body">
        <p className="settings-intro">
          {sync.enabled
            ? "通常はこの端末に自動保存され、同期が有効なときだけクラウドと同期します。JSONの書き出し・復元は退避・移行・復旧用です。"
            : "通常はこの端末に自動保存されます。JSONの書き出し・復元は退避・移行・復旧用です。"}
        </p>

        {sync.enabled && <div ref={syncSectionRef}>
          {(locked || saveError) && <p className="notice" role="alert">
            端末データの読み込みまたは保存に問題があるため、同期を一時停止しています。下のバックアップ復元または保存の再試行で解消してください。
          </p>}
          <SyncSettingsSection profile={profile} sync={sync} disabled={locked || !!saveError}/>
        </div>}

        <section className="settings-section" id="settings-backup">
          <h2>JSON書き出し・復元</h2>
          <p className="backup-summary">
            現在の保存内容: PLv {profile.producerLevel ?? "未設定"} ・ 手持ち {Object.keys(profile.owned).length}枚 ・
            Pアイドル {Object.keys(profile.idolStates).length}種類 ・ {profile.masterVersion.slice(0, 12)}
          </p>
          <a
            className="primary"
            download={personal ? "gakumas-personal.json" : "gakumas-hif-profile.json"}
            href={
              "data:application/json;charset=utf-8," +
              encodeURIComponent(
                JSON.stringify(
                  { ...profile, knowledgeKey: undefined, knowledge, sync: base },
                  null,
                  2,
                ),
              )
            }
          >
            JSONを書き出す
          </a>

          <hr/>

          <h3>バックアップから復元</h3>
          <p>
            PLv、手持ち、育成状態、編成条件、承認済みメモをこの端末だけに復元します。
            {personal && " 復元後は同期を停止し、再開前に差分を確認します。"}
          </p>
          <label className="file-field">
            バックアップファイルを選択
            <input
              ref={backupInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="バックアップ"
              onChange={async e => {
                const file = e.target.files?.[0];
                setPending(undefined);
                setError("");
                e.target.value = "";
                if (!file) return;
                try {
                  const result = previewBackup(await file.text());
                  setFrom(result.from);
                  setImported(result.edition);
                  setPending(result.profile);
                } catch (err) {
                  const reason =
                    err instanceof Error && !(err instanceof SyntaxError || err instanceof TypeError)
                      ? err.message
                      : "形式、版、ID、値を確認してください。";
                  setError(reason + " 現在の保存内容は変更していません。");
                }
              }}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          {pending && <div className="notice">
            {from && <p>
              旧版 {from.slice(0, 12)} から {profile.masterVersion.slice(0, 12)} へ移行します。
              旧版の攻略情報は適用せず、この端末の適用版を維持します。
            </p>}
            <p>
              変更対象 {diff(pending).length}枚（{diff(pending).join("、") || "変更なし"}）・ 復元後の所持{" "}
              {Object.keys(pending.owned).length}枚
            </p>
            <p>
              PLv{" "}
              {profile.producerLevel === pending.producerLevel
                ? (pending.producerLevel ?? "未設定")
                : (profile.producerLevel ?? "未設定") + " → " + (pending.producerLevel ?? "未設定")}{" "}
              ・ Pアイドル {Object.keys(pending.idolStates).length}種類 ・ {idolFor(pending.lastSelection.idolId).title}{" "}
              ・ {goals[pending.lastSelection.goal]}
            </p>
            <p>
              育成状態 {JSON.stringify(pending.idolStates) === JSON.stringify(profile.idolStates) ? "変更なし" : "変更あり"}{" "}
              ・ 編成条件{" "}
              {JSON.stringify(pending.lastSelection) === JSON.stringify(profile.lastSelection) ? "変更なし" : "変更あり"}
            </p>
            {!from && <p>
              攻略情報　{knowledge?.rules.length ?? 0}件 → {imported?.rules.length ?? 0}件（サーバーの承認履歴は変更しません）
            </p>}
            <div className="inline-actions">
              <button type="button" onClick={() => setPending(undefined)}>キャンセル</button>
              <button
                type="button"
                className="primary"
                onClick={async () => {
                  try {
                    await restore(pending, imported, !!from);
                    setPending(undefined);
                    onClose();
                  } catch {
                    setError("復元できません。現在の入力内容や空き容量を確認してから再試行してください。");
                  }
                }}
              >
                現在の保存内容を置き換える
              </button>
            </div>
          </div>}
        </section>

        <Imports apply={apply} embedded/>

        {import.meta.env.MODE === "cloud" && personal && <section className="settings-section" id="settings-logout">
          <h2>この端末での利用を終了</h2>
          <p>
            {unsent === undefined ? "同期は停止中です。" : "未送信の変更 " + unsent + "件。"}
            未送信分は上のJSONに退避してください。ログアウトすると端末の個人データを消去し、IAPのログインCookieを解除します。Googleアカウントはログインしたままです。
          </p>
          <a href="?logout" className="danger-link">ログアウトの確認へ</a>
        </section>}
      </div>

      <div className="modal-footer">
        <button type="button" onClick={onClose}>元の画面に戻る</button>
      </div>
    </div>
  </div>;
}
