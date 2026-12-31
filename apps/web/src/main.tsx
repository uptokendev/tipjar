import "./polyfills";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startAnalytics } from "./analytics";
import { App, route } from "./App";
import { queryClient } from "./queryClient";
import { getJar, getTips, type TipPage } from "./api";
import { beerQuery } from "./components/BeerReceipt";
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
const root = document.getElementById("root")!;
const render = () =>
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );

// The server writes the page's content into #root, and React clears it when it starts. On a jar
// page, read the jar first, so that content stays until the app has the same to show.
const r = route();
if (root.firstElementChild && (r.kind === "jar" || r.kind === "beer")) {
  const read = Promise.all([
    queryClient.prefetchQuery({ queryKey: ["jar", r.slug], queryFn: () => getJar(r.slug) }),
    queryClient.prefetchInfiniteQuery({ queryKey: ["tips", r.slug], queryFn: () => getTips(r.slug), initialPageParam: null, getNextPageParam: (page: TipPage) => page.next }),
    r.kind === "beer" ? queryClient.prefetchQuery(beerQuery(r.slug, r.chain, r.tx)) : null,
  ]);
  void Promise.race([read, new Promise((done) => setTimeout(done, 4000))]).finally(render);
} else render();
