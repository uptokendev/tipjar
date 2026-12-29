-- The owner registry's last good answer per token. While the registry fails it stands in for
-- up to an hour, also after a restart, so a jar whose owner was confirmed does not close.
create table owner_answers (
  chain       text not null,
  token       text not null,
  owners      jsonb not null,
  answered_at timestamptz not null,
  primary key (chain, token)
);
