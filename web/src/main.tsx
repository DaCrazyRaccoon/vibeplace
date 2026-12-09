// First: the saved palette is in place before any other module reads it.
import "@/game/palette-cache";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import "@fontsource-variable/mona-sans/index.css";
import "@fontsource-variable/pixelify-sans/index.css";
import "./index.css";
import App from "./App.tsx";
import { ThemeProvider } from "@/lib/theme";
import { installChunkReload } from "@/lib/chunk-reload";

// A deploy can delete the chunks an open tab still asks for: reload once
// per session to pick up the new build (audit B-49).
installChunkReload();

// NOTE: no <StrictMode> — it double-runs canvas/map effects.
createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </BrowserRouter>,
);
