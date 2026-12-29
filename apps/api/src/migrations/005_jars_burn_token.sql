-- Look up jars by their Buy & burn token (GET /api/jars?token=), newest first.
create index jars_burn_token on jars ((burn ->> 'chain'), (burn ->> 'token'), created_at desc, id desc) where burn is not null;
