-- A plain tip claimed while the owner registry could not be asked: it stays pending until the
-- registry says whether the jar may take beers.
alter table tips add column owner_unchecked boolean not null default false;
