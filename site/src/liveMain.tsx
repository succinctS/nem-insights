import "@fontsource-variable/libre-franklin";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LivePage } from "./livePage";
import "./styles.css";
import "./live.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LivePage />
  </StrictMode>,
);
