-- The coin a jar is for: {"chain": "...", "token": "..."} or null. A Buy & burn token is the
-- jar's coin too, so lookups go by coalesce(coin, burn).
alter table jars add column coin jsonb;
drop index jars_burn_token;
create index jars_coin on jars ((coalesce(coin, burn) ->> 'chain'), (coalesce(coin, burn) ->> 'token'), created_at desc, id desc)
  where coalesce(coin, burn) is not null;
