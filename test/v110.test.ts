import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hasAlertThresholds, matchAlerts, validateAlertThresholds } from '../src/alerts.js';
import { buildExportRows, type ScanRow } from '../src/commands/scan.js';
import { formatWatchAlertLine, WATCH_CSV_COLUMNS } from '../src/commands/watch.js';
import {
  csvEscape,
  parseExportFormat,
  resolveExportFormat,
  serialiseExport,
  toCsv,
  toJsonl,
  writeExportFile,
} from '../src/export.js';
import { annualiseFundingPct, computeBasisBps, computeChange24hPct, parseSortField, type MarketSnapshot } from '../src/metrics.js';
import {
  computeLiquidityMetrics,
  computeSpreadBps,
  fetchOrderBooks,
  passesLiquidityFilters,
  validateLiquidityFilters,
  type OrderBookInput,
} from '../src/orderbook.js';

function book(bids: [number, number][], asks: [number, number][]): OrderBookInput {
  return {
    coin: 'TEST',
    time: 1_797_900_000_000,
    levels: [
      bids.map(([px, sz]) => ({ px: String(px), sz: String(sz) })),
      asks.map(([px, sz]) => ({ px: String(px), sz: String(sz) })),
    ],
  };
}

function market(overrides: Partial<MarketSnapshot> & { coin: string }): MarketSnapshot {
  const markPx = overrides.markPx ?? 100;
  const prevDayPx = overrides.prevDayPx ?? 100;
  const oraclePx = overrides.oraclePx ?? 100;
  const hourlyFundingRate = overrides.hourlyFundingRate ?? 0.0000125;
  return {
    maxLeverage: 20,
    markPx,
    oraclePx,
    midPx: markPx,
    prevDayPx,
    change24hPct: computeChange24hPct(markPx, prevDayPx),
    volume24hUsd: 10_000_000,
    volume24hBase: 100_000,
    openInterestBase: 50_000,
    openInterestUsd: 5_000_000,
    hourlyFundingRate,
    annualisedFundingPct: annualiseFundingPct(hourlyFundingRate),
    premiumBps: 0,
    basisBps: computeBasisBps(markPx, oraclePx),
    turnoverRatio: 2,
    ...overrides,
  };
}

test('computeSpreadBps measures the bid-ask spread relative to the book mid', () => {
  // mid = 100, spread = 0.02, so 2 bps
  assert.ok(Math.abs((computeSpreadBps(99.99, 100.01) ?? 0) - 2) < 1e-9);
  assert.equal(computeSpreadBps(0, 100), null);
});

test('computeLiquidityMetrics reports spread, top-of-book depth, band depth, and imbalance', () => {
  const b = book(
    [
      [99.99, 2],
      [99.9, 3],
      [99.5, 1],
      [99.0, 10],
    ],
    [
      [100.01, 1],
      [100.2, 2],
      [100.5, 4],
      [101.0, 10],
    ],
  );
  const m = computeLiquidityMetrics(b, 50);
  assert.equal(m.bestBidPx, 99.99);
  assert.equal(m.bestAskPx, 100.01);
  assert.equal(m.bookMidPx, 100);
  assert.ok(Math.abs((m.spreadBps ?? 0) - 2) < 1e-6);
  assert.equal(m.topBidDepthUsd, 199.98);
  assert.equal(m.topAskDepthUsd, 100.01);
  assert.equal(m.topDepthUsd, 299.99);
  // 50 bps band: bids >= 99.5 and asks <= 100.5
  const bidDepth = 99.99 * 2 + 99.9 * 3 + 99.5 * 1;
  const askDepth = 100.01 * 1 + 100.2 * 2 + 100.5 * 4;
  assert.ok(Math.abs(m.bidDepthUsd - bidDepth) < 0.01);
  assert.ok(Math.abs(m.askDepthUsd - askDepth) < 0.01);
  assert.ok(Math.abs(m.depthUsd - (bidDepth + askDepth)) < 0.02);
  assert.ok(Math.abs((m.imbalance ?? 0) - (bidDepth - askDepth) / (bidDepth + askDepth)) < 1e-3);
  assert.equal(m.bandTruncated, false);
  assert.equal(m.depthBandBps, 50);
});

test('computeLiquidityMetrics sorts unsorted levels and flags truncated bands', () => {
  const b = book(
    [
      [99.9, 1],
      [99.99, 1],
    ],
    [
      [100.3, 1],
      [100.01, 1],
    ],
  );
  const m = computeLiquidityMetrics(b, 50);
  assert.equal(m.bestBidPx, 99.99);
  assert.equal(m.bestAskPx, 100.01);
  // Deepest returned levels (99.9 and 100.3) are inside the 50 bps band.
  assert.equal(m.bandTruncated, true);
  const narrow = computeLiquidityMetrics(b, 5);
  assert.equal(narrow.bandTruncated, false);
});

