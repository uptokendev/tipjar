import { type Jar } from "@tipjar/core";
import { useQuery } from "@tanstack/react-query";
import { useMemo, type ReactNode } from "react";
import { getJar } from "./api";
import { JarEditor } from "./components/JarEditor";
import { NETWORK, REPO_URL } from "./config";
import { previewJar } from "./jars";
import { Home } from "./pages/Home";
import { JarPage } from "./pages/JarPage";

type Route =
  | { kind: "home" }
  | { kind: "new" }
  | { kind: "preview"; jar: Jar }
  | { kind: "jar"; slug: string }
  | { kind: "edit"; slug: string }
  | { kind: "missing"; reason: string };

function route(): Route {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { kind: "home" };
  if (path === "/new") return { kind: "new" };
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
  return { kind: "missing", reason: "This page does not exist." };
}

function Missing({ reason }: { reason: string }) {
  return (
    <div className="card">
      <h1>Jar not found</h1>
      <p className="muted">{reason}</p>
      <a href="/">Back to the start</a>
    </div>
  );
}

function LoadJar({ slug, children }: { slug: string; children: (jar: NonNullable<Awaited<ReturnType<typeof getJar>>>) => ReactNode }) {
  const q = useQuery({ queryKey: ["jar", slug], queryFn: () => getJar(slug), retry: 1 });
  if (q.isLoading) return <div className="card muted">Loading…</div>;
  if (q.error) return <div className="card hint error">{(q.error as Error).message}</div>;
  if (!q.data) return <Missing reason={`There is no jar called "${slug}".`} />;
  return <>{children(q.data)}</>;
}

export function App() {
  const r = useMemo(route, []);
  // Opened from a website's tip button: a small window, no footer.
  const embed = new URLSearchParams(window.location.search).has("embed");
  return (
    <div className={`shell${embed ? " embed" : ""}`}>
      {NETWORK === "testnet" && <div className="testnet-bar">Testnet. Tips here use test coins with no value.</div>}
      <main className="main">
        {r.kind === "home" && <Home />}
        {r.kind === "new" && <JarEditor mode="create" />}
        {r.kind === "preview" && <JarPage jar={r.jar} />}
        {r.kind === "jar" && <LoadJar slug={r.slug}>{(jar) => <JarPage jar={jar} walletsChangedAt={jar.walletsChangedAt} verified={jar.verified} burnProven={jar.burnProven} />}</LoadJar>}
        {r.kind === "edit" && <LoadJar slug={r.slug}>{(jar) => <JarEditor mode="edit" jar={jar} />}</LoadJar>}
        {r.kind === "missing" && <Missing reason={r.reason} />}
      </main>
      <footer className={embed ? "footer footer-embed" : "footer"}>
        <span>Tips go straight from your wallet to the project's wallet. This site never holds funds.</span>
        <span>
          <a href={REPO_URL} target="_blank" rel="noreferrer">Open source</a> · by MemeWarzone
        </span>
      </footer>
    </div>
  );
}
