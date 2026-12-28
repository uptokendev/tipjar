import { type Jar } from "@tipjar/core";
import { useMemo } from "react";
import { NETWORK, REPO_URL } from "./config";
import { JARS, previewJar } from "./jars";
import { Home } from "./pages/Home";
import { JarPage } from "./pages/JarPage";

function route(): { kind: "home" } | { kind: "jar"; jar: Jar } | { kind: "missing"; reason: string } {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { kind: "home" };
  if (path === "/preview") {
    try {
      return { kind: "jar", jar: previewJar(new URLSearchParams(window.location.search)) };
    } catch (e) {
      return { kind: "missing", reason: (e as Error).message };
    }
  }
  const slug = decodeURIComponent(path.slice(1)).toLowerCase();
  const jar = JARS.get(slug);
  return jar ? { kind: "jar", jar } : { kind: "missing", reason: `There is no jar called "${slug}".` };
}

export function App() {
  const r = useMemo(route, []);
  return (
    <div className="shell">
      {NETWORK === "testnet" && <div className="testnet-bar">Testnet. Tips here use test coins with no value.</div>}
      <main className="main">
        {r.kind === "home" && <Home />}
        {r.kind === "jar" && <JarPage jar={r.jar} />}
        {r.kind === "missing" && (
          <div className="card">
            <h1>Jar not found</h1>
            <p className="muted">{r.reason}</p>
            <a href="/">Back to the start</a>
          </div>
        )}
      </main>
      <footer className="footer">
        <span>Tips go straight from your wallet to the project's wallet. This site never holds funds.</span>
        <span>
          <a href={REPO_URL} target="_blank" rel="noreferrer">Open source</a> · by MemeWarzone
        </span>
      </footer>
    </div>
  );
}
