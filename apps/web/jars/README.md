# Jars

Each `*.json` file here is one jar, served at `/<slug>`. Files starting with `_` are skipped.
This folder is the stand-in until the create flow (wallet signatures + database) lands.
See `_template.json` for the shape; `parseJar` in `@tipjar/core` validates every file at load.
