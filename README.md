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
| 3 | Create and change a jar on the site, one signature per wallet, API + Postgres | **this version** |
| 4 | Tips checked on chain and listed on the jar, totals, README badge, website button | |
| 5 | "Verified" badge via a file on the project's domain or GitHub repo | |
| 5b | Buy & burn: a tip buys the project's token and burns it | |
| 6 | Mainnet | |

## Repo layout

```
packages/core   chains, token allowlist, dollar math, Chainlink prices, transfer builders,
                jar format, wallet proof messages
apps/api        Hono + Postgres: jars, wallet ownership proofs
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
ETH, a standard ERC-20, and a USDT-style token whose `transfer` returns nothing. The API's local
test deploys an ERC-1271 wallet on one chain and an attacker's wallet at the same address on a
second chain, and checks that a jar listing both chains is refused.

## License

MIT
