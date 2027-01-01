import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { calls } from "./callSession.ts";
import { client } from "./client.ts";
import { App } from "./components/App.tsx";
import { watchInput } from "./inputDiag.ts";
import { primeOnFirstGesture } from "./notify.ts";
import { watchPaste } from "./paste.ts";
import { applyTheme } from "./prefs.ts";
import "./styles.css";
import "./room.css";
import "./meeting.css";

applyTheme(false);
document.documentElement.dataset.input = "pointer";
window.addEventListener("keydown", (e) => {
  if (!e.metaKey && !e.ctrlKey && !e.altKey) document.documentElement.dataset.input = "keyboard";
}, true);
window.addEventListener("pointerdown", () => {
  document.documentElement.dataset.input = "pointer";
}, true);
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, (e) => {
    if (Array.from(e.dataTransfer?.types ?? []).includes("Files")) e.preventDefault();
  });
}
client.start();
calls.takeCallRoute();
watchInput();
watchPaste();
primeOnFirstGesture();

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
