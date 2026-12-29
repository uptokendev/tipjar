-- Website and GitHub verification: the last check of each, per jar.

create table jar_verifications (
  jar_id      bigint not null references jars (id) on delete cascade,
  kind        text not null check (kind in ('domain', 'github')),
  -- What was checked: the host (example.org) or the repo (github.com/acme/tool).
  target      text not null,
  -- The jar's receiving wallets at the check (jarAddressKey). The badge needs them unchanged.
  addresses   text not null,
  -- The jar's version at the check. A newer version is checked again soon.
  jar_version integer not null,
  status      text not null check (status in ('verified', 'failed')),
  -- Why it failed, or, while still verified, why the last check could not read the file.
  reason      text,
  -- The last time the file matched. A verified badge lasts 3 days past this if the site is down.
  verified_at timestamptz,
  checked_at  timestamptz not null,
  primary key (jar_id, kind)
);
create index jar_verifications_checked on jar_verifications (checked_at);

-- When the jar's files were last read (null: never). Every jar with a website or GitHub link
-- is read at least daily, also one that has no result row yet.
alter table jars add column verify_checked_at timestamptz;
create index jars_verify_checked on jars (verify_checked_at);
