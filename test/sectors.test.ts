import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PerpMetaAndAssetContexts } from '@siebly/hyperliquid-api';
import { collectSectors, crossListedMarkets, filterSectorMarkets, summariseSectors } from '../src/commands/sectors.js';

function payload(coin: string, mark: number, volume: number): PerpMetaAndAssetContexts {
  return [
    { universe: [{ name: coin, maxLeverage: 10, szDecimals: 2, marginTableId: 10 }] },
    [{
      markPx: String(mark), oraclePx: String(mark), midPx: String(mark), prevDayPx: '100',
      dayNtlVlm: String(volume), dayBaseVlm: '1', openInterest: '10',
      funding: '0.00001', premium: '0', impactPxs: null,
    }],
  ] as unknown as PerpMetaAndAssetContexts;
}

test('collects, filters and compares sectors across perpetual DEXs', async () => {
  const client = {
    getPerpDexs: async () => [null, { name: 'xyz' }, { name: 'io' }, { name: 'failed' }],
    getPerpCategories: async () => [['xyz:TSLA', 'Equities'], ['io:TSLA', 'stocks'], ['xyz:GOLD', 'commodities']],
    getConcisePerpAnnotations: async () => [['xyz:TSLA', { category: 'stocks', displayName: 'Tesla', keywords: ['electric vehicles'] }]],
    getPerpAssetContexts: async (params?: { dex?: string }) => {
      if (!params?.dex) return payload('BTC', 100, 1000);
      if (params.dex === 'xyz') {
        const a = payload('xyz:TSLA', 110, 300);
        const b = payload('xyz:GOLD', 90, 100);
        a[0].universe.push(...b[0].universe);
        a[1].push(...b[1]);
        return a;
      }
      if (params.dex === 'io') return payload('io:TSLA', 100, 200);
      throw new Error('unavailable');
    },
  } as unknown as Parameters<typeof collectSectors>[0];

  const data = await collectSectors(client);
  assert.equal(data.markets.length, 4);
  assert.deepEqual(data.errors, [{ dex: 'failed', error: 'unavailable' }]);
  assert.equal(data.markets.find((m) => m.coin === 'BTC')?.sector, 'crypto');

  const stocks = filterSectorMarkets(data.markets, { sectors: ['stocks'], minVolume: 0, sort: 'volume' });
  assert.deepEqual(stocks.map((m) => m.coin), ['xyz:TSLA', 'io:TSLA']);
  const search = filterSectorMarkets(data.markets, { search: 'electric', minVolume: 0, sort: 'oi' });
  assert.deepEqual(search.map((m) => m.coin), ['xyz:TSLA']);

  const summary = summariseSectors(data.markets);
  assert.equal(summary[0]?.sector, 'crypto');
  const stockSummary = summary.find((s) => s.sector === 'stocks');
  assert.equal(stockSummary?.volume24hUsd, 500);
  assert.ok(Math.abs((stockSummary?.volumeWeightedChange24hPct ?? 0) - 6) < 0.000001);

  const cross = crossListedMarkets(data.markets);
  assert.equal(cross.length, 1);
  assert.equal(cross[0]?.lowestMarket, 'io:TSLA');
  assert.ok(Math.abs((cross[0]?.differencePct ?? 0) - 10) < 0.000001);

  const single = await collectSectors(client, 'main');
  assert.deepEqual(single.markets.map((m) => m.coin), ['BTC']);
  await assert.rejects(() => collectSectors(client, 'missing'), /Unknown perpetual DEX/);
});
