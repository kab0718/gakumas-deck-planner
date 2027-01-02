import { createContext, useContext, type ReactNode, useEffect, useId, useState } from "react";
import { cardFor, catalog, idolFor, personal, plans } from "./catalog.ts";
import { helperBreakChange, type Selection } from "./profile.ts";
import { parseLevelInput, shortCardId, stepLevel, typeTone } from "./inventory-helpers.ts";

const paths = {
  deck: "M3 6h13v15H3z M7 3h13v14 M6 14l3 3 5-7",
  edit: "M14 5l5 5M4 20l5-1L21 7l-5-5L4 14z",
  book: "M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1v14",
  check: "M4 12l5 5L20 6",
  search: "M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
  close: "M6 6l12 12M6 18L18 6",
  back: "M20 12H4m7-7-7 7 7 7",
  tune: "M4 7h5m4 0h7M4 17h10m4 0h2M9 4v6h4V4zM14 14v6h4v-6z",
  chevron: "M6 9l6 6 6-6",
  plus: "M12 5v14M5 12h14",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
  cloud: "M6.5 19h11a4.5 4.5 0 0 0 .9-8.9A6 6 0 0 0 7 8.5 4 4 0 0 0 6.5 19z",
  cloudOff: "M2 2l20 20 M9.3 5.2A6 6 0 0 1 18.4 10.1 4.5 4.5 0 0 1 21 17.5 M17.5 19h-11a4 4 0 0 1-.5-8",
  sync: "M21 12a9 9 0 0 0-15.5-6.3L3 8m0-5v5h5 M3 12a9 9 0 0 0 15.5 6.3L21 16m0 5v-5h-5",
  alert: "M12 9v4m0 4h.01M10.3 3.9 1.8 18.2A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z",
  device: "M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M12 18h.01",
};
export function Icon({ name, className }: { name: keyof typeof paths; className?: string }) {
  return <svg className={className} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}

export const hasLocalPersonalImages = () =>
  import.meta.env.DEV &&
  import.meta.env.MODE !== "cloud" &&
  import.meta.env.MODE !== "rehearsal" &&
  !!personal &&
  Object.keys(personal.images).length > 0;

function FallbackBadge({ id, name }: { id: string; name: string }) {
  const shortId = shortCardId(id);
  const card = catalog.get(id);
  if (card) {
    const planLabel = plans[card.plan] ?? card.plan;
    return <span className={"cover card-badge tone-"+typeTone(card.type)}
      title={name+"（"+card.rarity+" / "+card.type+" / "+planLabel+" / ID:"+shortId+"）"}>
      <span className="badge-top"><b>{card.rarity}</b><span>{card.type}</span></span>
      <span className="badge-plan">{planLabel}</span>
    </span>;
  }
  const idol = idolFor(id);
  if (idol) {
    const planLabel = plans[idol.plan] ?? idol.plan;
    return <span className="cover card-badge tone-idol" title={name+"（"+planLabel+" / ID:"+shortId+"）"}>
      <span className="badge-top"><b>{idol.rarity ?? "P"}</b></span>
      <span className="badge-plan">{planLabel}</span>
    </span>;
  }
  return <span className="cover unavailable" title={name}>#{shortId}</span>;
}

const AvailableImages=createContext(new Set<string>());
const imageBase=()=>"/api/images/private/"+personal?.version+"/";
export function usePrivateImages() {
  return useContext(AvailableImages);
}

export function PrivateImages({children}:{children:ReactNode}) {
  const [ids,setIds]=useState(new Set<string>());
  useEffect(()=>{
    if (import.meta.env.MODE!=="cloud" || !personal || !/^[a-f0-9]{40}$/.test(personal.version)) return;
    const controller=new AbortController();
    void fetch(imageBase()+"index.json",{signal:controller.signal,cache:"no-store",redirect:"error"})
      .then(async response=>{
        if (!response.ok) return;
        const list=await response.json();
        if (!controller.signal.aborted && Array.isArray(list))
          setIds(new Set(list.filter((item): item is string => typeof item==="string")));
      }).catch(()=>{}); // Images are optional, including offline.
    return ()=>controller.abort();
  },[]);
  return <AvailableImages.Provider value={ids}>{children}</AvailableImages.Provider>;
}

