/**
 * First-party analytics. What happens on the page is posted to our own API (/api/events),
 * never to anyone else. Nothing here may throw into or delay the page: every call is
 * fire-and-forget.
 *
 * The visitor's choice is kept in localStorage. Yes: a random id is kept there too. No, or no
 * answer: no id, and the server counts with a hash that changes every day.
 */
import { useSyncExternalStore } from "react";
import { API_URL } from "./api";
import { watchWallets } from "./wallet/store";

export type Choice = "yes" | "no";

const CHOICE_KEY = "tipjar.analytics";
const ID_KEY = "tipjar.vid";

const read = (key: string) => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string | null) => {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Storage is blocked: the choice holds for this page only.
  }
};

// ---- the choice ----

const stored = read(CHOICE_KEY);
let choice: Choice | null = stored === "yes" || stored === "no" ? stored : null;
/**
 * The small window a website's button opens, only to pay. embed.js names it "tipjar_<jar>", which
 * stays when a link in it drops ?embed.
 */
function inButtonWindow(): boolean {
  try {
    return new URLSearchParams(window.location.search).has("embed") || window.name.startsWith("tipjar_");
  } catch {
    return false;
  }
}

/**
 * The bar is open: no choice yet, or the footer link reopened it. Not asked in the button's
 * window: without an earlier choice on this site, the visit there is counted as unanswered.
 */
let asking = choice === null && !inButtonWindow();
let memoryId: string | null = null;

let state = { choice, asking };
const listeners = new Set<() => void>();
const changed = () => {
  state = { choice, asking };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const consentState = () => state;
export const useConsent = () => useSyncExternalStore(subscribe, consentState);

export function askAgain() {
  asking = true;
  changed();
}

export function choose(next: Choice) {
  choice = next;
  asking = false;
  write(CHOICE_KEY, next);
  if (next === "no") {
    memoryId = null;
    write(ID_KEY, null);
  }
  changed();
  track("consent");
}

/** The random id, only after a yes. */
function visitorId(): string {
  const kept = read(ID_KEY) ?? memoryId;
  if (kept && /^[a-f0-9]{32}$/.test(kept)) return kept;
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  memoryId = id;
  write(ID_KEY, id);
  return id;
}

// ---- events ----

export type Event =
  | { type: "pageview"; referrer?: string }
  | { type: "engaged"; seconds: number }
  | { type: "wallet_connect"; kind: "evm" | "solana" }
  | { type: "beer_started"; chain: string; asset: string }
  | { type: "beer_sent"; chain: string; asset: string; usdCents: number; slug: string }
  | { type: "jar_created" }
  | { type: "share_click"; what: "jar" | "beer" }
  | { type: "consent" };

/** The path, with only the campaign tags of the query: the rest can hold anything. */
function pagePath(): string {
  const tags = new URLSearchParams();
  const all = new URLSearchParams(window.location.search);
  for (const key of ["utm_source", "utm_medium", "utm_campaign"]) {
    const value = all.get(key);
    if (value) tags.set(key, value.slice(0, 60));
  }
  const query = tags.toString();
  return `${window.location.pathname}${query ? `?${query}` : ""}`.slice(0, 500);
}

export function track(name: Event["type"], data: Record<string, unknown> = {}): void {
  try {
    const body = JSON.stringify({ ...data, type: name, path: pagePath(), consent: choice ?? "unanswered", ...(choice === "yes" ? { vid: visitorId() } : {}) });
    const url = `${API_URL}/api/events`;
    // A beacon is sent even while the page is closing. Where it is refused, a kept-alive request.
    if (navigator.sendBeacon?.(url, body)) return;
    void fetch(url, { method: "POST", body, keepalive: true }).catch(() => {});
  } catch {
    // Counting is never worth an error on the page.
  }
}

/** Once, when the page loads: the page view, the time it is on screen, and wallet connects. */
export function startAnalytics(): void {
  try {
    track("pageview", { referrer: document.referrer });

    let since = document.visibilityState === "visible" ? Date.now() : null;
    const hidden = () => {
      if (since === null) return;
      const seconds = Math.min(Math.round((Date.now() - since) / 1000), 1800);
      since = null;
      if (seconds >= 1) track("engaged", { seconds });
    };
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") hidden();
      else since ??= Date.now();
    });
    window.addEventListener("pagehide", hidden);

    // A wallet that is connected, also one restored from the last page: once per page and kind.
    const seen = new Set<string>();
    watchWallets((wallets) => {
      for (const [kind, connected] of [["evm", wallets.evm.isConnected], ["solana", wallets.solana.connected]] as const) {
        if (!connected || seen.has(kind)) continue;
        seen.add(kind);
        track("wallet_connect", { kind });
      }
    });
  } catch {
    // Same: the page works without it.
  }
}
