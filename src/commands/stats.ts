import { readBoolFlag, readNumberFlag, readStringFlag } from '../args.js';
import { createRestClient, networkLabel } from '../client.js';
import { formatPrice, formatSignedBps, formatSignedPct, formatUsd } from '../format.js';
import { parsePerpMarkets, summariseMarketStats } from '../metrics.js';
import { renderTable } from '../table.js';

export async function runStatsCommand(flags: Record<string, string | boolean>): Promise<void> {
  const testnet = readBoolFlag(flags, 'testnet');
  const json = readBoolFlag(flags, 'json');
  const dex = readStringFlag(flags, 'dex');
  const top = readNumberFlag(flags, 'top', { min: 1, max: 50, integer: true }) ?? 5;

  const client = createRestClient(testnet);
  const payload = await client.getPerpAssetContexts(dex ? { dex } : undefined);
  const { active, totalMarkets, delistedMarkets } = parsePerpMarkets(payload);
  const summary = summariseMarketStats(active, totalMarkets, delistedMarkets, top);

  if (json) {
    console.log(
      JSON.stringify(
        {
          network: networkLabel(testnet),
          dex: dex ?? 'primary',
          summary,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    'Hyperliquid Perpetuals Overview (' +
      networkLabel(testnet) +
      (dex ? ', dex=' + dex : '') +
      ')',
  );
  console.log('Active markets:    ' + summary.activeMarkets + ' (' + summary.delistedMarkets + ' delisted, ' + summary.totalMarkets + ' total)');
  console.log('24h volume:        ' + formatUsd(summary.totalVolume24hUsd));
  console.log('Open interest:     ' + formatUsd(summary.totalOpenInterestUsd));
  console.log(
    'Median funding:    ' +
      formatSignedPct(summary.medianAnnualisedFundingPct, 2) +
      ' APR (' +
      formatSignedPct(summary.medianHourlyFundingRate * 100, 4) +
      '/hr)',
  );
  if (summary.highestFunding) {
    console.log(
      'Highest funding:   ' +
        summary.highestFunding.coin +
        ' ' +
        formatSignedPct(summary.highestFunding.annualisedFundingPct, 2) +
        ' APR',
    );
  }
  if (summary.lowestFunding) {
    console.log(
      'Lowest funding:    ' +
        summary.lowestFunding.coin +
        ' ' +
        formatSignedPct(summary.lowestFunding.annualisedFundingPct, 2) +
        ' APR',
    );
  }

  console.log('\nTop ' + top + ' by 24h Volume');
  console.log(
    renderTable(summary.topVolume, [
      { header: 'COIN', value: (m) => m.coin },
      { header: 'MARK', align: 'right', value: (m) => formatPrice(m.markPx) },
      { header: '24H CHG', align: 'right', value: (m) => formatSignedPct(m.change24hPct) },
      { header: '24H VOL', align: 'right', value: (m) => formatUsd(m.volume24hUsd) },
      { header: 'OPEN INT', align: 'right', value: (m) => formatUsd(m.openInterestUsd) },
      { header: 'FUNDING APR', align: 'right', value: (m) => formatSignedPct(m.annualisedFundingPct) },
      { header: 'BASIS', align: 'right', value: (m) => formatSignedBps(m.basisBps) },
    ]),
  );

  console.log('\nTop ' + top + ' Gainers (24h)');
  console.log(
    renderTable(summary.topGainers, [
      { header: 'COIN', value: (m) => m.coin },
      { header: 'MARK', align: 'right', value: (m) => formatPrice(m.markPx) },
      { header: '24H CHG', align: 'right', value: (m) => formatSignedPct(m.change24hPct) },
      { header: '24H VOL', align: 'right', value: (m) => formatUsd(m.volume24hUsd) },
      { header: 'OPEN INT', align: 'right', value: (m) => formatUsd(m.openInterestUsd) },
      { header: 'FUNDING APR', align: 'right', value: (m) => formatSignedPct(m.annualisedFundingPct) },
    ]),
  );

  console.log('\nTop ' + top + ' Losers (24h)');
  console.log(
    renderTable(summary.topLosers, [
      { header: 'COIN', value: (m) => m.coin },
      { header: 'MARK', align: 'right', value: (m) => formatPrice(m.markPx) },
      { header: '24H CHG', align: 'right', value: (m) => formatSignedPct(m.change24hPct) },
      { header: '24H VOL', align: 'right', value: (m) => formatUsd(m.volume24hUsd) },
      { header: 'OPEN INT', align: 'right', value: (m) => formatUsd(m.openInterestUsd) },
      { header: 'FUNDING APR', align: 'right', value: (m) => formatSignedPct(m.annualisedFundingPct) },
    ]),
  );
}
