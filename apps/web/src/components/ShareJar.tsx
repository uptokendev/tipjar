/** The jar link, a README badge and a website button, ready to copy. */
import { useState } from "react";
import { badgeUrl } from "../api";

export function CopyRow({ value, multiline = false, rows = 3 }: { value: string; multiline?: boolean; rows?: number }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="copy-row">
      {multiline ? (
        <textarea readOnly rows={rows} value={value} onFocus={(e) => e.target.select()} />
      ) : (
        <input readOnly value={value} onFocus={(e) => e.target.select()} />
      )}
      <button className="button secondary" onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function ShareJar({ slug }: { slug: string }) {
  const origin = window.location.origin;
  const url = `${origin}/${slug}`;
  const badge = badgeUrl(slug);
  return (
    <div className="share">
      <div className="label">Link</div>
      <CopyRow value={url} />
      <div className="label">
        Badge for a README <img className="badge-preview" src={badge} alt="" />
      </div>
      <CopyRow value={`[![Tip](${badge})](${url})`} />
      <div className="label">Button for a website</div>
      <CopyRow multiline value={`<script src="${origin}/embed.js" data-jar="${slug}" async></script>`} />
      <div className="muted small">The button opens the jar in a small window. Add data-label="Support us" to change its text, data-theme="light" for a light button.</div>
    </div>
  );
}
