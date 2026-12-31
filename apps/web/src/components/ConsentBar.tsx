/** Asks once whether analytics may keep a random id. It takes its own room at the bottom: it never covers the page for good. */
import { choose, useConsent } from "../analytics";

export function ConsentBar() {
  const { choice, asking } = useConsent();
  if (!asking) return null;
  return (
    <div className="consent-bar" role="region" aria-label="Analytics choice">
      <p>
        May we keep a random id in your browser, to count returning visitors? With No we count without it. <a href="/privacy">Privacy</a>
        {choice && <span className="consent-now"> Now: {choice === "yes" ? "Yes" : "No"}.</span>}
      </p>
      <div className="consent-buttons">
        <button type="button" className="button" onClick={() => choose("yes")}>
          Yes
        </button>
        <button type="button" className="button" onClick={() => choose("no")}>
          No
        </button>
      </div>
    </div>
  );
}
