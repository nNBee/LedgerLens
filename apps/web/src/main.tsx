import "./shared/global.css";
import { createRoot } from "react-dom/client";
import { App } from "./app/Dashboard";

const root = document.getElementById("root");
if (!root) throw new Error("Missing React root");
createRoot(root).render(<App />);
