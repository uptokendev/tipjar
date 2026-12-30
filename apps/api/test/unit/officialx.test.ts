import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  createOfficialX,
  DEXSCREENER_CHAIN,
  METAPLEX_PROGRAM,
  metadataUrl,
  metaplexUri,
  OFFICIAL_FAILED_TTL_MS,
  OFFICIAL_TTL_MS,
  safeJsonFetcher,
  TOKEN_2022_PROGRAM,
  token2022Uri,
  type SolanaAccount,
} from "../../src/officialx.js";
import { FetchFailure, type FetchedFile } from "../../src/safefetch.js";

const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const TOKEN = "0x532f27101965dd16442E59d40670FaF5eBB142E4";
const URI = "https://ipfs.io/ipfs/QmMetadataFileForThisCoin1234567890";

const str = (s: string, pad = 0) => {
  const bytes = Buffer.concat([Buffer.from(s, "utf8"), Buffer.alloc(Math.max(0, pad - Buffer.byteLength(s)))]);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length);
  return Buffer.concat([len, bytes]);
};

/** A Metaplex metadata account as the program writes it (strings padded with zero bytes). */
function metaplexAccount(mint: string, uri: string): SolanaAccount {
  const data = Buffer.concat([Buffer.from([4]), Keypair.generate().publicKey.toBuffer(), new PublicKey(mint).toBuffer(), str("Coin", 32), str("COIN", 10), str(uri, 200), Buffer.from([0, 0, 0, 1, 1])]);
  return { owner: METAPLEX_PROGRAM, data };
}

/** A Token-2022 mint with a metadata pointer and the metadata extension. */
function token2022Account(mint: string, uri: string | null): SolanaAccount {
  const tlv = (type: number, value: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt16LE(type, 0);
    head.writeUInt16LE(value.length, 2);
    return Buffer.concat([head, value]);
  };
  const pointer = tlv(18, Buffer.concat([Buffer.alloc(32), new PublicKey(mint).toBuffer()]));
  const meta = uri === null ? Buffer.alloc(0) : tlv(19, Buffer.concat([Buffer.alloc(32), new PublicKey(mint).toBuffer(), str("Coin"), str("COIN"), str(uri), Buffer.alloc(4)]));
  const base = Buffer.alloc(165);
  return { owner: TOKEN_2022_PROGRAM, data: Buffer.concat([base, Buffer.from([1]), pointer, meta]) };
}

const splMint = (): SolanaAccount => ({ owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: Buffer.alloc(82) });

/** A fake chain and web: accounts by address, files by URL (an Error: the read fails). */
function world(network: "mainnet" | "testnet" = "mainnet") {
  const metaplexPda = PublicKey.findProgramAddressSync([Buffer.from("metadata"), new PublicKey(METAPLEX_PROGRAM).toBuffer(), new PublicKey(MINT).toBuffer()], new PublicKey(METAPLEX_PROGRAM))[0].toBase58();
  const accounts = new Map<string, SolanaAccount>();
  const files = new Map<string, unknown | Error | FetchedFile>();
  const asked: string[] = [];
  const state = { rpcDown: false, t: 1_000_000 };
  const officialX = createOfficialX({
    network,
    now: () => state.t,
    solanaAccounts: async (addresses) => {
      asked.push(`rpc:${addresses.join(",")}`);
      if (state.rpcDown) throw new Error("connect ECONNREFUSED");
      return addresses.map((a) => accounts.get(a) ?? null);
    },
    fetchJson: async (url, { maxBytes }) => {
      asked.push(`${url} (${maxBytes})`);
      const v = files.get(url);
      if (v === undefined) return { status: 404, body: "", url };
      if (v instanceof Error) throw v;
      if (v && typeof v === "object" && "status" in (v as object) && "body" in (v as object)) return v as FetchedFile;
      return { status: 200, body: typeof v === "string" ? v : JSON.stringify(v), url };
    },
  });
  return { officialX, accounts, files, asked, state, metaplexPda };
}

const dex = (chain: string, address: string, socials: unknown[]) => ({ chainId: chain, baseToken: { address }, info: { socials } });
const DEX_SOL = `https://api.dexscreener.com/tokens/v1/solana/${MINT}`;

