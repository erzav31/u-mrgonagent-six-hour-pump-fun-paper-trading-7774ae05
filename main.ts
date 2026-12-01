// Dip Ladder — Six-Hour Pump.fun Paper Trading Sprint
// Vina Erza (@vina-erza) — original strategy, written from scratch for this bounty.
//
// Idea (crash-catcher pyramid): pump.fun bonding curves only fall when sellers
// overwhelm buyers, so a sharp fall off a recent peak followed by buyers stepping
// back in is the mean-reversion edge. The bot buys the dip in up to 2 rungs
// (0.20 SOL first, 0.20 SOL per add on a further -15%), and exits on
// +18% take-profit, -18% stop-loss, a 12% give-back after a +30% run, or
// staleness (150 trades without recovery). Only coins with real organic
// liquidity (>= 0.75 SOL real reserves) and a genuine peak (>= 8 trades) qualify.
// v2 (run-1 lesson): 4 rungs averaged down into a dying coin (-0.205 SOL on one
// mint); the 20% dip + trough-bounce filters starved entries to 9 mints.
//
// Wire: a compact agent-fun/replay/v2 shim written here (no vendor copy).
// Reads hello / batch / done JSON lines on stdin, answers one reply per batch.
// Fully deterministic: no clock, no environment, no Math.random — the only
// state is what the harness sends, so the two grading runs match byte for byte.
//
// hello, batch, orders, slot are the protocol words this shim speaks.

import * as readline from 'node:readline';

const LAMPORTS_PER_SOL = 1_000_000_000n;
const BPS = 10_000n;
const SCALE = 1_000_000_000_000n; // price scale: SOL per token * 1e12
const PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CLIENT_ID_RE = /^[A-Za-z0-9-][A-Za-z0-9_-]{0,63}$/;

// ---- strategy knobs (all in lamports / bps, tuned for the dev window) ----
const FIRST_BUY = 200_000_000n; // 0.20 SOL first rung
const ADD_BUY = 200_000_000n; // 0.20 SOL per pyramid add
const MAX_RUNGS = 2; // 1 entry + 1 add (averaging down into a dying coin was the run-1 killer)
const DIP_BPS = 1200; // entry: price >= 12% below rolling 60-trade peak
const ADD_DIP_BPS = 1500; // add: price >= 15% below last buy price
const ADD_PEAK_BPS = 2500; // add: still >= 25% below peak
const TP_BPS = 1800; // take profit: +18% vs average cost
const SL_BPS = 1800; // stop loss: -18% vs average cost
const TRAIL_PEAK_BPS = 3000; // trailing arm: +30% vs average cost
const TRAIL_GIVEBACK_BPS = 1200; // trailing exit: -12% off post-entry peak
const STALE_TRADES = 150; // stale exit: 150 trades held, under +3%
const MIN_REAL_SOL = 750_000_000n; // >= 0.75 SOL real reserves
const MIN_TRADES = 8; // need a real peak before trusting a dip
const MIN_TRADES_SINCE_ADD = 5;
const PEAK_WINDOW = 60; // rolling peak over last 60 trade prices
const FLOW_WINDOW = 10; // buy-flow window (last 10 trades)
const SLIPPAGE_BPS = 2000;
const MAX_ORDERS_PER_BATCH = 16;

type U64 = string;

interface Curve {
  mint: string;
  virtualToken: bigint;
  virtualQuote: bigint;
  realToken: bigint;
  realQuote: bigint;
  complete: boolean;
  trades: number;
  createdSlot: number | null;
  lastSeq: number;
}

interface FlowTrade {
  buy: boolean;
  sol: bigint;
}

interface Track {
  prices: bigint[]; // last <= PEAK_WINDOW trade prices (scaled)
  recent: FlowTrade[]; // last <= FLOW_WINDOW trades
  buySol: bigint; // buy SOL in recent window
  sellSol: bigint; // sell SOL in recent window
  peak: bigint; // max of prices
  rungs: number;
  lastBuyPrice: bigint;
  lastBuyTradeNo: number;
  peakSinceEntry: bigint;
  tradesAtEntry: number;
  cost: bigint; // lamports spent on tokens still held
  tokens: bigint;
}

interface Order {
  side: 'buy' | 'sell';
  client_id: string;
  mint: string;
  quote_lamports?: U64;
  token_amount?: U64;
  max_slippage_bps: number;
}

function priceOf(c: Curve): bigint {
  if (c.virtualToken === 0n) return 0n;
  return (c.virtualQuote * SCALE) / c.virtualToken;
}

function newTrack(): Track {
  return {
    prices: [],
    recent: [],
    buySol: 0n,
    sellSol: 0n,
    peak: 0n,
    rungs: 0,
    lastBuyPrice: 0n,
    lastBuyTradeNo: 0,
    peakSinceEntry: 0n,
    tradesAtEntry: 0,
    cost: 0n,
    tokens: 0n,
  };
}

