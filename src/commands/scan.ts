import { readBoolFlag, readNumberFlag, readStringFlag } from '../args.js';
import {
  hasAlertThresholds,
  matchAlerts,
  validateAlertThresholds,
  type AlertThresholds,
  type ScreenAlert,
} from '../alerts.js';
import { createRestClient, networkLabel } from '../client.js';
import {
  parseExportFormat,
  resolveExportFormat,
  serialiseExport,
  writeExportFile,
  type ExportRow,
} from '../export.js';
import { formatPrice, formatRatio, formatSignedBps, formatSignedPct, formatUsd } from '../format.js';
import {
  BOOK_SORT_FIELDS,
  parsePerpMarkets,
  parseSortField,
  screenMarkets,
  validateScanFilters,
  type MarketSnapshot,
  type ScanFilters,
} from '../metrics.js';
import {
  DEFAULT_DEPTH_BAND_BPS,
  computeLiquidityMetrics,
  fetchOrderBooks,
  passesLiquidityFilters,
  validateLiquidityFilters,
  type LiquidityFilters,
  type LiquidityMetrics,
} from '../orderbook.js';
import { renderTable, type ColumnDef } from '../table.js';

export interface ScanRow {
  market: MarketSnapshot;
  liquidity?: LiquidityMetrics;
  alerts: ScreenAlert[];
}

/** Maximum candidate markets whose L2 books are fetched in one scan. */
export const MAX_BOOK_LIMIT = 100;

function formatBps(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'n/a';
  }
  return value.toFixed(decimals);
}

function formatImbalance(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'n/a';
  }
  return (value > 0 ? '+' : '') + value.toFixed(2);
}

export function buildExportRows(rows: ScanRow[], withBook: boolean, withAlerts: boolean, timestamp: string): ExportRow[] {
  return rows.map((row) => {
    const m = row.market;
    const out: ExportRow = {
      timestamp,
      coin: m.coin,
      markPx: m.markPx,
      change24hPct: Number(m.change24hPct.toFixed(4)),
      volume24hUsd: Number(m.volume24hUsd.toFixed(2)),
      openInterestUsd: Number(m.openInterestUsd.toFixed(2)),
      annualisedFundingPct: Number(m.annualisedFundingPct.toFixed(4)),
      basisBps: Number(m.basisBps.toFixed(4)),
      turnoverRatio: Number(m.turnoverRatio.toFixed(4)),
    };
    if (withBook) {
      const l = row.liquidity;
      out.spreadBps = l?.spreadBps ?? null;
      out.topDepthUsd = l?.topDepthUsd ?? null;
      out.bidDepthUsd = l?.bidDepthUsd ?? null;
      out.askDepthUsd = l?.askDepthUsd ?? null;
      out.depthUsd = l?.depthUsd ?? null;
      out.depthBandBps = l?.depthBandBps ?? null;
      out.imbalance = l?.imbalance ?? null;
    }
    if (withAlerts) {
      out.alerts = row.alerts.map((a) => a.rule).join('|');
      out.alertSummary = row.alerts.map((a) => a.message).join('; ');
    }
    return out;
  });
}

