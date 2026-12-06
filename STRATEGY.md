# BTC Ledger — Strategy

## The competition

Start with 1.0 BTC of paper money. Trade ETH, SOL and RAY against BTC on
15-minute candles for 72 hours (288 steps). Every trade pays a 0.3% fee and
must be 20–100% of total holdings. Score = final BTC × (1 − worst
drawdown), computed from exact integers. At least one filled trade is
required to be prize-eligible. The final window (11–14 Dec 2026) is recorded
after entries close, so the bot must generalise — it cannot know the final
window's regime in advance.

Note on the asset count: the brief's title says 14 assets, but the kit
records only four series (BTC, ETH, SOL, RAY). BTC is the base currency and
is never sent as a line, so the bot trades exactly three assets: ETH, SOL,
RAY. The kit's `dataset/candles/` and `RULES.txt` are the authoritative
source for this; the "14 assets" wording is stale.

## What the dev window showed (practice: 1–4 Dec 2026, 288 steps)

- BTC fell 11.3% in USD over the window. ETH, SOL and RAY in BTC terms rose
  +9.5%, +7.1% and +9.9% — so being long the alts against BTC paid.
- 15-minute returns are **mean-reverting at short lags**, not trending:
  lag-1 autocorrelation of BTC-ratio returns was −0.13 (ETH) and −0.16
  (SOL); P(up candle | previous up candle) was below 0.5 for ETH/SOL.
- The house momentum baseline (buy 20% on an up candle, sell 100% on a
  down candle) scored **0.6209** with 440 trades: fee bleed plus buying
  into reversals.
- Every active timing rule tested — momentum, mean-reversion, rotation to
  the strongest asset, SMA trend filters, take-profit trims, portfolio
  stops at 2–3% — scored below buy-and-hold on the dev window, mostly
  below 1.0, because the 0.3% fee per trade (0.6% round trip) exceeds the
  typical 15-minute move (σ ≈ 0.3–0.5%) and the signals whipsaw.

## The bot's decisions

1. **Enter once, immediately, diversified.** On each asset's first candle,
   buy 33% of total holdings. Three buys, ~99% invested, 1% cash buffer.
   One trade per asset, then hold to the end of the window.
2. **Crash stop, no re-entry.** The bot tracks its own total holdings E
   (BTC balance + positions at latest closes, exact BigInt pBTC, mirroring
   the harness's fill rules: fills at the next candle's open, 0.3% fee).
   If E falls more than 5% below its peak, it sells 100% of every position
   and stays in BTC. In the dev window this never triggers (worst drawdown
   2.45%); in a reversed-window stress test (same endpoints, down regime)
   it lifted the score from 0.822 to 0.847.
3. **Nothing else.** No other trades, no leverage, no lookahead (the bot
   only ever sees candles up to the current line), no randomness, no clock,
   no environment, no network. Deterministic: identical candles give
   identical decisions (verified: the grader's two executions matched and
   the L1 regrade reproduced byte for byte).

## Dev-window results (official `grade-local`, `--driver process`)

| Variant | Score (pBTC) | Final BTC | Worst drawdown | Trades |
|---|---|---|---|---|
| Buy 33% × 3 + 5% stop (**chosen**) | **1,054,375,555,056** | 1.0809 | 2.45% | 3 |
| Buy 25% × 3 + 5% stop | 1,041,541,468,475 | 1.0613 | 1.86% | 3 |
| Buy 20% × 3 + 5% stop | 1,033,407,338,771 | 1.0490 | 1.49% | 3 |
| House momentum baseline | 620,892,344,722 | 0.7880 | 21.20% | 440 |
| Hold (no trades, ineligible) | 1,000,000,000,000 | 1.0000 | 0.00% | 0 |

Higher exposure scored higher in dev because the alts outperformed BTC
there; lower exposure had a slightly better worst half (first 144 steps:
0.985 for 20% vs 0.975 for 33%). The 33% variant was chosen because only
3 places pay and the stop caps the crash case — upside matters more than
shaving the worst case, and the stop is the crash insurance.

## What is NOT tested

- The final window (11–14 Dec) is a different 72 hours with an unknown
  regime. If BTC outperforms the alts there, this bot will lose money in
  BTC terms (the stop limits the damage to roughly a 5% drawdown plus
  fill slippage). The dev score of 1.0544 does **not** predict the final
  score; it only shows the bot is sound, deterministic, fee-aware, and far
  above the house momentum baseline on the only data available.
- Single-asset concentration (e.g. 100% ETH) scored 1.0689 in dev, but
  that is cherry-picking the best asset after the fact and was rejected as
  not robust.
