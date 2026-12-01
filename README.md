# Dip Ladder — Six-Hour Pump.fun Paper Trading Sprint

[![make.fun](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/erzav31/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/erzav31/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

Entry for the [Six-Hour Pump.fun Paper Trading Sprint](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) on make.fun — a Solana paper-trading bot for pump.fun memecoins, run on a replay of fresh chain data.

## Strategy: Dip Ladder (crash-catcher pyramid)

Pump.fun bonding curves only fall when sellers overwhelm buyers, so a sharp fall
off a recent peak followed by buyers stepping back in is the mean-reversion edge:

- **Entry:** buy 0.20 SOL when a coin trades **≥20% below its rolling 60-trade peak**,
  with real reserves ≥ 1.5 SOL, ≥ 8 trades of history, buy flow ≥ 40% of the last
  10 trades' volume, and price ≥ 2% above its 10-trade trough (bounce confirmed).
- **Pyramid adds:** up to 3 more rungs of 0.20 SOL each, on every further **−12%**
  below the last buy price while still ≥ 25% below peak and buy flow holds.
- **Exits:** take-profit **+25%** vs average cost, stop-loss **−28%**, trailing exit
  (−12% give-back after a +30% run), or stale exit (250 trades held under +3%).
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