export function Thumbnail({ id, name, hideImage = false }: { id: string; name: string; hideImage?: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [id, hideImage]);
  const approved = useContext(AvailableImages).has(id);
  if (import.meta.env.MODE==="cloud" && approved && !hideImage && !failed)
    return <img className="cover" src={imageBase()+encodeURIComponent(id)} alt={name} loading="lazy"
      decoding="async" referrerPolicy="no-referrer" onError={()=>setFailed(true)}/>;
  const file = personal?.images[id];
  if (!import.meta.env.DEV || import.meta.env.MODE === "cloud" || import.meta.env.MODE === "rehearsal" || hideImage || !file || failed) {
    return <FallbackBadge id={id} name={name}/>;
  }
  return <img className="cover" src={"/__personal/"+file} alt={name} loading="lazy"
    decoding="async" onError={() => setFailed(true)}/>;
}

// Small, original record sleeves make the synthetic IDs easy to recognize across views.
export function Cover({ id, hideImage = false }: { id: string; hideImage?: boolean }) {
  if (personal) return <Thumbnail id={id} name={cardFor(id).name} hideImage={hideImage}/>;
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

export function LimitBreakOptions({ label, caps, value, minCap = 1, onChange }: {
  label: string; caps: number[]; value?: number; minCap?: number;
  onChange: (value?: number) => void;
}) {
  const helpId = useId();
  const hasDisabled = caps.some(cap => cap < minCap);
  return <details className="limit-break">
    <summary>上限解放{value === undefined ? "（任意）" : ` ${value}凸・上限Lv${caps[value]}`}</summary>
    <select aria-label={label} aria-describedby={helpId} value={value ?? ""}
      onChange={e => onChange(e.target.value === "" ? undefined : Number(e.target.value))}>
      <option value="">未指定</option>
      {caps.map((cap, n) => <option key={n} value={n} disabled={cap < minCap}>{n}凸・上限Lv{cap}</option>)}
    </select>
    <small id={helpId}>
      Lvの上限と攻略情報の凸数条件に使います。{hasDisabled && "現在のLvより低い上限は、先にLvを下げると選べます。"}
    </small>
  </details>;
}

export function HelperBreakOptions({ id, level, selection, select }: {
  id: string; level: number; selection: Selection; select: (patch: Partial<Selection>) => void;
}) {
  const card = cardFor(id);
  return <LimitBreakOptions label={`助っ人「${card.name}」の上限解放`} caps={card.caps}
    value={selection.helperBreaks?.[id]} minCap={level}
    onChange={value => select(helperBreakChange(selection, id, level, value))}/>;
}

export function Level({ label, value, max, onChange, stepper = false, commitDelayMs = 0 }: {
  label: string; value?: number; max: number; onChange: (lv: number) => void;
  stepper?: boolean; commitDelayMs?: number;
}) {
  const [draft, setDraft] = useState<string>();
  const shown = draft ?? String(value ?? "");
  const parsed = parseLevelInput(shown, max);
  const invalid = parsed === null;

  useEffect(() => {
    setDraft(prev => {
      if (prev === undefined) return prev;
      return parseLevelInput(prev, max) === value ? prev : undefined;
    });
  }, [value, max]);

  useEffect(() => {
    if (!commitDelayMs || draft === undefined || parsed === null || parsed === value) return;
    const timer = setTimeout(() => {
      onChange(parsed);
    }, commitDelayMs);
    return () => clearTimeout(timer);
  }, [commitDelayMs, draft, parsed, value, onChange]);

  const current = parsed ?? value ?? 1;
  const nudge = (delta: number) => {
    const next = stepLevel(current, delta, max);
    setDraft(undefined);
    if (next !== value) onChange(next);
  };

  return <span className="level">
    <span className="level-control">
      <span className="level-prefix" aria-hidden="true">Lv</span>
      {stepper && <button type="button" className="stepper" aria-label={label+"を1下げる"}
        disabled={current <= 1} onClick={() => nudge(-1)}>−</button>}
      <input type="text" inputMode="numeric"
        aria-label={label} aria-invalid={invalid} value={shown}
        onFocus={e => e.currentTarget.select()}
        onChange={e => setDraft(e.target.value)}
        onBlur={() => {
          if (parsed !== null && draft !== undefined) {
            setDraft(undefined);
            if (parsed !== value) onChange(parsed);
          }
        }}
        onKeyDown={e => {
          if (e.key === "Escape") setDraft(undefined);
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "ArrowUp") { e.preventDefault(); nudge(1); }
          if (e.key === "ArrowDown") { e.preventDefault(); nudge(-1); }
        }}/>
      {stepper && <button type="button" className="stepper" aria-label={label+"を1上げる"}
        disabled={current >= max} onClick={() => nudge(1)}>＋</button>}
    </span>
    {invalid && <small role="alert">1〜{max}の整数{value && <button type="button" className="link" onClick={() => setDraft(undefined)}>戻す</button>}</small>}
  </span>;
}
