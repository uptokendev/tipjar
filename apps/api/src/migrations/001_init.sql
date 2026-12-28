-- Jars, wallet ownership challenges and the proofs that were accepted.

create table jars (
  id                 bigserial primary key,
  slug               text not null unique,
  name               text not null,
  description        text,
  logo_url           text,
  links              jsonb not null default '{}'::jsonb,
  evm_address        text,
  evm_chains         text[] not null default '{}',
  solana_address     text,
  created_at         timestamptz not null,
  updated_at         timestamptz not null,
  -- Set whenever a receiving address is added, removed or replaced. The jar page warns for 7 days.
  wallets_changed_at timestamptz,
  -- Bumped on every change; edits compare it to refuse lost updates.
  version            integer not null default 1,
  constraint jars_has_wallet check (evm_address is not null or solana_address is not null),
  constraint jars_evm_chains check ((evm_address is null) = (cardinality(evm_chains) = 0))
);

-- One row per message handed out for signing. Single use, short lived.
create table challenges (
  nonce      text primary key,
  kind       text not null check (kind in ('evm', 'solana')),
  address    text not null,
  action     text not null check (action in ('create', 'edit')),
  slug       text not null,
  message    text not null,
  -- The exact receiving wallets named in the message (walletsIntent). The jar must match.
  intent     text not null,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  used_at    timestamptz
);
create index challenges_expires_at on challenges (expires_at);

-- Audit trail: every accepted proof, with how it was checked.
create table wallet_proofs (
  id              bigserial primary key,
  jar_id          bigint not null references jars (id) on delete cascade,
  kind            text not null check (kind in ('evm', 'solana')),
  address         text not null,
  action          text not null check (action in ('create', 'edit')),
  nonce           text not null references challenges (nonce),
  message         text not null,
  signature       text not null,
  -- eoa: key signature, valid on every EVM chain. erc1271: smart-contract wallet,
  -- valid only on verified_chains. ed25519: Solana.
  method          text not null check (method in ('eoa', 'erc1271', 'ed25519')),
  verified_chains text[] not null default '{}',
  created_at      timestamptz not null
);
create index wallet_proofs_jar on wallet_proofs (jar_id, kind, address, created_at desc);
