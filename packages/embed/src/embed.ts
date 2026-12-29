/**
 * "Buy me a beer" button for any website.
 *
 *   <script src="https://beer.memewar.zone/embed.js" data-jar="my-project" async></script>
 *
 * Optional:
 *   data-label="Buy us a beer"   the text, up to 40 characters
 *   data-theme="amber"           "amber" (default), "dark" or "light"
 *   data-corner="right"          "right" or "left": fixed in that bottom corner of the page
 *   data-mode="burn"             opens the jar on Buy & burn (the text is then "Buy & burn")
 *
 * The button is a plain link to the jar page, drawn in a closed shadow root so the site's
 * CSS cannot change it and it cannot change the site. A click opens the jar in a small
 * window, where the tipper connects their wallet. Nothing runs inside the host page
 * except this button: no wallet code, no tracking, no fonts or other files loaded.
 */

import { BEER_COLORS, beerSvg } from "../../core/src/beer.js";

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;
const DONE = "data-tipjar-done";
const { ink, beer, foam } = BEER_COLORS;

// The fonts are used when the visitor has them; nothing is downloaded.
const STYLE = `
a { display: inline-flex; align-items: center; gap: 8px; padding: 8px 18px; border-radius: 999px;
    font: 800 16px/1.25 "Bricolage Grotesque", Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    letter-spacing: normal; text-transform: none; white-space: nowrap; text-decoration: none; cursor: pointer;
    border: 2.5px solid ${ink}; box-shadow: 0 3px 0 ${ink}; transition: transform .1s ease, box-shadow .1s ease, filter .1s ease; }
a:hover { filter: brightness(1.06); }
a:active { transform: translateY(2px); box-shadow: 0 1px 0 ${ink}; }
a:focus-visible { outline: 2px solid #8A4B00; outline-offset: 3px; }
.amber { background: ${beer}; color: ${ink}; }
.dark { background: ${ink}; color: #FFF8EC; }
.light { background: ${foam}; color: ${ink}; }
svg { width: 22px; height: 26px; flex: none; }
`;

function mount(script: HTMLScriptElement) {
  if (script.hasAttribute(DONE)) return;
  script.setAttribute(DONE, "");
  const slug = (script.dataset.jar ?? "").toLowerCase();
  if (!SLUG_RE.test(slug)) {
    console.warn("[tipjar] data-jar is missing or not a valid jar name");
    return;
  }
  const burn = script.dataset.mode === "burn";
  const origin = new URL(script.src, location.href).origin;
  const url = `${origin}/${slug}${burn ? "?mode=burn" : ""}`;
  const label = (script.dataset.label ?? "").trim().slice(0, 40) || (burn ? "Buy & burn" : "Buy me a beer");
  const theme = script.dataset.theme === "dark" || script.dataset.theme === "light" ? script.dataset.theme : "amber";
  const corner = script.dataset.corner === "right" || script.dataset.corner === "left" ? script.dataset.corner : null;

  const host = document.createElement("span");
  host.style.display = "inline-block";
  if (corner) {
    // "important": a site's rule for spans must not move or unpin the button.
    for (const [k, v] of [["position", "fixed"], ["bottom", "20px"], [corner, "20px"], ["z-index", "2147483000"]] as const) {
      host.style.setProperty(k, v, "important");
    }
  }
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = STYLE;
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.className = theme;
  // On the dark button the mug's dark lines would vanish: draw them light.
  const mug = beerSvg({ size: 22 });
  a.innerHTML = theme === "dark" ? mug.replaceAll(`stroke="${ink}"`, 'stroke="#FFF8EC"') : mug;
  a.append(document.createTextNode(label));
  a.addEventListener("click", (e) => {
    const w = 460;
    const h = 780;
    const left = Math.max(0, (window.screenX ?? 0) + (window.outerWidth - w) / 2);
    const top = Math.max(0, (window.screenY ?? 0) + (window.outerHeight - h) / 3);
    const popup = `${origin}/${slug}?embed=1${burn ? "&mode=burn" : ""}`;
    const win = window.open(popup, `tipjar_${slug}`, `popup=yes,width=${w},height=${h},left=${left},top=${top}`);
    if (win) {
      try {
        win.opener = null; // the jar window cannot reach back into this page
      } catch {
        // already navigated cross-origin: nothing to clear
      }
      e.preventDefault();
    }
    // Popup blocked: the link opens the jar in a new tab instead.
  });
  root.append(style, a);
  script.after(host);
}

function run() {
  const current = document.currentScript as HTMLScriptElement | null;
  if (current?.dataset.jar !== undefined) mount(current);
  // Several buttons on one page, or the script loaded once for many tags.
  document.querySelectorAll<HTMLScriptElement>(`script[data-jar][src*="embed.js"]:not([${DONE}])`).forEach(mount);
}

run();
