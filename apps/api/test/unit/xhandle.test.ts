import { describe, expect, it } from "vitest";
import { parseXLink, sameHandle } from "../../src/xhandle.js";

const handle = (raw: unknown) => {
  const r = parseXLink(raw);
  return r?.ok ? r.handle : r;
};

describe("reading an X link", () => {
  it("takes profile links on x.com and twitter.com, with www. or mobile., any scheme or none", () => {
    for (const raw of [
      "https://x.com/MemeWarzone",
      "https://twitter.com/MemeWarzone",
      "http://x.com/MemeWarzone",
      "https://www.x.com/MemeWarzone",
      "https://mobile.twitter.com/MemeWarzone",
      "https://www.twitter.com/MemeWarzone/",
      "x.com/MemeWarzone",
      "twitter.com/MemeWarzone",
      "www.x.com/MemeWarzone",
      "mobile.x.com/MemeWarzone",
      "HTTPS://X.COM/MemeWarzone",
      "  https://x.com/MemeWarzone  ",
    ]) {
      expect(handle(raw), raw).toBe("MemeWarzone");
    }
  });

  it("strips query strings and fragments", () => {
    expect(handle("https://x.com/MemeWarzone?s=21&t=abc")).toBe("MemeWarzone");
    expect(handle("https://twitter.com/MemeWarzone#top")).toBe("MemeWarzone");
    expect(handle("https://x.com/a_b_1?lang=en#x")).toBe("a_b_1");
  });

  it("an X Community is not an account", () => {
    expect(parseXLink("https://x.com/i/communities/1789")).toEqual({ ok: false, kind: "community" });
    expect(parseXLink("https://twitter.com/i/communities/1789/about")).toEqual({ ok: false, kind: "community" });
    expect(parseXLink("x.com/i/communities/1789")).toEqual({ ok: false, kind: "community" });
  });

  it("a single post is not the coin's account", () => {
    expect(parseXLink("https://x.com/bob/status/1234567890")).toEqual({ ok: false, kind: "post" });
    expect(parseXLink("https://twitter.com/bob/status/1234567890?s=20")).toEqual({ ok: false, kind: "post" });
    expect(parseXLink("https://x.com/bob/status/1234567890/photo/1")).toEqual({ ok: false, kind: "post" });
  });

  it("intents, search, hashtags, pages and other paths do not count", () => {
    for (const raw of [
      "https://x.com/intent/follow?screen_name=bob",
      "https://twitter.com/intent/user?screen_name=bob",
      "https://x.com/search?q=bob",
      "https://x.com/hashtag/bob",
      "https://x.com/home",
      "https://x.com/explore",
      "https://x.com/i/flow/login",
      "https://x.com/settings",
      "https://x.com/bob/with_replies",
      "https://x.com/bob/media",
      "https://x.com/",
      "https://x.com",
    ]) {
      expect(parseXLink(raw), raw).toEqual({ ok: false, kind: "other" });
    }
  });

  it("other sites, look-alike hosts, bare handles and odd links do not count", () => {
    for (const raw of [
      "@MemeWarzone",
      "MemeWarzone",
      "https://x.com.evil.example/MemeWarzone",
      "https://evilx.com/MemeWarzone",
      "https://nitter.net/MemeWarzone",
      "https://t.me/MemeWarzone",
      "https://x.com:8443/MemeWarzone",
      "https://user:pass@x.com/MemeWarzone",
      "ftp://x.com/MemeWarzone",
      "javascript:alert(1)",
      "https://x.com/this_name_is_too_long_for_x",
      "https://x.com/bad-name",
      "https://x.com/bad.name",
      "https://x.com/%40bob",
      "https://x.com/Meme Warzone",
      `https://x.com/${"a".repeat(400)}`,
    ]) {
      expect(parseXLink(raw), raw).toEqual({ ok: false, kind: "other" });
    }
  });

  it("no link at all is not a link", () => {
    expect(parseXLink(undefined)).toBeNull();
    expect(parseXLink(null)).toBeNull();
    expect(parseXLink("")).toBeNull();
    expect(parseXLink("   ")).toBeNull();
    expect(parseXLink(42)).toBeNull();
    expect(parseXLink({ url: "https://x.com/bob" })).toBeNull();
  });

  it("compares handles ignoring case", () => {
    expect(sameHandle("MemeWarzone", "memewarzone")).toBe(true);
    expect(sameHandle("MemeWarzone", "MemeWarzone_")).toBe(false);
  });
});
