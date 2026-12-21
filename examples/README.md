# Examples

Each folder holds a `settings.json` for import, synthetic sample logs under `logs/` and `expected.json`
(file -> detected format and first entries). All of them are tested.

## Contributing a format

No programming needed. Add a folder `examples/<name>/` with

1. `settings.json`: paste the JSON block of your format, exported from the UI, into `formats`, and add one source
   with its root below `/logs/`.
2. `logs/`: a few sample lines. Invent the data; use IPs from `192.0.2.0/24` and `example.test` host names.
3. `expected.json`: per file the format name and the first entries (`time` in ISO 8601 UTC, `level`, `message`,
   `fields`). Only the listed field names are compared.

Then run `pnpm --filter @tailgrain/api exec vitest run src/formats`.
