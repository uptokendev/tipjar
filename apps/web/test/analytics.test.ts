import { afterEach, describe, expect, it, vi } from "vitest";

const VID = "a".repeat(32);

/** The page's analytics, loaded fresh in a window with this query, window name and storage. */
async function load({ search = "", name = "", stored = {} as Record<string, string> } = {}) {
  const kept = new Map(Object.entries(stored));
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("window", {
    name,
    location: { search, pathname: "/acme", origin: "http://localhost:5173" },
    localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
  });
  vi.stubGlobal("navigator", { sendBeacon: (_url: string, body: string) => (sent.push(JSON.parse(body)), true) });
  vi.resetModules();
  const analytics = await import("../src/analytics");
  return { ...analytics, sent, kept };
}
afterEach(() => vi.unstubAllGlobals());

describe("the analytics question", () => {
  it("is asked on the site until answered", async () => {
    expect((await load()).consentState().asking).toBe(true);
    expect((await load({ stored: { "tipjar.analytics": "no" } })).consentState().asking).toBe(false);
  });

  it("is not asked in the website button's window, which counts as unanswered without an id", async () => {
    for (const where of [{ search: "?embed=1" }, { search: "?embed=1&mode=burn" }, { name: "tipjar_acme" }]) {
      const page = await load(where);
      expect(page.consentState().asking, JSON.stringify(where)).toBe(false);
      page.track("pageview");
      expect(page.sent).toEqual([{ type: "pageview", path: "/acme", consent: "unanswered" }]);
      expect(page.kept.size).toBe(0);
    }
  });

  it("keeps to a choice made on the site, in the button's window too", async () => {
    const yes = await load({ search: "?embed=1", stored: { "tipjar.analytics": "yes", "tipjar.vid": VID } });
    yes.track("pageview");
    expect(yes.sent).toEqual([{ type: "pageview", path: "/acme", consent: "yes", vid: VID }]);
    const no = await load({ search: "?embed=1", stored: { "tipjar.analytics": "no" } });
    no.track("pageview");
    expect(no.sent).toEqual([{ type: "pageview", path: "/acme", consent: "no" }]);
  });
});
