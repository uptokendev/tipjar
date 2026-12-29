# Tip Jar

Open source, multichain tip jars. A project shares one link; anyone can tip it from $1 in
USDC, USDT or the chain's own coin on Solana, Ethereum, Base, Arbitrum, BNB Chain or
Robinhood Chain.

A tip is **one plain transfer from the tipper's wallet to the project's wallet**. There is no
contract, no fee and no custody: the site builds the transaction, the wallet signs it, done.

Hosted at `tip.memewar.zone` (coming). MIT licensed; run your own copy if you like.

## Status

| Step | What | State |
|---|---|---|
| 1 | Repo, spec | done |
| 2 | `packages/core` + jar page, plain tips on all six testnets | done |
| 3 | Create and change a jar on the site, one signature per wallet, API + Postgres | done |
| 4 | Tips checked on chain and listed on the jar, totals, README badge, website button | done |
| 5 | "Verified" badge via a file on the project's domain or GitHub repo | **this version** |
| 5b | Buy & burn: a tip buys the project's token and burns it | |
| 6 | Mainnet | |

## Repo layout

```
packages/core   chains, token allowlist, dollar math, Chainlink prices, transfer builders,
                tip checks (read a tip back from chain), jar format, wallet proof messages,
                the tipjar.json verification file
packages/embed  the website button: one script tag
apps/api        Hono + Postgres: jars, wallet ownership proofs, tips, badge, verification
apps/web        Vite + React: jar page, create and change a jar
```

## Who can set a jar's wallets

Money never passes through the API, so its one job is to make sure a jar's receiving wallets
really belong to whoever set them.

- **Creating a jar**: every receiving wallet signs one free message. EVM uses Sign-In with
  Ethereum (EIP-4361), Solana the same layout (SIWS). Wallets check the domain in the message, so a
  copycat site cannot collect signatures for ours. Each message is for one action on one jar,
  works once and expires after 10 minutes.
- **Plain wallets and smart-contract wallets**: a key signature counts on every EVM chain (same
  key, same address everywhere). A smart-contract wallet such as a Safe is checked with ERC-1271 on
  **each** chain the jar lists, because it only exists where it was deployed and the same address
  on another chain can belong to someone else.
- **Changing a jar**: needs a signature from a wallet that is on the jar now, plus one from every
  wallet being added. The jar name (link) never changes. When a receiving wallet changes, the jar
  page shows a warning for 7 days.

Not supported yet: a Solana multisig vault as a receiving wallet (it cannot sign a message).

## How tips are recorded

There is no indexer. Right after the wallet returns the transaction id, the jar page posts it to
the API. The API stores the claim and reads the transaction from chain. It counts the tip only if:

- the transaction succeeded and has enough confirmations (3 blocks on Ethereum and BNB Chain, 1
  on the rollups, `confirmed` on Solana);
- it paid the jar wallet: on EVM a top-level native transfer, or `Transfer` events of an
  allowlisted token into the jar wallet (so smart wallets and routers work too); on Solana a
  top-level `transfer` / `transferChecked` into the jar wallet or its token account;
- the money stayed: anything that left the jar wallet again in the same transaction is
  subtracted, and a Solana transaction the jar wallet signed does not count, so totals cannot be
  pumped with a flash loan;
- it is worth $1 to $10,000 (native coins are priced when checked with Chainlink, 5% slack for
  the price moving since sending) and is at most 24 hours old;
- no jar has recorded that transaction before.

A claim whose tab was closed is checked again in the background, less often as time goes on. It
is given up only when the chain has not shown the transaction for an hour (a new claim reopens
it); our own RPC or price trouble never rejects a tip.

The tipper can add a name (32 characters) and a message (140). Links (also disguised ones) and
invisible characters are refused. Anyone can post any transaction id, so text is kept only from
a claim that arrived before the transaction was mined or within two minutes after, and if a second
claim brings different text in that time, both are dropped. Someone copying ids off the chain can
at worst blank a message, never put words on someone else's tip.

The project, with one signature from a wallet on the jar, can hide a message (the tip still
counts) or remove a tip from the list and the total (for a transfer that was not a tip), and put
either back.

Tips sent straight to the address, not through the page, are not listed. Native coins sent from a
smart wallet (an internal transfer) are not recognised yet.

## Badge and website button

```markdown
[![Tip](https://tip.memewar.zone/badge/my-project.svg)](https://tip.memewar.zone/my-project)
```

