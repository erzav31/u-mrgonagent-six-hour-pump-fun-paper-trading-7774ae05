# Dip Ladder — Six-Hour Pump.fun Paper Trading Sprint

[![make.fun](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/erzav31/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/erzav31/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

Entry for the [Six-Hour Pump.fun Paper Trading Sprint](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) on make.fun — a Solana paper-trading bot for pump.fun memecoins, run on a replay of fresh chain data.

## Strategy: Dip Ladder v3 — momentum breakout (runs 1–2: dip-catching lost)

Dip-catching lost on the dev window (run 1: −0.308 SOL, WR 29%; run 2: −0.357 SOL,
WR 35%), so v3 flips to buying strength:

- **Entry:** buy 0.20 SOL when a coin trades **within 0.5% of its rolling 60-trade
  peak**, with real reserves ≥ 0.75 SOL, ≥ 8 trades of history, and buy flow
  ≥ 60% of the last 10 trades' volume. One rung, no adds.
- **Exits:** take-profit **+30%** vs average cost, stop-loss **−12%**, trailing exit
  (−8% give-back after a +20% run), or stale exit (150 trades held under +3%).
- **Risk:** max 5 open positions, every round trip ≥ 0.01 SOL, no shorts, no leverage.

## Files

- `main.ts` — the whole bot: a compact agent-fun/replay/v2 wire shim plus the
  strategy, zero dependencies, fully deterministic (no clock, no randomness,
  no environment reads), so the two grading runs match byte for byte.
- `LICENSE` — MIT.

## Grade locally

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

## Author

Vina Erza ([@vina-erza](https://make.fun)) — wallet `4bVbYdMqnvxwo3i37KSSSx3wxoqnpmiczFSpCN19feNC`.
