import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

// Персональный манифест: установленное PWA открывается сразу на ссылке этого родителя
const m = /^\/t\/([^/]+)/.exec(location.pathname);
if (m) document.querySelector('link[rel="manifest"]')?.setAttribute("href", `/api/manifest/${m[1]}`);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => undefined));
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
