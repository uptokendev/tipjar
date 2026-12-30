# Buy me a beer

Open source, multichain tip jars. A project shares one link; anyone can tip it from $1 in
USDC, USDT or the chain's own coin on Solana, Ethereum, Base, Arbitrum, BNB Chain or
Robinhood Chain.

A tip is **one plain transfer from the tipper's wallet to the project's wallet**. There is no
contract, no fee and no custody: the site builds the transaction, the wallet signs it, done.

Hosted at `buymeabeer.xyz` (coming). The repo and
packages are named `tipjar`. MIT licensed; run your own copy if you like.

## Status

| Step | What | State |
|---|---|---|
| 1 | Repo, spec | done |
| 2 | `packages/core` + jar page, plain tips on all six testnets | done |
| 3 | Create and change a jar on the site, one signature per wallet, API + Postgres | done |
| 4 | Tips checked on chain and listed on the jar, totals, README badge, website button | done |
| 5 | "Verified" badge via a file on the project's domain or GitHub repo | done |
| 5b | Buy & burn: a tip buys the project's token and burns it | **this version** |
| 6 | Mainnet | |

## Repo layout

```
packages/core   chains, token allowlist, the mug drawing, dollar math, Chainlink prices, transfer builders,
                tip checks (read a tip back from chain), jar format, wallet proof messages,
                the tipjar.json verification file
packages/embed  the website button: one script tag
apps/api        Hono + Postgres: jars, wallet ownership proofs, tips, badge, verification,
                link previews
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

## Logos

A jar's logo is uploaded in the editor. `POST /api/logos` takes the image file as the request body
(PNG, JPEG or WebP, told apart by its first bytes, at most 2 MB and 40 million pixels). The API
redraws it as a 256x256 PNG without metadata, keeps it in Postgres and answers with
`{"id": "<sha256>", "url": "<PUBLIC_URL>/logos/<sha256>.png"}`. A logo no jar uses is deleted after
a day. Jars made earlier with a link to a logo elsewhere keep it. Set `PUBLIC_URL` to the site's
address before people upload, because that address is stored on the jar.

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

## Link previews

A jar link posted on X, Discord or Telegram unfolds into a card with the project's name, its
logo, the verified domain and the total so far. When the API serves the built site (`WEB_DIST`),
it writes the jar's own title and preview tags between `<!--meta-start-->` and
`<!--meta-end-->` in `index.html` for `/<name>` and `/<name>/share`.

The picture is `/og/<name>.png` (1200x630), and `/og/default.png` for everything else. Set
`PUBLIC_URL` to the site's public address. The fonts (Bricolage Grotesque and Inter, SIL Open
Font License) are in `apps/api/assets/fonts`; the card draws Latin, Greek and Cyrillic, so a name
in another script is shown as the link name. A logo is read with the same protections as the
verification file (below) and must be a PNG, JPEG or WebP of at most 1 MB and 16 million
pixels; otherwise the card shows initials. An uploaded logo is read from the database.

A jar that only takes Buy & burn counts its burns in the card and badge total.

## Website button

```html
<script src="https://buymeabeer.xyz/embed.js" data-jar="my-project" async></script>
```

| Attribute | |
|---|---|
| `data-jar` | the jar name (required) |
| `data-label` | the text, up to 40 characters. Default "Buy me a beer" ("Buy & burn" with `data-mode="burn"`) |
| `data-theme` | `amber` (default), `dark` or `light` |
| `data-corner` | `right` or `left`: the button stays in that bottom corner of the page |
| `data-mode` | `burn`: opens the jar on Buy & burn |

The button is a link drawn in a closed shadow root (the site's CSS cannot touch it). A click opens
the jar in a small window where the tipper connects a wallet; no wallet code runs on the host
page, nothing is tracked and no fonts are loaded. The jar page and the editor show the snippets
ready to copy.

## README badge

```markdown
[![Buy me a beer](https://buymeabeer.xyz/badge/my-project.svg)](https://buymeabeer.xyz/my-project)
```

It reads like "beer | $1.2k from 312" (the total and the number of tips), or "beer | buy one"
before the first one.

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

## Buy & burn

A jar can name one token. The jar page then shows two buttons, "Tip the team" and "Buy & burn".
Buy & burn swaps the tip into that token and burns it in the same transaction. Nobody takes a
fee and no tokens pass through the project or this site. A project can switch plain tips off,
so the jar only offers Buy & burn.

| Chain | Pay with | Swap | Burn |
|---|---|---|---|
| Ethereum, BNB, Base, Arbitrum, Robinhood | the native coin only (one transaction, no approval) | KyberSwap's public API, router `0x6131B5fae19EA4f9D964eAc0408E4408b66337b5` | the swap's receiver is `0x000000000000000000000000000000000000dEaD` |
| Solana | SOL, USDC or USDT | Jupiter (`JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`), exact-in route | an SPL `burnChecked` in the same transaction burns the swap's guaranteed minimum; a better fill stays with the tipper |

- The browser builds the swap and `packages/core/src/burn.ts` checks the built transaction before
  the wallet is asked. EVM: KyberSwap's router, its own executor
  (`0x8F10B468b06c6FD214B65F87778827F7D113f996`) and nothing else gets the coin, the jar's
  token, the dead address, exactly the amount picked, no fee, no permit, no approval, and a
  minimum of at least the quoted route less 1%. Solana: one exact-in Jupiter route from the
  tipper's own account into the tipper's own token account, no platform fee, 1% slippage, and
  every other instruction checked for its exact shape (compute budget with the priority fee
  capped at 0.001 SOL, the tipper's own token accounts, wrapping exactly the tip, closing the
  wrapped SOL back to the tipper). Anything else is refused.
- Each Buy & burn carries its jar's tag, `tipjar:<slug>`: a Memo on Solana, bytes after the
  router call on EVM. Only that jar can record it.
- What the checks cannot see is which pools KyberSwap's executor trades through. The router
  enforces the minimum at the dead address on chain and the page refuses a minimum below the
  quote, so KyberSwap is trusted for the route's price only. Smart-contract wallets (Safe, 4337)
  are refused before paying, because their burns could not be listed.
- Slippage is 1%. A swap with more than 5% price impact is refused (EVM: the route's dollar value out against in, as KyberSwap reports it; Solana: Jupiter's price impact).
- On EVM chains (except Robinhood, which GoPlus does not cover yet) a token flagged as a honeypot
  or one that cannot be bought is refused.
- A jar can name any token with a route. **A jar that names a coin takes beers only when the
  coin's launchpad confirms that one of the jar's wallets owns it**, through the owner registry
  below, **or the coin's official X account approves the jar** (Prove with X, below). A jar names a coin with its `coin` field or with a Buy & burn token (`coin` can also
  be set without Buy & burn; with both, they are the same token). Until confirmed, nothing can
  be paid to the jar's wallets through the site and a plain tip is not recorded: a Buy & burn
  jar offers only that, a jar with just a `coin` offers nothing yet. Beers open by themselves
  once confirmed. An instance without an owner registry keeps every coin jar closed to beers.
  Changing or removing the coin needs the same signatures as a wallet change and shows the
  7-day warning.
- Unless the owner is confirmed or the jar's verified file lists the token, the page warns
  "This project has not proven it owns this token." To list it in the file, add the token to
  the jar's entry in `tipjar.json`:

```json
{ "slug": "my-project", "evm": "0x…", "tokens": [{ "chain": "base", "address": "0x…" }] }
```

- Recording reads the transaction back from chain like a tip, with the same checks plus the
  jar's tag: on EVM a successful KyberSwap call paid in the native coin with the jar's token sent
  to the dead address, counting the token's transfers to that address (at least the call's
  minimum); on Solana one Jupiter route signed by the tipper into the jar's token and no other
  program at the top level, counting the tipper's burns of that token (at least the route's
  minimum). The jar lists burns next to tips with the amount burned, and keeps a separate
  burned total.
- A burn is listed at what was paid only if the burned tokens would sell for at least 70% of
  it (asked from the same swap API when it is recorded). A real buy loses a few percent to fees
  and price impact; a swap that sent the money elsewhere and burned dust is listed at what the
  dust is worth, and refused under $1. This does not stop a project that owns its token's only
  pool from buying through it and taking the liquidity back afterwards: like a project tipping
  itself, that costs it little and inflates only its own jar's numbers. A swap API that is down
  keeps a burn pending (tried again for a day).
- Buy & burn runs on mainnets only: the swap APIs have no testnets. Stablecoins, wrapped native
  coins and the native coin itself cannot be named as the burn token.

### Owner registry (optional)

Set `OWNER_REGISTRY_URL` to a service that knows who owns a token, such as a launchpad. The
server asks

```
GET <OWNER_REGISTRY_URL>?chain=<chain>&token=<address>
```

with `chain` one of `solana`, `ethereum`, `base`, `arbitrum`, `bnb`, `robinhood`, and expects

```json
{ "owners": [{ "address": "…", "source": "launch" }] }
```

where `source` is `launch` or `claim`. A token the registry does not know, and a chain it does
not serve, must get `200 {"owners":[]}`. Any other status (a 404 too) counts as a failure, not
as "no owner", so a wrong `OWNER_REGISTRY_URL` cannot close every coin jar. An entry that is not
an address on the token's chain, or has another `source`, is left out.

The wallet counts when an address is the jar's own wallet on that chain (Solana: exactly; EVM:
ignoring case, and only if the jar lists the token's chain). The server waits 5 seconds, reads
at most 64 KB, follows no redirects and needs `https` on mainnet. An answer is kept for 5
minutes. A failed one is asked again after 30 seconds, and the last good answer (also kept in
the database, so a restart does not lose it) stands in for up to an hour. A plain tip claimed
while the registry cannot be asked stays pending: the chain is read as for any tip (a
transaction the chain does not show ends after an hour), and once the chain shows it the
registry is asked again. Only a good answer without the jar's wallet rejects it. A plain tip
claimed on a jar that does not take beers yet is refused and not stored; it can be sent again
once the owner is confirmed.

### Prove with X (optional)

Most coins are launched from a wallet the project does not keep (pump.fun and other
launchpads), so a wallet cannot prove whose coin it is. The coin's own X account can. With
`X_CLIENT_ID` and `X_CLIENT_SECRET` set, a coin jar whose beers are closed shows which X account
can open them and a **Prove with X** button. Anyone can start it; only that account can finish.

- **The coin's official X account** comes from public data. Solana: the token's own metadata
  first (the mint's Token-2022 metadata extension, else its Metaplex metadata account; in the
  `uri` file the fields `twitter`, `x`, `extensions.twitter`, `extensions.x`). Then, and on every
  EVM chain only, the token's DexScreener profile (`api.dexscreener.com/tokens/v1/<chain>/<token>`,
  socials of type `twitter`, chain ids `solana`, `ethereum`, `base`, `arbitrum`, `bsc`,
  `robinhood`). The metadata wins when it names an account. DexScreener is not asked on testnet.
- **Only a profile link counts**: `x.com/<name>` or `twitter.com/<name>` (with `www.` or
  `mobile.`, any query string). An X Community, a single post, an intent or search link, a bare
  `@name` or two different accounts in one source name no account: beers stay closed and the jar
  page says why.
- **Reading safely**: metadata files over https only (`ipfs://` and `ar://` through the
  ipfs.io and arweave.net gateways), public addresses only, at most 64 KB and 5 seconds, no
  redirects to another site. A metadata read that fails is a failure: the DexScreener answer
  is not used in its place, and nothing opens. Answers are kept 5 minutes (failures 30 seconds);
  an approval always reads fresh.
- **The sign-in**: a confirm screen shows the coin, the X account and the jar's receiving
  wallets ("If you are @name, these wallets will receive beers for this coin"). Then X's own
  sign-in (OAuth 2.0 with PKCE, scopes `users.read tweet.read`). The server asks X once who
  signed in (`GET /2/users/me`) and revokes the token; the token is never stored. The sign-in is
  bound to the jar as the confirm screen showed it, must finish in the same browser within 10
  minutes, and works once.
- **One jar per coin**: approving another jar moves the approval there, and the first jar
  closes (unless the owner registry names its wallet).
- **An approval ends** when the jar's wallets or coin change, or when the coin's official X
  account changes or is removed (read again once a day; this needs no X call). A daily read that
  fails keeps the approval and is tried hourly, for up to 3 days. The X account can approve
  again at any time.
- Not set: no button, the routes answer 404, and stored approvals open nothing.

**Your own X app.** Every instance uses its own app. At https://developer.x.com create a project
and an app, then under User authentication settings:

| Setting | Value |
|---|---|
| App permissions | Read |
| Type of app | Web App, Automated App or Bot (a confidential client) |
| Callback URI / Redirect URL | `<PUBLIC_URL>/api/x/callback`, e.g. `https://buymeabeer.xyz/api/x/callback` |
| Website URL | `<PUBLIC_URL>` |

Copy the OAuth 2.0 **Client ID** to `X_CLIENT_ID` and the **Client Secret** to `X_CLIENT_SECRET`
(not the API key and secret of OAuth 1.0a). `PUBLIC_URL` must be the https address people use,
because the sign-in cookie is `Secure` and X only returns to the registered address. X API access
is pay per use with prepaid credits: each completed sign-in costs one user lookup. The server
allows at most 300 sign-ins an hour and 10 per visitor per 10 minutes.

### For other services

- `GET /api/jars/<name>` includes `burnProven`, `burnProof` (`"file"`, `"registry"`, `"x"` or
  `null`), `tipsAllowed`, `ownerProof` (how a coin jar's beers were opened: `"registry"`, `"x"`
  or `null`) and `ownerX` (the coin's X handle when `ownerProof` is `"x"`).
- `GET /api/jars/<name>/x` (with Prove with X set up): the coin's official X account and this
  jar's approval, live or why it ended.
- `GET /api/jars?token=<chain>:<address>` returns `{"jars": [...]}`: the jars whose coin (`coin`
  or Buy & burn token) is that token, the registry's confirmed owner first, then the jar the coin's X account approved, then newest first, at most 20, each shaped like `GET /api/jars/<name>`. Any
  wallet owner can make a jar that names any coin, so check `tipsAllowed` (or, for a jar with
  plain tips switched off, `burnProof: "registry"` or `"x"`).

To call the API from another site's pages, add that origin to `WEB_ORIGINS`.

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
npm run test:fork      # Buy & burn through the real KyberSwap and Jupiter APIs, run on local mainnet forks
```

`test:fork` reads mainnet but never sends to it. It forks Base and BNB Chain with anvil and buys
DEGEN and CAKE through KyberSwap's live route to the dead address. For Solana it clones the
accounts of a live Jupiter SOL to BONK route into a local `solana-test-validator`, then swaps and
burns there. Each run checks the tokens arrived or the supply dropped by the burned amount, and
reads the transaction back with the same checks the API uses. It needs public RPCs and the swap
APIs, so it is not part of CI. Optional settings: `BASE_FORK_RPC`, `BNB_FORK_RPC`,
`SOLANA_FORK_RPC`.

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
