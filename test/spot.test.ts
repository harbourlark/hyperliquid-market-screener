import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SpotMetaAndAssetContexts } from '@siebly/hyperliquid-api';
import { filterSpotMarkets, parseSpotMarkets, runSpotCommand } from '../src/commands/spot.js';

test('resolves reordered spot contexts and filters markets', async () => {
  const context = (coin: string, mark: string, prev: string, volume: string) => ({
    coin, markPx: mark, prevDayPx: prev, dayNtlVlm: volume, dayBaseVlm: '1',
    midPx: null, circulatingSupply: '100', totalSupply: '200',
  });
  const token = (index: number, name: string) => ({ index, name, fullName: null, tokenId: 'token-' + index });
  const payload = [
    {
      tokens: [token(0, 'USDC'), token(1, 'HYPE'), token(2, 'PURR'), token(3, 'USDH'), token(4, 'NEW')],
      universe: [
        { index: 107, name: '@107', tokens: [1, 0], isCanonical: false },
        { index: 0, name: 'PURR/USDC', tokens: [2, 0], isCanonical: true },
        { index: 108, name: '@108', tokens: [1, 3], isCanonical: false },
        { index: 109, name: '@109', tokens: [4, 0], isCanonical: false },
      ],
    },
    [
      context('#1', '1', '1', '1'),
      context('@109', '2', '0', '0'),
      context('@108', '21', '20', '900'),
      context('PURR/USDC', '0.09', '0.1', '300'),
      context('@107', '22', '20', '500'),
    ],
  ] as unknown as SpotMetaAndAssetContexts;
  const markets = parseSpotMarkets(payload);
  assert.deepEqual(markets.map((m) => m.pair), ['HYPE/USDC', 'PURR/USDC', 'HYPE/USDH', 'NEW/USDC']);
  assert.equal(markets[0]?.circulatingMarketCap, 2200);
  assert.equal(markets[3]?.change24hPct, null);
  const pairs = (extra: object) => filterSpotMarkets(markets, {
    quote: 'USDC', minVolume: 0, includeInactive: false, sort: 'volume', ...extra,
  }).map((m) => m.coin);
  assert.deepEqual(pairs({}), ['@107', 'PURR/USDC']);
  assert.deepEqual(pairs({ maxChange: -5, sort: 'losers' }), ['PURR/USDC']);
  assert.deepEqual(pairs({ quote: 'all', search: 'hype' }), ['@108', '@107']);
  assert.deepEqual(pairs({ includeInactive: true, sort: 'gainers' }), ['@107', 'PURR/USDC', '@109']);
  await assert.rejects(() => runSpotCommand({ dex: 'xyz' }), /Unknown option for spot/);
  await assert.rejects(() => runSpotCommand({ sort: 'unknown' }), /--sort must be/);
});
