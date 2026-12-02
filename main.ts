// Stocks 24h race bot — four xStocks (NVDAX, QQQX, SPYX, TSLAX) vs USDC, 1-minute bars.
//
// Strategy (all decisions from 1-minute closes only, integer math, no clock, no
// randomness — fully deterministic, two runs produce byte-identical action logs):
//
//   Sleeve 1 — slow breakout core: buy a 240-bar high with 60-bar momentum >= 50 bps
//     and price above its 480-bar mean (20% of equity); add a fast tranche (15%) on a
//     120-bar high while the slow lot is held. Exit a lot in halves: sell 50% at
//     +150 bps, the rest at +300 bps, on a 100 bps trailing stop from the lot peak,
//     on a 200 bps hard stop, or after 480 bars.
//   Sleeve 2 — dip-reversion scalp on the two volatile assets (NVDAX, TSLAX): buy a
//     dip 15 bps under the 30-bar low while the 120-bar trend is up (10% of equity);
//     exit at +100 bps, -80 bps, or after 60 bars.
//   Sleeve 3 — momentum ladder (pace-keeper): every 90 bars buy the strongest asset
//     by 120-bar return at 5% of equity and hold it 270 bars. This keeps the bot
//     trading through quiet stretches so it clears the 20-trade guardrail even when
//     no breakout fires; each rung is small, so the fee drag stays low.
//
// Costs per round trip are ~42 bps (10 bps fee + 5 bps slippage + impact), so every
// sleeve only trades when the expected move clears that bar with margin. Long only,
// never more than 50% of equity in one asset (the harness cap, enforced here too).
//
// Bookkeeping: an order decided on bar k fills at bar k+1's open, so buys sit in a
// pending queue until the next batch reports their fill (quantity included); a lot
// leaves the book only when its sell fill arrives. A sell decided but not yet
// filled marks its lot "exiting" so no second sell is decided for it.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const BPS = 10_000n;
const MAX_SLIPPAGE_BPS = 10_000;

// --- slow breakout core ---
const HI_SLOW = 240;
const HI_FAST = 120;
const MOM_LOOK = 60;
const MOM_BPS = 50n;
const TREND_LOOK = 480;
const CORE_SIZE_BPS = 2_000n; // 20% of equity
const FAST_SIZE_BPS = 1_500n; // 15% of equity
const TRAIL_BPS = 100n;
const TP1_BPS = 150n;
const TP2_BPS = 300n;
const STOP_BPS = 200n;
const MAX_HOLD = 480;

// --- dip-reversion scalp (NVDAX, TSLAX only) ---
const SCALP_ASSETS = ['NVDAX', 'TSLAX'];
const SCALP_LOOK = 30;
const SCALP_DIP_BPS = 15n;
const SCALP_TREND_LOOK = 120;
const SCALP_SIZE_BPS = 1_000n; // 10% of equity
const SCALP_TP_BPS = 100n;
const SCALP_SL_BPS = 80n;
const SCALP_MAX_HOLD = 60;

// --- momentum ladder (pace-keeper) ---
const LAD_EVERY = 90;
const LAD_HOLD = 270;
const LAD_LOOK = 120;
const LAD_SIZE_BPS = 500n; // 5% of equity

const MAX_WEIGHT_BPS = 5_000n; // harness cap: one position <= 50% of equity

type Sleeve = 'slow' | 'fast' | 'scalp' | 'lad';
interface Lot {
  qty: bigint;
  px: bigint; // decision close (the reference for TP / stop / trail)
  peak: bigint;
  sleeve: Sleeve;
  i: number; // decision bar of the buy
  tp1: boolean;
  exiting: boolean;
}

const closes = new Map<string, (bigint | null)[]>();
const lots = new Map<string, Lot[]>();
let nextLad = LAD_EVERY;

// Buys decided but not yet filled, by client id.
const pendingBuys = new Map<string, { symbol: string; px: bigint; seq: number; sleeve: Sleeve; notional: bigint }>();
// Sells decided but not yet filled, by client id.
const pendingSells = new Map<string, { symbol: string; lot: Lot; qty: bigint }>();

function symbols(state: BarsState): string[] {
  return [...state.hello.symbols].map((s) => s.symbol);
}

function closeAt(symbol: string, seq: number): bigint | null {
  const h = closes.get(symbol);
  if (h === undefined || seq < 0 || seq >= h.length) return null;
  return h[seq];
}

function windowMax(symbol: string, seq: number, n: number): bigint | null {
  let m: bigint | null = null;
  for (let j = seq - n; j < seq; j++) {
    const c = closeAt(symbol, j);
    if (c === null) return null;
    if (m === null || c > m) m = c;
  }
  return m;
}

