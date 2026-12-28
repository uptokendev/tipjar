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
| 2 | `packages/core` + jar page, plain tips on all six testnets | **this version** |
| 3 | Create a jar on the site, one signature per wallet, API + Postgres | next |
| 4 | Tips checked on chain and listed on the jar, totals, README badge, website button | |
| 5 | "Verified" badge via a file on the project's domain or GitHub repo | |
| 5b | Buy & burn: a tip buys the project's token and burns it | |
| 6 | Mainnet | |

## Repo layout

```
packages/core   chains, token allowlist, dollar math, Chainlink prices, transfer builders, jar format
apps/web        Vite + React jar page (wagmi for EVM, Wallet Standard for Solana)
```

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
npm run dev            # jar page on http://localhost:5173 (testnet)
```

Open `/` and use "Try it on testnet" with your own test wallets, or add a jar file to
`apps/web/jars/` (see `_template.json`) and open `/<slug>`.

Settings live in `apps/web/.env.local` (see `apps/web/.env.example`): network, RPC overrides
per chain, optional WalletConnect project id.

## Tests

```bash
npm test               # unit tests (no network)
npm run test:local     # sends real tips on a local Solana validator and a local anvil chain
npm run verify:assets  # reads every allowlisted token and Chainlink feed from the real chains
```

`test:local` needs `solana-test-validator` (Agave) and `anvil` (Foundry) on your PATH. It starts
both on spare ports with a throwaway ledger and covers: SOL to a new wallet, the SOL rent
minimum, SPL token to a wallet without a token account (rent paid by the tipper), a second tip
(no extra rent), Token-2022, a multisig vault (off-curve) recipient, recipient checks, native
ETH, a standard ERC-20, and a USDT-style token whose `transfer` returns nothing.

## License

MIT
