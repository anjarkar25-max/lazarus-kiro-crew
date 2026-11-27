// DEV-ONLY entry for `npm run preview`: mounts the real ui/src/App.tsx inside the Kiro Crew dark frame.
// Plain JS on purpose: it is not part of the TypeScript project or of the shipped bundle.
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import "./preview.css";
import Page from "../src/App.tsx";

const info = await fetch("/__preview/config").then((r) => r.json()).catch(() => ({ target: "unknown" }));
document.getElementById("preview-target").textContent = info.target;
createRoot(document.getElementById("kc-page")).render(createElement(Page));