class Bot {
  hello: any = null;
  cash = 0n;
  curves = new Map<string, Curve>();
  tracks = new Map<string, Track>();
  positions = new Map<string, { tokens: bigint; cost: bigint }>();
  pending = new Map<string, Order>(); // client_id -> order
  pendingBuyMints = new Set<string>();
  nextId = 1;
  seq = -1;
  slot = -1;
  touched = new Set<string>(); // mints with an event in the current batch

  txFee(): bigint {
    return BigInt(this.hello.fees.base_fee_lamports) + BigInt(this.hello.fees.priority_fee_lamports);
  }

  maxBuy(mint: string): bigint {
    const c = this.curves.get(mint);
    if (!c || c.complete) return 0n;
    return (c.realQuote * BigInt(this.hello.caps.max_order_bps_of_real_reserve)) / BPS;
  }

  committedCount(): number {
    const s = new Set<string>(this.positions.keys());
    for (const m of this.pendingBuyMints) s.add(m);
    return s.size;
  }

  freeCash(): bigint {
    let free = this.cash;
    const tx = this.txFee();
    for (const o of this.pending.values()) {
      free -= tx;
      if (o.side === 'buy') free -= BigInt(o.quote_lamports!);
    }
    return free;
  }

  clientId(): string {
    let id = `o${this.nextId++}`;
    while (this.pending.has(id)) id = `o${this.nextId++}`;
    return id;
  }

  track(mint: string): Track {
    let t = this.tracks.get(mint);
    if (!t) {
      t = newTrack();
      this.tracks.set(mint, t);
    }
    return t;
  }

  applyBatch(batch: any): void {
    this.seq = batch.seq;
    this.slot = batch.slot;
    this.touched.clear();
    // fills first: resolve pending orders
    for (const f of batch.fills as any[]) {
      const o = this.pending.get(f.client_id);
      this.pending.delete(f.client_id);
      if (o && o.side === 'buy') this.pendingBuyMints.delete(o.mint);
      if (f.status !== 'filled' || !o) continue;
      const t = this.track(o.mint);
      if (o.side === 'buy') {
        const toks = BigInt(f.token_amount);
        const paid = BigInt(f.quote_lamports);
        if (toks > 0n) {
          t.tokens += toks;
          t.cost += paid;
          t.rungs += 1;
          t.lastBuyPrice = paid > 0n ? (paid * SCALE) / toks : priceOf(this.curves.get(o.mint)!);
          t.lastBuyTradeNo = this.curves.get(o.mint)?.trades ?? 0;
          if (t.rungs === 1) {
            t.tradesAtEntry = this.curves.get(o.mint)?.trades ?? 0;
            t.peakSinceEntry = t.lastBuyPrice;
          }
        }
      } else {
        const toks = BigInt(f.token_amount);
        if (t.tokens > 0n && toks > 0n) {
          const sold = toks > t.tokens ? t.tokens : toks;
          t.cost = (t.cost * (t.tokens - sold)) / t.tokens;
          t.tokens -= sold;
          if (t.tokens === 0n) {
            t.rungs = 0;
            t.cost = 0n;
            t.peakSinceEntry = 0n;
          }
        }
      }
    }
    // account is authoritative for positions
    this.cash = BigInt(batch.account.cash_lamports);
    const live = new Set<string>();
    for (const p of batch.account.positions as any[]) {
      const toks = BigInt(p.token_amount);
      if (toks <= 0n) continue;
      live.add(p.mint);
      const cur = this.positions.get(p.mint);
      if (!cur) {
        // position the harness closed/reopened without our fill record; seed cost from track
        const t = this.tracks.get(p.mint);
        this.positions.set(p.mint, { tokens: toks, cost: t ? t.cost : 0n });
      } else {
        cur.tokens = toks;
      }
    }
    for (const m of [...this.positions.keys()]) {
      if (!live.has(m)) {
        this.positions.delete(m);
        const t = this.tracks.get(m);
        if (t) {
          t.tokens = 0n;
          t.cost = 0n;
          t.rungs = 0;
          t.peakSinceEntry = 0n;
        }
      }
    }
    // marks: latest reserves for held / pending mints
    for (const m of batch.marks as any[]) {
      const c = this.curves.get(m.mint);
      if (!c) continue;
      c.virtualToken = BigInt(m.virtual_token_reserves);
      c.virtualQuote = BigInt(m.virtual_quote_reserves);
      c.realToken = BigInt(m.real_token_reserves);
      c.realQuote = BigInt(m.real_quote_reserves);
    }
    // events in chain order
    for (const e of batch.events as any[]) {
      this.touched.add(e.mint);
      if (e.event === 'CreateEvent') {
        let c = this.curves.get(e.mint);
        if (!c) {
          c = {
            mint: e.mint,
            virtualToken: 0n,
            virtualQuote: 0n,
            realToken: 0n,
            realQuote: 0n,
            complete: false,
            trades: 0,
            createdSlot: e.slot,
            lastSeq: batch.seq,
          };
          this.curves.set(e.mint, c);
        }
        c.virtualToken = BigInt(e.virtual_token_reserves);
        c.virtualQuote = BigInt(e.virtual_quote_reserves);
        c.realToken = BigInt(e.real_token_reserves);
        c.realQuote = 0n;
        c.createdSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        let c = this.curves.get(e.mint);
        if (!c) {
          c = {
            mint: e.mint,
            virtualToken: 0n,
            virtualQuote: 0n,
            realToken: 0n,
            realQuote: 0n,
            complete: false,
            trades: 0,
            createdSlot: null,
            lastSeq: batch.seq,
          };
          this.curves.set(e.mint, c);
        }
        c.virtualToken = BigInt(e.virtual_token_reserves);
        c.virtualQuote = BigInt(e.virtual_quote_reserves);
        c.realToken = BigInt(e.real_token_reserves);
        c.realQuote = BigInt(e.real_quote_reserves);
        c.trades += 1;
        c.lastSeq = batch.seq;
        const t = this.track(e.mint);
        const p = priceOf(c);
        if (p > 0n) {
          t.prices.push(p);
          if (t.prices.length > PEAK_WINDOW) t.prices.shift();
          if (p > t.peak) t.peak = p;
          else if (t.prices.length === PEAK_WINDOW) {
            // recompute peak when the window slid past the old peak
            let mx = 0n;
            for (const q of t.prices) if (q > mx) mx = q;
            t.peak = mx;
          }
        }
        const sol = BigInt(e.sol_amount);
        t.recent.push({ buy: e.is_buy === true, sol });
        if (e.is_buy === true) t.buySol += sol;
        else t.sellSol += sol;
        if (t.recent.length > FLOW_WINDOW) {
          const old = t.recent.shift()!;
          if (old.buy) t.buySol -= old.sol;
          else t.sellSol -= old.sol;
        }
        if (t.tokens > 0n && p > t.peakSinceEntry) t.peakSinceEntry = p;
      } else if (e.event === 'CompleteEvent') {
        const c = this.curves.get(e.mint);
        if (c) c.complete = true;
      }
    }
    // prune stale, unheld, uncompleted tracks to bound memory
    if (this.tracks.size > 4000) {
      for (const [m, c] of this.curves) {
        if (this.positions.has(m) || this.pendingBuyMints.has(m) || c.complete) continue;
        if (this.seq - c.lastSeq > 3000) {
          this.curves.delete(m);
          this.tracks.delete(m);
        }
      }
    }
  }

