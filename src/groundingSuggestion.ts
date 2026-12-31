const MAX_BYTES = 65536;
const SAFE_TAGS = new Set([
  "style", "div", "span", "a", "svg", "g", "path", "circle", "ellipse", "rect",
  "line", "polygon", "polyline", "defs", "clippath", "lineargradient",
  "radialgradient", "stop", "mask", "symbol", "title", "desc",
  "p", "ul", "ol", "li", "b", "strong", "i", "em", "small", "br", "img",
  "section", "nav", "header", "footer", "figure", "figcaption", "label",
  "h1", "h2", "h3", "h4", "h5", "h6",
]);
const URL_ATTRS = new Set(["href", "xlink:href", "src", "poster", "background"]);
const BLOCKED_ATTRS = new Set(["srcdoc", "formaction", "action"]);

function safeHttps(value: string) {
  if (/[\x00-\x1f\x7f]|&#/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function safeCss(css: string) {
  return !/<|@import|javascript:|vbscript:|expression\s*\(|-moz-binding|behavior\s*:/i.test(css);
}

// Validate Google Search Suggestions HTML without modifying it so ToS display rules stay intact.
export function validSearchSuggestion(html: unknown): html is string {
  if (typeof html !== "string" || !html.trim() || html.length > MAX_BYTES || html.includes("\0"))
    return false;
  let i = 0;
  let inStyle = false;
  let anchorCount = 0;
  const n = html.length;

  while (i < n) {
    if (inStyle) {
      const end = html.slice(i).search(/<\/style\s*>/i);
      if (end < 0) return false;
      if (!safeCss(html.slice(i, i + end))) return false;
      const closeEnd = html.indexOf(">", i + end);
      if (closeEnd < 0) return false;
      i = closeEnd + 1;
      inStyle = false;
      continue;
    }

    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    i = lt + 1;
    if (i >= n) return false;

    if (html.startsWith("!--", i)) {
      const end = html.indexOf("-->", i + 3);
      if (end < 0) return false;
      i = end + 3;
      continue;
    }
    if (html[i] === "!" || html[i] === "?") return false;

    const closing = html[i] === "/";
    if (closing) i++;
    const nameMatch = /^[a-z][a-z0-9-]*/i.exec(html.slice(i));
    if (!nameMatch) return false;
    const tag = nameMatch[0].toLowerCase();
    if (!SAFE_TAGS.has(tag)) return false;
    i += nameMatch[0].length;

    if (closing) {
      while (i < n && /\s/.test(html[i])) i++;
      if (html[i] !== ">") return false;
      i++;
      continue;
    }

    let selfClosing = false;
    while (i < n) {
      while (i < n && /\s/.test(html[i])) i++;
      if (i >= n) return false;
      if (html[i] === ">") { i++; break; }
      if (html[i] === "/" && html[i + 1] === ">") { selfClosing = true; i += 2; break; }
      if (html[i] === "<") return false;

      const attrMatch = /^[a-z_][a-z0-9_:-]*/i.exec(html.slice(i));
      if (!attrMatch) return false;
      const attr = attrMatch[0].toLowerCase();
      if (attr.startsWith("on") || BLOCKED_ATTRS.has(attr)) return false;
      i += attrMatch[0].length;

      while (i < n && /\s/.test(html[i])) i++;
      let value = "";
      if (html[i] === "=") {
        i++;
        while (i < n && /\s/.test(html[i])) i++;
        if (i >= n) return false;
        const quote = html[i];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, i + 1);
          if (close < 0) return false;
          value = html.slice(i + 1, close);
          i = close + 1;
        } else {
          const start = i;
          while (i < n && !/[\s>]/.test(html[i])) {
            if (html[i] === "<" || html[i] === '"' || html[i] === "'") return false;
            i++;
          }
          value = html.slice(start, i);
        }
      }

      if (attr === "style") {
        if (!safeCss(value) || /url\s*\(/i.test(value)) return false;
      } else if (URL_ATTRS.has(attr)) {
        const trimmed = value.trim();
        if (tag === "a" && attr === "href") {
          if (!safeHttps(trimmed)) return false;
          anchorCount++;
        } else if (tag === "img" && attr === "src") {
          if (!safeHttps(trimmed) && !/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed))
            return false;
        } else if (!/^#[\w-]+$/.test(trimmed)) {
          return false;
        }
      }
    }

    if (tag === "style" && !selfClosing) inStyle = true;
  }

  return !inStyle && anchorCount >= 1;
}
