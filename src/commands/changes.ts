import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readBoolFlag, readNumberFlag, readStringFlag } from '../args.js';
import { createRestClient, networkLabel } from '../client.js';
import { parseExportFormat, resolveExportFormat, serialiseExport, writeExportFile } from '../export.js';
import { formatSignedPct, formatUsd } from '../format.js';
import { parsePerpMarkets, type MarketSnapshot } from '../metrics.js';
import { renderTable } from '../table.js';

type Flags = Record<string, string | boolean>;

interface SavedMarket {
  coin: string;
  markPx: number;
  volume24hUsd: number;
  openInterestBase: number;
  openInterestUsd: number;
  annualisedFundingPct: number;
}

export interface SavedSnapshot {
  type: 'hyperliquid-market-screener';
  version: 1;
  capturedAt: string;
  network: 'mainnet' | 'testnet';
  dex: string;
  markets: SavedMarket[];
}

const NUMERIC = ['markPx', 'volume24hUsd', 'openInterestBase', 'openInterestUsd', 'annualisedFundingPct'] as const;
const SORTS = ['price', 'oi', 'volume', 'funding'] as const;
type Sort = (typeof SORTS)[number];

export interface MarketChange {
  [key: string]: string | number | boolean | null;
  coin: string;
  status: 'changed' | 'unchanged' | 'added' | 'removed';
  markPx: number | null;
  priceChangePct: number | null;
  openInterestBaseChangePct: number | null;
  openInterestUsdChange: number | null;
  volume24hUsdChange: number | null;
  fundingAprChangePoints: number | null;
  fundingReversed: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseSnapshot(value: unknown): SavedSnapshot {
  if (
    !isRecord(value) ||
    value['type'] !== 'hyperliquid-market-screener' ||
    value['version'] !== 1 ||
    typeof value['capturedAt'] !== 'string' ||
    !Number.isFinite(Date.parse(value['capturedAt'])) ||
    (value['network'] !== 'mainnet' && value['network'] !== 'testnet') ||
    typeof value['dex'] !== 'string' ||
    !Array.isArray(value['markets'])
  ) {
    throw new Error('Invalid snapshot. Create one with hl-screener snapshot --out <file>.');
  }
  const seen = new Set<string>();
  const markets: SavedMarket[] = value['markets'].map((m: unknown) => {
    if (!isRecord(m) || typeof m['coin'] !== 'string' || !m['coin']) {
      throw new Error('Invalid market in snapshot.');
    }
    for (const key of NUMERIC) {
      if (typeof m[key] !== 'number' || !Number.isFinite(m[key])) {
        throw new Error('Invalid ' + key + ' for ' + m['coin'] + ' in snapshot.');
      }
    }
    if (seen.has(m['coin'])) throw new Error('Duplicate market in snapshot: ' + m['coin']);
    seen.add(m['coin']);
    return {
      coin: m['coin'],
      markPx: m['markPx'] as number,
      volume24hUsd: m['volume24hUsd'] as number,
      openInterestBase: m['openInterestBase'] as number,
      openInterestUsd: m['openInterestUsd'] as number,
      annualisedFundingPct: m['annualisedFundingPct'] as number,
    };
  });
  return {
    type: 'hyperliquid-market-screener',
    version: 1,
    capturedAt: value['capturedAt'],
    network: value['network'],
    dex: value['dex'],
    markets,
  };
}

export function readSnapshot(file: string): SavedSnapshot {
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  return parseSnapshot(value);
}

export function makeSnapshot(
  markets: MarketSnapshot[],
  network: 'mainnet' | 'testnet',
  dex: string,
): SavedSnapshot {
  return parseSnapshot({
    type: 'hyperliquid-market-screener',
    version: 1,
    capturedAt: new Date().toISOString(),
    network,
    dex,
    markets: markets.map((m) => ({
      coin: m.coin,
      markPx: m.markPx,
      volume24hUsd: m.volume24hUsd,
      openInterestBase: m.openInterestBase,
      openInterestUsd: m.openInterestUsd,
      annualisedFundingPct: m.annualisedFundingPct,
    })),
  });
}

function saveSnapshot(file: string, snapshot: SavedSnapshot): void {
  const absolute = resolve(file);
  mkdirSync(dirname(absolute), { recursive: true });
  const temporary = absolute + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' });
    renameSync(temporary, absolute);
  } finally {
    try {
      unlinkSync(temporary);
    } catch (error) {
      if (!isRecord(error) || error['code'] !== 'ENOENT') throw error;
    }
  }
}

function percentage(before: number, after: number): number | null {
  return before === 0 ? null : (after / before - 1) * 100;
}

