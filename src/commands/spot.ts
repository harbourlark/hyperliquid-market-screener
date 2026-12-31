import type { SpotAssetContext, SpotMetaAndAssetContexts, SpotToken } from '@siebly/hyperliquid-api';
import { readBoolFlag, readNumberFlag, readStringFlag } from '../args.js';
import { createRestClient, networkLabel } from '../client.js';
import { parseExportFormat, resolveExportFormat, serialiseExport, writeExportFile } from '../export.js';
import { formatSignedPct, formatUsd } from '../format.js';
import { renderTable } from '../table.js';

export interface SpotMarket {
  pair: string;
  coin: string;
  base: string;
  quote: string;
  tokenId: string;
  fullName: string | null;
  markPx: number;
  midPx: number | null;
  change24hPct: number | null;
  volume24h: number;
  baseVolume24h: number;
  circulatingSupply: number | null;
  totalSupply: number | null;
  circulatingMarketCap: number | null;
}

const sorts = ['volume', 'change', 'gainers', 'losers', 'market-cap'] as const;
type Sort = typeof sorts[number];

function numeric(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function parseSpotMarkets(payload: SpotMetaAndAssetContexts): SpotMarket[] {
  const [meta, contexts] = payload;
  const tokens = new Map<number, SpotToken>(meta.tokens.map((t: SpotToken) => [t.index, t]));
  // Contexts are not guaranteed to follow the order or length of the pair list.
  const byCoin = new Map<string, SpotAssetContext>(contexts.map((c: SpotAssetContext) => [c.coin, c]));
  const markets: SpotMarket[] = [];
  for (const pair of meta.universe) {
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    const ctx = byCoin.get(pair.name);
    if (!base || !quote || !ctx) continue;
    const markPx = numeric(ctx.markPx);
    const volume = numeric(ctx.dayNtlVlm);
    if (markPx === null || markPx <= 0 || volume === null || volume < 0) continue;
    const previous = numeric(ctx.prevDayPx);
    const supply = numeric(ctx.circulatingSupply);
    markets.push({
      pair: base.name + '/' + quote.name,
      coin: pair.name,
      base: base.name,
      quote: quote.name,
      tokenId: base.tokenId,
      fullName: base.fullName,
      markPx,
      midPx: numeric(ctx.midPx),
      change24hPct: previous !== null && previous > 0 ? (markPx / previous - 1) * 100 : null,
      volume24h: volume,
      baseVolume24h: numeric(ctx.dayBaseVlm) ?? 0,
      circulatingSupply: supply,
      totalSupply: numeric(ctx.totalSupply),
      circulatingMarketCap: supply === null ? null : supply * markPx,
    });
  }
  return markets;
}

export interface SpotFilters {
  quote?: string;
  search?: string;
  minVolume: number;
  minChange?: number;
  maxChange?: number;
  includeInactive: boolean;
  sort: string;
}

export function filterSpotMarkets(markets: SpotMarket[], f: SpotFilters): SpotMarket[] {
  if (!(sorts as readonly string[]).includes(f.sort)) {
    throw new Error('--sort must be one of: ' + sorts.join(', ') + '.');
  }
  const search = f.search?.toLowerCase();
  const rank = (m: SpotMarket): number | null => {
    switch (f.sort as Sort) {
      case 'change': return m.change24hPct === null ? null : Math.abs(m.change24hPct);
      case 'gainers': return m.change24hPct;
      case 'losers': return m.change24hPct === null ? null : -m.change24hPct;
      case 'market-cap': return m.circulatingMarketCap;
      default: return m.volume24h;
    }
  };
  return markets.filter((m) => {
    if (f.quote !== undefined && f.quote !== 'all' && m.quote.toUpperCase() !== f.quote.toUpperCase()) return false;
    if (!f.includeInactive && m.volume24h === 0) return false;
    if (m.volume24h < f.minVolume) return false;
    if (f.minChange !== undefined && (m.change24hPct === null || m.change24hPct < f.minChange)) return false;
    if (f.maxChange !== undefined && (m.change24hPct === null || m.change24hPct > f.maxChange)) return false;
    if (search && ![m.pair, m.coin, m.fullName ?? '', m.tokenId].some((s) => s.toLowerCase().includes(search))) return false;
    return true;
  }).sort((a, b) => {
    const x = rank(a), y = rank(b);
    if (x === null && y !== null) return 1;
    if (y === null && x !== null) return -1;
    return (x !== null && y !== null ? y - x : 0) || a.pair.localeCompare(b.pair);
  });
}

function price(value: number): string {
  return Number(value.toPrecision(7)).toLocaleString('en-GB', { maximumSignificantDigits: 7 });
}

function amount(value: number | null): string {
  if (value === null) return 'n/a';
  return value.toLocaleString('en-GB', { notation: 'compact', maximumFractionDigits: 2 });
}

export async function runSpotCommand(flags: Record<string, string | boolean>): Promise<void> {
  const allowed = new Set([
    'testnet', 'json', 'quote', 'search', 'min-volume', 'min-change', 'max-change',
    'include-inactive', 'sort', 'limit', 'out', 'format',
  ]);
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) throw new Error('Unknown option for spot: --' + key);
    if (key === 'testnet' || key === 'json' || key === 'include-inactive') continue;
    if (readStringFlag(flags, key) === undefined) throw new Error('--' + key + ' requires a value.');
  }
  const testnet = readBoolFlag(flags, 'testnet');
  const json = readBoolFlag(flags, 'json');
  const quote = readStringFlag(flags, 'quote') ?? 'USDC';
  const search = readStringFlag(flags, 'search');
  const minVolume = readNumberFlag(flags, 'min-volume', { min: 0 }) ?? 0;
  const minChange = readNumberFlag(flags, 'min-change');
  const maxChange = readNumberFlag(flags, 'max-change');
  if (minChange !== undefined && maxChange !== undefined && minChange > maxChange) {
    throw new Error('--min-change cannot be greater than --max-change.');
  }
  const limit = readNumberFlag(flags, 'limit', { min: 1, max: 5000, integer: true }) ?? 20;
  const sort = readStringFlag(flags, 'sort') ?? 'volume';
  const filters: SpotFilters = {
    quote: quote.toLowerCase() === 'all' ? 'all' : quote,
    search,
    minVolume,
    minChange,
    maxChange,
    includeInactive: readBoolFlag(flags, 'include-inactive'),
    sort,
  };
  filterSpotMarkets([], filters);
  const out = readStringFlag(flags, 'out');
  const format = parseExportFormat(readStringFlag(flags, 'format'));
  if (format && !out) throw new Error('--format requires --out.');

  const payload = await createRestClient(testnet).getSpotAssetContexts();
  const markets = parseSpotMarkets(payload);
  if (filters.quote !== 'all') {
    const quotes = [...new Set(markets.map((m) => m.quote.toUpperCase()))];
    if (!quotes.includes(quote.toUpperCase())) {
      throw new Error('Unknown quote token: ' + quote + '. Available: ' + quotes.join(', ') + ', or all.');
    }
  }
  const selected = filterSpotMarkets(markets, filters);
  const rows = selected.slice(0, limit);
  const report = {
    network: networkLabel(testnet),
    retrievedAt: new Date().toISOString(),
    quote: filters.quote === 'all' ? 'all' : quote.toUpperCase(),
    matchingMarkets: selected.length,
    rows,
  };
  if (out) {
    const saved = writeExportFile(out, serialiseExport(rows as unknown as Record<string, unknown>[], resolveExportFormat(out, format), undefined, report));
    console.error('Saved ' + saved);
  }
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log('Hyperliquid Spot Markets (' + report.network + ', ' + selected.length + ' matching, showing ' + rows.length + ')');
  if (rows.length === 0) {
    console.log('No spot markets matched the selected filters.');
    return;
  }
  console.log(renderTable(rows, [
    { header: 'PAIR', value: (r) => r.pair },
    { header: 'API ID', value: (r) => r.coin },
    { header: 'PRICE', align: 'right', value: (r) => price(r.markPx) },
    { header: '24H CHG', align: 'right', value: (r) => r.change24hPct === null ? 'n/a' : formatSignedPct(r.change24hPct) },
    { header: '24H VOL', align: 'right', value: (r) => quote.toUpperCase() === 'USDC' ? formatUsd(r.volume24h) : amount(r.volume24h) },
    { header: 'CIRCULATING VALUE', align: 'right', value: (r) => amount(r.circulatingMarketCap) },
  ]));
  console.log('Prices, volume and circulating value are expressed in each pair' + "'" + 's quote token.');
}
