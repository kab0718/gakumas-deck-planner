export type DestructiveKnowledgeAction =
  | {
      kind: "remove-source";
      sourceId: number;
      title: string;
    }
  | {
      kind: "dismiss-draft";
      draftId: number;
      status: "pending" | "failed";
      title: string;
      cardName: string;
    }
  | {
      kind: "remove-rule";
      sourceId: string;
      title: string;
      cardName: string;
    };

export function destructiveActionCopy(action: DestructiveKnowledgeAction) {
  if (action.kind === "remove-source") {
    return {
      heading: `「${action.title}」を削除しますか？`,
      detail: "登録済みの情報源一覧から削除します。承認済みの攻略メモはそのまま残ります。",
      confirmLabel: "削除を確定",
      route: "/sources/" + action.sourceId + "/remove",
    };
  }
  if (action.kind === "dismiss-draft") {
    const kindLabel = action.status === "failed" ? "検査失敗の下書き" : "承認待ちの下書き";
    return {
      heading: `受付 #${action.draftId}「${action.title}」を取り下げますか？`,
      detail: `${action.cardName} の${kindLabel}を取り下げます。元に戻せません。`,
      confirmLabel: "取り下げを確定",
      route: "/" + action.draftId + "/dismiss",
    };
  }
  return {
    heading: `「${action.title}」を適用から外しますか？`,
    detail: `${action.cardName} の承認済みメモを外した新しい版を反映します。以前の版から戻せます。`,
    confirmLabel: "適用から外す",
    route: "/remove",
  };
}

export function sameDestructiveAction(
  a: DestructiveKnowledgeAction | undefined,
  b: DestructiveKnowledgeAction,
) {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === "remove-source" && b.kind === "remove-source") return a.sourceId === b.sourceId;
  if (a.kind === "dismiss-draft" && b.kind === "dismiss-draft") return a.draftId === b.draftId;
  if (a.kind === "remove-rule" && b.kind === "remove-rule") return a.sourceId === b.sourceId;
  return false;
}

export function createDestructiveActionRunner() {
  let pending: DestructiveKnowledgeAction | undefined;
  let inFlight = false;
  let error = "";

  return {
    getState() {
      return { pending, inFlight, error };
    },
    request(action: DestructiveKnowledgeAction) {
      if (inFlight) return;
      pending = action;
      error = "";
    },
    cancel() {
      if (inFlight) return;
      pending = undefined;
      error = "";
    },
    async confirm(execute: (action: DestructiveKnowledgeAction) => Promise<void>) {
      if (!pending || inFlight) return false;
      const target = pending;
      inFlight = true;
      error = "";
      try {
        await execute(target);
        pending = undefined;
        return true;
      } catch (err) {
        error = err instanceof Error ? err.message : "操作に失敗しました。";
        return false;
      } finally {
        inFlight = false;
      }
    },
  };
}