test('computeLiquidityMetrics handles one-sided, empty, and missing books', () => {
  const oneSided = computeLiquidityMetrics(book([[10, 1]], []));
  assert.equal(oneSided.spreadBps, null);
  assert.equal(oneSided.imbalance, null);
  assert.equal(oneSided.topBidDepthUsd, 10);

  const missing = computeLiquidityMetrics(null);
  assert.equal(missing.spreadBps, null);
  assert.equal(missing.depthUsd, 0);
  assert.equal(missing.bestBidPx, null);

  const invalid = computeLiquidityMetrics(book([[Number.NaN, 1], [5, -2]], [[6, 1]]));
  assert.equal(invalid.bestBidPx, null);

  assert.throws(() => computeLiquidityMetrics(book([[1, 1]], [[2, 1]]), 0), /depth-bps/);
});

test('imbalance is +1 for bid-only band depth and -1 for ask-only band depth', () => {
  const bidOnly = computeLiquidityMetrics(book([[99.99, 5], [90, 1]], [[100.01, 0.0000001], [110, 1]]), 50);
  assert.ok((bidOnly.imbalance ?? 0) > 0.99);
  const askOnly = computeLiquidityMetrics(book([[99.99, 0.0000001], [90, 1]], [[100.01, 5], [110, 1]]), 50);
  assert.ok((askOnly.imbalance ?? 0) < -0.99);
});

test('passesLiquidityFilters applies max spread and minimum depth limits', () => {
  const tight = computeLiquidityMetrics(book([[99.99, 10], [99, 1]], [[100.01, 10], [101, 1]]));
  const wide = computeLiquidityMetrics(book([[99, 10], [90, 1]], [[101, 10], [110, 1]]));
  assert.equal(passesLiquidityFilters(tight, {}), true);
  assert.equal(passesLiquidityFilters(tight, { maxSpreadBps: 5 }), true);
  assert.equal(passesLiquidityFilters(wide, { maxSpreadBps: 5 }), false);
  assert.equal(passesLiquidityFilters(tight, { minDepthUsd: 1000 }), true);
  assert.equal(passesLiquidityFilters(tight, { minDepthUsd: 5000 }), false);
  assert.equal(passesLiquidityFilters(computeLiquidityMetrics(null), { minDepthUsd: 1 }), false);
  assert.equal(passesLiquidityFilters(undefined, { maxSpreadBps: 100 }), false);
  assert.throws(() => validateLiquidityFilters({ maxSpreadBps: -1 }), /max-spread-bps/);
  assert.throws(() => validateLiquidityFilters({ minDepthUsd: -1 }), /min-depth-usd/);
});

test('fetchOrderBooks fetches every coin with bounded concurrency and records errors', async () => {
  let inFlight = 0;
  let peak = 0;
  const client = {
    async getOrderBook({ coin }: { coin: string }) {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      if (coin === 'BAD') {
        throw new Error('rate limited');
      }
      return book([[1, 1]], [[2, 1]]);
    },
  };
  const coins = ['A', 'B', 'C', 'BAD', 'D', 'E', 'F'];
  const result = await fetchOrderBooks(client, coins, 3);
  assert.equal(result.books.size, coins.length);
  assert.equal(result.errors.get('BAD'), 'rate limited');
  assert.equal(result.books.get('BAD'), null);
  assert.ok(result.books.get('A'));
  assert.ok(peak <= 3);
});

test('parseSortField accepts the new spread and depth sort fields', () => {
  assert.equal(parseSortField('spread'), 'spread');
  assert.equal(parseSortField('DEPTH'), 'depth');
  assert.equal(parseSortField(undefined), 'volume');
  assert.throws(() => parseSortField('liquidity'), /Invalid --sort value/);
});

test('matchAlerts triggers on absolute funding APR, absolute 24h change, and spread', () => {
  const pumped = market({ coin: 'PUMP', markPx: 112, prevDayPx: 100, hourlyFundingRate: -0.00005 });
  const calm = market({ coin: 'CALM', markPx: 101, prevDayPx: 100, hourlyFundingRate: 0.0000125 });

  const funding = matchAlerts({ market: pumped }, { fundingApr: 20 });
  assert.deepEqual(funding.map((a) => a.rule), ['funding_apr']);
  assert.match(funding[0]?.message ?? '', /shorts pay/);

  const change = matchAlerts({ market: pumped }, { changePct: 10 });
  assert.deepEqual(change.map((a) => a.rule), ['change_pct']);

  const both = matchAlerts({ market: pumped }, { fundingApr: 20, changePct: 10 });
  assert.equal(both.length, 2);

  assert.equal(matchAlerts({ market: calm }, { fundingApr: 20, changePct: 10 }).length, 0);
  // Boundary: exactly at the threshold counts as a match.
  assert.equal(matchAlerts({ market: calm }, { changePct: 1 }).length, 1);

  const wideBook = computeLiquidityMetrics(book([[99, 1]], [[101, 1]]));
  const spread = matchAlerts({ market: calm, liquidity: wideBook }, { spreadBps: 100 });
  assert.deepEqual(spread.map((a) => a.rule), ['spread_bps']);
  assert.equal(matchAlerts({ market: calm }, { spreadBps: 0 }).length, 0);

  assert.equal(hasAlertThresholds({}), false);
  assert.equal(hasAlertThresholds({ changePct: 0 }), true);
  assert.throws(() => validateAlertThresholds({ fundingApr: -5 }), /alert-funding-apr/);
});

