/**
 * L2 order book liquidity metrics for screened Hyperliquid perpetuals.
 *
 * Uses RestClient.getOrderBook() (the Hyperliquid l2Book info endpoint, up to 20 levels per side)
 * to compute the bid-ask spread, top-of-book depth, depth within a band around the mid price,
 * and order book imbalance.
 */

export interface BookLevelInput {
  px: string;
  sz: string;
  n?: number;
}

export interface OrderBookInput {
  coin?: string;
  levels: [BookLevelInput[], BookLevelInput[]];
  time?: number;
}

export interface LiquidityMetrics {
  bestBidPx: number | null;
  bestAskPx: number | null;
  bookMidPx: number | null;
  spreadBps: number | null;
  topBidDepthUsd: number;
  topAskDepthUsd: number;
  topDepthUsd: number;
  depthBandBps: number;
  bidDepthUsd: number;
  askDepthUsd: number;
  depthUsd: number;
  /** Bid share of band depth minus ask share, from -1 (all asks) to +1 (all bids). */
  imbalance: number | null;
  /** True when the deepest returned level on a side is still inside the band, so depth may be understated. */
  bandTruncated: boolean;
  bookTime: number | null;
}

export interface LiquidityFilters {
  maxSpreadBps?: number;
  minDepthUsd?: number;
}

export const DEFAULT_DEPTH_BAND_BPS = 50;

interface Level {
  px: number;
  sz: number;
}

