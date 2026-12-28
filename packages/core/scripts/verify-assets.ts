/**
 * Checks every allowlisted token and price feed against the real chains. Read-only:
 * no keys, no transactions. Exits non-zero on any mismatch.
 *
 *   npm run verify:assets            # mainnet + testnet
 *   npm run verify:assets -- testnet # one network
 *
 * EVM:    contract has code, symbol() and decimals() match.
 * Solana: mint is owned by the listed token program, decimals match, Metaplex symbol matches.
 * Prices: each Chainlink feed on Ethereum mainnet has the listed description, 8 decimals,
 *         and a fresh answer (within heartbeat + margin).
 */

import { Connection, PublicKey } from "@solana/web3.js";
import { createPublicClient, http, parseAbi, type Address } from "viem";
import { TOKENS } from "../src/assets.js";
import { CHAINS, CHAIN_KEYS, networkInfo, type Network } from "../src/chains.js";
import { AGGREGATOR_ABI, CHAINLINK_FEEDS, DEFAULT_PRICE_RPC, PRICE_FEED_DECIMALS, priceFromRound, type PriceSymbol } from "../src/prices.js";

const ERC20 = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
const TOKEN_PROGRAMS = {
  "spl-token": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "token-2022": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
} as const;
const METAPLEX = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

const networks: Network[] = process.argv[2] === "mainnet" || process.argv[2] === "testnet" ? [process.argv[2]] : ["mainnet", "testnet"];
let failures = 0;
const ok = (label: string, detail: string) => console.log(`  ok    ${label}  ${detail}`);
const fail = (label: string, detail: string) => {
  failures++;
  console.log(`  FAIL  ${label}  ${detail}`);
};

/** Reads name/symbol from a Metaplex metadata account (borsh: key, update auth, mint, name, symbol). */
function metaplexSymbol(data: Buffer): string {
  let o = 1 + 32 + 32;
  const nameLen = data.readUInt32LE(o);
  o += 4 + nameLen;
  const symLen = data.readUInt32LE(o);
  return data.subarray(o + 4, o + 4 + symLen).toString("utf8").replace(/\0/g, "").trim();
}

async function checkEvm(network: Network) {
  for (const chain of CHAIN_KEYS.filter((k) => CHAINS[k].kind === "evm")) {
    const info = networkInfo(chain, network);
    const client = createPublicClient({ transport: http(info.rpcUrl, { timeout: 20_000 }) });
    try {
      const id = await client.getChainId();
      if (id !== info.chainId) fail(`${info.name} rpc`, `chain id ${id}, expected ${info.chainId}`);
    } catch (e) {
      fail(`${info.name} rpc`, String((e as Error).message).split("\n")[0]!);
      continue;
    }
    for (const t of TOKENS[chain][network]) {
      if (t.kind !== "erc20") continue;
      const label = `${info.name} ${t.symbol}`;
      try {
        const code = await client.getCode({ address: t.address as Address });
        if (!code || code === "0x") {
          fail(label, `${t.address} has no code`);
          continue;
        }
        const [symbol, decimals] = await Promise.all([
          client.readContract({ address: t.address, abi: ERC20, functionName: "symbol" }),
          client.readContract({ address: t.address, abi: ERC20, functionName: "decimals" }),
        ]);
        const symOk = t.onchainSymbol ? symbol === t.onchainSymbol : symbol.toUpperCase().replace(/[^A-Z]/g, "").startsWith(t.symbol);
        if (decimals !== t.decimals || !symOk) fail(label, `on chain ${symbol} / ${decimals} decimals, listed ${t.symbol} / ${t.decimals}`);
        else ok(label, `${t.address} ${symbol} ${decimals}`);
      } catch (e) {
        fail(label, String((e as Error).message).split("\n")[0]!);
      }
    }
  }
}

async function checkSolana(network: Network) {
  const info = networkInfo("solana", network);
  const conn = new Connection(info.rpcUrl, "confirmed");
  for (const t of TOKENS.solana[network]) {
    if (t.kind !== "spl") continue;
    const label = `${info.name} ${t.symbol}`;
    try {
      const mint = new PublicKey(t.address);
      const acc = await conn.getAccountInfo(mint);
      if (!acc) {
        fail(label, `${t.address} does not exist`);
        continue;
      }
      const owner = acc.owner.toBase58();
      if (owner !== TOKEN_PROGRAMS[t.tokenProgram]) {
        fail(label, `owned by ${owner}, listed ${t.tokenProgram}`);
        continue;
      }
      const decimals = acc.data[44];
      const [metaPda] = PublicKey.findProgramAddressSync([Buffer.from("metadata"), METAPLEX.toBuffer(), mint.toBuffer()], METAPLEX);
      const meta = await conn.getAccountInfo(metaPda);
      const symbol = meta ? metaplexSymbol(meta.data) : "(no metadata)";
      if (decimals !== t.decimals) fail(label, `decimals ${decimals}, listed ${t.decimals}`);
      else if (meta && !symbol.toUpperCase().startsWith(t.symbol)) fail(label, `metadata symbol ${symbol}, listed ${t.symbol}`);
      else ok(label, `${t.address} ${symbol} ${decimals}`);
    } catch (e) {
      fail(label, String((e as Error).message).split("\n")[0]!);
    }
  }
}

async function checkPrices() {
  const client = createPublicClient({ transport: http(DEFAULT_PRICE_RPC, { timeout: 20_000 }) });
  const now = Math.floor(Date.now() / 1000);
  for (const [symbol, feed] of Object.entries(CHAINLINK_FEEDS) as [PriceSymbol, (typeof CHAINLINK_FEEDS)[PriceSymbol]][]) {
    const label = `Chainlink ${feed.description}`;
    try {
      const [description, decimals, round] = await Promise.all([
        client.readContract({ address: feed.address, abi: AGGREGATOR_ABI, functionName: "description" }),
        client.readContract({ address: feed.address, abi: AGGREGATOR_ABI, functionName: "decimals" }),
        client.readContract({ address: feed.address, abi: AGGREGATOR_ABI, functionName: "latestRoundData" }),
      ]);
      if (description !== feed.description || decimals !== PRICE_FEED_DECIMALS) {
        fail(label, `on chain "${description}" / ${decimals} decimals`);
        continue;
      }
      const p = priceFromRound(symbol, round, now);
      ok(label, `${feed.address} $${(Number(p.price) / 1e8).toFixed(2)}, updated ${Math.round((now - p.publishTime) / 60)} min ago`);
    } catch (e) {
      fail(label, String((e as Error).message).split("\n")[0]!);
    }
  }
  for (const chain of CHAIN_KEYS) {
    if (!(CHAINS[chain].native.priceSymbol in CHAINLINK_FEEDS)) fail(`${chain} native`, "has no price feed");
  }
}

for (const network of networks) {
  console.log(`\n${network}`);
  await checkEvm(network);
  await checkSolana(network);
}
console.log("\nprices");
await checkPrices();
console.log(failures ? `\n${failures} FAILED` : "\nall assets match the chain");
process.exit(failures ? 1 : 0);
