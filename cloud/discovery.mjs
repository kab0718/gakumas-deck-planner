import {createHash} from "node:crypto";
import {canonical} from "./shared/backend/knowledge.ts";
import {readResponse} from "./gemini.mjs";

export const day=86400000;
export const digest=value=>createHash("sha256").update(value).digest("hex");
export const normalized=value=>value.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu,"");
export const fresh=(stamp,now)=>Number.isFinite(stamp) && stamp<=now && now-stamp<=90*day;

function candidate(row,kind,goal,now,allowed) {
  const video=kind==="youtube";
  const item=video ? row?.snippet : row;
  const title=item?.title;
  const url=video ? (/^[\w-]{11}$/.test(row?.id?.videoId ?? "") ?
    "https://www.youtube.com/watch?v="+row.id.videoId : "") : canonical(item?.url);
  if (!url || url.length>512 || typeof title!=="string" || title.length>300)
    return {reason:"invalid_input"};
  const host=new URL(url).hostname;
  if (!allowed.has(host) || (!video && /(^|\.)youtube\.com$/.test(host)))
    return {reason:"対象外のサイト"};
  const name=normalized(title);
  if (!name.includes("hif") || !name.includes(goal==="final_high" ? "本戦":"選抜") ||
      /転載|切り抜き|再投稿|ミラー/.test(name)) return {url,reason:"対象外または転載"};
  const stamp=video ? item.publishedAt : item.page_age;
  if ((video || stamp) && (typeof stamp!=="string" || !fresh(Date.parse(stamp),now)))
    return {url,reason:"古い情報または日付不明"};
  if (video && (typeof item.channelId!=="string" || !/^[\w-]{1,80}$/.test(item.channelId))) return {url,reason:"unverified_source"};
  // Retain only comparison keys for search metadata, never search snippets.
  const owner=video ? item.channelId : host.replace(/^www\./,"");
  return {url,kind,goal,automatic:true,title:video ? "YouTube ・ H.I.F" : host+" ・ H.I.F",
    owner:digest(owner),titleKey:digest(name),change:digest(JSON.stringify([stamp,name,owner])),
    stamp:stamp ? Date.parse(stamp) : null};
}

export async function discover(env,kind,goal,now,send) {
  const video=kind==="youtube";
  const q="学マス H.I.F "+(goal==="final_high" ? "本戦 高評価":"選抜 安定")+" サポカ 攻略";
  const endpoint=new URL(video ? "https://www.googleapis.com/youtube/v3/search" :
    "https://api.search.brave.com/res/v1/web/search");
  endpoint.search=new URLSearchParams(video ? {
    q,part:"snippet",type:"video",order:"date",maxResults:"10",relevanceLanguage:"ja",
    publishedAfter:new Date(now-90*day).toISOString(),
  } : {q,country:"JP",count:"10",freshness:"pm"});
  const response=await send(endpoint.href,{redirect:"error",signal:AbortSignal.timeout(10000),
    headers:video ? {"x-goog-api-key":env.YOUTUBE_API_KEY} : {"X-Subscription-Token":env.BRAVE_SEARCH_API_KEY}});
  if (!response.ok) throw Error("Search failed");
  const body=await readResponse(response);
  const rows=video ? body?.items : body?.web?.results;
  if (!Array.isArray(rows)) throw Error("Invalid search response");
  const allowed=new Set(env.AI_ALLOWED_HOSTS.split(",").map(h=>h.trim().toLowerCase()).filter(Boolean));
  return rows.slice(0,10).map(row=>candidate(row,kind,goal,now,allowed));
}
