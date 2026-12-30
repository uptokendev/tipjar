-- X sign-in owner check. A coin's official X account (from its token metadata or DexScreener
-- profile) signed in with X and approved this jar for the coin. One live approval per coin.
create table x_approvals (
  jar_id          bigint primary key references jars (id) on delete cascade,
  chain           text not null,
  token           text not null,
  x_user_id       text not null,
  x_username      text not null,
  source          text not null check (source in ('metadata', 'dexscreener')),
  -- The coin's official handle when it was approved; the daily recheck compares it.
  official_handle text not null,
  -- The jar's receiving wallets when it was approved (jarAddressKey).
  wallets         text not null,
  approved_at     timestamptz not null,
  -- Last time the official handle was read and still matched.
  checked_at      timestamptz not null,
  next_check_at   timestamptz not null,
  lapsed_at       timestamptz,
  lapse_reason    text
);
create unique index x_approvals_one_per_coin on x_approvals (chain, token) where lapsed_at is null;
create index x_approvals_due on x_approvals (next_check_at) where lapsed_at is null;

-- Sign-in states already used at the callback: each one works once.
create table x_oauth_used (
  state_hash text primary key,
  expires_at timestamptz not null
);
create index x_oauth_used_expires on x_oauth_used (expires_at);

-- Removing a tip used to clear its hidden flag. A removed tip now keeps it, and putting a tip back
-- keeps a hidden message hidden; tips removed before this had hidden = false, so hide them now:
-- their text then stays off the page if the jar puts them back.
update tips set hidden = true where removed and not hidden;
