import type { PerpAsset, PerpAssetContext, PerpMetaAndAssetContexts } from '@siebly/hyperliquid-api';

export const HOURS_PER_YEAR = 24 * 365;

export interface MarketSnapshot {
  coin: string;
  maxLeverage: number;
  markPx: number;
  oraclePx: number;
  midPx: number | null;
  prevDayPx: number;
  change24hPct: number;
  volume24hUsd: number;
  volume24hBase: number;
  openInterestBase: number;
  openInterestUsd: number;
  hourlyFundingRate: number;
  annualisedFundingPct: number;
  premiumBps: number | null;
  basisBps: number;
  turnoverRatio: number;
}

export type SortField = 'volume' | 'oi' | 'change' | 'funding' | 'basis' | 'spread' | 'depth';

export const VALID_SORT_FIELDS: readonly SortField[] = ['volume', 'oi', 'change', 'funding', 'basis', 'spread', 'depth'];

/** Sort fields that need L2 order book enrichment. */
export const BOOK_SORT_FIELDS: readonly SortField[] = ['spread', 'depth'];

export interface ScanFilters {
  minVolume?: number;
  minOi?: number;
  minChange?: number;
  maxChange?: number;
  minFunding?: number;
  maxFunding?: number;
  minBasis?: number;
  sort?: SortField;
  limit?: number;
}

export interface MarketStatsSummary {
  totalMarkets: number;
  activeMarkets: number;
  delistedMarkets: number;
  totalVolume24hUsd: number;
  totalOpenInterestUsd: number;
  medianHourlyFundingRate: number;
  medianAnnualisedFundingPct: number;
  highestFunding: MarketSnapshot | null;
  lowestFunding: MarketSnapshot | null;
  topVolume: MarketSnapshot[];
  topOpenInterest: MarketSnapshot[];
  topGainers: MarketSnapshot[];
  topLosers: MarketSnapshot[];
}

export interface AnomalyItem {
  market: MarketSnapshot;
  score: number;
  reason: string;
}

export interface AnomalyReport {
  minOiUsd: number;
  eligibleMarkets: number;
  extremeFunding: AnomalyItem[];
  basisDislocations: AnomalyItem[];
  highTurnover: AnomalyItem[];
}

