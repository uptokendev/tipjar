-- The X badge for a jar without a coin: the X account named by the jar's own X link signed in
-- with X and approved the jar's wallets. A table of its own, so the coin approvals
-- (x_approvals, one live approval per coin) stay as they are.
create table x_link_approvals (
  jar_id        bigint primary key references jars (id) on delete cascade,
  x_user_id     text not null,
  -- The account's handle when it approved. It matched the jar's X link; the daily recheck
  -- reads the account by x_user_id and compares.
  handle        text not null,
  -- The jar's receiving wallets and chains when it was approved (walletsIntent).
  wallets       text not null,
  approved_at   timestamptz not null,
  checked_at    timestamptz not null,
  next_check_at timestamptz not null,
  lapsed_at     timestamptz,
  lapse_reason  text,
  -- Since when X has been saying the account is gone or suspended.
  gone_since    timestamptz
);
create index x_link_approvals_due on x_link_approvals (next_check_at) where lapsed_at is null;
