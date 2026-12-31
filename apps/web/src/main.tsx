import "./polyfills";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startAnalytics } from "./analytics";
import { App } from "./App";
import { queryClient } from "./queryClient";
import "@fontsource/bricolage-grotesque/600.css";
import "@fontsource/bricolage-grotesque/800.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "./styles.css";
import { anyRemembered } from "./wallet/remember";
import { loadWallets } from "./wallet/store";

// The wallet libraries are not loaded here (see wallet/store.ts), except for a visitor who had a
// wallet connected: it is restored on every page, without asking the wallet to show anything.
if (anyRemembered()) loadWallets();
startAnalytics();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