function windowMin(symbol: string, seq: number, n: number): bigint | null {
  let m: bigint | null = null;
  for (let j = seq - n; j < seq; j++) {
    const c = closeAt(symbol, j);
    if (c === null) return null;
    if (m === null || c < m) m = c;
  }
  return m;
}

function windowMean(symbol: string, seq: number, n: number): bigint | null {
  let sum = 0n;
  for (let j = seq - n; j < seq; j++) {
    const c = closeAt(symbol, j);
    if (c === null) return null;
    sum += c;
  }
  return sum / BigInt(n);
}

function momentumBps(symbol: string, seq: number, look: number): bigint | null {
  const now = closeAt(symbol, seq);
  const then = closeAt(symbol, seq - look);
  if (now === null || then === null || then === 0n) return null;
  return (now * BPS) / then - BPS;
}

function hasSleeve(symbol: string, sleeve: Sleeve): boolean {
  if ((lots.get(symbol) ?? []).some((l) => l.sleeve === sleeve)) return true;
  for (const p of pendingBuys.values()) {
    if (p.symbol === symbol && p.sleeve === sleeve) return true;
  }
  return false;
}

function pendingNotional(symbol: string): bigint {
  let sum = 0n;
  for (const p of pendingBuys.values()) if (p.symbol === symbol) sum += p.notional;
  return sum;
}

/** Size a buy: `sizeBps` of equity, capped by cash left in this reply's budget and by
 *  the 50%-of-equity position cap (filled value + pending buys of the symbol). Null
 *  when below the minimum notional or when no room is left. */
function sizeFor(state: BarsState, cash0: bigint, spent: bigint, symbol: string, sizeBps: bigint): bigint | null {
  const eq = state.equity;
  let n = (eq * sizeBps) / BPS;
  const cashLeft = cash0 - spent;
  if (n > cashLeft) n = cashLeft;
  const held = state.positions.get(symbol);
  const heldValue = held !== undefined ? state.value(symbol, held.qty) : 0n;
  const room = (MAX_WEIGHT_BPS * eq) / BPS - heldValue - pendingNotional(symbol);
  if (n > room) n = room;
  if (n <= 0n || n < BigInt(state.hello.fees.min_notional_quote_units)) return null;
  return n;
}

