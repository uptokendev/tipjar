/**
 * Tip button for any website.
 *
 *   <script src="https://tip.memewar.zone/embed.js" data-jar="my-project" async></script>
 *
 * Optional: data-label="Tip us" and data-theme="dark" | "light".
 *
 * The button is a plain link to the jar page, drawn in a shadow root so the site's CSS
 * cannot change it and it cannot change the site. A click opens the jar in a small
 * window, where the tipper connects their wallet. Nothing runs inside the host page
 * except this button: no wallet code, no tracking.
 */

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;
const DONE = "data-tipjar-done";

const STYLE = `
a { display: inline-flex; align-items: center; gap: 8px; padding: 9px 16px; border-radius: 999px;
    font: 600 15px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; text-decoration: none;
    cursor: pointer; border: 1px solid transparent; transition: transform .1s ease, filter .1s ease; }
a:hover { filter: brightness(1.08); }
a:active { transform: translateY(1px); }
a:focus-visible { outline: 2px solid #6d28d9; outline-offset: 2px; }
.dark { background: #1b1b1f; color: #fff; border-color: #34343a; }
.light { background: #fff; color: #1b1b1f; border-color: #d9d9de; }
svg { width: 18px; height: 18px; flex: none; }
`;

// A simple jar outline.
const ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="#a78bfa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3h8M9 3v3c-2.5 1-4 3-4 6v6a3 3 0 0 0 3 3h8a3 3 0 0 0 3-3v-6c0-3-1.5-5-4-6V3"/><path d="M9 13h6"/></svg>`;

function mount(script: HTMLScriptElement) {
  if (script.hasAttribute(DONE)) return;
  script.setAttribute(DONE, "");
  const slug = (script.dataset.jar ?? "").toLowerCase();
  if (!SLUG_RE.test(slug)) {
    console.warn("[tipjar] data-jar is missing or not a valid jar name");
    return;
  }
  const origin = new URL(script.src, location.href).origin;
  const url = `${origin}/${slug}`;
  const label = (script.dataset.label ?? "").trim().slice(0, 40) || "Tip us";
  const theme = script.dataset.theme === "light" ? "light" : "dark";

  const host = document.createElement("span");
  host.style.display = "inline-block";
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = STYLE;
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.className = theme;
  a.innerHTML = ICON;
  a.append(document.createTextNode(label));
  a.addEventListener("click", (e) => {
    const w = 460;
    const h = 780;
    const left = Math.max(0, (window.screenX ?? 0) + (window.outerWidth - w) / 2);
    const top = Math.max(0, (window.screenY ?? 0) + (window.outerHeight - h) / 3);
    const win = window.open(`${url}?embed=1`, `tipjar_${slug}`, `popup=yes,width=${w},height=${h},left=${left},top=${top}`);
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