export function compareSnapshots(
  before: SavedSnapshot,
  after: SavedSnapshot,
  options: { coins?: Set<string>; minVolume?: number; sort?: Sort } = {},
) {
  if (before.network !== after.network || before.dex !== after.dex) {
    throw new Error(
      'Snapshot mismatch: ' + before.network + '/' + before.dex + ' and ' + after.network + '/' + after.dex + '.',
    );
  }
  const oldMarkets = new Map(before.markets.map((m) => [m.coin, m]));
  const newMarkets = new Map(after.markets.map((m) => [m.coin, m]));
  const changes: MarketChange[] = [];
  for (const coin of new Set([...oldMarkets.keys(), ...newMarkets.keys()])) {
    if (options.coins && !options.coins.has(coin)) continue;
    const a = oldMarkets.get(coin);
    const b = newMarkets.get(coin);
    if (Math.max(a?.volume24hUsd ?? 0, b?.volume24hUsd ?? 0) < (options.minVolume ?? 0)) continue;
    if (!a || !b) {
      changes.push({
        coin,
        status: a ? 'removed' : 'added',
        markPx: b?.markPx ?? null,
        priceChangePct: null,
        openInterestBaseChangePct: null,
        openInterestUsdChange: null,
        volume24hUsdChange: null,
        fundingAprChangePoints: null,
        fundingReversed: false,
      });
      continue;
    }
    const changed = NUMERIC.some((key) => a[key] !== b[key]);
    changes.push({
      coin,
      status: changed ? 'changed' : 'unchanged',
      markPx: b.markPx,
      priceChangePct: percentage(a.markPx, b.markPx),
      openInterestBaseChangePct: percentage(a.openInterestBase, b.openInterestBase),
      openInterestUsdChange: b.openInterestUsd - a.openInterestUsd,
      volume24hUsdChange: b.volume24hUsd - a.volume24hUsd,
      fundingAprChangePoints: b.annualisedFundingPct - a.annualisedFundingPct,
      fundingReversed:
        (a.annualisedFundingPct > 0 && b.annualisedFundingPct < 0) ||
        (a.annualisedFundingPct < 0 && b.annualisedFundingPct > 0),
    });
  }
  const sort = options.sort ?? 'oi';
  const score = (c: MarketChange): number => {
    const value =
      sort === 'price'
        ? c.priceChangePct
        : sort === 'oi'
          ? c.openInterestUsdChange
          : sort === 'volume'
            ? c.volume24hUsdChange
            : c.fundingAprChangePoints;
    return Math.abs(value ?? 0);
  };
  changes.sort((a, b) => score(b) - score(a) || a.coin.localeCompare(b.coin));
  const total = (s: SavedSnapshot, key: 'volume24hUsd' | 'openInterestUsd'): number =>
    s.markets.reduce((sum, m) => sum + m[key], 0);
  return {
    network: before.network,
    dex: before.dex,
    from: before.capturedAt,
    to: after.capturedAt,
    elapsedSeconds: (Date.parse(after.capturedAt) - Date.parse(before.capturedAt)) / 1000,
    marketWide: {
      openInterestUsdChange: total(after, 'openInterestUsd') - total(before, 'openInterestUsd'),
      volume24hUsdChange: total(after, 'volume24hUsd') - total(before, 'volume24hUsd'),
      added: after.markets.filter((m) => !oldMarkets.has(m.coin)).map((m) => m.coin),
      removed: before.markets.filter((m) => !newMarkets.has(m.coin)).map((m) => m.coin),
      fundingReversals: changes.filter((c) => c.fundingReversed).map((c) => c.coin),
    },
    changes,
  };
}

function required(flags: Flags, name: string): string {
  const value = readStringFlag(flags, name);
  if (!value) throw new Error('--' + name + ' is required.');
  return value;
}

function allowed(flags: Flags, names: string[]): void {
  for (const [name, value] of Object.entries(flags)) {
    if (!names.includes(name)) throw new Error('Unknown option for this command: --' + name);
    if (value === '') throw new Error('Flag --' + name + ' requires a value.');
  }
}

async function capture(network: 'mainnet' | 'testnet', dex: string): Promise<SavedSnapshot> {
  const client = createRestClient(network === 'testnet');
  const payload = await client.getPerpAssetContexts(dex === 'primary' ? undefined : { dex });
  return makeSnapshot(parsePerpMarkets(payload).active, network, dex);
}

export async function runSnapshotCommand(flags: Flags): Promise<void> {
  allowed(flags, ['out', 'testnet', 'dex', 'json']);
  const file = required(flags, 'out');
  const network = networkLabel(readBoolFlag(flags, 'testnet'));
  const dex = readStringFlag(flags, 'dex') ?? 'primary';
  const json = readBoolFlag(flags, 'json');
  const snapshot = await capture(network, dex);
  saveSnapshot(file, snapshot);
  if (json) console.log(JSON.stringify(snapshot, null, 2));
  else console.log('Saved ' + snapshot.markets.length + ' markets (' + network + ', ' + dex + ') to ' + resolve(file));
}

