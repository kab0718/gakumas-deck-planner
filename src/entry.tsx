import { createRoot } from "react-dom/client";

const root = document.getElementById("root")!;
if (import.meta.env.MODE !== "cloud" && (new URLSearchParams(location.search).has("spec") || /^#section-\d+$/.test(location.hash))) {
  root.append(document.querySelector<HTMLTemplateElement>("#spec")!.content);
  document.title += " 仕様書";
  await import("./spec.css");
  await import("./main.ts");
} else {
  const sample = new URLSearchParams(location.search).has("sample");
  const catalog = await import("./catalog.ts");
  if (import.meta.env.MODE === "cloud" || (!sample && import.meta.env.MODE !== "legacy")) {
    try {
      if (import.meta.env.MODE === "cloud" && sample) await (await import("./terminal.ts")).bootSample();
      else await (await import("./terminal.ts")).boot();
      if (import.meta.env.MODE === "cloud") await (await import("./terminal.ts")).refreshEdition();
    } catch (error) {
      root.textContent = "データを開けません。保存内容は保持しています。"+
        (error instanceof Error ? error.message : "");
      const retry=document.createElement("button");
      retry.textContent="再試行";
      retry.onclick=()=>location.reload();
      const link=document.createElement("a");
      link.href="?sample";
      link.textContent="サンプルを開く";
      root.append(retry,link);
      throw error;
    }
  }
  if (import.meta.env.DEV && !sample && !catalog.personal && import.meta.env.MODE !== "rehearsal") {
    try {
      const data = await (await fetch("/__personal/catalog.json")).json();
      if (data) (await import("./catalog.ts")).installPersonal(data);
    } catch {
      console.warn("個人データを読み込めないため、検証用のデータで起動します。");
    }
  }
  const { App } = await import("./App.tsx");
  createRoot(root).render(<App/>);
}