test('export format resolution uses --format, then the file extension, then JSONL', () => {
  assert.equal(parseExportFormat('CSV'), 'csv');
  assert.equal(parseExportFormat('ndjson'), 'jsonl');
  assert.equal(parseExportFormat(undefined), undefined);
  assert.throws(() => parseExportFormat('xml'), /Invalid --format/);
  assert.equal(resolveExportFormat('out.csv'), 'csv');
  assert.equal(resolveExportFormat('out.json'), 'json');
  assert.equal(resolveExportFormat('out.jsonl'), 'jsonl');
  assert.equal(resolveExportFormat('out.txt'), 'jsonl');
  assert.equal(resolveExportFormat('out.csv', 'json'), 'json');
});

test('CSV, JSONL, and JSON serialisation escape values and keep column order', () => {
  assert.equal(csvEscape('plain'), 'plain');
  assert.equal(csvEscape('a,b'), '"a,b"');
  assert.equal(csvEscape('say "hi"'), '"say ""hi"""');
  assert.equal(csvEscape(null), '');

  const rows = [
    { coin: 'BTC', note: 'BTC moved -0.01% to $45,633.50', spreadBps: 0.22 },
    { coin: 'ETH', note: 'line\nbreak', spreadBps: null },
  ];
  const csv = toCsv(rows, ['coin', 'note', 'spreadBps']);
  assert.equal(
    csv,
    'coin,note,spreadBps\nBTC,"BTC moved -0.01% to $45,633.50",0.22\nETH,"line\nbreak",\n',
  );

  const jsonl = toJsonl(rows);
  const lines = jsonl.trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[1] ?? ''), rows[1]);
  assert.equal(toJsonl([]), '');

  const json = serialiseExport(rows, 'json', undefined, { count: 2, markets: rows });
  assert.equal(JSON.parse(json).count, 2);
});

test('buildExportRows adds liquidity and alert columns and writes a file', () => {
  const liquidity = computeLiquidityMetrics(book([[99.99, 2], [99, 1]], [[100.01, 1], [101, 1]]));
  const m = market({ coin: 'SOL', markPx: 90, prevDayPx: 100 });
  const row: ScanRow = { market: m, liquidity, alerts: matchAlerts({ market: m, liquidity }, { changePct: 5 }) };
  const exported = buildExportRows([row], true, true, '2026-12-22T09:30:00.000Z');
  assert.equal(exported.length, 1);
  const first = exported[0] ?? {};
  assert.equal(first.coin, 'SOL');
  assert.equal(first.change24hPct, -10);
  assert.equal(first.spreadBps, liquidity.spreadBps);
  assert.equal(first.depthUsd, liquidity.depthUsd);
  assert.equal(first.alerts, 'change_pct');

  const plain = buildExportRows([{ market: m, alerts: [] }], false, false, '2026-12-22T09:30:00.000Z');
  assert.equal('spreadBps' in (plain[0] ?? {}), false);
  assert.equal('alerts' in (plain[0] ?? {}), false);

  const dir = mkdtempSync(join(tmpdir(), 'hl-screener-'));
  const path = writeExportFile(join(dir, 'nested', 'scan.csv'), toCsv(exported));
  const text = readFileSync(path, 'utf8');
  assert.match(text.split('\n')[0] ?? '', /^timestamp,coin,.*spreadBps.*alerts,alertSummary$/);
});

test('formatWatchAlertLine writes JSONL records and escaped CSV rows', () => {
  const record = {
    type: 'alert',
    timestamp: '2026-12-22T09:30:56.701Z',
    network: 'mainnet',
    coin: 'BTC',
    previousPx: 45639.5,
    currentPx: 45633.5,
    movePct: -0.0131,
    volume24hUsd: 3148053949.88,
    openInterestUsd: 2144166735.27,
    webhookMode: 'off',
    summary: 'BTC moved -0.013% to $45,633.50 (24h vol $3.15B)',
  };
  const jsonl = formatWatchAlertLine(record, 'jsonl');
  assert.ok(jsonl.endsWith('\n'));
  assert.equal(JSON.parse(jsonl).coin, 'BTC');

  const csv = formatWatchAlertLine(record, 'csv');
  assert.equal(csv.split('\n')[0]?.split(',').length, WATCH_CSV_COLUMNS.length + 1);
  assert.ok(csv.includes('"BTC moved -0.013% to $45,633.50 (24h vol $3.15B)"'));
});
