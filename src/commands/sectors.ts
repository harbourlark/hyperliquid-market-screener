import type { PerpCategory, PerpConciseAnnotationInfo, RestClient } from '@siebly/hyperliquid-api';
import { readBoolFlag, readNumberFlag, readStringFlag } from '../args.js';
import { createRestClient, networkLabel } from '../client.js';
import { formatPrice, formatSignedPct, formatUsd } from '../format.js';
import { parsePerpMarkets, type MarketSnapshot } from '../metrics.js';
import { renderTable } from '../table.js';
import { parseExportFormat, resolveExportFormat, serialiseExport, writeExportFile } from '../export.js';

export interface SectorMarket extends MarketSnapshot {
  dex: string;
  sector: string;
  ticker: string;
  displayName: string;
  keywords: string[];
}

export interface SectorSummary {
  sector: string;
  markets: number;
  dexes: string[];
  volume24hUsd: number;
  openInterestUsd: number;
  advancers: number;
  decliners: number;
  unchanged: number;
  volumeWeightedChange24hPct: number | null;
  leadingMarket: string | null;
}

export function normaliseSector(value: string): string {
  const v = value.trim().toLowerCase();
  if (['stock', 'stocks', 'equity', 'equities'].includes(v)) return 'stocks';
  if (['commodity', 'commodities'].includes(v)) return 'commodities';
  if (['index', 'indices'].includes(v)) return 'indices';
  if (['fx', 'forex'].includes(v)) return 'fx';
  return v || 'uncategorised';
}

type SectorClient = Pick<RestClient, 'getPerpDexs' | 'getPerpCategories' | 'getConcisePerpAnnotations' | 'getPerpAssetContexts'>;

export async function collectSectors(client: SectorClient, selectedDex?: string) {
  const [dexList, categories, annotations] = await Promise.all([
    client.getPerpDexs(),
    client.getPerpCategories(),
    client.getConcisePerpAnnotations(),
  ]);
  const available = ['primary', ...dexList.flatMap((d) => d ? [d.name] : [])];
  let dexes = available;
  if (selectedDex !== undefined) {
    const selected = selectedDex === 'main' ? 'primary' : selectedDex;
    if (!available.includes(selected)) throw new Error('Unknown perpetual DEX: ' + selectedDex + '. Available: ' + available.join(', '));
    dexes = [selected];
  }
  const categoryByCoin = new Map<string, string>(categories.map(([coin, category]: PerpCategory) => [coin, normaliseSector(category)]));
  const annotationByCoin = new Map<string, PerpConciseAnnotationInfo>(annotations);
  const markets: SectorMarket[] = [];
  const errors: Array<{ dex: string; error: string }> = [];
  for (const dex of new Set(dexes)) {
    try {
      const payload = await client.getPerpAssetContexts(dex === 'primary' ? undefined : { dex });
      for (const market of parsePerpMarkets(payload).active) {
        const annotation = annotationByCoin.get(market.coin);
        const colon = market.coin.indexOf(':');
        const ticker = colon < 0 ? market.coin : market.coin.slice(colon + 1);
        const sector = categoryByCoin.get(market.coin)
          ?? (annotation ? normaliseSector(annotation.category) : dex === 'primary' ? 'crypto' : 'uncategorised');
        markets.push({
          ...market,
          dex,
          sector,
          ticker,
          displayName: annotation?.displayName ?? ticker,
          keywords: annotation?.keywords ?? [],
        });
      }
    } catch (error) {
      errors.push({ dex, error: error instanceof Error ? error.message : String(error) });
    }
  }
  if (dexes.length > 0 && errors.length === dexes.length) {
    throw new Error('Could not read any perpetual DEX: ' + errors.map((e) => e.dex + ': ' + e.error).join('; '));
  }
  return { markets, errors };
}

