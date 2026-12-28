import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createApi } from "./data.mjs";
import { checkOwner } from "./iap.mjs";

import { pathToFileURL } from "node:url";
const mime = { js:"text/javascript", css:"text/css", html:"text/html" };
export const sampleServer = (authorize,api) => createServer(async (req,res) => {
  res.setHeader("Cache-Control","private, no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Content-Security-Policy","default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  if (!await authorize(req.headers["x-goog-iap-jwt-assertion"])) return res.writeHead(403).end();
  if (api && req.url.startsWith("/api/")) {
    try { return await api(req,res); }
    catch { return res.writeHead(503).end(); }
  }
  if (!["GET","HEAD"].includes(req.method)) return res.writeHead(405).end();
  const path = req.url.split("?")[0];
  if (path === "/api/sample") {
    res.setHeader("Content-Type","application/json");
    return res.end('{"mode":"sample","ai":false,"sync":false}');
  }
  const file = path === "/" ? "/index.html" : path;
  if (file !== "/index.html" && !/^\/assets\/[\w.-]+\.(js|css)$/.test(file))
    return res.writeHead(404).end();
  try {
    const body = await readFile(new URL("./public"+file, import.meta.url));
    res.setHeader("Content-Type",mime[file.split(".").at(-1)]+"; charset=utf-8");
    res.end(body);
  } catch { res.writeHead(404).end(); }
});

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  sampleServer(checkOwner(process.env.OWNER_EMAIL, process.env.IAP_AUDIENCE),createApi())
    .listen(Number(process.env.PORT || 8080),"0.0.0.0");
}
