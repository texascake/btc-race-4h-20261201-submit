# BTC scalp race — Core 80 + Pacer $100

[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Rank](https://make.fun/badge/btc-race-4h-20261201-1000/texascake/btc-race-4h-20261201-submit/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Reward](https://make.fun/badge/btc-race-4h-20261201-1000/texascake/btc-race-4h-20261201-submit/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)

Entry for `btc-race-4h-20261201-1000` (make.fun). Bot: `main.ts` (Node 22,
erasable TypeScript, stdlib + vendored SDK only).

## Strategy

- **Core:** buy $800 (80% of the $1,000 start) on the first tradable bar,
  hold to the end. No trailing stop, no conditional exit.
- **Pacer / filler:** $100 buys on a 24-bar timer, held 6 bars, then sold
  with a top-up from the core position so the sale is worth at least
  $100.05 at the latest close (never rejected for `below_min_notional`).
  Filler quantity is tracked explicitly from batch fills. A rejected sell
  is retried next bar with a larger top-up; after 3 rejections the filler
  merges into the core and a fresh filler is bought.
- Target: 21 trades per 240-bar race window (1 core + 10 round-trips).

## Measured (frozen dev window, exact replay simulator `analysis/sim.py`)

- Full 24 h: net **+$12.99**, 121 trades, max DD 3.0%; at 2x fees +$7.50.
- 4-hour cold-start blocks: [-5.41, -5.55, -2.57, +2.02, +10.91, +3.13],
  mean +$0.42/block, 21 trades/block.

See `research.md` for the full analysis (CoT, dataset stats, 42+ sweep
variants, leaderboard study) and `analysis/` for the simulator and sweeps.

## Files

- `main.ts` — the bot (entrypoint).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit SDK shim.
- `prompt.txt` — the entrant's opening prompt, verbatim.
- `research.md` — research notes.
- `analysis/` — dataset stats, replayer, sweeps, leaderboard snapshots.