function parseFinite(value: string | null | undefined): number {
  if (value === null || value === undefined || value === '') {
    return 0;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Annualises a 1-hour Hyperliquid funding rate decimal into a percentage. */
export function annualiseFundingPct(hourlyRate: number): number {
  return hourlyRate * HOURS_PER_YEAR * 100;
}

/** Computes mark vs oracle basis in basis points: ((markPx - oraclePx) / oraclePx) * 10_000. */
export function computeBasisBps(markPx: number, oraclePx: number): number {
  if (!Number.isFinite(markPx) || !Number.isFinite(oraclePx) || oraclePx <= 0) {
    return 0;
  }
  return ((markPx - oraclePx) / oraclePx) * 10_000;
}

/** Computes 24h percentage change from prevDayPx to markPx. */
export function computeChange24hPct(markPx: number, prevDayPx: number): number {
  if (!Number.isFinite(markPx) || !Number.isFinite(prevDayPx) || prevDayPx <= 0) {
    return 0;
  }
  return ((markPx - prevDayPx) / prevDayPx) * 100;
}

export function buildMarketSnapshot(asset: PerpAsset, ctx: PerpAssetContext): MarketSnapshot {
  const markPx = parseFinite(ctx.markPx);
  const oraclePx = parseFinite(ctx.oraclePx);
  const midPx = ctx.midPx !== null && ctx.midPx !== '' ? parseFinite(ctx.midPx) : null;
  const prevDayPx = parseFinite(ctx.prevDayPx);
  const volume24hUsd = parseFinite(ctx.dayNtlVlm);
  const volume24hBase = parseFinite(ctx.dayBaseVlm);
  const openInterestBase = parseFinite(ctx.openInterest);
  const openInterestUsd = openInterestBase * markPx;
  const hourlyFundingRate = parseFinite(ctx.funding);
  const annualisedFundingPct = annualiseFundingPct(hourlyFundingRate);
  const premiumBps = ctx.premium !== null && ctx.premium !== '' ? parseFinite(ctx.premium) * 10_000 : null;
  const basisBps = computeBasisBps(markPx, oraclePx);
  const change24hPct = computeChange24hPct(markPx, prevDayPx);
  const turnoverRatio = openInterestUsd > 0 ? volume24hUsd / openInterestUsd : 0;

  return {
    coin: asset.name,
    maxLeverage: asset.maxLeverage,
    markPx,
    oraclePx,
    midPx,
    prevDayPx,
    change24hPct,
    volume24hUsd,
    volume24hBase,
    openInterestBase,
    openInterestUsd,
    hourlyFundingRate,
    annualisedFundingPct,
    premiumBps,
    basisBps,
    turnoverRatio,
  };
}

export function parsePerpMarkets(payload: PerpMetaAndAssetContexts): {
  active: MarketSnapshot[];
  totalMarkets: number;
  delistedMarkets: number;
} {
  const [meta, contexts] = payload;
  const active: MarketSnapshot[] = [];
  let delistedMarkets = 0;

  for (let i = 0; i < meta.universe.length; i += 1) {
    const asset = meta.universe[i];
    const ctx = contexts[i];
    if (!asset || !ctx) {
      continue;
    }
    if (asset.isDelisted) {
      delistedMarkets += 1;
      continue;
    }
    const snapshot = buildMarketSnapshot(asset, ctx);
    if (snapshot.markPx > 0) {
      active.push(snapshot);
    }
  }

  return {
    active,
    totalMarkets: meta.universe.length,
    delistedMarkets,
  };
}

export function parseSortField(raw: string | undefined): SortField {
  if (raw === undefined) {
    return 'volume';
  }
  const normalised = raw.trim().toLowerCase();
  if ((VALID_SORT_FIELDS as readonly string[]).includes(normalised)) {
    return normalised as SortField;
  }
  throw new Error(
    'Invalid --sort value: ' + raw + '. Expected one of: ' + VALID_SORT_FIELDS.join(', ') + '.',
  );
}

export function validateScanFilters(filters: ScanFilters): void {
  if (filters.minVolume !== undefined && filters.minVolume < 0) {
    throw new Error('--min-volume must be 0 or greater.');
  }
  if (filters.minOi !== undefined && filters.minOi < 0) {
    throw new Error('--min-oi must be 0 or greater.');
  }
  if (filters.minBasis !== undefined && filters.minBasis < 0) {
    throw new Error('--min-basis must be 0 or greater.');
  }
  if (
    filters.minChange !== undefined &&
    filters.maxChange !== undefined &&
    filters.minChange > filters.maxChange
  ) {
    throw new Error('--min-change cannot be greater than --max-change.');
  }
  if (
    filters.minFunding !== undefined &&
    filters.maxFunding !== undefined &&
    filters.minFunding > filters.maxFunding
  ) {
    throw new Error('--min-funding cannot be greater than --max-funding.');
  }
  if (filters.limit !== undefined && (!Number.isInteger(filters.limit) || filters.limit <= 0)) {
    throw new Error('--limit must be a positive integer.');
  }
}

export function screenMarkets(markets: MarketSnapshot[], filters: ScanFilters): MarketSnapshot[] {
  validateScanFilters(filters);
  const sort = filters.sort ?? 'volume';
  const limit = filters.limit ?? 20;

  const filtered = markets.filter((m) => {
    if (filters.minVolume !== undefined && m.volume24hUsd < filters.minVolume) {
      return false;
    }
    if (filters.minOi !== undefined && m.openInterestUsd < filters.minOi) {
      return false;
    }
    if (filters.minChange !== undefined && m.change24hPct < filters.minChange) {
      return false;
    }
    if (filters.maxChange !== undefined && m.change24hPct > filters.maxChange) {
      return false;
    }
    if (filters.minFunding !== undefined && m.annualisedFundingPct < filters.minFunding) {
      return false;
    }
    if (filters.maxFunding !== undefined && m.annualisedFundingPct > filters.maxFunding) {
      return false;
    }
    if (filters.minBasis !== undefined && Math.abs(m.basisBps) < filters.minBasis) {
      return false;
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    switch (sort) {
      case 'volume':
        return b.volume24hUsd - a.volume24hUsd;
      case 'oi':
        return b.openInterestUsd - a.openInterestUsd;
      case 'change':
        return b.change24hPct - a.change24hPct;
      case 'funding':
        return Math.abs(b.annualisedFundingPct) - Math.abs(a.annualisedFundingPct);
      case 'basis':
        return Math.abs(b.basisBps) - Math.abs(a.basisBps);
      case 'spread':
      case 'depth':
        // Book sorts are applied after L2 enrichment; rank candidates by volume first.
        return b.volume24hUsd - a.volume24hUsd;
    }
  });

  return sorted.slice(0, limit);
}

export function computeMedian(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  const lower = sorted[mid - 1] ?? 0;
  const upper = sorted[mid] ?? 0;
  return (lower + upper) / 2;
}

export function summariseMarketStats(
  active: MarketSnapshot[],
  totalMarkets: number,
  delistedMarkets: number,
  topCount = 5,
): MarketStatsSummary {
  const totalVolume24hUsd = active.reduce((sum, m) => sum + m.volume24hUsd, 0);
  const totalOpenInterestUsd = active.reduce((sum, m) => sum + m.openInterestUsd, 0);
  const hourlyFundingRates = active.map((m) => m.hourlyFundingRate);
  const medianHourlyFundingRate = computeMedian(hourlyFundingRates);
  const medianAnnualisedFundingPct = annualiseFundingPct(medianHourlyFundingRate);

  const byFunding = [...active].sort((a, b) => b.annualisedFundingPct - a.annualisedFundingPct);
  const highestFunding = byFunding[0] ?? null;
  const lowestFunding = byFunding[byFunding.length - 1] ?? null;

  const topVolume = [...active].sort((a, b) => b.volume24hUsd - a.volume24hUsd).slice(0, topCount);
  const topOpenInterest = [...active].sort((a, b) => b.openInterestUsd - a.openInterestUsd).slice(0, topCount);
  const byChangeDesc = [...active].sort((a, b) => b.change24hPct - a.change24hPct);
  const topGainers = byChangeDesc.slice(0, topCount);
  const topLosers = [...byChangeDesc].reverse().slice(0, topCount);

  return {
    totalMarkets,
    activeMarkets: active.length,
    delistedMarkets,
    totalVolume24hUsd,
    totalOpenInterestUsd,
    medianHourlyFundingRate,
    medianAnnualisedFundingPct,
    highestFunding,
    lowestFunding,
    topVolume,
    topOpenInterest,
    topGainers,
    topLosers,
  };
}

export function detectAnomalies(
  active: MarketSnapshot[],
  options?: { minOiUsd?: number; limit?: number },
): AnomalyReport {
  const minOiUsd = options?.minOiUsd ?? 100_000;
  const limit = options?.limit ?? 8;

  if (minOiUsd < 0) {
    throw new Error('--min-oi must be 0 or greater.');
  }
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error('--limit must be a positive integer.');
  }

  const eligible = active.filter((m) => m.openInterestUsd >= minOiUsd);

  const extremeFunding: AnomalyItem[] = [...eligible]
    .sort((a, b) => Math.abs(b.annualisedFundingPct) - Math.abs(a.annualisedFundingPct))
    .slice(0, limit)
    .map((market) => ({
      market,
      score: Math.abs(market.annualisedFundingPct),
      reason:
        market.annualisedFundingPct >= 0
          ? 'Longs paying ' + market.annualisedFundingPct.toFixed(1) + '% APR'
          : 'Shorts paying ' + Math.abs(market.annualisedFundingPct).toFixed(1) + '% APR',
    }));

  const basisDislocations: AnomalyItem[] = [...eligible]
    .sort((a, b) => Math.abs(b.basisBps) - Math.abs(a.basisBps))
    .slice(0, limit)
    .map((market) => ({
      market,
      score: Math.abs(market.basisBps),
      reason:
        market.basisBps >= 0
          ? 'Mark +' + market.basisBps.toFixed(1) + ' bps above oracle'
          : 'Mark ' + market.basisBps.toFixed(1) + ' bps below oracle',
    }));

  const highTurnover: AnomalyItem[] = [...eligible]
    .sort((a, b) => b.turnoverRatio - a.turnoverRatio)
    .slice(0, limit)
    .map((market) => ({
      market,
      score: market.turnoverRatio,
      reason: '24h volume is ' + market.turnoverRatio.toFixed(2) + 'x open interest',
    }));

  return {
    minOiUsd,
    eligibleMarkets: eligible.length,
    extremeFunding,
    basisDislocations,
    highTurnover,
  };
}
