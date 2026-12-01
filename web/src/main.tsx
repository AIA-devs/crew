import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { client } from "./client.ts";
import { App } from "./components/App.tsx";
import { primeOnFirstGesture } from "./notify.ts";
import { applyTheme } from "./prefs.ts";
import "./styles.css";

applyTheme(false);
client.start();
primeOnFirstGesture();

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