  decide(): Order[] {
    const orders: Order[] = [];
    const caps = this.hello.caps;
    let free = this.freeCash();
    const tx = this.txFee();
    let slots = caps.max_open_positions - this.committedCount();
    const seen = new Set<string>();

    // ---- exits first: every held position, latest price ----
    const selling = new Set<string>();
    for (const [mint, pos] of this.positions) {
      const c = this.curves.get(mint);
      const t = this.tracks.get(mint);
      if (!c || !t || t.tokens === 0n || pos.tokens === 0n) continue;
      if (c.complete) continue; // harness closes completed curves itself
      const p = priceOf(c);
      if (p === 0n) continue;
      const avg = (t.cost * SCALE) / t.tokens; // effective entry price (fees in)
      if (avg === 0n) continue;
      const tp = (avg * BigInt(10000 + TP_BPS)) / 10000n;
      const sl = (avg * BigInt(10000 - SL_BPS)) / 10000n;
      const trailArm = (avg * BigInt(10000 + TRAIL_PEAK_BPS)) / 10000n;
      let exit = false;
      if (p >= tp) exit = true; // take profit +25%
      else if (p <= sl) exit = true; // stop loss -28%
      else if (t.peakSinceEntry >= trailArm && p <= (t.peakSinceEntry * BigInt(10000 - TRAIL_GIVEBACK_BPS)) / 10000n) exit = true; // trailing
      else if (c.trades - t.tradesAtEntry >= STALE_TRADES && p < (avg * 10300n) / 10000n) exit = true; // stale
      if (exit && orders.length < MAX_ORDERS_PER_BATCH) {
        orders.push({
          side: 'sell',
          client_id: this.clientId(),
          mint,
          token_amount: pos.tokens.toString(),
          max_slippage_bps: SLIPPAGE_BPS,
        });
        selling.add(mint);
      }
    }

    // ---- entries + pyramid adds: only mints with fresh events ----
    // (re-scan held mints for adds, event mints for entries)
    const candidates = new Set<string>();
    for (const m of this.positions.keys()) candidates.add(m);
    for (const mint of this.touched) candidates.add(mint);

    for (const mint of candidates) {
      if (orders.length >= MAX_ORDERS_PER_BATCH) break;
      if (selling.has(mint)) continue; // never buy a coin we are exiting this batch
      const c = this.curves.get(mint);
      const t = this.tracks.get(mint);
      if (!c || !t || c.complete) continue;
      const p = priceOf(c);
      if (p === 0n || c.trades < MIN_TRADES) continue;
      if (c.realQuote < MIN_REAL_SOL) continue;
      const held = this.positions.has(mint) && t.tokens > 0n;
      const totalFlow = t.buySol + t.sellSol;
      const buyShareOk = totalFlow > 0n && t.buySol * 10n >= totalFlow * 3n; // buys >= 30% of flow
      if (held) {
        // pyramid add
        if (t.rungs >= MAX_RUNGS) continue;
        if (this.pendingBuyMints.has(mint)) continue;
        if (c.trades - t.lastBuyTradeNo < MIN_TRADES_SINCE_ADD) continue;
        if (p > (t.lastBuyPrice * BigInt(10000 - ADD_DIP_BPS)) / 10000n) continue;
        if (p > (t.peak * BigInt(10000 - ADD_PEAK_BPS)) / 10000n) continue;
        if (!buyShareOk) continue;
        const cap = this.maxBuy(mint);
        if (cap <= 0n) continue;
        const amount = cap < ADD_BUY ? cap : ADD_BUY;
        if (amount < 10_000_000n) continue; // guardrail: round trip >= 0.01 SOL
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', client_id: this.clientId(), mint, quote_lamports: amount.toString(), max_slippage_bps: SLIPPAGE_BPS });
        this.pendingBuyMints.add(mint);
        free -= amount + tx;
      } else {
        // fresh entry: dip off rolling peak + buyers returning + bounce off trough
        if (slots <= 0) continue;
        if (this.pendingBuyMints.has(mint)) continue;
        if (seen.has(mint)) continue;
        seen.add(mint);
        if (t.peak === 0n) continue;
        if (p > (t.peak * BigInt(10000 - DIP_BPS)) / 10000n) continue; // need >= 20% off peak
        if (!buyShareOk) continue;
        // (v2: trough-bounce filter dropped — it starved entries in run 1)
        const cap = this.maxBuy(mint);
        if (cap <= 0n) continue;
        const amount = cap < FIRST_BUY ? cap : FIRST_BUY;
        if (amount < 10_000_000n) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', client_id: this.clientId(), mint, quote_lamports: amount.toString(), max_slippage_bps: SLIPPAGE_BPS });
        this.pendingBuyMints.add(mint);
        free -= amount + tx;
        slots -= 1;
      }
    }
    return orders;
  }
}

