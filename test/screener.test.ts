import assert from 'node:assert/strict';
import test from 'node:test';
import {
  annualiseFundingPct,
  computeBasisBps,
  computeChange24hPct,
  detectAnomalies,
  parsePerpMarkets,
  parseSortField,
  screenMarkets,
  summariseMarketStats,
  validateScanFilters,
  type MarketSnapshot,
} from '../src/metrics.js';
import { dispatchWebhook, validateWebhookUrl } from '../src/webhook.js';
import { parseCoinFilter } from '../src/commands/watch.js';

const sampleMarkets: MarketSnapshot[] = [
  {
    coin: 'BTC',
    maxLeverage: 40,
    markPx: 100_050,
    oraclePx: 100_000,
    midPx: 100_050,
    prevDayPx: 98_000,
    change24hPct: computeChange24hPct(100_050, 98_000),
    volume24hUsd: 2_500_000_000,
    volume24hBase: 25_000,
    openInterestBase: 15_000,
    openInterestUsd: 1_500_000_000,
    hourlyFundingRate: 0.0000125,
    annualisedFundingPct: annualiseFundingPct(0.0000125),
    premiumBps: 5,
    basisBps: computeBasisBps(100_050, 100_000),
    turnoverRatio: 2_500_000_000 / 1_500_000_000,
  },
  {
    coin: 'SOL',
    maxLeverage: 20,
    markPx: 180,
    oraclePx: 180.9,
    midPx: 180,
    prevDayPx: 190,
    change24hPct: computeChange24hPct(180, 190),
    volume24hUsd: 600_000_000,
    volume24hBase: 3_333_333,
    openInterestBase: 1_000_000,
    openInterestUsd: 180_000_000,
    hourlyFundingRate: -0.00008,
    annualisedFundingPct: annualiseFundingPct(-0.00008),
    premiumBps: -49.75,
    basisBps: computeBasisBps(180, 180.9),
    turnoverRatio: 600_000_000 / 180_000_000,
  },
  {
    coin: 'HYPE',
    maxLeverage: 10,
    markPx: 30.3,
    oraclePx: 30.0,
    midPx: 30.3,
    prevDayPx: 25.0,
    change24hPct: computeChange24hPct(30.3, 25.0),
    volume24hUsd: 450_000_000,
    volume24hBase: 15_000_000,
    openInterestBase: 2_000_000,
    openInterestUsd: 60_000_000,
    hourlyFundingRate: 0.00015,
    annualisedFundingPct: annualiseFundingPct(0.00015),
    premiumBps: 100,
    basisBps: computeBasisBps(30.3, 30.0),
    turnoverRatio: 450_000_000 / 60_000_000,
  },
  {
    coin: 'DUST',
    maxLeverage: 3,
    markPx: 1.2,
    oraclePx: 1.0,
    midPx: 1.2,
    prevDayPx: 1.0,
    change24hPct: 20,
    volume24hUsd: 50_000,
    volume24hBase: 41_666,
    openInterestBase: 10_000,
    openInterestUsd: 12_000,
    hourlyFundingRate: 0.0005,
    annualisedFundingPct: annualiseFundingPct(0.0005),
    premiumBps: 2000,
    basisBps: computeBasisBps(1.2, 1.0),
    turnoverRatio: 50_000 / 12_000,
  },
];

test('annualiseFundingPct and computeBasisBps match expected formulas', () => {
  assert.ok(Math.abs(annualiseFundingPct(0.0000125) - 10.95) < 1e-6);
  assert.ok(Math.abs(computeBasisBps(100_050, 100_000) - 5.0) < 1e-6);
  assert.ok(Math.abs(computeBasisBps(99.5, 100) - (-50.0)) < 1e-6);
  assert.equal(computeBasisBps(100, 0), 0);
});

test('screenMarkets applies volume, OI, change, funding, and basis filters with sorting', () => {
  const byFunding = screenMarkets(sampleMarkets, {
    minVolume: 100_000_000,
    minOi: 50_000_000,
    sort: 'funding',
    limit: 10,
  });
  assert.deepEqual(
    byFunding.map((m) => m.coin),
    ['HYPE', 'SOL', 'BTC'],
  );

  const highBasis = screenMarkets(sampleMarkets, {
    minOi: 50_000_000,
    minBasis: 40,
    sort: 'basis',
  });
  assert.deepEqual(
    highBasis.map((m) => m.coin),
    ['HYPE', 'SOL'],
  );

  const negativeChange = screenMarkets(sampleMarkets, {
    maxChange: 0,
    sort: 'volume',
  });
  assert.deepEqual(
    negativeChange.map((m) => m.coin),
    ['SOL'],
  );
});