function toLevels(raw: BookLevelInput[] | undefined): Level[] {
  if (!raw) {
    return [];
  }
  const out: Level[] = [];
  for (const level of raw) {
    const px = Number(level.px);
    const sz = Number(level.sz);
    if (Number.isFinite(px) && Number.isFinite(sz) && px > 0 && sz > 0) {
      out.push({ px, sz });
    }
  }
  return out;
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Bid-ask spread in basis points relative to the book mid price. */
export function computeSpreadBps(bestBidPx: number, bestAskPx: number): number | null {
  if (!(bestBidPx > 0) || !(bestAskPx > 0)) {
    return null;
  }
  const mid = (bestBidPx + bestAskPx) / 2;
  if (!(mid > 0)) {
    return null;
  }
  return ((bestAskPx - bestBidPx) / mid) * 10_000;
}

/** Sum of price times size in USD for levels that satisfy the predicate. */
function sumNotional(levels: Level[], keep: (level: Level) => boolean): number {
  let total = 0;
  for (const level of levels) {
    if (keep(level)) {
      total += level.px * level.sz;
    }
  }
  return total;
}

export function computeLiquidityMetrics(
  book: OrderBookInput | null | undefined,
  depthBandBps = DEFAULT_DEPTH_BAND_BPS,
): LiquidityMetrics {
  if (!Number.isFinite(depthBandBps) || depthBandBps <= 0) {
    throw new Error('--depth-bps must be greater than 0.');
  }

  const bids = toLevels(book?.levels?.[0]).sort((a, b) => b.px - a.px);
  const asks = toLevels(book?.levels?.[1]).sort((a, b) => a.px - b.px);
  const bestBid = bids[0];
  const bestAsk = asks[0];
  const bookTime = book?.time !== undefined && Number.isFinite(book.time) ? book.time : null;

  const topBidDepthUsd = bestBid ? bestBid.px * bestBid.sz : 0;
  const topAskDepthUsd = bestAsk ? bestAsk.px * bestAsk.sz : 0;

  const empty: LiquidityMetrics = {
    bestBidPx: bestBid ? bestBid.px : null,
    bestAskPx: bestAsk ? bestAsk.px : null,
    bookMidPx: null,
    spreadBps: null,
    topBidDepthUsd: round(topBidDepthUsd, 2),
    topAskDepthUsd: round(topAskDepthUsd, 2),
    topDepthUsd: round(topBidDepthUsd + topAskDepthUsd, 2),
    depthBandBps,
    bidDepthUsd: 0,
    askDepthUsd: 0,
    depthUsd: 0,
    imbalance: null,
    bandTruncated: false,
    bookTime,
  };

  if (!bestBid || !bestAsk) {
    return empty;
  }

  const mid = (bestBid.px + bestAsk.px) / 2;
  const band = depthBandBps / 10_000;
  // Small tolerance so levels sitting exactly on the band edge are included despite floating point rounding.
  const tolerance = mid * 1e-9;
  const lowerBound = mid * (1 - band) - tolerance;
  const upperBound = mid * (1 + band) + tolerance;

  const bidDepthUsd = sumNotional(bids, (level) => level.px >= lowerBound);
  const askDepthUsd = sumNotional(asks, (level) => level.px <= upperBound);
  const depthUsd = bidDepthUsd + askDepthUsd;
  const imbalance = depthUsd > 0 ? (bidDepthUsd - askDepthUsd) / depthUsd : null;

  const deepestBid = bids[bids.length - 1];
  const deepestAsk = asks[asks.length - 1];
  const bandTruncated =
    (deepestBid !== undefined && deepestBid.px >= lowerBound) ||
    (deepestAsk !== undefined && deepestAsk.px <= upperBound);

  const spread = computeSpreadBps(bestBid.px, bestAsk.px);

  return {
    ...empty,
    bookMidPx: mid,
    spreadBps: spread === null ? null : round(spread, 4),
    bidDepthUsd: round(bidDepthUsd, 2),
    askDepthUsd: round(askDepthUsd, 2),
    depthUsd: round(depthUsd, 2),
    imbalance: imbalance === null ? null : round(imbalance, 4),
    bandTruncated,
  };
}

export function validateLiquidityFilters(filters: LiquidityFilters): void {
  if (filters.maxSpreadBps !== undefined && (!(filters.maxSpreadBps >= 0) || !Number.isFinite(filters.maxSpreadBps))) {
    throw new Error('--max-spread-bps must be 0 or greater.');
  }
  if (filters.minDepthUsd !== undefined && (!(filters.minDepthUsd >= 0) || !Number.isFinite(filters.minDepthUsd))) {
    throw new Error('--min-depth-usd must be 0 or greater.');
  }
}

/** Returns true when the book meets the spread and depth limits. Books without a two-sided quote never pass. */
export function passesLiquidityFilters(metrics: LiquidityMetrics | undefined, filters: LiquidityFilters): boolean {
  validateLiquidityFilters(filters);
  if (filters.maxSpreadBps === undefined && filters.minDepthUsd === undefined) {
    return true;
  }
  if (!metrics) {
    return false;
  }
  if (filters.maxSpreadBps !== undefined) {
    if (metrics.spreadBps === null || metrics.spreadBps > filters.maxSpreadBps) {
      return false;
    }
  }
  if (filters.minDepthUsd !== undefined) {
    if (metrics.depthUsd < filters.minDepthUsd) {
      return false;
    }
  }
  return true;
}

export interface OrderBookFetcher {
  getOrderBook(params: { coin: string }): Promise<OrderBookInput | null>;
}

export interface BookFetchResult {
  books: Map<string, OrderBookInput | null>;
  errors: Map<string, string>;
}

/** Fetches L2 books for the given coins with bounded concurrency. */
export async function fetchOrderBooks(
  client: OrderBookFetcher,
  coins: string[],
  concurrency = 4,
): Promise<BookFetchResult> {
  const books = new Map<string, OrderBookInput | null>();
  const errors = new Map<string, string>();
  const queue = [...coins];
  const workers = Math.max(1, Math.min(concurrency, queue.length));

  async function worker(): Promise<void> {
    for (;;) {
      const coin = queue.shift();
      if (coin === undefined) {
        return;
      }
      try {
        const book = await client.getOrderBook({ coin });
        books.set(coin, book ?? null);
      } catch (err) {
        books.set(coin, null);
        errors.set(coin, err instanceof Error ? err.message : String(err));
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, () => worker()));
  return { books, errors };
}
