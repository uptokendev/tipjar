import { type Jar } from "@tipjar/core";
import { useQuery } from "@tanstack/react-query";
import { useMemo, type ReactNode } from "react";
import { askAgain } from "./analytics";
import { getJar } from "./api";
import { Beer } from "./components/Beer";
import { ConsentBar } from "./components/ConsentBar";
import { EditGate } from "./components/EditGate";
import { HeaderWallet } from "./components/HeaderWallet";
import { JarEditor } from "./components/JarEditor";
import { ShareJar } from "./components/ShareJar";
import { NETWORK, REPO_URL } from "./config";
import { useHostJar } from "./components/HostBeer";
import { previewJar } from "./jars";
import { Home } from "./pages/Home";
import { MyJars } from "./pages/MyJars";
import { Privacy } from "./pages/Privacy";
import { JarPage } from "./pages/JarPage";

type Route =
  | { kind: "home" }
  | { kind: "new" }
  | { kind: "mine" }
  | { kind: "privacy" }
  | { kind: "preview"; jar: Jar }
  | { kind: "jar"; slug: string }
  | { kind: "edit"; slug: string }
  | { kind: "share"; slug: string }
  | { kind: "missing"; reason: string };

function route(): Route {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { kind: "home" };
  if (path === "/new") return { kind: "new" };
  if (path === "/mine") return { kind: "mine" };
  if (path === "/privacy") return { kind: "privacy" };
  if (path === "/preview") {
    try {
      return { kind: "preview", jar: previewJar(new URLSearchParams(window.location.search)) };
    } catch (e) {
      return { kind: "missing", reason: (e as Error).message };
    }
  }
  const parts = path.slice(1).split("/").map((p) => decodeURIComponent(p).toLowerCase());
  if (parts.length === 1) return { kind: "jar", slug: parts[0]! };
  if (parts.length === 2 && parts[1] === "edit") return { kind: "edit", slug: parts[0]! };
  if (parts.length === 2 && parts[1] === "share") return { kind: "share", slug: parts[0]! };
  return { kind: "missing", reason: "This page does not exist." };
}

function Missing({ reason }: { reason: string }) {
  return (
    <div className="card narrow">
      <h1>Jar not found</h1>
      <p className="muted">{reason}</p>
      <a href="/">Back to the start</a>
    </div>
  );
}

function LoadJar({ slug, children }: { slug: string; children: (jar: NonNullable<Awaited<ReturnType<typeof getJar>>>) => ReactNode }) {
  const q = useQuery({ queryKey: ["jar", slug], queryFn: () => getJar(slug), retry: 1 });
  if (q.isLoading) return <div className="card narrow muted">Loading…</div>;
  if (q.error) return <div className="card narrow hint error">{(q.error as Error).message}</div>;
  if (!q.data) return <Missing reason={`There is no jar called "${slug}".`} />;
  return <>{children(q.data)}</>;
}

export function App() {
  const r = useMemo(route, []);
  // Opened from a website's tip button: a small window, no footer.
  const embed = new URLSearchParams(window.location.search).has("embed");
  const host = useHostJar();
  return (
    <div className={`shell${embed ? " embed" : ""}`}>
      {NETWORK === "testnet" && <div className="testnet-bar">Testnet. Beers here are paid with test coins with no value.</div>}
      {!embed && (
        <header className="site-header">
          <a className="brand" href="/">
            <Beer size={32} />
            <span>Buy me a beer</span>
          </a>
          <nav className="site-nav">
            <a className="my-jars" href="/mine">
              My jars
            </a>
            <a className="button make-own" href="/new">
              Make your own jar
            </a>
          </nav>
          <HeaderWallet />
        </header>
      )}
      <main className="main">
        {r.kind === "home" && <Home />}
        {r.kind === "new" && <JarEditor mode="create" />}
        {r.kind === "mine" && <MyJars />}
        {r.kind === "privacy" && <Privacy />}
        {r.kind === "preview" && <JarPage jar={r.jar} />}
        {r.kind === "jar" && <LoadJar slug={r.slug}>{(jar) => <JarPage jar={jar} walletsChangedAt={jar.walletsChangedAt} verified={jar.verified} burnProven={jar.burnProven} tipsAllowed={jar.tipsAllowed} ownerX={jar.ownerProof === "x" ? jar.ownerX : null} />}</LoadJar>}
        {r.kind === "edit" && <LoadJar slug={r.slug}>{(jar) => <EditGate jar={jar} />}</LoadJar>}
        {r.kind === "share" && (
          <LoadJar slug={r.slug}>
            {(jar) => (
              <>
                <div className="page-intro">
                  <h1>Share your jar</h1>
                  <p>One link for posts and Spaces, a button for your website, a badge for your README.</p>
                  <a href={`/${jar.slug}`}>Back to {jar.name}</a>
                </div>
                <ShareJar jar={jar} />
              </>
            )}
          </LoadJar>
        )}
        {r.kind === "missing" && <Missing reason={r.reason} />}
      </main>
      <footer className={embed ? "footer footer-embed" : "footer"}>
        {host && (
          <span className="footer-support">
            Buy me a beer is free and open source. There is no fee on any beer. Buying {host.name} a beer helps keep it running.
          </span>
        )}
        <span>Beers go straight from your wallet to the project's wallet. This site never holds money.</span>
        <span>
          <a href={REPO_URL} target="_blank" rel="noreferrer">Open source</a> · by MemeWarzone
          {host && (
            <>
              {" · "}
              <a href={`/${host.slug}`}>Buy {host.name} a beer</a>
            </>
          )}
        </span>
        <span className="footer-privacy">
          <a href="/privacy">Privacy</a> ·{" "}
          <button type="button" className="link" onClick={askAgain}>
            Analytics choice
          </button>
        </span>
      </footer>
      <ConsentBar />
    </div>
  );
}
