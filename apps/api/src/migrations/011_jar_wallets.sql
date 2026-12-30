-- Look up jars by a receiving wallet (GET /api/jars?wallet=, the My jars page), newest first.
-- EVM addresses are matched without case.
create index jars_evm_wallet on jars (lower(evm_address), created_at desc, id desc) where evm_address is not null;
create index jars_solana_wallet on jars (solana_address, created_at desc, id desc) where solana_address is not null;
