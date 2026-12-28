import { useState } from "react";
import { cardFor, inRange, personal } from "./catalog.ts";

const paths = {
  deck: "M3 6h13v15H3z M7 3h13v14 M6 14l3 3 5-7",
  edit: "M14 5l5 5M4 20l5-1L21 7l-5-5L4 14z",
  book: "M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1v14",
  check: "M4 12l5 5L20 6",
  search: "M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
  close: "M6 6l12 12M6 18L18 6",
  back: "M20 12H4m7-7-7 7 7 7",
  tune: "M4 7h5m4 0h7M4 17h10m4 0h2M9 4v6h4V4zM14 14v6h4v-6z",
  plus: "M12 5v14M5 12h14",
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}

export function Thumbnail({ id, name }: { id: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const file = personal?.images[id];
  if (import.meta.env.MODE === "cloud" || !file || failed) return <span className="cover unavailable" title={name}>画像なし</span>;
  return <img className="cover" src={"/__personal/"+file} alt={name} loading="lazy"
    decoding="async" onError={() => setFailed(true)}/>;
}

// Small, original record sleeves make the synthetic IDs easy to recognize across views.
export function Cover({ id }: { id: string }) {
  if (personal) return <Thumbnail id={id} name={cardFor(id).name}/>;
  const { type } = cardFor(id);
  const [ink, mid, paper] = type === "Vo" ? ["#95294d","#ec7291","#ffe5ce"]
    : type === "Da" ? ["#175093","#4da9e8","#d8f7f8"] : ["#6642a1","#a990ef","#fff0c9"];
  return <svg className="cover" viewBox="0 0 120 90" aria-hidden="true">
    <rect width="120" height="90" fill={mid}/>
    {["A","F","H3"].includes(id) ? <>
      <circle cx="87" cy="39" r="29" fill={paper}/>
      <path d="M0 70L70 42l50 18v30H0" fill={ink}/>
      <path d="M0 75L120 48v42H0" fill={paper}/>
      <path d="M0 85l120-24v29H0" fill={mid}/>
      <path d="M0 90l120-15v15" fill={ink}/>
    </> : ["B","D","H1"].includes(id) ? <g transform={id === "D" ? "translate(30 -21) rotate(18)" : ""}>
      <circle cx="96" cy="55" r="53" fill={ink}/>
      {[46,41,36,31,26].map(r => <circle key={r} cx="96" cy="55" r={r} fill="none" stroke={mid}/>)}
      <circle cx="96" cy="55" r="21" fill={paper}/><circle cx="96" cy="55" r="6" fill={ink}/>
      <path d="M0 89L75 0H60L0 71" fill={paper}/>
    </g> : <>
      <path d="M0 90L97 0h23v90" fill={ink}/>
      <path d="M88 0Q88 46 42 46Q88 46 88 92Q88 46 134 46Q88 46 88 0" fill={paper}/>
      <path d="M50 51Q50 71 30 71Q50 71 50 91Q50 71 70 71Q50 71 50 51" fill={mid}/>
    </>}
    <text x="8" y="33" fill="white" fontSize="31" fontWeight="900" fontStyle="italic">{id}</text>
  </svg>;
}

export function Level({ label, value, max, onChange }: {
  label: string; value?: number; max: number; onChange: (lv: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const shown = draft ?? String(value ?? "");
  const invalid = !/^\d+$/.test(shown) || !inRange(Number(shown), 1, max);
  return <span className="level">
    <label>Lv<input type="text" inputMode="numeric" aria-label={label} aria-invalid={invalid}
      value={shown} onChange={e => setDraft(e.target.value)}
      onBlur={() => {
        if (!invalid && draft !== undefined) {
          setDraft(undefined);
          if (Number(draft) !== value) onChange(Number(draft));
        }
      }}
      onKeyDown={e => {
        if (e.key === "Escape") setDraft(undefined);
        if (e.key === "Enter") e.currentTarget.blur();
      }}/>
    </label>
    {invalid && <small role="alert">1〜{max}の整数{value && <button className="link" onClick={() => setDraft(undefined)}>戻す</button>}</small>}
  </span>;
}