export function summariseSectors(markets: SectorMarket[]): SectorSummary[] {
  const groups = new Map<string, SectorMarket[]>();
  for (const m of markets) {
    const group = groups.get(m.sector) ?? [];
    group.push(m);
    groups.set(m.sector, group);
  }
  return [...groups].map(([sector, rows]) => {
    const sorted = [...rows].sort((a, b) => b.volume24hUsd - a.volume24hUsd);
    const volume = rows.reduce((sum, r) => sum + r.volume24hUsd, 0);
    return {
      sector,
      markets: rows.length,
      dexes: [...new Set(rows.map((r) => r.dex))].sort(),
      volume24hUsd: volume,
      openInterestUsd: rows.reduce((sum, r) => sum + r.openInterestUsd, 0),
      advancers: rows.filter((r) => r.change24hPct > 0).length,
      decliners: rows.filter((r) => r.change24hPct < 0).length,
      unchanged: rows.filter((r) => r.change24hPct === 0).length,
      volumeWeightedChange24hPct: volume > 0 ? rows.reduce((sum, r) => sum + r.change24hPct * r.volume24hUsd, 0) / volume : null,
      leadingMarket: sorted[0]?.coin ?? null,
    };
  }).sort((a, b) => b.volume24hUsd - a.volume24hUsd || a.sector.localeCompare(b.sector));
}

export function crossListedMarkets(markets: SectorMarket[]) {
  const groups = new Map<string, SectorMarket[]>();
  for (const m of markets) {
    const key = m.sector + ':' + m.ticker.toUpperCase();
    const group = groups.get(key) ?? [];
    group.push(m);
    groups.set(key, group);
  }
  const result = [];
  for (const rows of groups.values()) {
    if (new Set(rows.map((r) => r.dex)).size < 2) continue;
    const sorted = [...rows].sort((a, b) => a.markPx - b.markPx);
    const low = sorted[0]!;
    const high = sorted[sorted.length - 1]!;
    result.push({
      ticker: low.ticker.toUpperCase(),
      sector: low.sector,
      markets: [...rows].sort((a, b) => b.volume24hUsd - a.volume24hUsd).map((r) => r.coin),
      lowestMarket: low.coin,
      lowestPrice: low.markPx,
      highestMarket: high.coin,
      highestPrice: high.markPx,
      differencePct: (high.markPx / low.markPx - 1) * 100,
      volume24hUsd: rows.reduce((sum, r) => sum + r.volume24hUsd, 0),
    });
  }
  return result.sort((a, b) => b.volume24hUsd - a.volume24hUsd || a.ticker.localeCompare(b.ticker));
}

export function filterSectorMarkets(markets: SectorMarket[], options: {
  sectors?: string[];
  search?: string;
  minVolume: number;
  sort: string;
}): SectorMarket[] {
  const sorts = ['volume', 'oi', 'gainers', 'losers', 'funding'];
  if (!sorts.includes(options.sort)) throw new Error('--sort must be one of: ' + sorts.join(', '));
  const search = options.search?.toLowerCase();
  const rank = (m: SectorMarket): number => {
    switch (options.sort) {
      case 'oi': return m.openInterestUsd;
      case 'gainers': return m.change24hPct;
      case 'losers': return -m.change24hPct;
      case 'funding': return Math.abs(m.annualisedFundingPct);
      default: return m.volume24hUsd;
    }
  };
  return markets.filter((m) =>
    (!options.sectors || options.sectors.includes(m.sector)) &&
    m.volume24hUsd >= options.minVolume &&
    (!search || [m.coin, m.ticker, m.displayName, ...m.keywords].some((s) => s.toLowerCase().includes(search)))
  ).sort((a, b) => rank(b) - rank(a) || a.coin.localeCompare(b.coin));
}

