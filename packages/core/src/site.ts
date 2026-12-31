/**
 * The words the site says about itself. The pages (apps/web) and the server's HTML, llms.txt
 * and share cards (apps/api) read them from here, so crawlers get the same text as people.
 */

import { assetsFor } from "./assets.js";
import { formatCents, formatUnits, MAX_TIP_CENTS, MIN_TIP_CENTS } from "./amounts.js";
import { CHAINS, networkInfo, type ChainKey, type Network } from "./chains.js";

export const SITE_NAME = "Buy me a beer";
export const SITE_MAKER = { name: "MemeWarzone", url: "https://memewar.zone" };
export const SITE_REPO_URL = "https://github.com/uptokendev/tipjar";
export const SITE_CHAIN_ORDER: ChainKey[] = ["solana", "bnb", "robinhood", "ethereum", "base", "arbitrum"];

export const TESTNET_NOTE = "Testnet. Beers here are paid with test coins with no value.";
export const FOOTER_NOTE = "Beers go straight from your wallet to the project's wallet. This site never holds money.";
export const HOW_IT_WORKS =
  "A beer is one transfer from your wallet to the project's wallet, in USDC, USDT or the chain's own coin. No sign-up, no fee, and this site never holds the money.";
/** Followed on the page by the link form, `<host>/your-project`. */
export const ADD_PROJECT =
  "Pick a name, add the wallets that receive beers, and sign once with each wallet to prove it is yours. Signing is free. You get a link like";

/** "a, b and c" */
export const andList = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? ""));

export const chainNames = (chains: ChainKey[], network: Network) => chains.map((c) => networkInfo(c, network).name);

export const siteLead = (network: Network) =>
  `Buy a project a beer from $1 on ${chainNames(SITE_CHAIN_ORDER, network).join(", ")}. It goes straight to the project's wallet.`;

/** "Takes beers on Solana and Base." */
export const takesBeersOn = (chains: ChainKey[], network: Network) => `Takes beers on ${andList(chainNames(chains, network))}.`;

/** One line per chain: what you can pay with there. */
export function chainCoins(network: Network): string[] {
  return SITE_CHAIN_ORDER.map((c) => `${networkInfo(c, network).name}: ${[CHAINS[c].native.symbol, ...assetsFor(c, network).filter((a) => a.kind !== "native").map((a) => a.symbol)].join(", ")}`);
}

export const FEE_NOTE = "No fee is taken from a beer. The supporter pays the normal network fee.";
export const OPEN_SOURCE_NOTE = "The code is public under the MIT license. You can run your own copy.";

export interface Faq {
  q: string;
  a: string;
}

export function faq(network: Network): Faq[] {
  return [
    {
      q: "What is Buy me a beer?",
      a: "A free, open source tip jar for projects. A project shares one link, and anyone can send it a beer from their own wallet.",
    },
    {
      q: "How do I buy a beer?",
      a: `Open the project's jar, pick an amount from ${formatCents(MIN_TIP_CENTS)} to ${formatCents(MAX_TIP_CENTS)} and a network, connect a wallet and approve one transfer. You can add a name and a message.`,
    },
    {
      q: "Which chains and coins work?",
      a: `${chainCoins(network).join(". ")}. A jar lists the networks it takes beers on.`,
    },
    { q: "Is there a fee?", a: `${FEE_NOTE} Buy & burn also pays pool fees and any token tax, and no fee goes to the site.` },
    { q: "Does this site hold my money?", a: "No. The beer goes from your wallet to the project's wallet. The site has no keys that could move it." },
    { q: "Do I need an account?", a: "No. You do not need an account or an email, to buy a beer or to make a jar." },
    {
      q: "What does Verified mean?",
      a: "The jar's website or GitHub repo publishes a file that names the jar and its wallets, or the project's X account approved it. It does not prove that the project is honest. Check the name on the badge before you pay.",
    },
    {
      q: "What is Buy & burn?",
      a: "Some jars name a token. Your money then buys that token and burns it in the same transaction. Nobody receives the tokens.",
    },
    {
      q: "How do I make a jar?",
      a: "Choose a project name and a link, add an EVM wallet, a Solana wallet or both, and sign once with each wallet. Signing is free and sends no transaction.",
    },
    { q: "Is it open source?", a: `Yes. ${OPEN_SOURCE_NOTE} The code is at ${SITE_REPO_URL}.` },
  ];
}

/** "$5" for whole amounts, "$5.50" otherwise. */
export const dollars = (cents: bigint) => formatCents(cents).replace(/\.00$/, "");

/** "a $5 beer", "an $8 beer". */
export function aDollars(cents: bigint) {
  const d = dollars(cents);
  return `${/^\$(8|(11|18)(?=$|\.|,\d{3}))/.test(d) ? "an" : "a"} ${d}`;
}

/** Token units as a short number: 31.4k, 2.1M, 12.5B. */
export function compactUnits(units: string | bigint, decimals: number | null): string {
  const whole = Number(formatUnits(BigInt(units), decimals ?? 0, 2).replace(/,/g, ""));
  if (!Number.isFinite(whole)) return String(units);
  for (const [v, s] of [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "k"]] as const) {
    if (whole >= v) return `${(whole / v).toFixed(whole / v >= 100 ? 0 : 1).replace(/\.0$/, "")}${s}`;
  }
  return whole.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/**
 * The one line about one beer: "Ann bought My Project a $5 beer". A Buy & burn paid the project
 * nothing, so it says what happened: "Ann burned $5 of BEER for My Project".
 */
export function beerLine(args: { who: string | null; jarName: string; usdCents: number; burnSymbol?: string | null }): string {
  const who = args.who ?? "Someone";
  const cents = BigInt(args.usdCents);
  if (args.burnSymbol !== undefined) return `${who} burned ${dollars(cents)} of ${args.burnSymbol ?? "tokens"} for ${args.jarName}`;
  return `${who} bought ${args.jarName} ${aDollars(cents)} beer`;
}