export async function runScanCommand(flags: Record<string, string | boolean>): Promise<void> {
  const testnet = readBoolFlag(flags, 'testnet');
  const json = readBoolFlag(flags, 'json');
  const dex = readStringFlag(flags, 'dex');

  const filters: ScanFilters = {
    minVolume: readNumberFlag(flags, 'min-volume', { min: 0 }),
    minOi: readNumberFlag(flags, 'min-oi', { min: 0 }),
    minChange: readNumberFlag(flags, 'min-change'),
    maxChange: readNumberFlag(flags, 'max-change'),
    minFunding: readNumberFlag(flags, 'min-funding'),
    maxFunding: readNumberFlag(flags, 'max-funding'),
    minBasis: readNumberFlag(flags, 'min-basis', { min: 0 }),
    sort: parseSortField(readStringFlag(flags, 'sort')),
    limit: readNumberFlag(flags, 'limit', { min: 1, max: 250, integer: true }) ?? 20,
  };
  validateScanFilters(filters);

  const liquidityFilters: LiquidityFilters = {
    maxSpreadBps: readNumberFlag(flags, 'max-spread-bps', { min: 0 }),
    minDepthUsd: readNumberFlag(flags, 'min-depth-usd', { min: 0 }),
  };
  validateLiquidityFilters(liquidityFilters);

  const thresholds: AlertThresholds = {
    fundingApr: readNumberFlag(flags, 'alert-funding-apr', { min: 0 }),
    changePct: readNumberFlag(flags, 'alert-change-pct', { min: 0 }),
    spreadBps: readNumberFlag(flags, 'alert-spread-bps', { min: 0 }),
  };
  validateAlertThresholds(thresholds);
  const alertsOn = hasAlertThresholds(thresholds);

  const depthBandBps = readNumberFlag(flags, 'depth-bps', { min: 0.1, max: 5000 });
  const bookLimitFlag = readNumberFlag(flags, 'book-limit', { min: 1, max: MAX_BOOK_LIMIT, integer: true });
  const bookSort = (BOOK_SORT_FIELDS as readonly string[]).includes(filters.sort ?? 'volume');
  const withBook =
    readBoolFlag(flags, 'book') ||
    liquidityFilters.maxSpreadBps !== undefined ||
    liquidityFilters.minDepthUsd !== undefined ||
    thresholds.spreadBps !== undefined ||
    depthBandBps !== undefined ||
    bookLimitFlag !== undefined ||
    bookSort;

  if (bookSort && !withBook) {
    throw new Error('--sort ' + filters.sort + ' requires L2 book enrichment.');
  }

  const outFile = readStringFlag(flags, 'out');
  const formatFlag = parseExportFormat(readStringFlag(flags, 'format'));
  if (formatFlag && !outFile) {
    throw new Error('--format requires --out <file>.');
  }

  const limit = filters.limit ?? 20;
  const band = depthBandBps ?? DEFAULT_DEPTH_BAND_BPS;
  const needsWiderPool =
    liquidityFilters.maxSpreadBps !== undefined || liquidityFilters.minDepthUsd !== undefined || alertsOn;
  const defaultBookLimit = needsWiderPool ? Math.min(MAX_BOOK_LIMIT, Math.max(limit * 3, 30)) : limit;
  const bookLimit = withBook ? Math.min(MAX_BOOK_LIMIT, Math.max(bookLimitFlag ?? defaultBookLimit, 1)) : 0;

  const client = createRestClient(testnet);
  const payload = await client.getPerpAssetContexts(dex ? { dex } : undefined);
  const { active } = parsePerpMarkets(payload);

  // Rank every market that passes the snapshot filters, then trim to the candidate pool.
  const ranked = screenMarkets(active, { ...filters, limit: Math.max(active.length, 1) });
  const poolSize = withBook ? Math.max(bookLimit, limit) : alertsOn ? ranked.length : limit;
  const candidates = ranked.slice(0, poolSize);

  let rows: ScanRow[] = candidates.map((market) => ({ market, alerts: [] }));
  let bookErrors = 0;

  if (withBook && candidates.length > 0) {
    const { books, errors } = await fetchOrderBooks(
      client,
      candidates.map((m) => m.coin),
    );
    bookErrors = errors.size;
    rows = rows.map((row) => ({
      ...row,
      liquidity: computeLiquidityMetrics(books.get(row.market.coin) ?? null, band),
    }));
    rows = rows.filter((row) => passesLiquidityFilters(row.liquidity, liquidityFilters));
  }

  if (alertsOn) {
    rows = rows
      .map((row) => ({ ...row, alerts: matchAlerts(row, thresholds) }))
      .filter((row) => row.alerts.length > 0);
  }

  if (filters.sort === 'spread') {
    rows = [...rows].sort((a, b) => {
      const sa = a.liquidity?.spreadBps ?? Number.POSITIVE_INFINITY;
      const sb = b.liquidity?.spreadBps ?? Number.POSITIVE_INFINITY;
      return sa - sb;
    });
  } else if (filters.sort === 'depth') {
    rows = [...rows].sort((a, b) => (b.liquidity?.depthUsd ?? -1) - (a.liquidity?.depthUsd ?? -1));
  }

  rows = rows.slice(0, limit);
  const timestamp = new Date().toISOString();

  let exportPath: string | undefined;
  let exportFormat: string | undefined;
  if (outFile) {
    const format = resolveExportFormat(outFile, formatFlag);
    const exportRows = buildExportRows(rows, withBook, alertsOn, timestamp);
    const document = {
      timestamp,
      network: networkLabel(testnet),
      dex: dex ?? 'primary',
      filters,
      liquidityFilters: withBook ? { ...liquidityFilters, depthBandBps: band } : undefined,
      alertThresholds: alertsOn ? thresholds : undefined,
      count: rows.length,
      markets: rows.map((row, i) => ({ ...exportRows[i], alerts: alertsOn ? row.alerts : undefined })),
    };
    exportPath = writeExportFile(outFile, serialiseExport(exportRows, format, undefined, document));
    exportFormat = format;
  }

  if (json) {
    console.log(
      JSON.stringify(
        {
          network: networkLabel(testnet),
          dex: dex ?? 'primary',
          filters,
          totalActive: active.length,
          count: rows.length,
          markets: withBook || alertsOn
            ? rows.map((row) => ({
                ...row.market,
                ...(withBook ? { liquidity: row.liquidity ?? null } : {}),
                ...(alertsOn ? { alerts: row.alerts } : {}),
              }))
            : rows.map((row) => row.market),
          ...(withBook
            ? {
                liquidity: {
                  depthBandBps: band,
                  candidatesChecked: candidates.length,
                  bookErrors,
                },
              }
            : {}),
          ...(alertsOn ? { alertThresholds: thresholds } : {}),
          ...(exportPath ? { export: { path: exportPath, format: exportFormat, rows: rows.length } } : {}),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    'Hyperliquid Perpetuals Scan (' +
      networkLabel(testnet) +
      ', sort=' +
      filters.sort +
      ', matches=' +
      rows.length +
      '/' +
      active.length +
      (withBook ? ', books=' + candidates.length : '') +
      ')',
  );

  if (rows.length === 0) {
    console.log(alertsOn ? 'No markets triggered the alert thresholds.' : 'No markets matched the supplied filters.');
  } else {
    const columns: ColumnDef<ScanRow>[] = [
      { header: 'COIN', value: (r) => r.market.coin },
      { header: 'MARK', align: 'right', value: (r) => formatPrice(r.market.markPx) },
      { header: '24H CHG', align: 'right', value: (r) => formatSignedPct(r.market.change24hPct) },
      { header: '24H VOL', align: 'right', value: (r) => formatUsd(r.market.volume24hUsd) },
      { header: 'OPEN INT', align: 'right', value: (r) => formatUsd(r.market.openInterestUsd) },
      { header: 'FUNDING APR', align: 'right', value: (r) => formatSignedPct(r.market.annualisedFundingPct) },
      { header: 'BASIS', align: 'right', value: (r) => formatSignedBps(r.market.basisBps) },
      { header: 'VOL/OI', align: 'right', value: (r) => formatRatio(r.market.turnoverRatio) },
    ];
    if (withBook) {
      columns.push(
        { header: 'SPREAD', align: 'right', value: (r) => formatBps(r.liquidity?.spreadBps) + (r.liquidity?.spreadBps != null ? ' bps' : '') },
        { header: 'TOP DEPTH', align: 'right', value: (r) => (r.liquidity ? formatUsd(r.liquidity.topDepthUsd) : 'n/a') },
        {
          header: 'DEPTH ' + band + 'BPS',
          align: 'right',
          value: (r) => (r.liquidity ? formatUsd(r.liquidity.depthUsd) + (r.liquidity.bandTruncated ? '*' : '') : 'n/a'),
        },
        { header: 'IMBAL', align: 'right', value: (r) => formatImbalance(r.liquidity?.imbalance) },
      );
    }
    if (alertsOn) {
      columns.push({ header: 'ALERT', value: (r) => r.alerts.map((a) => a.message).join('; ') });
    }
    console.log(renderTable(rows, columns));

    if (withBook && rows.some((r) => r.liquidity?.bandTruncated)) {
      console.log('* Depth may be understated: the 20 returned book levels end inside the ' + band + ' bps band.');
    }
    if (withBook) {
      console.log('IMBAL ranges from -1 (ask heavy) to +1 (bid heavy) within ' + band + ' bps of the book mid.');
    }
  }

  if (exportPath) {
    console.log('Wrote ' + rows.length + ' rows to ' + outFile + ' (' + exportFormat + ').');
  }
}
