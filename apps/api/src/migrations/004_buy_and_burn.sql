-- Buy & burn: a jar's token to burn, burns recorded next to tips, tokens listed in tipjar.json.

-- {"chain": "...", "token": "...", "tipsOff": bool} or null.
alter table jars add column burn jsonb;

-- 'tip': paid the jar wallet. 'burn': bought the jar's token and burned it (to_address holds the token).
alter table tips add column kind text not null default 'tip' check (kind in ('tip', 'burn'));
-- Burns: how many token units were burned (smallest unit), and the token's decimals and symbol then.
alter table tips add column burned numeric(78, 0);
alter table tips add column burn_decimals integer;
alter table tips add column burn_symbol text;

-- Tokens the matched tipjar.json entry lists (tokenKey form), to show a Buy & burn token as the project's own.
alter table jar_verifications add column tokens text[] not null default '{}';
