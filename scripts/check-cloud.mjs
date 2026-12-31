import { readdir, readFile, lstat } from "node:fs/promises";
const root = new URL("../cloud/public/",import.meta.url);
for (const name of await readdir(root,{recursive:true})) {
  const file = new URL(name,root);
  if (name==="assets" && (await lstat(file)).isDirectory()) continue;
  if (!(await lstat(file)).isFile() || !/^(index\.html|assets\/[\w.-]+\.(js|css))$/.test(name))
    throw Error("Unexpected file: "+name);
  if (/X-Gakumas|GEMINI_API_KEY|x-goog-api-key|generativelanguage\.googleapis\.com|__personal|BEGIN PRIVATE KEY|技術選定記録|段階5A|recent-hif|s_card-\d-|i_card-[a-z]+-\d/i.test(await readFile(file,"utf8")))
    throw Error("Unexpected content: "+name);
}

// Copy only shared synchronization and validation modules, outside the static root.
const {mkdir,copyFile}=await import("node:fs/promises");
for (const path of ["backend/syncCore.ts","backend/knowledge.ts","backend/repository.ts","src/conditions.ts","src/groundingSuggestion.ts","src/sync.ts","src/master.ts"]) {
  const target=new URL("../shared/"+path,root);
  await mkdir(new URL(".",target),{recursive:true});
  await copyFile(new URL("../../"+path,root),target);
}
