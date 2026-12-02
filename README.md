# stocks-race-24h-20261202-bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/Rahmanhaq/stocks-race-24h-20261202-bot/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/Rahmanhaq/stocks-race-24h-20261202-bot/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A bot that trades four tokenized US stocks and ETFs (NVDAX, QQQX, SPYX, TSLAX) against USDC on Solana, minute by minute, on 1-minute on-chain prices with $1,000 of paper money. Long only, no leverage. It combines a slow breakout core, a dip-reversion scalp on the two volatile assets, and a small momentum ladder that keeps it trading through quiet stretches.

## Run it

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

The bot itself is `main.ts` (Node 22, standard library only, plus the kit's SDK shim copied byte-identical to `vendor/makefun-bars.ts`). It speaks `agent-fun/bars-replay/v1` on stdin/stdout: one JSON line per minute, one reply per batch.

## Strategy

- **Breakout core (20% + 15% of equity):** buy a 240-bar high with 60-bar momentum ≥ 50 bps and price above its 480-bar mean; add 15% on a 120-bar high. Sell half at +150 bps, the rest at +300 bps, on a 100 bps trailing stop, a 200 bps hard stop, or after 480 bars.
- **Dip scalp (10%, NVDAX/TSLAX only):** buy a dip 15 bps under the 30-bar low while the 120-bar trend is up; exit at +100 bps, −80 bps, or after 60 bars.
- **Momentum ladder (5%):** every 90 bars buy the strongest asset by 120-bar return and hold it 270 bars, so the bot still clears the 20-trade guardrail in a quiet window.
- Everything is integer math on closes only — no clock, no randomness, fully deterministic (the local grade replays twice byte for byte).

## Local grade (dev window, official grader)

- Net PnL **+$10.995** (return +1.10%), 51 trades, win rate 28.6%, max drawdown 0.88%
- Fees $4.65; net PnL at 2x fees +$6.34 — the edge survives doubled costs
- Guardrails met; determinism regrade reproduced byte for byte

Caveat: a good dev window does not predict the race window. The bot is long-only, so in a falling market it mostly sits out and can lose on false breakouts (on a time-reversed dev window it lost $22.79 in simulation).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
