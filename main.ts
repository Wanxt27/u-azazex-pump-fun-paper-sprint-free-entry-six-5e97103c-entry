// Reserve Runner v11 — pump.fun paper-trading replay bot (agent-fun/replay/v2).
//
// Idea: a bonding curve that has pulled in real SOL is a curve with proven demand.
// We only buy once a mint's real quote reserve reaches the tier-A threshold AND its
// price has climbed materially over roughly the last two minutes of slots, so we are
// joining confirmed momentum on a liquid curve rather than gambling on fresh mints.
// One shot per mint, ever: no averaging down, no re-entry after an exit.
//
// Sizing uses 95% of the harness order cap (1% of real reserve). Sizing at exactly
// the cap gets rejected with max_order_size because our own fill shifts the reserve
// the cap is measured against; the 5% headroom absorbs that shift.
//
// Exits are mechanical: sell the whole position at +25% (take profit) or -15%
// (stop loss) versus the curve price seen when the buy was decided. Everything is
// deterministic — decisions depend only on batch contents.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

// ---- strategy parameters -------------------------------------------------
const RESERVE_THRESHOLD_LAMPORTS = 50n * LAMPORTS_PER_SOL; // tier-A real reserve
const MOMENTUM_LOOKBACK_SLOTS = 120; // reference price age for momentum
const MOMENTUM_RATIO = 1.15; // price now must be >= 1.15x the reference
const CAP_FRACTION_NUM = 95n; // buy size = 95% of the harness order cap
const CAP_FRACTION_DEN = 100n;
const TAKE_PROFIT_RATIO = 1.25; // sell all at +25% vs entry curve price
const STOP_LOSS_RATIO = 0.85; // sell all at -15% vs entry curve price
const MAX_SLIPPAGE_BPS = 2000; // generous: momentum curves move during latency
const HISTORY_KEEP_SLOTS = 300; // price observations retained per mint
const MIN_ORDER_LAMPORTS = LAMPORTS_PER_SOL / 100n; // never bother below 0.01 SOL

interface PricePoint {
  slot: number;
  price: number; // virtual quote reserve / virtual token reserve
}

// Per-mint price history from TradeEvents, oldest first.
const history = new Map<string, PricePoint[]>();
// Mints we have bought (or have a buy in flight for): never traded again.
const traded = new Set<string>();
// Curve price at buy decision time, per held / pending mint.
const entryPrice = new Map<string, number>();
// Mints with a sell order in flight, to avoid duplicate sells.
const sellPending = new Set<string>();

function curvePrice(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function recordPrice(mint: string, slot: number, price: number): void {
  if (price <= 0 || traded.has(mint)) return;
  let points = history.get(mint);
  if (points === undefined) {
    points = [];
    history.set(mint, points);
  }
  const last = points[points.length - 1];
  if (last !== undefined && last.slot === slot) {
    last.price = price; // several trades in one slot: keep the latest reserves
  } else {
    points.push({ slot, price });
  }
  // Prune old points but keep one anchor older than the lookback window so the
  // reference lookup below always has a candidate once the mint is old enough.
  if (points.length > 48) {
    const cutoff = slot - HISTORY_KEEP_SLOTS;
    let drop = 0;
    while (drop + 1 < points.length && points[drop + 1].slot <= cutoff) drop++;
    if (drop > 0) points.splice(0, drop);
  }
}

// Price closest to (but not after) `slot - MOMENTUM_LOOKBACK_SLOTS`, or null when
// the mint has not been observed for that long yet.
function referencePrice(mint: string, slot: number): number | null {
  const points = history.get(mint);
  if (points === undefined || points.length === 0) return null;
  const target = slot - MOMENTUM_LOOKBACK_SLOTS;
  let ref: PricePoint | null = null;
  for (const p of points) {
    if (p.slot > target) break;
    ref = p;
  }
  return ref === null ? null : ref.price;
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  // Fold fills into our bookkeeping first: a rejected/failed buy means the mint
  // was never actually traded, so it becomes eligible again; a resolved sell
  // clears the in-flight marker so a failed exit can be retried next batch.
  for (const fill of batch.fills) {
    if (fill.side === 'buy' && fill.status !== 'filled') {
      traded.delete(fill.mint);
      entryPrice.delete(fill.mint);
    }
    if (fill.side === 'sell') {
      sellPending.delete(fill.mint);
      if (fill.status === 'filled') entryPrice.delete(fill.mint);
    }
  }

  // Track prices from this slot's trades.
  for (const event of batch.events) {
    if (event.event === 'TradeEvent') {
      const price = curvePrice(
        BigInt(event.virtual_quote_reserves),
        BigInt(event.virtual_token_reserves),
      );
      recordPrice(event.mint, event.slot, price);
    }
  }

  const orders: OrderInput[] = [];
  const maxOrders = state.hello.caps.max_orders_per_batch;

  // ---- exits: mechanical take-profit / stop-loss on every held position --
  for (const [mint, holding] of state.positions) {
    if (orders.length >= maxOrders) break;
    if (sellPending.has(mint)) continue;
    const curve = state.curves.get(mint);
    const entry = entryPrice.get(mint);
    if (curve === undefined || curve.complete || entry === undefined || entry <= 0) continue;
    const now = curvePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (now <= 0) continue;
    if (now >= entry * TAKE_PROFIT_RATIO || now <= entry * STOP_LOSS_RATIO) {
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
      sellPending.add(mint);
    }
  }

  // ---- entries: tier-A reserve + confirmed momentum, one shot per mint ---
  const maxPositions = state.hello.caps.max_open_positions;
  let committed = state.committedPositionCount();
  if (committed < maxPositions && orders.length < maxOrders) {
    interface Candidate {
      mint: string;
      price: number;
      momentum: number;
      size: bigint;
    }
    const candidates: Candidate[] = [];
    for (const curve of state.curves.values()) {
      if (curve.complete || traded.has(curve.mint)) continue;
      if (state.positions.has(curve.mint)) continue;
      if (curve.real_quote_reserves < RESERVE_THRESHOLD_LAMPORTS) continue;
      const price = curvePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0) continue;
      const ref = referencePrice(curve.mint, batch.slot);
      if (ref === null || ref <= 0) continue;
      const momentum = price / ref;
      if (momentum < MOMENTUM_RATIO) continue;
      const cap = state.maxBuyLamports(curve.mint);
      const size = (cap * CAP_FRACTION_NUM) / CAP_FRACTION_DEN;
      if (size < MIN_ORDER_LAMPORTS) continue;
      candidates.push({ mint: curve.mint, price, momentum, size });
    }
    // Strongest momentum first; mint string breaks ties so the choice is stable.
    candidates.sort((a, b) =>
      b.momentum !== a.momentum ? b.momentum - a.momentum : a.mint < b.mint ? -1 : 1,
    );

    let freeCash = state.freeCashLamports();
    const txFee = state.txFeeLamports();
    for (const cand of candidates) {
      if (committed >= maxPositions || orders.length >= maxOrders) break;
      if (cand.size + txFee > freeCash) continue;
      orders.push({
        side: 'buy',
        mint: cand.mint,
        quote_lamports: cand.size,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
      traded.add(cand.mint);
      entryPrice.set(cand.mint, cand.price);
      history.delete(cand.mint); // no re-entry, so its history is dead weight
      committed++;
      freeCash -= cand.size + txFee;
    }
  }

  return orders;
}

await runBot({ onBatch });
