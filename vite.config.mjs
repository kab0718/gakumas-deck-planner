import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { localApi } from "./scripts/rehearsal.mjs";
import { readPersonal } from "./scripts/personal.mjs";

const mime = { webp: "image/webp", jpg: "image/jpeg", png: "image/png" };
export default {
  server: {
    fs: { deny: [".env",".env.*","*.{crt,pem,key,p12,pfx,cer,der}",".npmrc",".yarnrc.yml",
      "**/.git/**","**/.local/**","**/server/**","**/backend/**","**/output/**"] },
    watch: { ignored: ["**/.local/**","**/server/**","**/backend/**","**/output/**"] },
    proxy: {
      "^/api/(?:knowledge|masters)(?:/|\\?|$)": {
        target: "http://127.0.0.1:3271",
        bypass(req, res) {
          if (!["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress) ||
              (req.headers.origin && req.headers.origin !== "http://"+req.headers.host)) {
            return false;
          }
        },
      },
    },
  },
  plugins: [{
    name: "local-personal-catalog",
    apply: "serve",
    async configureServer(server) {
      const root = resolve(server.config.root, "..");
      if (server.config.mode === "rehearsal") {
        if (process.env.FIRESTORE_EMULATOR_HOST) {
          const { connect,repository } = await import("./backend/emulator.ts");
          const { masterStore } = await import("./backend/master.ts");
          const db=connect();
          server.httpServer?.once("close",()=>db.terminate());
          const store=masterStore(db);
          server.middlewares.use(localApi(undefined,repository(db),db,store));
        } else {
          const { prepare,research }=await import("./scripts/master.mjs");
          let snapshot;
          try { snapshot=prepare(research()); }
          catch (error) { server.config.logger.warn("個人データを開けません。"+error.message); }
          server.middlewares.use(localApi(snapshot && JSON.parse(snapshot.raw).data,undefined,undefined,{
            active:async()=>snapshot?.meta,
            body:async version=>version===snapshot?.meta.version ? snapshot.raw : undefined,
          }));
        }
        return;
      }
      let catalog;
      try { catalog = readPersonal(root); }
      catch (error) {
        if (error.code !== "ENOENT") server.config.logger.warn("個人データを開けません。"+error.message);
      }
      const files = new Set(Object.values(catalog?.images ?? {}));
      server.middlewares.use("/__personal", async (req, res) => {
        const local = ["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
        const host = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host ?? "");
        const site = req.headers["sec-fetch-site"];
        if (!local || !host || (site && site !== "same-origin" && site !== "none") || req.method !== "GET") {
          res.writeHead(403).end();
          return;
        }
        res.setHeader("Cross-Origin-Resource-Policy","same-origin");
        res.setHeader("X-Content-Type-Options","nosniff");
        if (req.url === "/catalog.json") {
          res.writeHead(200, { "Content-Type":"application/json", "Cache-Control":"no-store" });
          res.end(JSON.stringify(catalog ?? null));
          return;
        }
        const name = req.url.slice(1);
        if (files.has(name)) {
          try {
            const image = await readFile(resolve(root,"gakumas-personal/images",name));
            res.writeHead(200, { "Content-Type":mime[name.split(".").pop()], "Cache-Control":"private, max-age=3600" });
            res.end(image);
            return;
          } catch { /* A removed thumbnail falls back to the card label. */ }
        }
        res.writeHead(404).end();
      });
    },
  }],
};