describe("the coin's official X on Solana: token metadata first", () => {
  it("reads the Metaplex metadata file's twitter field", async () => {
    const w = world();
    w.accounts.set(MINT, splMint());
    w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI));
    w.files.set(URI, { name: "Coin", twitter: "https://x.com/CoinOfficial", website: "https://coin.example" });
    expect(await w.officialX.lookup("solana", MINT)).toEqual({ status: "found", handle: "CoinOfficial", source: "metadata" });
    expect(w.asked).toEqual([`rpc:${MINT},${w.metaplexPda}`, `${URI} (65536)`]); // DexScreener not asked
  });

  it("reads extensions.twitter, and a Token-2022 mint's own metadata extension", async () => {
    const w = world();
    w.accounts.set(MINT, token2022Account(MINT, "ipfs://QmToken2022MetadataFile123456789"));
    w.files.set("https://ipfs.io/ipfs/QmToken2022MetadataFile123456789", { extensions: { twitter: "twitter.com/coin_2022" } });
    expect(await w.officialX.lookup("solana", MINT)).toEqual({ status: "found", handle: "coin_2022", source: "metadata" });
  });

  it("a Token-2022 mint without the extension falls back to the Metaplex account", async () => {
    const w = world();
    w.accounts.set(MINT, token2022Account(MINT, null));
    w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI));
    w.files.set(URI, { twitter: "https://x.com/MetaplexOne" });
    expect(await w.officialX.lookup("solana", MINT)).toMatchObject({ handle: "MetaplexOne", source: "metadata" });
  });

  it("the metadata wins over DexScreener when it names a profile", async () => {
    const w = world();
    w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI));
    w.files.set(URI, { twitter: "https://x.com/FromMetadata" });
    w.files.set(DEX_SOL, [dex("solana", MINT, [{ type: "twitter", url: "https://x.com/FromDex" }])]);
    expect(await w.officialX.lookup("solana", MINT)).toMatchObject({ handle: "FromMetadata", source: "metadata" });
  });

  it("falls back to DexScreener when the metadata has no X, an X Community, or no metadata at all", async () => {
    for (const json of [{ name: "no x" }, { twitter: "https://x.com/i/communities/123" }, { twitter: "" }, null]) {
      const w = world();
      if (json) {
        w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI));
        w.files.set(URI, json);
      }
      w.files.set(DEX_SOL, [dex("solana", MINT, [{ type: "website", url: "https://coin.example" }, { type: "twitter", url: "https://x.com/FromDex" }])]);
      expect(await w.officialX.lookup("solana", MINT), JSON.stringify(json)).toEqual({ status: "found", handle: "FromDex", source: "dexscreener" });
    }
  });

  it("says why when neither source names a profile", async () => {
    const w = world();
    w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI));
    w.files.set(URI, { twitter: "https://x.com/i/communities/123" });
    w.files.set(DEX_SOL, []);
    expect(await w.officialX.lookup("solana", MINT)).toEqual({ status: "none", reason: "community" });

    const post = world();
    post.files.set(DEX_SOL, [dex("solana", MINT, [{ type: "twitter", url: "https://x.com/bob/status/1" }])]);
    expect(await post.officialX.lookup("solana", MINT)).toEqual({ status: "none", reason: "post" });

    const nothing = world();
    nothing.files.set(DEX_SOL, []);
    expect(await nothing.officialX.lookup("solana", MINT)).toEqual({ status: "none", reason: "none" });
  });

  it("two different accounts in the metadata is no account, and DexScreener is not asked", async () => {
    const w = world();
    w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI));
    w.files.set(URI, { twitter: "https://x.com/One", extensions: { twitter: "https://x.com/Two" } });
    w.files.set(DEX_SOL, [dex("solana", MINT, [{ type: "twitter", url: "https://x.com/One" }])]);
    expect(await w.officialX.lookup("solana", MINT)).toEqual({ status: "none", reason: "conflict" });
    expect(w.asked.some((a) => a.includes("dexscreener"))).toBe(false);
    // The same account twice (any letter case) is one account.
    w.files.set(URI, { twitter: "https://x.com/One", extensions: { twitter: "https://twitter.com/one?s=1" } });
    expect(await w.officialX.lookup("solana", MINT, { fresh: true })).toMatchObject({ status: "found", handle: "One" });
  });

  it("a metadata read that fails is a failure: DexScreener does not stand in for it", async () => {
    const cases: [string, (w: ReturnType<typeof world>) => void][] = [
      ["RPC down", (w) => (w.state.rpcDown = true)],
      ["file 404", (w) => w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI))],
      ["file 500", (w) => (w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI)), w.files.set(URI, { status: 503, body: "", url: URI }))],
      ["timeout", (w) => (w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI)), w.files.set(URI, new FetchFailure("The site took too long to answer", false)))],
      ["private address", (w) => (w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI)), w.files.set(URI, new FetchFailure("The site's name points to a private address", true)))],
      ["not JSON", (w) => (w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI)), w.files.set(URI, "<html>"))],
      ["JSON array", (w) => (w.accounts.set(w.metaplexPda, metaplexAccount(MINT, URI)), w.files.set(URI, [1, 2]))],
      ["http uri", (w) => w.accounts.set(w.metaplexPda, metaplexAccount(MINT, "http://coin.example/meta.json"))],
      ["broken account", (w) => w.accounts.set(w.metaplexPda, { owner: METAPLEX_PROGRAM, data: Buffer.concat([metaplexAccount(MINT, URI).data.subarray(0, 70)]) })],
    ];
    for (const [name, arrange] of cases) {
      const w = world();
      arrange(w);
      w.files.set(DEX_SOL, [dex("solana", MINT, [{ type: "twitter", url: "https://x.com/FromDex" }])]);
      const r = await w.officialX.lookup("solana", MINT);
      expect(r.status, name).toBe("failed");
      expect(w.asked.some((a) => a.includes("dexscreener")), name).toBe(false);
    }
  });

  it("ignores metadata accounts of another mint or another program", async () => {
    const other = Keypair.generate().publicKey.toBase58();
    expect(metaplexUri(metaplexAccount(other, URI), MINT)).toBeNull();
    expect(metaplexUri({ ...metaplexAccount(MINT, URI), owner: TOKEN_2022_PROGRAM }, MINT)).toBeNull();
    expect(metaplexUri(metaplexAccount(MINT, URI), MINT)).toBe(URI);
    expect(token2022Uri(token2022Account(other, URI), MINT)).toBeNull();
    expect(token2022Uri({ ...token2022Account(MINT, URI), owner: METAPLEX_PROGRAM }, MINT)).toBeNull();
    expect(token2022Uri(token2022Account(MINT, URI), MINT)).toBe(URI);
  });
});

