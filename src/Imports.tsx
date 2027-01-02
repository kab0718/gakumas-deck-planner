import { useState } from "react";
import { validKnowledge, type Knowledge } from "./knowledge.ts";

export function Imports({ apply, embedded = false }: { apply: (data:Knowledge) => Promise<void>; embedded?: boolean }) {
  const [notice,setNotice] = useState("");
  const [pending,setPending] = useState<{label:string; commit:()=>Promise<void>}>();
  async function select(file: File | undefined) {
    setPending(undefined);
    setNotice("");
    if (!file) return;
    try {
      const raw = await file.text();
      const data = JSON.parse(raw);
      const edition = data?.knowledge ?? data;
      if (!validKnowledge(edition)) throw Error();
      setPending({label:"攻略情報 v"+edition.version+"・"+edition.rules.length+"件",commit:()=>apply(edition)});
    } catch { setNotice("未対応の版、未知のID、または破損したファイルです。保存内容は変更していません。"); }
  }
  return <section className={embedded ? "settings-section" : "sheet"} id={embedded ? "settings-imports" : undefined}>
    <h2>承認済みの攻略情報（JSON読み込み）</h2>
    <p>対応するマスター版の攻略情報JSONを手動でこの端末に読み込みます。</p>
    <label className="file-field">攻略情報だけを更新<input type="file" accept=".json" onChange={e=>{
      void select(e.target.files?.[0]); e.target.value="";
    }}/></label>
    {pending && <div className="notice">
      <p>{pending.label}を適用します。手持ちと編成条件は維持します。</p>
      <div className="inline-actions">
        <button type="button" onClick={()=>setPending(undefined)}>キャンセル</button>
        <button type="button" className="primary" onClick={async ()=>{
          setPending(undefined);
          try { await pending.commit(); setNotice("端末に保存しました。"); }
          catch (err) {
            setNotice(err instanceof Error && !(err instanceof DOMException) && err.message
              ? err.message : "保存できません。既存の版と空き容量を確認してください。");
          }
        }}>この端末に適用</button>
      </div>
    </div>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
