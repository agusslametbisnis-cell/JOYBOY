// BTC Ledger bot: diversified buy-and-hold with a drawdown stop.
//
// Strategy (see STRATEGY.md for the full reasoning):
//   1. On each asset's first candle, buy 33% of total holdings (ETH, SOL, RAY
//      => ~99% invested, 1% cash buffer). One trade per asset, then hold.
//   2. Track total holdings E (BTC balance + positions at latest closes, in
//      exact BigInt pBTC, mirroring the harness) and its peak. If E falls
//      more than 5% below its peak, sell 100% of every position and stay in
//      BTC for the rest of the window (no re-entry).
//   3. Otherwise hold. No other trading: in the dev window every active
//      timing rule we tested (momentum, mean-reversion, rotation, trend
//      filters, take-profit trims) lost to the 0.3% fee and whipsaw, while the
//      house momentum baseline scored 0.6209 with 440 trades.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle per stdin line, one
// JSON decision per line before the next is sent, then stdin ends. Prices
// are decimal integer strings in pBTC; all arithmetic here is BigInt, no
// float, no randomness, no clock, no environment, no network. Deterministic:
// the same candles always give the same decisions.
//
// A fill happens at the open of the asset's next candle, so an order decided
// on a line is pending until that asset's next line arrives exactly one step
// (15 minutes) later; if the next line is later, the order was rejected and
// nothing changed. This bot tracks its own fills the same way.

const STEP_MS = 15 * 60_000;
const BUY_PCT = 33;
const STOP_PCT = 5; // sell everything when (peak - E) * 100 > peak * 5
const FEE_NUM = 9970n; // 0.3% fee: keep 9970/10000
const FEE_DEN = 10000n;
const PBTC = 10n ** 12n;
const START_BTC = 10n ** 12n; // 1 BTC in pBTC

const HOLD = { action: 'hold' } as const;

interface Pending {
  side: 'buy' | 'sell';
  t: number;
  spend: bigint; // buy: pBTC to spend at the fill
  qty: bigint; // sell: quantity (1e-12 units) to sell at the fill
}

interface AssetState {
  seen: number; // candles seen for this asset
  bought: boolean; // entry buy already issued for this asset
  pos: bigint; // quantity held, in 1e-12 units
  latestClose: bigint; // latest close price, pBTC per unit (0 = none yet)
  pending: Pending | null;
}

const assets = new Map<string, AssetState>();
let btcBalance: bigint = START_BTC;
let peakE: bigint = START_BTC;
let stopped = false;

function stateFor(asset: string): AssetState {
  let s = assets.get(asset);
  if (s === undefined) {
    s = { seen: 0, bought: false, pos: 0n, latestClose: 0n, pending: null };
    assets.set(asset, s);
  }
  return s;
}

/** Total holdings E: BTC balance + every position at its latest close. */
function totalHoldings(): bigint {
  let e = btcBalance;
  for (const s of assets.values()) {
    if (s.pos > 0n && s.latestClose > 0n) e += (s.pos * s.latestClose) / PBTC;
  }
  return e;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as string;
  const tt = t as number;
  const openP = BigInt(open as string);
  const closeP = BigInt(close as string);
  const s = stateFor(a);
  s.seen += 1;

  // Apply the fill of the order decided on this asset's previous line, if
  // this candle is exactly the next step (otherwise it was rejected).
  if (s.pending !== null) {
    const p = s.pending;
    s.pending = null;
    if (tt === p.t + STEP_MS && openP > 0n) {
      if (p.side === 'buy') {
        const qty = (((p.spend * FEE_NUM) / FEE_DEN) * PBTC) / openP;
        if (qty > 0n && p.spend <= btcBalance) {
          btcBalance -= p.spend;
          s.pos += qty;
        }
      } else {
        const qty = p.qty <= s.pos ? p.qty : s.pos;
        if (qty > 0n) {
          s.pos -= qty;
          btcBalance += (((qty * openP) / PBTC) * FEE_NUM) / FEE_DEN;
        }
      }
    }
  }
  s.latestClose = closeP;

  const e = totalHoldings();
  if (e > peakE) peakE = e;

  // 1. Initial entry: buy 33% of holdings on each asset's first candle.
  if (!stopped && !s.bought && s.seen === 1) {
    s.bought = true;
    const spend = (e * BigInt(BUY_PCT)) / 100n;
    s.pending = { side: 'buy', t: tt, spend, qty: 0n };
    return { action: 'buy', pct: BUY_PCT };
  }

  // 2. Drawdown stop: sell every position, then stay out (no re-entry).
  if (s.pos > 0n && (peakE - e) * 100n > peakE * BigInt(STOP_PCT)) {
    stopped = true;
    s.pending = { side: 'sell', t: tt, spend: 0n, qty: s.pos };
    return { action: 'sell', pct: 100 };
  }
  if (stopped && s.pos > 0n) {
    s.pending = { side: 'sell', t: tt, spend: 0n, qty: s.pos };
    return { action: 'sell', pct: 100 };
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