function isSort(value: string): value is Sort {
  return SORTS.some((s) => s === value);
}

export async function runChangesCommand(flags: Flags): Promise<void> {
  allowed(flags, [
    'before', 'against', 'update', 'coins', 'min-volume', 'sort', 'limit',
    'funding-reversals', 'out', 'format', 'json',
  ]);
  const beforeFile = required(flags, 'before');
  const againstFile = readStringFlag(flags, 'against');
  for (const name of ['against', 'coins', 'sort', 'out', 'format']) {
    if (flags[name] !== undefined) required(flags, name);
  }
  const update = readBoolFlag(flags, 'update');
  const json = readBoolFlag(flags, 'json');
  const reversals = readBoolFlag(flags, 'funding-reversals');
  const minVolume = readNumberFlag(flags, 'min-volume', { min: 0 }) ?? 0;
  const limit = readNumberFlag(flags, 'limit', { min: 1, max: 1000, integer: true }) ?? 20;
  const sort = readStringFlag(flags, 'sort') ?? 'oi';
  if (!isSort(sort)) throw new Error('--sort must be price, oi, volume or funding.');
  if (update && againstFile) throw new Error('--update cannot be combined with --against.');
  const out = readStringFlag(flags, 'out');
  const requestedFormat = parseExportFormat(readStringFlag(flags, 'format'));
  if (requestedFormat && !out) throw new Error('--format requires --out.');
  if (out && [beforeFile, againstFile].some((f) => f && resolve(f) === resolve(out))) {
    throw new Error('--out must not overwrite an input snapshot.');
  }
  const before = readSnapshot(beforeFile);
  const after = againstFile ? readSnapshot(againstFile) : await capture(before.network, before.dex);
  const coinList = readStringFlag(flags, 'coins');
  const options: Parameters<typeof compareSnapshots>[2] = { minVolume, sort };
  if (coinList) {
    const coins = new Set<string>();
    const known = new Set([...before.markets, ...after.markets].map((m) => m.coin));
    for (const raw of coinList.split(',')) {
      const coin = raw.trim();
      if (!coin) throw new Error('--coins contains an empty symbol.');
      const matched = [...known].find((k) => k.toUpperCase() === coin.toUpperCase() ||
        (before.dex !== 'primary' && k.toUpperCase() === (before.dex + ':' + coin).toUpperCase()));
      if (!matched) throw new Error('Unknown coin: ' + coin);
      coins.add(matched);
    }
    options.coins = coins;
  }
  const report = compareSnapshots(before, after, options);
  const filtered = report.changes.filter(
    (c) => c.status !== 'unchanged' && (!reversals || c.fundingReversed),
  );
  const rows = filtered.slice(0, limit);
  const result = { ...report, matchingChanges: filtered.length, changes: rows };
  if (out) {
    const format = resolveExportFormat(out, requestedFormat);
    writeExportFile(out, serialiseExport(rows, format, undefined, result));
  }
  if (update) saveSnapshot(beforeFile, after);

  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log('Hyperliquid market changes (' + before.network + ', ' + before.dex + ')');
  console.log(before.capturedAt + ' to ' + after.capturedAt);
  if (!rows.length) console.log('No matching changes.');
  else {
    const usd = (n: number | null): string => n === null ? '' : (n > 0 ? '+' : '') + formatUsd(n);
    const pct = (n: number | null): string => n === null ? '' : formatSignedPct(n);
    console.log(renderTable(rows, [
      { header: 'COIN', value: (c) => c.coin },
      { header: 'STATUS', value: (c) => c.status },
      { header: 'PRICE CHG', align: 'right', value: (c) => pct(c.priceChangePct) },
      { header: 'OI COIN CHG', align: 'right', value: (c) => pct(c.openInterestBaseChangePct) },
      { header: 'OI USD CHG', align: 'right', value: (c) => usd(c.openInterestUsdChange) },
      { header: '24H VOL CHG', align: 'right', value: (c) => usd(c.volume24hUsdChange) },
      { header: 'FUNDING APR PTS', align: 'right', value: (c) => c.fundingAprChangePoints === null ? '' : c.fundingAprChangePoints.toFixed(2) },
    ]));
  }
  console.log(
    'Added: ' + (report.marketWide.added.join(', ') || 'none') +
    '; removed: ' + (report.marketWide.removed.join(', ') || 'none') +
    '; funding reversals: ' + (report.marketWide.fundingReversals.join(', ') || 'none'),
  );
  if (out) console.log('Exported ' + rows.length + ' changes to ' + resolve(out));
  if (update) console.log('Updated baseline ' + resolve(beforeFile));
}
