# Buy me a beer

Open source tip jars for projects on Solana, BNB Chain, Robinhood Chain, Ethereum, Base and
Arbitrum. A project shares one link. Anyone can send it a beer from $1, straight from their own
wallet.

Live at [buymeabeer.xyz](https://buymeabeer.xyz), made by [MemeWarzone](https://memewar.zone).
The repo and packages are named `tipjar`. MIT licensed: you can run your own copy.

## Contents

1. [What it is](#what-it-is)
2. [Make a jar](#make-a-jar)
3. [Verified badge](#verified-badge)
4. [Coin jars](#coin-jars)
5. [Buy and burn](#buy-and-burn)
6. [Share your jar](#share-your-jar)
7. [Search engines and AI tools](#search-engines-and-ai-tools)
8. [Sending a beer](#sending-a-beer)
9. [Analytics](#analytics)
10. [Host your own](#host-your-own)
11. [For developers](#for-developers)
12. [Security model](#security-model)
13. [License and contributing](#license-and-contributing)

## What it is

A jar is a page with a project's name and receiving wallets, for example
`buymeabeer.xyz/my-project`. A beer (a tip) is **one plain transfer from the supporter's wallet
to the project's wallet**.

- No contract of ours is involved.
- No fee is taken from a beer. The supporter pays the normal network fee.
- The site never holds money and has no keys that could move it.
- Amounts: $1, $5, $20 or Other. Other takes any amount from $1 to $10,000.

### Chains and coins

| Chain | Pay with (mainnet) |
|---|---|
| Solana | SOL, USDC, USDT |
| Ethereum | ETH, USDC, USDT |
| Base | ETH, USDC, USDT |
| Arbitrum One | ETH, USDC, USDT |
| BNB Chain | BNB, USDC, USDT |
| Robinhood Chain | ETH only (no stablecoin is listed yet) |

The token list is fixed in `packages/core/src/assets.ts`. A jar cannot add its own token as a
way to pay. Stablecoins count as $1. SOL, BNB and ETH are priced with Chainlink feeds on
Ethereum mainnet, and the coin amount is rounded up so a beer is never below the amount picked.

An instance runs on mainnet or testnet. The testnets are Solana Devnet, Sepolia, Base Sepolia,
Arbitrum Sepolia, BNB Testnet and Robinhood Testnet.

A jar can also offer [Buy and burn](#buy-and-burn): the money buys a token and burns it.

## Make a jar

Go to [buymeabeer.xyz/new](https://buymeabeer.xyz/new). No account or email is needed.

1. **Project name.** Up to 60 characters.
2. **Link.** Suggested from the name. 3 to 40 characters: `a-z`, `0-9` and dashes, not starting
   or ending with a dash. A few words the site uses as paths are reserved. The link cannot be
   changed later.
3. **Description** (optional). Up to 280 characters.
4. **Logo** (optional). PNG, JPEG or WebP, up to 2 MB and 40 million pixels. The server cuts it
   to a square, stores it as a 256x256 PNG and drops the metadata. A logo no jar uses is deleted
   after a day.
5. **Website, X and GitHub links** (optional). `https://` only. A website or GitHub link is what
   lets you get the [Verified badge](#verified-badge).
6. **Wallets.** Add an EVM wallet, a Solana wallet or both. You connect the wallet and add it
   from there, you do not type the address. For the EVM wallet, pick which of the five EVM
   chains it takes beers on (all are ticked at first).
7. **Sign once with each wallet.** Signing is free and sends no transaction.
8. **Coin** or **Buy and burn** (both optional). Read [Coin jars](#coin-jars) first: naming a
   coin closes plain beers until the coin's owner is proven.
9. **Create the jar.** The address changes to `/<name>/edit`, so reloading opens the jar's settings.

### Why each wallet signs

The signature proves that whoever creates the jar controls the wallet that will receive the
money. EVM wallets sign a Sign-In with Ethereum message (EIP-4361), Solana wallets the same
layout. The message names the site, the jar and every receiving wallet. It works for one action
on one jar, once, for 10 minutes. If you change a wallet or a chain after signing, sign again.

- A normal EVM key signature counts on every EVM chain, because the same key controls the same
  address everywhere.
- A smart-contract wallet such as a Safe is checked with ERC-1271 on **each** EVM chain the jar
  lists. A contract wallet only exists where it was deployed, and the same address on another
  chain can belong to someone else.
- A Solana multisig vault cannot be used: it cannot sign a message.

### My jars

[buymeabeer.xyz/mine](https://buymeabeer.xyz/mine), or **My jars** at the top of the site. **Connect wallet** at the top right works on every page, and the
wallet stays connected from page to page until you disconnect. Connect
an EVM wallet, a Solana wallet or both to see every jar that receives on that address, with links
to its settings and share pages. At most 50 jars per address, newest first.

Looking needs no account, password or signature: which wallets a jar pays is already public.
Changes still need a signature from one of the jar's wallets.

### Editing a jar

Open `buymeabeer.xyz/<name>/edit`. The page shows the form only after a connected wallet is one
of the jar's wallets (for an EVM wallet, any account it shares with the site). This keeps the
form away from passers-by. It is a gate in the page, not the protection: the server takes a
change only with signatures. Saving needs:

- a signature from **one** wallet that is on the jar now, and
- a signature from every wallet being added.

One current wallet is enough to change anything, including removing the other wallet. If you
lose access to every wallet on a jar, the site offers no way to change or delete it.

The jar page shows a warning for 7 days after:

- a receiving address is added, removed or replaced,
- the jar's coin or Buy and burn token is added, removed or changed,
- the chain list of a smart-contract wallet changes.

The edit page also has the verification file, the share tools and message moderation. With one
signature from a jar wallet you can hide a message (the beer still counts) or remove a beer from
the list and the total (for a transfer that was not a beer). Both can be undone.

- **Hide:** the beer stays in the list and the total. Its name and message are not shown.
- **Remove:** the beer leaves the list and the total. Its name and message are not shown anywhere
  in the API. The rest of the record (sender, amount, transaction) is still public with
  `include=removed`.
- Removing does not un-hide. A hidden beer that is removed and put back stays hidden. Only
  showing it brings the text back.

### Closing beers

A jar with a Buy and burn token can tick **Only Buy & burn: switch plain beers off**. A jar
without one has no off switch. Coin jars are closed to plain beers until the coin's owner is
proven, see [Coin jars](#coin-jars).

## Verified badge

Anyone can create a jar with any name. A jar shows **✓ Verified example.org** only when that
website or GitHub repo publishes a file naming the jar and every one of its receiving wallets.
Other jars show **Unverified**.

The file, for a jar with the link name `my-project`:

```json
{
  "jars": [
    {
      "slug": "my-project",
      "evm": "0x1111111111111111111111111111111111111111",
      "solana": "YourSolanaWalletAddress"
    }
  ]
}
```

Replace the two addresses with your jar's wallets. Leave out `evm` or `solana` if the jar does
not have that wallet. The edit page shows your exact file, ready to copy.

| Link on the jar | Where the file goes |
|---|---|
| Website `https://example.org/anything` | `https://example.org/.well-known/tipjar.json` |
| GitHub repo `https://github.com/acme/tool` | `tipjar.json` in the repo root, default branch |
| GitHub user or org `https://github.com/acme` | `tipjar.json` in the root of the `acme/.github` repo |

Publish the file, then press **Check** on the edit page. No signature is needed: the file is the
proof. One file can list several jars (up to 100, at most 16 KB).

**What it proves:** someone who can publish on that exact host or in that exact repo listed this
jar and these wallets. The badge names the host or repo, with non-ASCII host names shown in
punycode, so a look-alike domain shows as what it is.

**What it does not prove:** that the project is honest, that the site or repo has not been taken
over, that it is the project you think it is (read the name on the badge), or that the project
owns any coin. A verification file never opens beers on a [coin jar](#coin-jars).

How it stays current:

- A change to the jar's wallets or link drops the badge until the file matches again. The files
  are read again right after any change.
- Every jar with a website or GitHub link is read again daily. A file that is gone or no longer
  matches drops the badge at once. A site that cannot be reached keeps the badge for up to 3
  days, with hourly retries.
- **Check** reads a jar's files at most once per 30 seconds.

### X badge for any jar

A jar that names no coin can show **✓ @name on X** next to the website and GitHub badges. Put
your X profile link (`x.com/yourname`) on the jar, then press **Prove with X** on the screen
after creating it, or on its edit page, and sign in with that account. The confirm screen shows
the jar's name, the account and every receiving wallet with its chains.

**What it proves:** the holder of that X account signed in and approved this jar with these
wallets.

**What it does not prove:** that the account belongs to the project the jar is named after (read
the handle), that the project is honest, or that it owns any coin. It opens nothing: coin jars
never get this badge and keep their own [Prove with X](#prove-with-x) check.

The badge ends when the jar's wallets, chains or X link change, when the jar gets a coin, when
the account changes its username, or when X has said for more than 3 days that the account is
gone or suspended. The server reads it once a day with the app's Bearer Token. An ended badge does
not come back by itself: sign in again. When X does not answer the server at all (bad token, no
credits, outage), no badge ends. It is hidden after 4 days without a read and shows again after
the next good one. It needs `X_CLIENT_ID`, `X_CLIENT_SECRET` and `X_BEARER_TOKEN`.

## Coin jars

A jar can name a coin, with the **Coin** field or with a Buy and burn token (with both, it is
the same token). Stablecoins, native coins and wrapped native coins cannot be named.

Anyone can make a jar that names any coin. So a coin jar takes **plain beers only once the
coin's owner is proven**. Until then:

- a jar with a Buy and burn token offers **Buy & burn only**, with the warning "This project has
  not proven it owns this token" (a verified `tipjar.json` that lists the token removes the
  warning),
- a jar with only a coin offers nothing to buy,
- the server does not record a plain beer on it.

There are two ways to prove it. Either one opens beers on all the jar's chains and wallets:

- [Prove with X](#prove-with-x): the coin's official X account approves the jar.
- [Owner registry](#owner-registry): a service you configure, such as a launchpad, says one of
  the jar's wallets owns the coin.

An instance with neither set up keeps every coin jar closed to plain beers.

To list your token in the verification file, add it to the jar's entry:

```json
{ "slug": "my-project", "evm": "0x…", "tokens": [{ "chain": "base", "address": "0x…" }] }
```

`chain` is one of `solana`, `ethereum`, `base`, `arbitrum`, `bnb`, `robinhood`.

### Prove with X

Many coins are launched from a wallet the project does not keep, so a wallet cannot show whose
coin it is. The coin's own X account can. When this is set up, a closed coin jar names the X
account that can open it and shows a **Prove with X** button. Anyone can press it. Only that
account can finish.

**Where the coin's X account comes from:**

- **Solana:** the token's own metadata first. The server takes the Token-2022 metadata extension
  of the mint, or else its Metaplex metadata account, opens the file at its `uri` and reads
  `twitter`, `x`, `extensions.twitter` and `extensions.x`. If the metadata names no profile, the
  coin's DexScreener profile is used.
- **EVM chains:** the coin's DexScreener profile only.
- DexScreener is only asked on mainnet.

**Which links count:** only a profile link, `x.com/<name>` or `twitter.com/<name>` (with or
without `https://`, `www.` or `mobile.`). An X Community, a single post, a search or intent
link, a bare `@name` or two different accounts in one source name no account. Beers stay closed
and the jar page says why.

**Reading the metadata file.** The link must be `https`, `ipfs://` or `ar://` (`ar://` is read
through arweave.net). Each read gets 5 seconds and 64 KB, over `https` from public addresses
only. A redirect may only stay on the same host or its `www.` twin, go from arweave.net to its
own subdomains, or go from one of the gateways below to `<cidv1>.ipfs.<that gateway>`.

A link to a valid IPFS CID (`ipfs://<cid>[/path]`, `https://<any host>/ipfs/<cid>[/path]` or
`https://<cidv1>.ipfs.<host>[/path]`) has fallbacks. An `https` link is read as written first, an
`ipfs://` link starts at ipfs.filebase.io. A read fails on no answer, a timeout, any status but
200, or a body that is not a JSON object. Then the same CID and path are tried on
ipfs.filebase.io, 4everland.io, gateway.pinata.cloud and ipfs.io, in that order, skipping the
host already tried. At most 3 reads, 12 seconds together.

If no read works, beers stay closed and DexScreener is not asked.

**What the X account holder sees before signing in:** a confirm screen with the coin's network
and address, the X account and where it was found, and every receiving wallet of the jar with
its chains. The wallets and the jar's version come from one API answer, and the sign-in covers
exactly those wallets. If the jar changes before X sends you back, nothing is approved and the
page says "This jar changed after you started". The screen says: "If you are @name, these
wallets will receive beers for this coin." It also says: "We keep your X username and X account
number for this approval. Nothing is posted."

> **Read the wallets.** Anyone can make a jar for your coin with their own wallets and send you
> the link. If you approve it, their wallets receive the beers.

**The sign-in:** X's own OAuth 2.0 screen (with PKCE) for the scopes `users.read tweet.read`.
The server asks X once who signed in (`GET /2/users/me`), then revokes the token. It does not
store the token and posts nothing. It stores and logs the account's username and numeric user
ID. The sign-in must finish in the same browser within 10 minutes, works once, and counts only
for the jar as the confirm screen showed it. It can only be started from a page on `PUBLIC_URL`.
Other `WEB_ORIGINS` sites get 403.

Each visitor gets 10 starts and 10 returns from X per 10 minutes. Each instance also makes at
most 300 `GET /2/users/me` calls an hour, all visitors together. A call counts only once X has
accepted the sign-in code and given a token, so made-up or expired codes do not count. Over a
limit, the page says "Too many sign-ins right now".

**After approval:**

- The jar shows **✓ Approved by @name on X**.
- One jar per coin, held by one X account. The approval belongs to the account's numeric user ID,
  not to its username.
- While the approval is live, a sign-in by any other X account is refused, also one that now uses
  the same username. The page says: "This coin's jar was already proven by another X account. If
  that is wrong, the earlier account can approve this jar instead."
- The same X account can move the approval to another jar of the coin. The earlier jar then
  closes (unless the owner registry names its wallet).
- The approval ends when a receiving address changes, when the coin or Buy and burn token is
  added, removed or changed, when the coin's official X account changes or is removed, or when it
  is moved. Ticking another EVM chain for the same key wallet does not end it.
- The server reads the coin's X account again once a day. This makes no X API calls. A read that
  fails is retried hourly. After more than 3 days without a successful read, the approval ends.
- When the coin's official X account changes, the new account can approve right away. That ends
  the former account's approval ("the coin's X account changed"). Without a new approval, the old
  one ends at the next daily read.
- An approval whose X account has not been read for more than 4 days (the server was stopped, or
  X was switched off) stops opening beers. The next daily check that reads the same account opens
  them again. If that check cannot read it, the approval ends.
- Once an approval has ended, for any reason, whichever account is then the coin's official X
  can approve.

**Trust limits.** This check is only as strong as the public data behind it:

- Whoever can change the token's metadata, or the file it points to, can name another X account.
  For some tokens nobody can. For others the update authority or the file host can. The server
  does not check which.
- DexScreener decides what a token profile says. Whoever gets a profile updated there, for
  example with a paid profile or a community takeover, decides which account is listed.
- The coin's data lists a username, not an account ID. If that username is given up and someone
  else registers it, that person can approve a jar for the coin when no approval is live.

### Owner registry

Set `OWNER_REGISTRY_URL` to a service that knows who owns a token. The server asks:

```
GET <OWNER_REGISTRY_URL>?chain=<chain>&token=<address>
```

`chain` is one of `solana`, `ethereum`, `base`, `arbitrum`, `bnb`, `robinhood`. A query string
already in the URL is kept. The answer:

```json
{ "owners": [{ "address": "…", "source": "launch" }] }
```

`source` is `launch` or `claim`. An entry with another `source`, or whose address does not fit
the chain, is ignored.

**An unknown token or a chain the service does not cover must get `200 {"owners":[]}`.** Every
other status, a 404 included, counts as a failure and not as "no owner", so a wrong
`OWNER_REGISTRY_URL` is not mistaken for an answer.

The owner is confirmed when a listed address is the jar's own wallet on the coin's chain. On
Solana the match is exact. On EVM it ignores case, and the jar must list the coin's chain.

| Behaviour | Value |
|---|---|
| Timeout | 5 seconds |
| Largest answer | 64 KB |
| Redirects | not followed |
| Protocol | `https` (`http` allowed on testnet only), no login in the URL |
| A good answer is cached | 5 minutes |
| A failed request is retried after | 30 seconds |
| During an outage | the last good answer stands in for up to 1 hour, also after a restart |

A beer claimed while the registry cannot be asked stays pending. Once the chain shows it, the
registry is asked again. Only a good answer without the jar's wallet rejects it. A beer claimed
on a jar that is closed is refused and not stored, and can be sent to the API again after the
jar opens.

Trust limit: the registry operator decides who owns a coin on your instance.

## Buy and burn

A jar can name one token. The jar page then offers **Buy a beer** and **Buy & burn** (or only
the latter). Buy and burn swaps the supporter's money into that token and burns it in the same
transaction. No tokens go to the project or to the site. The site and the project take no fee.
Pool fees, token taxes and the network fee still apply.

| Chain | Pay with | Swap | Burn |
|---|---|---|---|
| Ethereum, BNB Chain, Base, Arbitrum, Robinhood Chain | the native coin | KyberSwap, router `0x6131B5fae19EA4f9D964eAc0408E4408b66337b5` | the swap sends the tokens to `0x000000000000000000000000000000000000dEaD` |
| Solana | SOL, USDC or USDT | Jupiter, program `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4` | `burnChecked` in the same transaction |

**What the supporter signs:** one transaction. The browser builds it and checks it before the
wallet is asked.

- **EVM:** a KyberSwap swap paid in the native coin, so no token approval. The call must go to
  KyberSwap's router and executor, buy the jar's token, send it to the dead address, spend
  exactly the amount picked, have no fee and no permit, and set a minimum no lower than the
  quote less 1%.
- **Solana:** a Jupiter exact-in route from the supporter's account into the supporter's own
  token account, then a burn of the guaranteed minimum. If the swap fills better, the extra
  stays with the supporter. Every instruction is checked, no platform fee is allowed and the
  priority fee is capped at 0.001 SOL. A first purchase of a token also opens a token account
  (about 0.002 SOL, paid by the supporter).

Limits and checks:

- Slippage is 1%. A swap with more than 5% price impact is refused.
- On Ethereum, BNB Chain, Base and Arbitrum, a token that GoPlus flags as a honeypot or as
  impossible to buy is refused. A buy tax is shown. GoPlus is not asked for Solana or Robinhood
  Chain, and a token it does not answer for is not refused.
- Smart-contract wallets are refused before paying on EVM, because their burns cannot be listed.
- Buy and burn works on mainnet only.
- KyberSwap chooses the pools. The router enforces the minimum on chain, so KyberSwap is trusted
  for the price of the route.

Each burn carries the tag `tipjar:<name>` (a Memo on Solana, extra bytes after the call on EVM),
so only that jar can record it. The server reads it back from the chain like a beer. A burn is
listed at what was paid only if the burned tokens would sell for at least 70% of it. Otherwise
it is listed at what they are worth, and refused under $1. If the swap API is down, the burn
stays pending and is retried for a day. A project that controls its token's only pool can still
inflate its own numbers.

## Share your jar

Open `buymeabeer.xyz/<name>/share`. It has the link, a **Post on X** button, a QR code, the
website button and the README badge, ready to copy.

### Website button

Paste before the closing `</body>` tag:

```html
<script src="https://buymeabeer.xyz/embed.js" data-jar="my-project" async></script>
```

With options:

```html
<script src="https://buymeabeer.xyz/embed.js" data-jar="my-project"
  data-label="Buy us a beer" data-theme="dark" data-corner="left" async></script>
```

| Attribute | Meaning |
|---|---|
| `data-jar` | the jar's link name (required) |
| `data-label` | the button text, up to 40 characters. Default "Buy me a beer", or "Buy & burn" with `data-mode="burn"` |
| `data-theme` | `amber` (default), `dark` or `light` |
| `data-corner` | `right` or `left`: the button floats in that bottom corner |
| `data-mode` | `burn`: opens the jar on Buy & burn |

A click opens the jar in a small window where the supporter connects a wallet. If the popup is
blocked, the jar opens in a new tab. On your page the script only draws the button, in a closed
shadow root. It loads no wallet code, no fonts and no tracking.

### README badge

```markdown
[![Buy me a beer](https://buymeabeer.xyz/badge/my-project.svg)](https://buymeabeer.xyz/my-project)
```

It reads like "beer | $1.2k from 312" (total and number of beers), or "beer | buy one" before
the first one. A jar that only does Buy and burn counts its burns.

### Link previews

A jar link posted on X, Discord or Telegram shows a card with the project's name, logo,
verified domain and total. The picture is `/og/<name>.png` (1200x630). The card draws Latin,
Greek and Cyrillic; a name in another script is shown as the link name. A logo that is an
outside link must be a PNG, JPEG or WebP of at most 1 MB and 16 million pixels, or the card
shows initials.

### A card per beer

A listed beer has its own page, `/<name>/beer/<chain>/<transaction>`, and its own card at
`/og/beer/<chain>/<transaction>.png`: who bought it, the amount, the message and the network.
The thank-you screen offers **Share your beer** once the beer is listed. A hidden message is not
drawn, and a removed beer has no card. Services that already fetched a card may keep their copy.

## Search engines and AI tools

The server writes each page's title, preview tags, canonical address, structured data
(schema.org JSON-LD) and content into the HTML, so a reader without JavaScript sees it.

- A jar is indexed only if it has a verified badge (website, GitHub or X) or at least one listed
  beer. Other jars, beer pages, My jars, preview, edit and share pages are `noindex,follow`.
- `/robots.txt` allows all crawlers and closes `/api/`, except the jar reads under `/api/jars/`
  that the page needs when a search engine runs it. API answers carry `X-Robots-Tag: noindex`.
- `/sitemap.xml`, `/llms.txt` and `/llms-full.txt` are made from the database, at most 5 minutes
  old.
- The page text is in `packages/core/src/site.ts`, shared by the app and the server. A new page
  to index is one entry in `STATIC_PAGES` (`apps/api/src/seo.ts`).

## Sending a beer

On the jar page a supporter sees the project's name, links, Verified or Unverified status, the
total so far, recent beers and the receiving addresses. Then:

1. Pick an amount and a network, and what to pay with.
2. Add a name (up to 32 characters) and a message (up to 140). Both optional, no links.
3. Connect a wallet. The page shows the coin amount and the address it goes to.
4. Approve the transaction in the wallet. Check the recipient there.

**Wallets that work:**

- EVM chains: browser wallets such as MetaMask or Rabby. WalletConnect (QR code, mobile
  wallets) appears if the instance has a project ID configured.
- Solana: wallets that register in the browser through the Wallet Standard, such as Phantom,
  Solflare or Backpack.

### What the transaction is

| Pay with | Transaction |
|---|---|
| ETH or BNB | a value transfer to the project, no data |
| USDC or USDT on EVM | `transfer(project, amount)` on the token contract |
| SOL | one `SystemProgram.transfer` |
| USDC or USDT on Solana | create the project's token account if it is missing, then `transferChecked`. Legacy transaction, one signer |

On Solana, the first person to send a project a stablecoin pays the one-off rent for its token
account (about 0.002 SOL). The first SOL beer to a brand new wallet must be at least
0.00089088 SOL.

### How a beer is recorded

There is no indexer. When the wallet returns the transaction ID, the page posts it to the API,
and the API reads that transaction from the chain. It counts only if:

- it succeeded and has enough confirmations (3 blocks on Ethereum and BNB Chain, 1 on Base,
  Arbitrum and Robinhood Chain, `confirmed` on Solana),
- it paid the jar's wallet with one listed coin: on EVM a direct native transfer or `Transfer`
  events of a listed token, on Solana a top-level transfer to the wallet or its token account,
- the money stayed: what left the jar wallet again in the same transaction is subtracted, and a
  Solana transaction signed by the jar wallet does not count,
- it is worth $1 to $10,000 (native coins get 5% slack for price movement),
- it is at most 24 hours old,
- no jar has recorded it before.

If the tab is closed, the server keeps checking. A claim is dropped after an hour in which the
chain has not shown the transaction, and can be claimed again. Failures of the server's own RPC
or price source do not reject a beer for a day.

Beers sent straight to the address, outside the page, are not listed. Native coins sent by a
smart-contract wallet (an internal transfer) are not recognised.

### What can and cannot be faked

The amount, coin, sender and chain are read from the chain. A listed beer moved real money to
the jar's wallet.

Names and messages are **not signed**:

- Anyone can type any name, including someone else's.
- Anyone who sees a transaction ID can post it to the API. Text is only accepted from a claim
  made before the transaction was mined or within 2 minutes after. If two claims bring
  different text in that window, both texts are removed.
- If the sender wrote no name or message, or sent outside the page, someone else who claims the
  transaction first in that window can attach their own text to it.
- A project can pay itself from another wallet to raise its own total.

The project can hide any name and message, or remove the beer from the list.

## Analytics

The site counts its own visits on its own server. No third party gets anything.

The first visit shows a Yes / No bar. **Yes** keeps a random id in the browser, so a returning
visitor can be counted. **No, or no answer,** keeps nothing for counting: the server makes a
hash of IP address and user agent with a salt that changes every UTC day, and deletes the old
salt. The IP address and user agent are never stored. `/privacy` tells visitors this, and the
footer link "Analytics choice" changes the choice.
The bar is not shown in the small window a website button opens: a choice made on the site is
followed there, and without one the visit is counted as No.

Counted: page views (transaction ids and query strings removed, `utm_*` kept), the referring
domain, seconds on screen, phone / tablet / computer, browser name, country (only when
`TRUST_PROXY=1` and the proxy sends `cf-ipcountry`), wallet connects, pay button presses, sent
beers, new jars, share presses, and how often a link preview picture was fetched. Known bots are
not counted. Events are deleted after 13 months; daily totals are kept.

To read the numbers, set `ADMIN_STATS_TOKEN` to 32 or more random characters and ask:

```bash
curl -H "Authorization: Bearer $ADMIN_STATS_TOKEN" "https://beer.example.org/api/admin/stats?from=2026-12-01&to=2026-12-31"
```

Days are UTC, both ends included, at most 400. Without `from` and `to`: the last 30 days. Money
is in US cents. Beer and jar numbers come from the beer and jar records, not from what browsers
report.

## Host your own

One Docker image serves the site, the API, `embed.js`, badges, link previews and an RPC proxy.
It needs a Postgres database and a domain with TLS.

The note that the site is free and open source, and that a beer for you helps keep it running,
appears only with a verified host jar (`VITE_HOST_JAR`, `VITE_HOST_NAME`, `VITE_HOST_VERIFIED`).

### Quick start with Docker

```bash
git clone https://github.com/uptokendev/tipjar
cd tipjar
docker build -t tipjar .
docker run -p 8787:8787 --env-file tipjar.env tipjar
```

`tipjar.env` is a file you write, with the settings below. A small mainnet setup:

```
DATABASE_URL=postgres://user:password@dbhost:5432/tipjar
NETWORK=mainnet
WEB_ORIGINS=https://beer.example.org
PUBLIC_URL=https://beer.example.org
TRUST_PROXY=1
RPC_ETHEREUM=https://…
RPC_BASE=https://…
RPC_ARBITRUM=https://…
RPC_BNB=https://…
RPC_ROBINHOOD=https://…
RPC_SOLANA=https://…
```

The Docker image builds the website for **mainnet**, but the server defaults to **testnet**, so
set `NETWORK=mainnet`. For a testnet instance, build with `--build-arg VITE_NETWORK=testnet`
and set `NETWORK=testnet`. The two must match.

The server applies the database migrations in `apps/api/src/migrations` on every start.

**Upgrading:** migration `010_x_owner.sql` also marks every beer removed before it as hidden. If
the jar puts such a beer back, its name and message stay hidden until the jar shows them.

### Settings

The server reads environment variables. It does not load a `.env` file by itself.

| Name | Required | Default | What it does |
|---|---|---|---|
| `DATABASE_URL` | yes | none | Postgres connection string |
| `NETWORK` | yes on mainnet | `testnet` | `testnet` or `mainnet` |
| `WEB_ORIGINS` | yes when hosted | `http://localhost:5173` | Comma separated addresses of the website. Other origins are refused when signing, claiming, uploading and using the RPC proxy. X sign-in starts from `PUBLIC_URL` only |
| `PUBLIC_URL` | recommended | first `WEB_ORIGINS` entry | The address people use. It goes into link previews and uploaded logo links, and X returns to it |
| `PORT` | no | `8787` | Port the server listens on (plain HTTP) |
| `TRUST_PROXY` | behind a proxy | off | `1`: rate limits use the last `X-Forwarded-For` entry |
| `RPC_ETHEREUM` | on mainnet | public RPC on testnet | RPC used to check signatures, read beers and serve the proxy |
| `RPC_BASE` | on mainnet | public RPC on testnet | same, for Base |
| `RPC_ARBITRUM` | on mainnet | public RPC on testnet | same, for Arbitrum |
| `RPC_BNB` | on mainnet | public RPC on testnet | same, for BNB Chain |
| `RPC_ROBINHOOD` | on mainnet | public RPC on testnet | same, for Robinhood Chain |
| `RPC_SOLANA` | on mainnet | public RPC on testnet | same, for Solana |
| `PRICE_RPC` | no | `RPC_ETHEREUM` on mainnet, a public RPC on testnet | Ethereum mainnet RPC for the server's Chainlink prices |
| `RPC_PROXY_PER_MINUTE` | no | `3000` (minimum 60) | RPC calls per minute through the proxy, all visitors together |
| `OWNER_REGISTRY_URL` | no | off | [Owner registry](#owner-registry) for coin jars |
| `X_CLIENT_ID` | no | off | Turns on [Prove with X](#prove-with-x) |
| `X_CLIENT_SECRET` | with `X_CLIENT_ID` | none | The server will not start with the ID and no secret |
| `X_BEARER_TOKEN` | no | off | Turns on the [X badge for any jar](#x-badge-for-any-jar) (needs the two above) |
| `ADMIN_STATS_TOKEN` | no | off | 32+ random characters. Opens [`GET /api/admin/stats`](#analytics) |
| `WEB_DIST` | no (Docker sets it) | off | Folder of the built website. Set: the server serves the whole site |

Website settings are fixed **when the image is built** (`--build-arg`). They end up in public
JavaScript, so never put a secret in one.

| Build argument | Default in Docker | What it does |
|---|---|---|
| `VITE_NETWORK` | `mainnet` | `mainnet` or `testnet` |
| `VITE_RPC_PROXY` | `1` | The page reads the chain through your server's RPC proxy |
| `VITE_WALLETCONNECT_PROJECT_ID` | empty | Turns on WalletConnect for EVM wallets |
| `VITE_HOST_JAR` | empty | Link name of your own jar, offered after a paid beer, on the home page and in the footer |
| `VITE_HOST_NAME` | empty | Your name on that offer |
| `VITE_HOST_VERIFIED` | empty | The domain or `github.com/org/repo` that must have verified that jar, or nothing is shown |

Outside Docker the website also reads `VITE_API_URL` (only when the API is on another origin),
`VITE_RPC_<CHAIN>` (overrides the proxy for one chain) and `VITE_PRICE_RPC` (browser price
reads; by default the instance's own Ethereum RPC on mainnet, then a list of public ones). See `apps/web/.env.example`. The Dockerfile does not
pass these three through.

### WalletConnect project ID

Without it, EVM visitors need a browser wallet. To add QR and mobile wallets, create a project
at [dashboard.reown.com](https://dashboard.reown.com) (Reown, formerly WalletConnect Cloud),
allow your domain there, and build with
`--build-arg VITE_WALLETCONNECT_PROJECT_ID=<your project ID>`.

### Domain and TLS

The server speaks plain HTTP. Put a reverse proxy that handles TLS in front of it (Traefik,
nginx, Caddy or your hosting platform) and set `TRUST_PROXY=1`. Without it, every visitor looks
like the proxy and shares one rate limit. The setting expects the proxy to append the visitor's
address to `X-Forwarded-For`.

`WEB_ORIGINS` must contain your site's own address, or the site's requests are refused with
"Unknown site". Add another origin only for a site you trust: it may call the API from the
browser and request signatures for its own domain.

Set `PUBLIC_URL` before people upload logos, because the address is saved on the jar.

Run one server process. Rate limits are kept in memory.

**Split deployments.** X sign-in works only when the website runs on `PUBLIC_URL` and reaches
its API on the same host, which is the normal setup where the API serves the site. A website
built with `VITE_API_URL` on another domain, or opened on another address than `PUBLIC_URL`,
does not show **Prove with X**, and the jar editor does not mention X.

### RPC proxy

`POST /api/rpc/<chain>` passes the page's chain reads and transaction sends to your `RPC_*`
providers, so provider keys stay on the server. It only accepts your `WEB_ORIGINS` and a fixed
list of read and send methods, at most 10 calls per batch and 20 accounts per
`getMultipleAccounts`, with answers up to 4 MB. Limits: 300 calls a minute per visitor and
`RPC_PROXY_PER_MINUTE` in total. The origin check stops other websites, not scripts, so keep the
total under your provider plan.

### Health check

`GET /api/health` returns `{"ok":true,"network":"mainnet","xSignIn":false,"xCallback":null}`.
When `X_CLIENT_ID` is set, `xSignIn` is `true` and `xCallback` is
`<PUBLIC_URL>/api/x/callback`. With `X_BEARER_TOKEN` set as well, the answer also has
`"xLink":true` and `xLinkRecheck`: `lastReadAt`, `failingSince` and `lastStatus` of the daily
read since the server started. A `failingSince` that is not `null` means X is not answering, for
example with a dead token (401) or no credits (402); the server then tries again after 1, 2, 4,
8 and at most every 12 hours. The website uses these to decide whether to offer X sign-in. The
Docker image checks this route every 30 seconds.

### Set up the X app

Optional. It turns on [Prove with X](#prove-with-x). Every instance uses its own X app. The
names of the screens below are X's and can change.

1. Go to [developer.x.com](https://developer.x.com) and sign in with the X account that will own
   the app. Sign up for API access if asked.
2. In the developer console, create a **Project**, then an **App** inside it.
3. Open the app's settings, find **User authentication settings** and press **Set up**.
4. **App permissions:** choose **Read**.
5. **Type of App:** choose **Web App, Automated App or Bot**. This is a confidential client.
6. **Callback URI / Redirect URL:** `https://<your PUBLIC_URL host>/api/x/callback`, for example
   `https://beer.example.org/api/x/callback`. It must match exactly.
7. **Website URL:** `https://<your PUBLIC_URL host>`.
8. Save.
9. Copy the **OAuth 2.0 Client ID** and **Client Secret** (also under **Keys and tokens**).
   These are different from the API key and API key secret of OAuth 1.0a, which will not work.
10. Set them as `X_CLIENT_ID` and `X_CLIENT_SECRET` on your server.
11. Set `PUBLIC_URL` to the `https://` address people use. With X set up and an `http://`
    address the server will not start (localhost is the exception).
12. X API access is pay per use with prepaid credits. Load credits in the developer console
    ([X pricing](https://docs.x.com/x-api/getting-started/pricing)).
13. Restart the server. On your `PUBLIC_URL`, open a closed coin jar whose coin lists an X
    account and check that **Prove with X** appears.

You do not pick scopes in the console: the site asks for `users.read tweet.read` itself. A
sign-in that X accepts reads one user (`GET /2/users/me`), also when the wrong account signed
in. The daily recheck of coin jars makes no X calls. Each instance makes at most 300 of these
calls an hour. Without `X_CLIENT_ID` the X check is off.

For the [X badge for any jar](#x-badge-for-any-jar), also copy the app's **Bearer Token** (under
**Keys and tokens**) into `X_BEARER_TOKEN`. The server reads the accounts of jars
that have the badge once a day, up to 100 in one `GET /2/users?ids=` call, which X bills as
reads.

## For developers

### Repo layout

```
packages/core   chains, token list, jar format, wallet proof messages, the tipjar.json file,
                transaction builders, reading a beer or burn back from chain, prices, the mug
packages/embed  the website button (embed.js)
apps/api        Hono + Postgres: jars, proofs, beers, verification, X check, badge, previews,
                RPC proxy
apps/web        Vite + React: jar page, create and edit, share page
```

### Run it locally

Needs Node 20 or newer.

```bash
npm install
npm run dev:api    # "dev-lite": API on http://localhost:8787 with in-process Postgres (PGlite)
npm run dev        # website on http://localhost:5173, testnet
```

Open `http://localhost:5173/new` to create a jar with test wallets, or `/` and **Try it on
testnet** for a preview jar that is not saved.

`dev:lite` keeps data in memory. Set `PGLITE_DIR=./.pglite` to keep it on disk. `DEV_JARFILES`
can point to a JSON file of `{ "<file URL>": "<file text>" }` that stands in for websites when
testing verification.

With a real database, without Docker:

```bash
DATABASE_URL=postgres://… npm run dev -w @tipjar/api   # API with reload

npm run build                                           # website into apps/web/dist
DATABASE_URL=postgres://… WEB_DIST="$PWD/apps/web/dist" npm start -w @tipjar/api
```

Example settings: `apps/api/.env.example` and `apps/web/.env.example`.

### Tests

```bash
npm run typecheck
npm test                          # unit tests for core and API (API on PGlite)
npm run test:pg -w @tipjar/api    # API unit tests on a real Postgres, set TEST_DATABASE_URL
npm run test:local                # real transfers on a local Solana validator and anvil
npm run test:fork                 # Buy and burn through KyberSwap and Jupiter on mainnet forks
npm run verify:assets             # reads every listed token and price feed from the real chains
```

`test:local` needs `solana-test-validator` (Agave) and `anvil` (Foundry) on your `PATH`.
`test:fork` needs those too, plus public RPCs and the swap APIs. It reads mainnet and sends
nothing to it. Optional: `BASE_FORK_RPC`, `BNB_FORK_RPC`, `SOLANA_FORK_RPC`.

### CI

`.github/workflows/ci.yml` runs on pull requests and on pushes to `main`: typecheck, unit tests,
API tests on Postgres 17, the website build, and `test:local`. It does not run `test:fork`,
`verify:assets` or a Docker build.

### API reference

JSON API. Browsers on other websites may call it only if their origin is in `WEB_ORIGINS`.
Limits are per IP address (per /64 for IPv6) and answer 429 when exceeded. "Read" routes share
one limit of 600 a minute. "Write" routes share one limit of 20 an hour. Request bodies are
capped at 32 KB, logo uploads at 2 MB. "Site only" means the request must carry an `Origin`
header from `WEB_ORIGINS`.

| Method and path | Purpose | Limit |
|---|---|---|
| `GET /api/health` | `ok`, `network`, `xSignIn` and `xCallback` | none |
| `GET /api/jars/:slug` | one jar | read |
| `GET /api/jars?token=<chain>:<address>` | jars for a coin, at most 20: the registry's owner first, then the X-approved jar, then newest | read |
| `GET /api/jars?wallet=<address>` | jars with this receiving wallet, newest first, at most 50. EVM in any case, Solana exact | 60 / min |
| `GET /api/slugs/:slug` | is this link name free | read |
| `POST /api/challenges` | message to sign for one wallet, action and jar (site only) | 30 / 10 min |
| `POST /api/jars` | create a jar, with signatures | write |
| `PUT /api/jars/:slug` | change a jar, with signatures | write |
| `POST /api/logos` | upload a logo, the image is the body, answers `{"id", "url"}` (site only) | 20 / 10 min, 2,000 / hour in total |
| `GET /logos/:hash.png` | an uploaded logo | 1,200 / min |
| `POST /api/tips` | claim a beer or burn by transaction ID (site only) | 60 / 10 min |
| `GET /api/jars/:slug/tips` | totals and recent beers. `before`, `limit` (1 to 50), `include=removed` | read |
| `GET /api/jars/:slug/tips/:chain/:tx` | state of one claim | read |
| `POST /api/jars/:slug/tips/:id/visibility` | hide, show or remove a beer, with a signature | write |
| `GET /api/jars/:slug/verification` | verification per place | read |
| `POST /api/jars/:slug/verification` | read the files again (site only) | 10 / 10 min, once per 30 s per jar |
| `GET /api/tokens/:chain/:address` | symbol, decimals and token check | read |
| `GET /api/jars/:slug/x` | the coin's X account and this jar's approval | read |
| `POST /api/x/start` | begin Sign in with X, form post (from `PUBLIC_URL` only) | 10 / 10 min |
| `GET /api/x/callback` | X returns here | 10 / 10 min, 300 `users/me` calls / hour in total |
| `POST /api/rpc/:chain` | RPC proxy (site only) | 300 calls / min, `RPC_PROXY_PER_MINUTE` in total |
| `GET /badge/:slug.svg` | README badge | read |
| `GET /og/:slug.png` | link preview picture (`default.png` is the generic one) | 240 / min |
| `POST /api/events` | [analytics](#analytics) from the page (site only, 2 KB) | 120 / min and 5,000 / day, 500,000 / day in total |
| `GET /api/admin/stats` | analytics numbers, `Authorization: Bearer <ADMIN_STATS_TOKEN>`, 404 without the setting | 60 / min |

The three X routes answer 404 when X is not set up.

A jar's JSON includes `verified` (the badges), `tipsAllowed`, `burnProven`, `burnProof`
(`"file"`, `"registry"`, `"x"` or `null`), `ownerProof` (`"registry"`, `"x"` or `null`),
`ownerX` and `walletsChangedAt`. If you list jars for a coin in your own product, check
`tipsAllowed` (or, for a jar with plain beers off, `burnProof` of `"registry"` or `"x"`): anyone
can make a jar that names any coin.

## Security model

**Money.** Beers move from the supporter's wallet to the project's wallet. The server has no
wallet keys and cannot move funds.

**What the server does control** is the page and the jar data. Someone who takes over a server,
its database or its domain could show another address or build another transaction. Supporters
should check the recipient in their wallet before approving. Pages of the site cannot be put in
a frame when the API serves them.

**Who can change a jar:** through the site and API, only someone who can sign with a wallet on
it. There is no admin route. Whoever runs the database can edit it directly.

**The database is for the server only.** Every start turns on row level security for each table
the server's database role owns (with no policies) and takes all rights on this schema from the
roles `anon` and `authenticated`, when they exist. On Supabase that closes the Data API, so the
project's anon key reads and writes nothing. The server owns its tables and is not bound by it.

**What is stored:** jar details and receiving addresses; signed messages and signatures; beer
records (transaction ID, sender address, amount, name, message); uploaded logos; verification
results; owner registry answers; X approvals (account ID and username, also written to the
server log); [analytics](#analytics) events and daily totals, without IP addresses or user agents.
No passwords, emails, private keys or X tokens. The application keeps IP addresses in memory for
rate limits and does not write them to the database. Your proxy or host may log them.

**Rate limits and caps:** listed in the [API reference](#api-reference). At most 5,000 unconfirmed
claims in total and 200 per jar. When full, new claims get a "try again" answer.

**Outside URLs.** Verification files, outside logos, token metadata files and DexScreener
answers are read with `apps/api/src/safefetch.ts`: `https` on port 443, no login in the URL,
every resolved address must be public (checked in the connection's own DNS lookup, so DNS
rebinding does not get past it), at most 3 redirects and only within the same site (arweave.net
may redirect to its subdomains, and an IPFS gateway to the CID's subdomain on itself), with size
and time limits. `OWNER_REGISTRY_URL` and `RPC_*` are
set by the operator and are trusted.

**Report a vulnerability** privately: open the repo's **Security** tab and press
[**Report a vulnerability**](https://github.com/uptokendev/tipjar/security/advisories/new). Do not
open a public issue for security problems.

## License and contributing

[MIT](LICENSE). The fonts in `apps/api/assets/fonts` are under the SIL Open Font License.

Issues and pull requests are welcome on
[github.com/uptokendev/tipjar](https://github.com/uptokendev/tipjar). Security problems go through
the [private report](#security-model), not an issue. Before opening a pull
request, run `npm run typecheck` and `npm test`. If you change the token list or a price feed,
run `npm run verify:assets`. If you change how a transaction is built or read, run
`npm run test:local`.