test('summariseMarketStats aggregates totals, median funding, and top lists', () => {
  const summary = summariseMarketStats(sampleMarkets, 5, 1, 2);
  assert.equal(summary.activeMarkets, 4);
  assert.equal(summary.delistedMarkets, 1);
  assert.equal(summary.totalMarkets, 5);
  assert.equal(summary.totalVolume24hUsd, 3_550_050_000);
  assert.equal(summary.highestFunding?.coin, 'DUST');
  assert.equal(summary.lowestFunding?.coin, 'SOL');
  assert.deepEqual(
    summary.topVolume.map((m) => m.coin),
    ['BTC', 'SOL'],
  );
  assert.deepEqual(
    summary.topGainers.map((m) => m.coin),
    ['HYPE', 'DUST'],
  );
});

test('detectAnomalies filters out dust OI and ranks funding, basis, and turnover', () => {
  const report = detectAnomalies(sampleMarkets, { minOiUsd: 100_000, limit: 2 });
  assert.equal(report.eligibleMarkets, 3);
  assert.deepEqual(
    report.extremeFunding.map((item) => item.market.coin),
    ['HYPE', 'SOL'],
  );
  assert.deepEqual(
    report.basisDislocations.map((item) => item.market.coin),
    ['HYPE', 'SOL'],
  );
  assert.deepEqual(
    report.highTurnover.map((item) => item.market.coin),
    ['HYPE', 'SOL'],
  );
});

test('parsePerpMarkets excludes delisted assets', () => {
  const parsed = parsePerpMarkets([
    {
      collateralToken: 0,
      marginTables: [],
      universe: [
        { name: 'BTC', szDecimals: 5, maxLeverage: 40, marginTableId: 0 },
        { name: 'OLD', szDecimals: 2, maxLeverage: 5, marginTableId: 0, isDelisted: true },
      ],
    },
    [
      {
        dayBaseVlm: '10',
        dayNtlVlm: '1000000',
        funding: '0.0000125',
        impactPxs: null,
        markPx: '100000',
        midPx: '100000',
        openInterest: '50',
        oraclePx: '100000',
        premium: '0',
        prevDayPx: '99000',
      },
      {
        dayBaseVlm: '0',
        dayNtlVlm: '0',
        funding: '0',
        impactPxs: null,
        markPx: '1',
        midPx: null,
        openInterest: '0',
        oraclePx: '1',
        premium: null,
        prevDayPx: '1',
      },
    ],
  ]);
  assert.equal(parsed.totalMarkets, 2);
  assert.equal(parsed.delistedMarkets, 1);
  assert.equal(parsed.active.length, 1);
  assert.equal(parsed.active[0]?.coin, 'BTC');
});

test('guard validation rejects invalid sort fields, inverted bounds, and insecure webhooks', async () => {
  assert.throws(() => parseSortField('invalid'), /Invalid --sort value/);
  assert.throws(() => validateScanFilters({ minVolume: -1 }), /--min-volume/);
  assert.throws(() => validateScanFilters({ minBasis: -5 }), /--min-basis/);
  assert.throws(() => validateScanFilters({ minChange: 10, maxChange: 5 }), /--min-change/);
  assert.throws(() => validateScanFilters({ minFunding: 20, maxFunding: 10 }), /--min-funding/);
  assert.throws(() => parseCoinFilter(' , '), /at least one market symbol/);

  assert.throws(
    () => validateWebhookUrl('http://hooks.example.com/alert'),
    /must use https:///,
  );
  assert.equal(
    validateWebhookUrl('https://hooks.example.com/alert'),
    'https://hooks.example.com/alert',
  );

  const dryRunResult = await dispatchWebhook(
    'https://hooks.example.com/alert',
    {
      source: 'hyperliquid-market-screener',
      network: 'mainnet',
      kind: 'price_move',
      timestamp: '2026-12-20T12:00:00.000Z',
      summary: 'BTC moved +0.25%',
      data: { coin: 'BTC' },
    },
    false,
  );
  assert.equal(dryRunResult.sent, false);
});
