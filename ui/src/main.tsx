import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { applyColorScheme, getInitialColorScheme } from "./theme";
import App from "./App";

applyColorScheme(getInitialColorScheme());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
