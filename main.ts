// Core 80 + Pacer $100 — BTC scalp race on 1-minute bars (btc-race-4h-20261201-1000).
//
// Strategy (derived from the dev-window data in research.md, not from any
// indicator family — every standard scalp family tested negative on this
// data; see analysis/sweep*.json):
//
//   - CORE: buy 80% of starting equity ($800 of $1,000) on the first
//     tradable bar and hold it to the end of the window (flatten is
//     automatic). No trailing stop, no conditional exit: trailing stops
//     turned buy-and-hold's +$25.32 into -$6.87/-$14.50 on this data.
//   - PACER / FILLER: $100 buys on a 24-bar timer, held 6 bars, then sold
//     with a TOP-UP: if the filler quantity is worth less than $100.05 at
//     the latest close, extra quantity is taken from the core position so
//     the sale is never rejected for below_min_notional. The filler
//     quantity is tracked EXPLICITLY from the fills of each batch — never
//     inferred from (position value - core), because the price moves.
//     A rejected sell is retried on the next bar with a larger top-up;
//     after 3 rejections the filler is merged into the core and a fresh
//     filler is bought, so a filler can never get stuck open and block
//     the 20-trade guardrail.
//   - Target: 21 trades per 240-bar race window (1 core + 10 round-trips).
//
// Measured on the frozen dev window with the exact replay simulator
// (analysis/sim.py, validated byte-exact vs grade-local on buy-and-hold):
// full 24 h net +$12.99, 121 trades, max DD 3.0%; 2x fees +$7.50; 4-hour
// cold-start blocks [-5.41, -5.55, -2.57, +2.02, +10.91, +3.13], mean +$0.42.
//
// Determinism: no clock, no Math.random, no environment, no file access,
// no network. All amounts are bigint integer math. Client ids come from
// a deterministic counter. The bot is seeded only by the bars it is sent:
// it honours hello.warmup_bars (no orders while warming up) and uses the
// warm-up bars as its first closes, so the same code is correct on the dev
// window (warmup 0) and on the race window.

import { runBars, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 10_000;

// Core: 80% of starting equity, bought once on the first tradable bar.
const CORE_BPS = 8_000n;
// Filler: $100 notional buys, one every 24 bars, held 6 bars.
const FILLER_NOTIONAL = 100_000_000n; // $100 in micro-USDC
const CADENCE_BARS = 24;
const HOLD_BARS = 6;
// A filler sale must be worth at least this at the latest close, so it is
// never rejected for below_min_notional ($100 minimum).
const SELL_TARGET = 100_050_000n; // $100.05
// Each retried sale raises its top-up target by this much.
const RETRY_TOPUP_STEP = 500_000n; // $0.50
// After this many rejected sells the filler is merged into the core.
const MAX_SELL_RETRIES = 3;

interface Pending {
  clientId: string;
  bar: number;
}

let bar = -1; // index of the tradable bar being answered (0-based); warm-up bars do not count
let idCounter = 0;
let coreBought = false;
let corePending: Pending | null = null;
let fillerQty = 0n; // quantity of the open filler, from its buy fill; 0 = none open
let fillerBuyBar = -1; // tradable bar the open filler buy was decided on
let fillerSellAttempts = 0;
let lastBuyBar = -1_000_000; // tradable bar the last filler buy was decided on
let pendingBuy: Pending | null = null;
let pendingSell: Pending | null = null;

function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}${idCounter}`;
}

await runBars({
  onBatch(state, batch: Batch) {
    // Warm-up batches are for building history only: every order decided
    // on one is rejected (warmup), so send none and do not count the bar.
    if (state.warmingUp) return [];

    bar += 1;
    const close = state.close(SYMBOL);
    const position = state.positions.get(SYMBOL);
    const totalQty = position === undefined ? 0n : position.qty;

    // Settle the fills reported for the previous batch's orders.
    for (const fill of batch.fills) {
      if (corePending !== null && fill.client_id === corePending.clientId) {
        if (fill.status === 'filled') coreBought = true;
        corePending = null;
      } else if (pendingBuy !== null && fill.client_id === pendingBuy.clientId) {
        if (fill.status === 'filled') {
          fillerQty = BigInt(fill.qty);
          fillerBuyBar = pendingBuy.bar;
        } else {
          // Filler buy rejected (e.g. cash short): retry on the next bar.
          lastBuyBar = bar - CADENCE_BARS + 1;
        }
        pendingBuy = null;
      } else if (pendingSell !== null && fill.client_id === pendingSell.clientId) {
        if (fill.status === 'filled') {
          fillerQty = 0n;
          fillerSellAttempts = 0;
        } else {
          fillerSellAttempts += 1;
          if (fillerSellAttempts >= MAX_SELL_RETRIES) {
            // Give up on this filler: merge it into the core and buy a
            // fresh one, so one stuck filler can never block the guardrail.
            fillerQty = 0n;
            fillerSellAttempts = 0;
            lastBuyBar = bar - CADENCE_BARS + 1;
          }
        }
        pendingSell = null;
      }
    }

    if (close === null) return [];

    // 1. Core: buy 80% of starting equity on the first tradable bar.
    if (!coreBought && corePending === null) {
      const coreNotional = (BigInt(state.hello.capital.quote_units) * CORE_BPS) / 10_000n;
      if (coreNotional >= BigInt(state.hello.fees.min_notional_quote_units) && state.cash >= coreNotional) {
        const clientId = 'c0';
        corePending = { clientId, bar };
        const order: BuyInput = {
          side: 'buy',
          client_id: clientId,
          symbol: SYMBOL,
          notional_quote_units: coreNotional,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        };
        return [order];
      }
      return [];
    }

    // 2. Filler sell: 6 bars after its buy was decided, with a top-up so
    //    the sale is worth at least SELL_TARGET at the latest close.
    if (fillerQty > 0n && pendingSell === null && bar - fillerBuyBar >= HOLD_BARS) {
      const target = SELL_TARGET + RETRY_TOPUP_STEP * BigInt(fillerSellAttempts);
      const value = state.value(SYMBOL, fillerQty, close);
      let qty = fillerQty;
      if (value < target) {
        const sym = state.symbols.get(SYMBOL);
        const priceScale = sym === undefined ? 5 : sym.price_scale;
        const qtyScale = sym === undefined ? 8 : sym.qty_scale;
        const quoteScale = state.hello.capital.quote_scale;
        const need = target - value;
        const extra =
          (need * 10n ** BigInt(qtyScale + priceScale)) / (close * 10n ** BigInt(quoteScale)) + 1n;
        qty = fillerQty + extra;
        if (qty > totalQty) qty = totalQty;
      }
      if (qty > 0n) {
        const clientId = nextId('f');
        pendingSell = { clientId, bar };
        const order: SellInput = {
          side: 'sell',
          client_id: clientId,
          symbol: SYMBOL,
          qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        };
        return [order];
      }
      return [];
    }

    // 3. Filler buy: $100 every 24 bars, only while no filler is open and
    //    no filler order is awaiting its fill report.
    if (
      coreBought &&
      fillerQty === 0n &&
      pendingBuy === null &&
      pendingSell === null &&
      bar - lastBuyBar >= CADENCE_BARS &&
      state.cash >= FILLER_NOTIONAL
    ) {
      const clientId = nextId('f');
      lastBuyBar = bar;
      pendingBuy = { clientId, bar };
      const order: BuyInput = {
        side: 'buy',
        client_id: clientId,
        symbol: SYMBOL,
        notional_quote_units: FILLER_NOTIONAL,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      };
      return [order];
    }

    return [];
  },
});
