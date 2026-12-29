-- Uploaded jar logos: a 256x256 PNG, named by the sha256 of its bytes. `used` is set when a jar is
-- saved with it; unused ones are deleted after a day.
create table logos (
  id text primary key check (id ~ '^[0-9a-f]{64}$'),
  png bytea not null,
  created_at timestamptz not null,
  used boolean not null default false
);
create index logos_unused on logos (created_at) where not used;
