import { describe, expect, it } from "vitest";
import { domainSource, githubSource, jarAddressKey, jarFileFor, matchJarFile, verifySources } from "../../src/index.js";

const EVM = "0x1111111111111111111111111111111111111111";
const SOL = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const jar = { slug: "acme", wallets: { evm: { address: EVM, chains: ["base" as const] }, solana: { address: SOL } } };

describe("where a jar can be verified", () => {
  it("takes the host of the website link", () => {
    expect(domainSource("https://Example.org/about?x=1")).toMatchObject({ kind: "domain", label: "example.org", fileUrl: "https://example.org/.well-known/tipjar.json" });
    expect(domainSource("https://www.example.org.")?.label).toBe("www.example.org");
  });

  it("shows look-alike letters as punycode", () => {
    // "exаmple.org" with a Cyrillic а
    expect(domainSource("https://ex\u0430mple.org")?.label).toBe("xn--exmple-4nf.org");
  });

  it("refuses links that are not a public https site", () => {
    for (const w of ["http://example.org", "https://example.org:8443", "https://127.0.0.1", "https://[::1]", "https://localhost", "https://intranet", "https://u:p@example.org", "not a url", undefined]) {
      expect(domainSource(w), String(w)).toBeNull();
    }
  });

  it("takes the repo, or the owner's .github repo, from the GitHub link", () => {
    expect(githubSource("https://github.com/Acme/Tool/tree/main/docs")).toMatchObject({
      label: "github.com/acme/tool",
      fileUrl: "https://raw.githubusercontent.com/acme/tool/HEAD/tipjar.json",
      viewUrl: "https://github.com/acme/tool",
    });
    expect(githubSource("https://github.com/acme/tool.git")?.label).toBe("github.com/acme/tool");
    expect(githubSource("https://github.com/acme")).toMatchObject({ label: "github.com/acme", fileUrl: "https://raw.githubusercontent.com/acme/.github/HEAD/tipjar.json" });
    expect(githubSource("https://github.com/orgs/acme")?.label).toBe("github.com/acme");
  });

  it("refuses links that are not a GitHub repo or owner", () => {
    for (const g of ["https://gitlab.com/acme/tool", "http://github.com/acme", "https://github.com/", "https://github.com/-bad", "https://github.com/acme/..", "https://github.evil.com/acme", undefined]) {
      expect(githubSource(g), String(g)).toBeNull();
    }
  });

  it("lists the website first", () => {
    expect(verifySources({ links: { github: "https://github.com/acme/tool", website: "https://acme.dev" } }).map((s) => s.kind)).toEqual(["domain", "github"]);
    expect(verifySources({ links: {} })).toEqual([]);
  });
});

describe("the tipjar.json file", () => {
  it("is generated for the jar and matches it", () => {
    const text = jarFileFor(jar);
    expect(JSON.parse(text)).toEqual({ jars: [{ slug: "acme", evm: EVM, solana: SOL }] });
    expect(matchJarFile(text, jar)).toEqual({ ok: true, tokens: [] });
  });

  it("matches any case of the EVM address, a BOM, and other jars in the same file", () => {
    const text = "\uFEFF" + JSON.stringify({ jars: [{ slug: "other", evm: EVM }, { slug: "acme", evm: EVM.toUpperCase().replace("0X", "0x"), solana: SOL }] });
    expect(matchJarFile(text, jar)).toEqual({ ok: true, tokens: [] });
  });

  it("needs the slug and every wallet of the jar", () => {
    const cases: [unknown, RegExp][] = [
      ["{not json", /not valid JSON/],
      [{ jar: [] }, /no "jars" list/],
      [{ jars: [{ slug: "other", evm: EVM, solana: SOL }] }, /does not list the jar "acme"/],
      [{ jars: [{ slug: "acme", solana: SOL }] }, /does not list the jar's EVM wallet/],
      [{ jars: [{ slug: "acme", evm: "0x2222222222222222222222222222222222222222", solana: SOL }] }, /another EVM wallet/],
      [{ jars: [{ slug: "acme", evm: EVM }] }, /does not list the jar's Solana wallet/],
      [{ jars: [{ slug: "acme", evm: EVM, solana: SOL.toLowerCase() }] }, /another Solana wallet/],
      [{ jars: Array.from({ length: 101 }, (_, i) => ({ slug: `j${i}` })) }, /more than 100/],
    ];
    for (const [file, re] of cases) {
      const r = matchJarFile(typeof file === "string" ? file : JSON.stringify(file), jar);
      expect(r.ok, String(re)).toBe(false);
      expect(r.ok ? "" : r.reason).toMatch(re);
    }
  });

  it("does not ask for wallets the jar does not have", () => {
    const evmOnly = { slug: "acme", wallets: { evm: { address: EVM, chains: ["base" as const] } } };
    expect(matchJarFile(JSON.stringify({ jars: [{ slug: "acme", evm: EVM }] }), evmOnly)).toEqual({ ok: true, tokens: [] });
    expect(jarAddressKey(evmOnly)).toBe(`evm:${EVM}`);
    expect(jarAddressKey(jar)).toBe(`evm:${EVM}|solana:${SOL}`);
  });
});