export async function runSectorsCommand(flags: Record<string, string | boolean>): Promise<void> {
  const allowed = new Set(['testnet', 'json', 'dex', 'sector', 'search', 'min-volume', 'sort', 'limit', 'view', 'out', 'format']);
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) throw new Error('Unknown option for sectors: --' + key);
  }
  const testnet = readBoolFlag(flags, 'testnet');
  const json = readBoolFlag(flags, 'json');
  const dex = readStringFlag(flags, 'dex');
  const sectorText = readStringFlag(flags, 'sector');
  let sectors: string[] | undefined;
  if (flags.sector !== undefined) {
    if (!sectorText) throw new Error('--sector requires one or more comma-separated sectors.');
    sectors = sectorText.split(',').map(normaliseSector);
    if (sectorText.split(',').some((s) => !s.trim())) throw new Error('--sector contains an empty sector.');
  }
  const search = readStringFlag(flags, 'search');
  const minVolume = readNumberFlag(flags, 'min-volume', { min: 0 }) ?? 0;
  const limit = readNumberFlag(flags, 'limit', { min: 1, max: 5000, integer: true }) ?? 20;
  const sort = readStringFlag(flags, 'sort') ?? 'volume';
  const view = readStringFlag(flags, 'view') ?? (sectors || search ? 'markets' : 'summary');
  if (!['summary', 'markets', 'cross-listed'].includes(view)) throw new Error('--view must be summary, markets or cross-listed.');
  if (view !== 'markets' && flags.sort !== undefined) throw new Error('--sort is available only for the markets view.');
  filterSectorMarkets([], { minVolume, sort });
  const out = readStringFlag(flags, 'out');
  const format = parseExportFormat(readStringFlag(flags, 'format'));
  if (flags.out !== undefined && !out) throw new Error('--out requires a file path.');
  if (flags.format !== undefined && !out) throw new Error('--format requires --out.');

  const data = await collectSectors(createRestClient(testnet), dex);
  const selected = filterSectorMarkets(data.markets, { sectors, search, minVolume, sort });
  const allRows: object[] = view === 'summary' ? summariseSectors(selected)
    : view === 'cross-listed' ? crossListedMarkets(selected)
    : selected;
  const rows = allRows.slice(0, limit);
  const report = {
    network: networkLabel(testnet),
    retrievedAt: new Date().toISOString(),
    dex: dex ?? 'all',
    view,
    matchingMarkets: selected.length,
    totalRows: allRows.length,
    rows,
    errors: data.errors,
  };
  if (out) {
    const saved = writeExportFile(out, serialiseExport(rows as Record<string, unknown>[], resolveExportFormat(out, format), undefined, report));
    console.error('Saved ' + saved);
  }
  for (const e of data.errors) {
    console.error('Warning: could not read ' + e.dex + ': ' + e.error);
  }
  if (data.errors.length) process.exitCode = 2;
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (rows.length === 0) {
    console.log('No markets matched the selected sectors and filters.');
    return;
  }
  console.log('Hyperliquid sectors (' + report.network + ', ' + selected.length + ' matching markets)');
  if (view === 'summary') {
    console.log(renderTable(rows as SectorSummary[], [
      { header: 'SECTOR', value: (r) => r.sector },
      { header: 'MARKETS', align: 'right', value: (r) => String(r.markets) },
      { header: '24H VOL', align: 'right', value: (r) => formatUsd(r.volume24hUsd) },
      { header: 'OPEN INT', align: 'right', value: (r) => formatUsd(r.openInterestUsd) },
      { header: '24H CHG', align: 'right', value: (r) => r.volumeWeightedChange24hPct === null ? 'n/a' : formatSignedPct(r.volumeWeightedChange24hPct) },
      { header: 'UP/DOWN', align: 'right', value: (r) => r.advancers + '/' + r.decliners },
      { header: 'LEADING MARKET', value: (r) => r.leadingMarket ?? '' },
    ]));
  } else if (view === 'cross-listed') {
    console.log(renderTable(rows as ReturnType<typeof crossListedMarkets>, [
      { header: 'TICKER', value: (r) => r.ticker },
      { header: 'SECTOR', value: (r) => r.sector },
      { header: 'LOWEST', value: (r) => r.lowestMarket + ' ' + formatPrice(r.lowestPrice) },
      { header: 'HIGHEST', value: (r) => r.highestMarket + ' ' + formatPrice(r.highestPrice) },
      { header: 'DIFF', align: 'right', value: (r) => formatSignedPct(r.differencePct) },
      { header: '24H VOL', align: 'right', value: (r) => formatUsd(r.volume24hUsd) },
    ]));
  } else {
    console.log(renderTable(rows as SectorMarket[], [
      { header: 'COIN', value: (r) => r.coin },
      { header: 'SECTOR', value: (r) => r.sector },
      { header: 'MARK', align: 'right', value: (r) => formatPrice(r.markPx) },
      { header: '24H CHG', align: 'right', value: (r) => formatSignedPct(r.change24hPct) },
      { header: '24H VOL', align: 'right', value: (r) => formatUsd(r.volume24hUsd) },
      { header: 'OPEN INT', align: 'right', value: (r) => formatUsd(r.openInterestUsd) },
      { header: 'FUNDING APR', align: 'right', value: (r) => formatSignedPct(r.annualisedFundingPct) },
    ]));
  }
}