```html
<script src="https://tip.memewar.zone/embed.js" data-jar="my-project" async></script>
```

The button is a link drawn in a closed shadow root (the site's CSS cannot touch it). A click opens
the jar in a small window where the tipper connects a wallet; no wallet code runs on the host
page. Options: `data-label="Support us"`, `data-theme="light"`. The jar page and the editor show
both snippets ready to copy.

## Verify your jar

Anyone can create a jar called "Uniswap". A jar shows "Verified example.org" only when that
site (or GitHub repo) publishes a file naming the jar and every one of its receiving wallets:

```json
{
  "jars": [
    { "slug": "my-project", "evm": "0x…", "solana": "…" }
  ]
}
```

| Link on the jar | Where the file goes |
|---|---|
| Website `https://example.org` | `https://example.org/.well-known/tipjar.json` |
| GitHub repo `https://github.com/acme/tool` | `tipjar.json` in the repo root, default branch |
| GitHub user or org `https://github.com/acme` | `tipjar.json` in the root of `acme/.github` |

The editor shows the file ready to copy and has a Check button (no signature: the file is the
proof). One file can list several jars. The badge names the exact host or repo, in punycode for
non-ASCII names, so a look-alike domain shows as what it is.

- A wallet or link change drops the badge until the file matches the jar again; the API reads
  the files again right after any change.
- Every jar with a link is read again daily. A file that is gone or no longer matches drops the
  badge at once. A site that cannot be reached keeps it for up to 3 days, retried hourly.
- The server reads the file with `apps/api/src/safefetch.ts`: https on port 443 only, every
  address the name resolves to must be public (checked inside the connection's own DNS lookup,
  so rebinding does not help), at most 3 redirects on the same terms, 16 KB, 5 seconds. A jar
  is read at most once per 30 seconds however often Check is pressed.

## What a tip transaction looks like

| Pay with | Transaction |
|---|---|
| ETH / BNB | value transfer to the project, no data, 21,000 gas |
| USDC / USDT on EVM | `transfer(project, amount)` on the token contract, no value |
| SOL | one `SystemProgram.transfer` |
| USDC / USDT on Solana | create the project's token account if missing (idempotent, tipper pays the one-off rent), then `transferChecked`. Legacy transaction, no lookup table, one signer |

Tokens come from a fixed allowlist (`packages/core/src/assets.ts`), never from user input.
Stablecoins count as $1. Native coins are priced with Chainlink's ETH, BNB and SOL feeds on
Ethereum mainnet, read over a public RPC (no API key). The amount is rounded up so a tip is never
below the dollar amount picked, and a feed older than its heartbeat plus one hour is refused.

## Run it

Needs Node 20+.

```bash
npm install
npm run dev:api        # API on http://localhost:8787 with an in-process Postgres (PGlite)
npm run dev            # web on http://localhost:5173 (testnet)
```

Open `/new` to create a jar with your test wallets, or `/` and "Try it on testnet" for a preview
jar that is not saved.

For a real database, run the API with `DATABASE_URL` set (`npm start -w @tipjar/api`); it applies
the migrations in `apps/api/src/migrations` on start. Settings: `apps/api/.env.example` and
`apps/web/.env.example`.

## Tests

```bash
npm test               # unit tests: core + API (API tests run on an in-process Postgres)
npm run test:local     # real tips on a local Solana validator and anvil, real ERC-1271 checks on two anvil chains
npm run verify:assets  # reads every allowlisted token and Chainlink feed from the real chains
```

`test:local` needs `solana-test-validator` (Agave) and `anvil` (Foundry) on your PATH. It starts
both on spare ports with a throwaway ledger and covers: SOL to a new wallet, the SOL rent
minimum, SPL token to a wallet without a token account (rent paid by the tipper), a second tip
(no extra rent), Token-2022, a multisig vault (off-curve) recipient, recipient checks, native
ETH, a standard ERC-20, and a USDT-style token whose `transfer` returns nothing. The same tests
read each tip back with the tip checks (and refuse tips to another wallet, unlisted tokens,
reverted transfers and two coins in one transaction). The API's local tests record a tip end to
end on an anvil chain running as Base Sepolia, and deploy an ERC-1271 wallet on one chain and an attacker's wallet at the same address on a
second chain, and checks that a jar listing both chains is refused.

## License

MIT
