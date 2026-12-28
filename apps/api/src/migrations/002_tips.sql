-- Tips: claimed by the page right after sending, recorded once the chain confirms them.

-- A project hides or shows a tip message, or removes a tip, with a wallet signature, like a jar change.
alter table challenges drop constraint challenges_action_check;
alter table challenges add constraint challenges_action_check check (action in ('create', 'edit', 'hide', 'show', 'remove'));
alter table wallet_proofs drop constraint wallet_proofs_action_check;
alter table wallet_proofs add constraint wallet_proofs_action_check check (action in ('create', 'edit', 'hide', 'show', 'remove'));

create table tips (
  id           bigserial primary key,
  jar_id       bigint not null references jars (id) on delete cascade,
  chain        text not null,
  -- EVM: lowercase 0x hash. Solana: base58 signature.
  tx_hash      text not null,
  -- pending: claimed, not confirmed yet. confirmed: counted. rejected: never counted (see reason).
  status       text not null check (status in ('pending', 'confirmed', 'rejected')),
  reason       text,
  -- The jar wallet the tip had to reach, fixed when the tip was claimed.
  to_address   text not null,
  from_address text,
  asset        text,
  symbol       text,
  decimals     integer,
  amount       numeric(78, 0),
  usd_cents    bigint,
  name         text,
  message      text,
  -- hidden: name and message not shown, the tip still counts. removed: not listed, not counted.
  hidden       boolean not null default false,
  removed      boolean not null default false,
  -- A second claim brought other text in time: neither text is shown.
  text_contested boolean not null default false,
  -- Rejected only because the chain did not show it within an hour: a new claim reopens it.
  retryable    boolean not null default false,
  check_count  integer not null default 0,
  -- When this claim was (re)opened: the one-hour limit counts from here.
  pending_since timestamptz not null,
  next_check_at timestamptz,
  block_time   timestamptz,
  received_at  timestamptz not null,
  checked_at   timestamptz,
  confirmed_at timestamptz,
  unique (jar_id, chain, tx_hash)
);
-- A transaction counts once, whichever jar claims it first.
create unique index tips_one_confirmed on tips (chain, tx_hash) where status = 'confirmed';
create index tips_feed on tips (jar_id, id desc) where status = 'confirmed' and not removed;
create index tips_pending on tips (next_check_at) where status = 'pending';
create index tips_pending_jar on tips (jar_id) where status = 'pending';
create index tips_rejected on tips (received_at) where status = 'rejected';