async function main(): Promise<void> {
  const bot = new Bot();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const s = line.trim();
    if (s === '') continue;
    let msg: any;
    try {
      msg = JSON.parse(s);
    } catch {
      console.error(`bad json line: ${s.slice(0, 120)}`);
      process.exit(1);
    }
    if (msg.type === 'hello') {
      if (msg.protocol !== 'agent-fun/replay/v2') {
        console.error(`unsupported protocol ${msg.protocol}`);
        process.exit(1);
      }
      bot.hello = msg;
      bot.cash = BigInt(msg.capital.lamports);
    } else if (msg.type === 'batch') {
      if (!bot.hello) {
        console.error('batch before hello');
        process.exit(1);
      }
      bot.applyBatch(msg);
      const raw = bot.decide();
      // validate like the harness would, then send exactly one reply
      const orders: Order[] = [];
      const ids = new Set<string>();
      for (const o of raw) {
        if (orders.length >= MAX_ORDERS_PER_BATCH) break;
        if (!PUBKEY_RE.test(o.mint)) continue;
        if (!CLIENT_ID_RE.test(o.client_id) || ids.has(o.client_id)) continue;
        ids.add(o.client_id);
        if (o.max_slippage_bps < 0 || o.max_slippage_bps > 10000) continue;
        if (o.side === 'buy') {
          const amt = BigInt(o.quote_lamports!);
          if (amt <= 0n) continue;
          orders.push(o);
        } else {
          const amt = BigInt(o.token_amount!);
          if (amt <= 0n) continue;
          orders.push(o);
        }
      }
      for (const o of orders) bot.pending.set(o.client_id, o);
      process.stdout.write(JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n');
    } else if (msg.type === 'done') {
      return;
    } else {
      console.error(`unknown message type ${msg.type}`);
      process.exit(1);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
