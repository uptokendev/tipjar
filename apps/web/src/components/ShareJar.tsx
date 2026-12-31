/** Share a jar: the link, Post on X, a QR code, a website button and a README badge. */
import type { Jar } from "@tipjar/core";
import { useQuery } from "@tanstack/react-query";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { track } from "../analytics";
import { badgeUrl, getTokenInfo } from "../api";
import { Beer } from "./Beer";

function useCopy(value: string) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return { copied, copy };
}

/** A snippet to paste somewhere else, with its Copy button. */
function CodeBlock({ value }: { value: string }) {
  const { copied, copy } = useCopy(value);
  return (
    <div className="snippet">
      <pre className="code">{value}</pre>
      <button type="button" className="button amber" onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function CopyRow({ value, multiline = false, rows = 3, onCopy }: { value: string; multiline?: boolean; rows?: number; onCopy?: () => void }) {
  const { copied, copy } = useCopy(value);
  return (
    <div className={`copy-row${multiline ? " multiline" : ""}`}>
      {multiline ? (
        <textarea readOnly rows={rows} value={value} aria-label="Text to copy" onFocus={(e) => e.target.select()} />
      ) : (
        <input readOnly value={value} aria-label="Text to copy" onFocus={(e) => e.target.select()} />
      )}
      <button
        type="button"
        className="button amber"
        onClick={() => {
          copy();
          onCopy?.();
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function QrCode({ url, slug }: { url: string; slug: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    QRCode.toDataURL(url, { width: 1024, margin: 2, color: { dark: "#2A1B0D", light: "#FFFFFF" } })
      .then(setSrc)
      .catch(() => setSrc(null));
  }, [url]);
  if (!src) return null;
  return (
    <div className="qr">
      <img src={src} width={220} height={220} alt={`QR code for ${url}`} />
      <a className="button" href={src} download={`beer-${slug}.png`} onClick={() => track("share_click", { what: "jar" })}>
        Download PNG
      </a>
    </div>
  );
}

type Style = "amber" | "dark" | "corner";
const STYLES: { id: Style; name: string }[] = [
  { id: "amber", name: "Amber" },
  { id: "dark", name: "Dark" },
  { id: "corner", name: "Corner, floats" },
];

const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function WebsiteButton({ jar }: { jar: Jar }) {
  const origin = window.location.origin;
  const burnOnly = !!jar.burn?.tipsOff;
  const [style, setStyle] = useState<Style>("amber");
  const [side, setSide] = useState<"right" | "left">("right");
  const [burnWanted, setBurnWanted] = useState(false);
  const burn = !!jar.burn && (burnOnly || burnWanted);
  // null: the default label for the chosen mode.
  const [label, setLabel] = useState<string | null>(null);
  const token = useQuery({
    queryKey: ["token", jar.burn?.chain, jar.burn?.token],
    queryFn: () => getTokenInfo(jar.burn!.chain, jar.burn!.token),
    enabled: !!jar.burn,
    staleTime: 5 * 60_000,
  });
  const labels = burn
    ? [`Buy & burn${token.data?.symbol ? ` ${token.data.symbol}` : ""}`, "Buy & burn"]
    : ["Buy me a beer", "Buy us a beer"];
  const options = [...new Set(labels)];
  const shown = (label ?? "").trim() || options[0]!;
  const code =
    `<script src="${origin}/embed.js"\n  data-jar="${jar.slug}" data-label="${attr(shown)}"` +
    (style === "dark" ? ` data-theme="dark"` : "") +
    (style === "corner" ? ` data-corner="${side}"` : "") +
    (burn ? ` data-mode="burn"` : "") +
    ` async></script>`;
  const preview = (s: Style) => (
    <span className={`widget${s === "dark" ? " dark" : ""}`}>
      <Beer size={22} />
      <span className="widget-label">{shown}</span>
    </span>
  );

  return (
    <section className="card share-card share-button">
      <h2>Website button</h2>
      <div className="style-grid">
        {STYLES.map((s) => (
          <button type="button" key={s.id} className={`style-tile${style === s.id ? " on" : ""}`} aria-pressed={style === s.id} onClick={() => setStyle(s.id)}>
            {preview(s.id)}
            <span>{s.name}</span>
          </button>
        ))}
      </div>
      {style === "corner" && (
        <div className="chips" role="group" aria-label="Corner">
          {(["right", "left"] as const).map((c) => (
            <button type="button" key={c} className={`chip${side === c ? " on" : ""}`} aria-pressed={side === c} onClick={() => setSide(c)}>
              Bottom {c}
            </button>
          ))}
        </div>
      )}
      {jar.burn && (
        <label className="check-row">
          <input type="checkbox" checked={burn} disabled={burnOnly} onChange={(e) => { setBurnWanted(e.target.checked); setLabel(null); }} />
          Buy & burn button: opens the Buy & burn tab
        </label>
      )}
      <div className="field">
        <span className="label">Text on the button</span>
        <div className="chips">
          {options.map((o) => (
            <button type="button" key={o} className={`chip${shown === o ? " on" : ""}`} aria-pressed={shown === o} onClick={() => setLabel(o)}>
              {o}
            </button>
          ))}
        </div>
        <input aria-label="Your own button text" value={label ?? ""} maxLength={40} placeholder="Or type your own" onChange={(e) => setLabel(e.target.value)} />
      </div>
      <div className="label">Preview</div>
      <div className="site-preview">
        <div className="site-bar" aria-hidden="true">
          <i />
          <i />
          <i />
          <span>your website</span>
        </div>
        <div className="site-lines" aria-hidden="true">
          <b />
          <b />
          <b />
          <b />
        </div>
        <div className={`site-button ${style === "corner" ? `corner ${side}` : "inline"}`}>{preview(style)}</div>
      </div>
      <div className="label">Paste before the closing body tag</div>
      <CodeBlock value={code} />
      <p className="muted small">A click opens the jar in a small window, so the visitor stays on your page.</p>
    </section>
  );
}

export function ShareJar({ jar }: { jar: Jar }) {
  const origin = window.location.origin;
  const url = `${origin}/${jar.slug}`;
  const [qr, setQr] = useState(false);
  const post = `https://x.com/intent/post?text=${encodeURIComponent(`Buy ${jar.name} a beer`)}&url=${encodeURIComponent(url)}`;
  const spoken = `${window.location.host.replace(/\./g, " dot ").replace(/:/g, " colon ")} slash ${jar.slug.replace(/-/g, " dash ")}`;
  const markdown = `[![Buy me a beer](${origin}/badge/${jar.slug}.svg)](${url})`;
  return (
    <div className="share">
      <section className="card share-card share-link">
        <h2>Your link</h2>
        <CopyRow value={url} onCopy={() => track("share_click", { what: "jar" })} />
        <div className="chips">
          <a className="button dark" href={post} target="_blank" rel="noreferrer" onClick={() => track("share_click", { what: "jar" })}>
            Post on X
          </a>
          <button type="button" className="button" aria-expanded={qr} onClick={() => setQr(!qr)}>
            QR code for streams
          </button>
        </div>
        {qr && <QrCode url={url} slug={jar.slug} />}
        <div className="note">
          <strong>In a Space or on stream:</strong> say "{spoken}".
        </div>
        <div className="note">
          <strong>In a post:</strong> paste the link. It shows a card with your name, your logo and the total so far.
        </div>
      </section>
      <WebsiteButton jar={jar} />
      <section className="card share-card share-badge">
        <h2>README badge</h2>
        <img className="badge-preview" src={badgeUrl(jar.slug)} alt="Badge preview" />
        <CodeBlock value={markdown} />
        <p className="muted small">Works on GitHub, GitLab and any Markdown page. The total updates by itself.</p>
      </section>
    </div>
  );
}
