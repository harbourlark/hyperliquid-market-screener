import { readBoolFlag, readNumberFlag, readStringFlag } from '../args.js';
import { createRestClient, networkLabel } from '../client.js';
import { formatPrice, formatRatio, formatSignedBps, formatSignedPct, formatUsd } from '../format.js';
import {
  parsePerpMarkets,
  parseSortField,
  screenMarkets,
  validateScanFilters,
  type ScanFilters,
} from '../metrics.js';
import { renderTable } from '../table.js';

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

  const client = createRestClient(testnet);
  const payload = await client.getPerpAssetContexts(dex ? { dex } : undefined);
  const { active } = parsePerpMarkets(payload);
  const matches = screenMarkets(active, filters);

  if (json) {
    console.log(
      JSON.stringify(
        {
          network: networkLabel(testnet),
          dex: dex ?? 'primary',
          filters,
          totalActive: active.length,
          count: matches.length,
          markets: matches,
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
      matches.length +
      '/' +
      active.length +
      ')',
  );

  if (matches.length === 0) {
    console.log('No markets matched the supplied filters.');
    return;
  }

  console.log(
    renderTable(matches, [
      { header: 'COIN', value: (m) => m.coin },
      { header: 'MARK', align: 'right', value: (m) => formatPrice(m.markPx) },
      { header: '24H CHG', align: 'right', value: (m) => formatSignedPct(m.change24hPct) },
      { header: '24H VOL', align: 'right', value: (m) => formatUsd(m.volume24hUsd) },
      { header: 'OPEN INT', align: 'right', value: (m) => formatUsd(m.openInterestUsd) },
      { header: 'FUNDING APR', align: 'right', value: (m) => formatSignedPct(m.annualisedFundingPct) },
      { header: 'BASIS', align: 'right', value: (m) => formatSignedBps(m.basisBps) },
      { header: 'VOL/OI', align: 'right', value: (m) => formatRatio(m.turnoverRatio) },
    ]),
  );
}
