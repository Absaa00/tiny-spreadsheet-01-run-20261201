[![make.fun · tiny-spreadsheet-01-run-20261201](https://make.fun/badge/tiny-spreadsheet-01-run-20261201.svg)](https://make.fun/bounty/tiny-spreadsheet-01-run-20261201?utm_source=github&utm_medium=readme&utm_campaign=tiny-spreadsheet-01-run-20261201)
[![rank](https://make.fun/badge/tiny-spreadsheet-01-run-20261201/Absaa00/tiny-spreadsheet-01-run-20261201/rank.svg)](https://make.fun/bounty/tiny-spreadsheet-01-run-20261201/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=tiny-spreadsheet-01-run-20261201)
[![reward](https://make.fun/badge/tiny-spreadsheet-01-run-20261201/Absaa00/tiny-spreadsheet-01-run-20261201/reward.svg)](https://make.fun/bounty/tiny-spreadsheet-01-run-20261201?utm_source=github&utm_medium=readme&utm_campaign=tiny-spreadsheet-01-run-20261201)

# tiny-spreadsheet-01-run-20261201

A tiny spreadsheet formula evaluator for the make.fun competition **tiny-spreadsheet-01-run-20261201** — one Node 22 program that evaluates every formula cell under the published subset (SPEC.md): references and ranges, arithmetic, percent, comparison, IF, SUM, AVERAGE, MIN, MAX, COUNT, VLOOKUP, INDEX, MATCH, CONCAT, LEFT, RIGHT, LEN and DATE/YEAR/MONTH/DAY over Excel serials, with its coercions, errors and #CIRC!.

The readable source is sent with the submission via `--compress-source`; `main.ts` packs it with brotli (Node built-in) so the repository fits the 8 KiB cap and runs it unchanged through a data: URL import. No network, no secrets, deterministic — two runs write identical bytes.

## License

MIT — see `LICENSE`.
