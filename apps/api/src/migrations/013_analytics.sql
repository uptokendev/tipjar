-- First-party analytics (analytics.ts). No IP address or user agent is stored: a visitor is
-- either the random id their browser keeps after they said yes ('i:...'), or a hash of IP and
-- user agent with a salt that lasts one UTC day ('h:...').

create table analytics_events (
  id         bigserial primary key,
  ts         timestamptz not null,
  type       text not null,
  visitor    text not null,
  consented  boolean not null default false,
  consent    text not null check (consent in ('yes', 'no', 'unanswered')),
  path       text not null,
  -- utm_source, else the referring site's host. Null: came directly, or from this site.
  source     text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  device     text not null check (device in ('mobile', 'tablet', 'desktop')),
  browser    text not null,
  country    text,
  -- engaged: seconds the page was on screen.
  seconds    integer,
  -- wallet_connect: evm or solana. share_click: jar or beer.
  kind       text,
  chain      text,
  asset      text,
  usd_cents  bigint,
  slug       text
);
create index analytics_events_ts on analytics_events (ts);
create index analytics_events_visitor on analytics_events (visitor, ts);

-- Today's salt. Older ones are deleted, so yesterday's hashes cannot be made again.
create table analytics_salts (
  day  date primary key,
  salt text not null
);

-- Daily totals, written after a day ends and kept when its events are deleted.
create table analytics_daily (
  day           date primary key,
  visitors      integer not null,
  visits        integer not null,
  pageviews     integer not null,
  bounces       integer not null,
  visit_seconds bigint not null,
  share_clicks  integer not null
);

-- How often a link preview picture (/og/...) was fetched. One row per day and kind.
create table analytics_cards (
  day   date not null,
  kind  text not null check (kind in ('jar', 'beer', 'default')),
  views bigint not null,
  primary key (day, kind)
);