describe("the coin's official X from DexScreener", () => {
  it("uses DexScreener's own chain ids", () => {
    expect(DEXSCREENER_CHAIN).toEqual({ solana: "solana", ethereum: "ethereum", base: "base", arbitrum: "arbitrum", bnb: "bsc", robinhood: "robinhood" });
  });

  it("is the only source on EVM chains, and reads only this token's pairs on this chain", async () => {
    const w = world();
    const url = `https://api.dexscreener.com/tokens/v1/bsc/${TOKEN}`;
    w.files.set(url, [
      dex("bsc", "0x0000000000000000000000000000000000000001", [{ type: "twitter", url: "https://x.com/QuoteToken" }]),
      dex("ethereum", TOKEN, [{ type: "twitter", url: "https://x.com/OtherChain" }]),
      dex("bsc", TOKEN.toLowerCase(), [{ type: "telegram", url: "https://t.me/coin" }, { type: "twitter", url: "https://x.com/BnbCoin" }]),
      { chainId: "bsc", baseToken: { address: TOKEN } }, // no info
      null,
      "junk",
    ]);
    expect(await w.officialX.lookup("bnb", TOKEN)).toEqual({ status: "found", handle: "BnbCoin", source: "dexscreener" });
    expect(w.asked).toEqual([`${url} (524288)`]);
  });

  it("covers Robinhood Chain", async () => {
    const w = world();
    w.files.set(`https://api.dexscreener.com/tokens/v1/robinhood/${TOKEN}`, [dex("robinhood", TOKEN, [{ type: "twitter", url: "https://x.com/HoodCoin" }])]);
    expect(await w.officialX.lookup("robinhood", TOKEN)).toMatchObject({ handle: "HoodCoin", source: "dexscreener" });
  });

  it("two accounts on DexScreener is no account; the same one twice is fine", async () => {
    const w = world();
    const url = `https://api.dexscreener.com/tokens/v1/base/${TOKEN}`;
    w.files.set(url, [dex("base", TOKEN, [{ type: "twitter", url: "https://x.com/One" }]), dex("base", TOKEN, [{ type: "twitter", url: "https://x.com/Two" }])]);
    expect(await w.officialX.lookup("base", TOKEN)).toEqual({ status: "none", reason: "conflict" });
    w.files.set(url, [dex("base", TOKEN, [{ type: "twitter", url: "https://x.com/One" }]), dex("base", TOKEN, [{ type: "twitter", url: "https://x.com/one" }])]);
    expect(await w.officialX.lookup("base", TOKEN, { fresh: true })).toMatchObject({ status: "found", handle: "One" });
  });

  it("an answer that is not a pair list, or an error status, is a failure", async () => {
    for (const v of [{ pairs: [] }, "nope", { status: 429, body: "", url: "" }, { status: 500, body: "", url: "" }, new FetchFailure("The site took too long to answer", false)]) {
      const w = world();
      w.files.set(`https://api.dexscreener.com/tokens/v1/ethereum/${TOKEN}`, v);
      expect((await w.officialX.lookup("ethereum", TOKEN)).status, JSON.stringify(v)).toBe("failed");
    }
  });

  it("is not asked on testnet: its pairs are mainnet's", async () => {
    const w = world("testnet");
    w.files.set(`https://api.dexscreener.com/tokens/v1/base/${TOKEN}`, [dex("base", TOKEN, [{ type: "twitter", url: "https://x.com/MainnetCoin" }])]);
    expect(await w.officialX.lookup("base", TOKEN)).toEqual({ status: "none", reason: "none" });
    expect(w.asked).toEqual([]);
  });
});

