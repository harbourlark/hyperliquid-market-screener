import { readBoolFlag, readNumberFlag, readStringFlag } from '../args.js';
import { createRestClient, networkLabel } from '../client.js';
import { formatPrice, formatRatio, formatSignedBps, formatSignedPct, formatUsd } from '../format.js';
import { detectAnomalies, parsePerpMarkets } from '../metrics.js';
import { renderTable } from '../table.js';

export async function runAnomaliesCommand(flags: Record<string, string | boolean>): Promise<void> {
  const testnet = readBoolFlag(flags, 'testnet');
  const json = readBoolFlag(flags, 'json');
  const dex = readStringFlag(flags, 'dex');
  const minOiUsd = readNumberFlag(flags, 'min-oi', { min: 0 }) ?? 100_000;
  const limit = readNumberFlag(flags, 'limit', { min: 1, max: 50, integer: true }) ?? 8;

  const client = createRestClient(testnet);
  const payload = await client.getPerpAssetContexts(dex ? { dex } : undefined);
  const { active } = parsePerpMarkets(payload);
  const report = detectAnomalies(active, { minOiUsd, limit });

  if (json) {
    console.log(
      JSON.stringify(
        {
          network: networkLabel(testnet),
          dex: dex ?? 'primary',
          report,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    'Hyperliquid Market Anomalies (' +
      networkLabel(testnet) +
      ', eligible=' +
      report.eligibleMarkets +
      ' with OI >= ' +
      formatUsd(report.minOiUsd) +
      ')',
  );

  console.log('\nExtreme Annualised Funding Rates');
  console.log(
    renderTable(report.extremeFunding, [
      { header: 'COIN', value: (a) => a.market.coin },
      { header: 'FUNDING APR', align: 'right', value: (a) => formatSignedPct(a.market.annualisedFundingPct) },
      { header: '1H RATE', align: 'right', value: (a) => formatSignedPct(a.market.hourlyFundingRate * 100, 4) },
      { header: 'OPEN INT', align: 'right', value: (a) => formatUsd(a.market.openInterestUsd) },
      { header: '24H VOL', align: 'right', value: (a) => formatUsd(a.market.volume24hUsd) },
      { header: 'SIGNAL', value: (a) => a.reason },
    ]),
  );

  console.log('\nLargest Mark vs Oracle Basis Dislocations');
  console.log(
    renderTable(report.basisDislocations, [
      { header: 'COIN', value: (a) => a.market.coin },
      { header: 'BASIS', align: 'right', value: (a) => formatSignedBps(a.market.basisBps) },
      { header: 'MARK', align: 'right', value: (a) => formatPrice(a.market.markPx) },
      { header: 'ORACLE', align: 'right', value: (a) => formatPrice(a.market.oraclePx) },
      { header: 'OPEN INT', align: 'right', value: (a) => formatUsd(a.market.openInterestUsd) },
      { header: 'SIGNAL', value: (a) => a.reason },
    ]),
  );

  console.log('\nHighest Volume-to-OI Turnover');
  console.log(
    renderTable(report.highTurnover, [
      { header: 'COIN', value: (a) => a.market.coin },
      { header: 'VOL/OI', align: 'right', value: (a) => formatRatio(a.market.turnoverRatio) },
      { header: '24H VOL', align: 'right', value: (a) => formatUsd(a.market.volume24hUsd) },
      { header: 'OPEN INT', align: 'right', value: (a) => formatUsd(a.market.openInterestUsd) },
      { header: '24H CHG', align: 'right', value: (a) => formatSignedPct(a.market.change24hPct) },
      { header: 'SIGNAL', value: (a) => a.reason },
    ]),
  );
}