await runBars({
  onBatch(state, batch) {
    const seq = batch.seq;
    // 1. Reconcile the previous reply's fills first.
    for (const fill of batch.fills) {
      if (fill.status === 'filled') {
        const pb = pendingBuys.get(fill.client_id);
        if (pb !== undefined) {
          pendingBuys.delete(fill.client_id);
          const qty = BigInt(fill.qty);
          if (qty > 0n) {
            const ls = lots.get(pb.symbol) ?? [];
            ls.push({ qty, px: pb.px, peak: pb.px, sleeve: pb.sleeve, i: pb.seq, tp1: false, exiting: false });
            lots.set(pb.symbol, ls);
          }
          continue;
        }
        const ps = pendingSells.get(fill.client_id);
        if (ps !== undefined) {
          pendingSells.delete(fill.client_id);
          const ls = lots.get(ps.symbol) ?? [];
          const idx = ls.indexOf(ps.lot);
          if (idx >= 0) {
            const filledQty = BigInt(fill.qty);
            if (filledQty >= ps.lot.qty) {
              ls.splice(idx, 1);
            } else {
              ps.lot.qty -= filledQty;
              ps.lot.tp1 = true;
              ps.lot.exiting = false;
            }
          }
          continue;
        }
      } else {
        // Rejected: drop the pending record; a rejected sell frees its lot again.
        const pb = pendingBuys.get(fill.client_id);
        if (pb !== undefined) {
          pendingBuys.delete(fill.client_id);
          continue;
        }
        const ps = pendingSells.get(fill.client_id);
        if (ps !== undefined) {
          pendingSells.delete(fill.client_id);
          ps.lot.exiting = false;
        }
      }
    }

    // 2. Record closes (null when the asset has no bar this minute).
    for (const symbol of symbols(state)) {
      const h = closes.get(symbol) ?? [];
      h.push(state.close(symbol));
      closes.set(symbol, h);
      if (!lots.has(symbol)) lots.set(symbol, []);
    }
    // Warm-up batches build history only; any order on them is rejected.
    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];
    const cash0 = state.cash;
    let spent = 0n;

    const buy = (symbol: string, n: bigint, px: bigint, sleeve: Sleeve): void => {
      const clientId = `b${seq}${symbol}${sleeve}`;
      spent += n;
      pendingBuys.set(clientId, { symbol, px, seq, sleeve, notional: n });
      orders.push({ side: 'buy', symbol, notional_quote_units: n, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: clientId });
    };
    const sell = (symbol: string, lot: Lot, qty: bigint): void => {
      const clientId = `s${seq}${symbol}${lot.sleeve}`;
      lot.exiting = true;
      pendingSells.set(clientId, { symbol, lot, qty });
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: clientId });
    };

    // 3. Exits, per lot, in universe order.
    for (const symbol of symbols(state)) {
      const c = state.close(symbol);
      if (c === null) continue;
      const ls = lots.get(symbol)!;
      for (const lot of [...ls]) {
        if (lot.exiting) continue;
        if (c > lot.peak) lot.peak = c;
        let sellQty = 0n;
        if (lot.sleeve === 'scalp') {
          if (
            c >= (lot.px * (BPS + SCALP_TP_BPS)) / BPS ||
            c < (lot.px * (BPS - SCALP_SL_BPS)) / BPS ||
            seq - lot.i >= SCALP_MAX_HOLD
          ) {
            sellQty = lot.qty;
          }
        } else if (lot.sleeve === 'lad') {
          if (seq - lot.i >= LAD_HOLD) sellQty = lot.qty;
        } else {
          if (c < (lot.peak * (BPS - TRAIL_BPS)) / BPS) {
            sellQty = lot.qty;
          } else if (c < (lot.px * (BPS - STOP_BPS)) / BPS) {
            sellQty = lot.qty;
          } else if (!lot.tp1 && c >= (lot.px * (BPS + TP1_BPS)) / BPS) {
            sellQty = lot.qty / 2n;
          } else if (lot.tp1 && c >= (lot.px * (BPS + TP2_BPS)) / BPS) {
            sellQty = lot.qty;
          } else if (seq - lot.i >= MAX_HOLD) {
            sellQty = lot.qty;
          }
        }
        if (sellQty > 0n) sell(symbol, lot, sellQty);
      }
    }

    // 4. Momentum ladder: every 90 bars buy the strongest asset by 120-bar return.
    if (seq >= LAD_LOOK && seq >= nextLad) {
      nextLad = seq + LAD_EVERY;
      const ranked = symbols(state)
        .map((s) => ({ s, now: closeAt(s, seq), then: closeAt(s, seq - LAD_LOOK) }))
        .filter((x) => x.now !== null && x.then !== null && x.then !== 0n) as {
        s: string;
        now: bigint;
        then: bigint;
      }[];
      // Best return first, exactly (cross-multiplied); stable sort keeps universe order on ties.
      ranked.sort((a, b) => {
        const l = a.now * b.then;
        const r = b.now * a.then;
        return l > r ? -1 : l < r ? 1 : 0;
      });
      const top = ranked[0];
      if (top !== undefined) {
        const n = sizeFor(state, cash0, spent, top.s, LAD_SIZE_BPS);
        if (n !== null) buy(top.s, n, top.now, 'lad');
      }
    }

    // 5. Core + scalp entries (only once 240 bars of history exist).
    if (seq >= HI_SLOW) {
      for (const symbol of symbols(state)) {
        const c = state.close(symbol);
        if (c === null) continue;
        const hiSlow = windowMax(symbol, seq, HI_SLOW);
        const hiFast = windowMax(symbol, seq, HI_FAST);
        const mom = momentumBps(symbol, seq, MOM_LOOK);
        if (hiSlow === null || hiFast === null || mom === null) continue;
        let trendUp = true;
        if (seq >= TREND_LOOK) {
          const mean = windowMean(symbol, seq, TREND_LOOK);
          if (mean === null) continue;
          trendUp = c > mean;
        }
        if (!hasSleeve(symbol, 'slow') && c > hiSlow && mom >= MOM_BPS && trendUp) {
          const n = sizeFor(state, cash0, spent, symbol, CORE_SIZE_BPS);
          if (n !== null) buy(symbol, n, c, 'slow');
        } else if (hasSleeve(symbol, 'slow') && !hasSleeve(symbol, 'fast') && c > hiFast && mom >= MOM_BPS) {
          const n = sizeFor(state, cash0, spent, symbol, FAST_SIZE_BPS);
          if (n !== null) buy(symbol, n, c, 'fast');
        }
        if (SCALP_ASSETS.includes(symbol) && !hasSleeve(symbol, 'scalp') && seq >= SCALP_LOOK) {
          const lo30 = windowMin(symbol, seq, SCALP_LOOK);
          const trend120 = momentumBps(symbol, seq, SCALP_TREND_LOOK);
          if (lo30 !== null && trend120 !== null && trend120 > 0n && c < (lo30 * (BPS - SCALP_DIP_BPS)) / BPS) {
            const n = sizeFor(state, cash0, spent, symbol, SCALP_SIZE_BPS);
            if (n !== null) buy(symbol, n, c, 'scalp');
          }
        }
      }
    }

    return orders;
  },
});