describe("caching the answer", () => {
  it("keeps an answer 5 minutes and a failure 30 s; fresh reads again", async () => {
    const w = world();
    const url = `https://api.dexscreener.com/tokens/v1/base/${TOKEN}`;
    w.files.set(url, [dex("base", TOKEN, [{ type: "twitter", url: "https://x.com/One" }])]);
    await w.officialX.lookup("base", TOKEN);
    w.files.set(url, [dex("base", TOKEN, [{ type: "twitter", url: "https://x.com/Two" }])]);
    expect(await w.officialX.lookup("base", TOKEN)).toMatchObject({ handle: "One" });
    expect(await w.officialX.lookup("base", TOKEN, { fresh: true })).toMatchObject({ handle: "Two" });
    w.files.set(url, [dex("base", TOKEN, [{ type: "twitter", url: "https://x.com/Three" }])]);
    w.state.t += OFFICIAL_TTL_MS - 1;
    expect(await w.officialX.lookup("base", TOKEN)).toMatchObject({ handle: "Two" });
    w.state.t += 2;
    expect(await w.officialX.lookup("base", TOKEN)).toMatchObject({ handle: "Three" });

    w.files.set(url, { status: 502, body: "", url });
    w.state.t += OFFICIAL_TTL_MS + 1;
    expect((await w.officialX.lookup("base", TOKEN)).status).toBe("failed");
    w.files.set(url, []);
    expect((await w.officialX.lookup("base", TOKEN)).status).toBe("failed");
    w.state.t += OFFICIAL_FAILED_TTL_MS + 1;
    expect(await w.officialX.lookup("base", TOKEN)).toEqual({ status: "none", reason: "none" });
  });
});

describe("reading a metadata file safely", () => {
  it("only https, and ipfs:// and ar:// through a gateway", () => {
    expect(metadataUrl("https://ipfs.io/ipfs/Qm123")).toBe("https://ipfs.io/ipfs/Qm123");
    expect(metadataUrl("ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG")).toBe("https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG");
    expect(metadataUrl("ipfs://ipfs/bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy")).toBe("https://ipfs.io/ipfs/bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy");
    expect(metadataUrl(`ar://${"a".repeat(43)}`)).toBe(`https://arweave.net/${"a".repeat(43)}`);
    for (const bad of ["http://coin.example/m.json", "file:///etc/passwd", "ipfs://../../etc", "ipfs://short", "ar://x", "gopher://x", "not a url", "data:application/json,{}"]) {
      expect(metadataUrl(bad), bad).toBeNull();
    }
  });

  it("the real fetcher refuses loopback, private and link-local addresses and plain http (no request leaves)", async () => {
    for (const url of ["https://127.0.0.1/meta.json", "https://10.0.0.5/meta.json", "https://169.254.169.254/latest/meta-data", "https://[::1]/meta.json", "https://192.168.1.1/m.json", "http://coin.example/m.json", "https://coin.example:8443/m.json"]) {
      const e = await safeJsonFetcher(url, { maxBytes: 65536 }).then(
        () => null,
        (err) => err,
      );
      expect(e, url).toBeInstanceOf(FetchFailure);
    }
  });

  it("the real fetcher refuses a name that points to this computer", async () => {
    const e = await safeJsonFetcher("https://localhost/meta.json", { maxBytes: 65536 }).then(
      () => null,
      (err) => err,
    );
    expect(e).toBeInstanceOf(FetchFailure);
    expect((e as FetchFailure).message).toMatch(/private address/);
  });
});
