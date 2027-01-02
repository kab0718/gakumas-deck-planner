import { createRoot } from "react-dom/client";

const root = document.getElementById("root")!;
const params=new URLSearchParams(location.search);
if (import.meta.env.MODE==="cloud" && (params.has("logout") || params.has("signed-out"))) {
  const message=document.createElement("p");
  const back=document.createElement("a");
  back.href="/";
  back.textContent="編成プランナーを開く";
  root.append(message,back);
  if (params.has("logout")) {
    message.textContent="この端末の個人データと未送信の編集を消去します。退避していない場合は戻ってJSONを書き出してください。クラウドとサンプルは残ります。";
    back.textContent="キャンセルして戻る";
    const confirm=document.createElement("button");
    confirm.textContent="端末の個人データを消去してログアウト";
    root.append(confirm);
    confirm.onclick=async()=>{
      confirm.disabled=true;
      back.hidden=true;
      try {
        const {eraseDevice}=await import("./deviceSession.ts");
        const {clearDevice}=await import("./terminal.ts");
        await eraseDevice(clearDevice);
        sessionStorage.setItem("gakumas.logout","done");
        location.replace("/?signed-out&gcp-iap-mode=CLEAR_LOGIN_COOKIE");
      } catch(error) {
        message.textContent="消去を完了できませんでした。"+(error instanceof Error ? error.message : "");
        confirm.disabled=false;
        back.hidden=false;
      }
    };
  } else {
    const done=sessionStorage.getItem("gakumas.logout")==="done";
    sessionStorage.removeItem("gakumas.logout");
    message.textContent=done ? "端末の個人データを消去しました。Googleアカウントのログイン状態によっては、次回自動的に認証されます。" : "この画面では消去の完了を確認できません。";
    if (!done) { back.href="?logout"; back.textContent="ログアウトの確認へ"; }
  }
} else if (import.meta.env.MODE !== "cloud" && (new URLSearchParams(location.search).has("spec") || /^#section-\d+$/.test(location.hash))) {
  root.append(document.querySelector<HTMLTemplateElement>("#spec")!.content);
  document.title += " 仕様書";
  await import("./spec.css");
  await import("./main.ts");
} else {
  const sample = new URLSearchParams(location.search).has("sample");
  const catalog = await import("./catalog.ts");
  if (import.meta.env.MODE === "cloud" || (!sample && import.meta.env.MODE !== "legacy")) {
    try {
      const device=await import("./terminal.ts");
      if (import.meta.env.MODE==="cloud") {
        const session=await import("./deviceSession.ts");
        await session.enterDevice(()=>device.cleanDevice(sample),sample);
      }
      if (sample) await device.bootSample();
      else await device.boot();
      if (import.meta.env.MODE === "cloud") await device.refreshEdition();
    } catch (error) {
      const interrupted=import.meta.env.MODE==="cloud" && localStorage.getItem("gakumas.hif.clearing");
      root.textContent = (interrupted ? "データを開けません。" : "データを開けません。保存内容は保持しています。")+
        (error instanceof Error ? error.message : "");
      const retry=document.createElement("button");
      retry.textContent="再試行";
      retry.onclick=()=>location.reload();
      const link=document.createElement("a");
      link.href="?sample";
      link.textContent="サンプルを開く";
      root.append(retry,link);
      if (import.meta.env.MODE==="cloud") {
        const logout=document.createElement("a");
        logout.href="?logout";
        logout.textContent="端末の消去とログアウト";
        root.append(logout);
      }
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
  const { PrivateImages } = await import("./ui.tsx");
  createRoot(root).render(<PrivateImages><App/></PrivateImages>);
}
