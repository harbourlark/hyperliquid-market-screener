import { appendFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetTickersParamsV5,
} from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient } from '@siebly/htx-api';

let hyperliquidTestnet = false;
const EXCHANGES = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'kucoin',
  'gateio',
  'coinbase',
  'kraken',
  'htx',
] as const;
type Exchange = (typeof EXCHANGES)[number];
type Numeric = string | number | null | undefined;

interface Ticker {
  asset: string;
  exchange: Exchange;
  symbol: string;
  quote: 'USD' | 'USDC' | 'USDT';
  market: 'spot' | 'perpetual';
  price: number;
  change24hPercent: number | null;
  high24h: number | null;
  low24h: number | null;
  volume24h: number | null;
  quoteVolume24h: number | null;
  bid: number | null;
  ask: number | null;
  spread: number | null;
  spreadBps: number | null;
  rangePositionPercent: number | null;
}

interface RawTicker {
  symbol: string;
  price: Numeric;
  change?: Numeric;
  open?: Numeric;
  high?: Numeric;
  low?: Numeric;
  volume?: Numeric;
  quoteVolume?: Numeric;
  bid?: Numeric;
  ask?: Numeric;
}

function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function extraNumber(record: object, key: string): number | null {
  const entry = Object.entries(record).find(([name]) => name === key);
  const value: unknown = entry?.[1];
  return typeof value === 'string' || typeof value === 'number'
    ? num(value)
    : null;
}

function times(value: Numeric, factor: number): number | null {
  const n = num(value);
  return n === null ? null : n * factor;
}

function check(ok: boolean, message: unknown): void {
  if (!ok)
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
}

const kraken = new KrakenClient();
let krakenPairs: Promise<Record<string, SpotAssetPair>> | undefined;

function getKrakenPairs() {
  if (!krakenPairs) {
    krakenPairs = kraken
      .getAssetPairs()
      .then((res) => {
        check(!res.error?.length, res.error);
        return res.result;
      })
      .catch((error: unknown) => {
        krakenPairs = undefined;
        throw error;
      });
  }
  return krakenPairs;
}

function krakenAsset(asset: string): string {
  if (asset === 'BTC') return 'XBT';
  if (asset === 'DOGE') return 'XDG';
  return asset;
}

// Most exchanges return all requested tickers in one request.
async function requestTickers(
  exchange: Exchange,
  assets: string[],
): Promise<Map<string, RawTicker>> {
  const wanted = new Map<string, string>();
  const symbolFor = (asset: string): string => {
    switch (exchange) {
      case 'hyperliquid':
        return asset;
      case 'okx':
      case 'kucoin':
        return asset + '-USDT';
      case 'gateio':
        return asset + '_USDT';
      case 'coinbase':
        return asset + '-USD';
      case 'kraken':
        return krakenAsset(asset) + '/USD';
      case 'htx':
        return asset.toLowerCase() + 'usdt';
      default:
        return asset + 'USDT';
    }
  };
  for (const asset of assets) wanted.set(symbolFor(asset), asset);

  const result = new Map<string, RawTicker>();
  const add = (symbol: string, raw: Omit<RawTicker, 'symbol'>) => {
    const asset = wanted.get(symbol);
    if (asset !== undefined) result.set(asset, { symbol, ...raw });
  };

  switch (exchange) {
    case 'hyperliquid': {
      const [meta, contexts]: PerpMetaAndAssetContexts =
        await new HyperliquidClient({
          testnet: hyperliquidTestnet,
        }).getPerpAssetContexts();
      const hl = new HyperliquidClient({ testnet: hyperliquidTestnet });
      const books = new Map<string, { bid: Numeric; ask: Numeric }>();
      await Promise.all(
        assets
          .filter((a) =>
            meta.universe.some((m) => m.name === a && !m.isDelisted),
          )
          .map(async (a) => {
            try {
              const book = await deadline(hl.getOrderBook({ coin: a }), 5000);
              books.set(a, {
                bid: book.levels[0]?.[0]?.px,
                ask: book.levels[1]?.[0]?.px,
              });
            } catch {
              // Keep the ticker if its optional order book request fails.
            }
          }),
      );
      meta.universe.forEach((asset, i) => {
        const c = contexts[i];
        if (!c || asset.isDelisted) return;
        const price = c.midPx ?? c.markPx;
        add(asset.name, {
          price,
          open: c.prevDayPx,
          volume: c.dayBaseVlm,
          bid: books.get(asset.name)?.bid,
          ask: books.get(asset.name)?.ask,
          quoteVolume: c.dayNtlVlm,
        });
      });
      break;
    }
    case 'binance': {
      const tickers = await new BinanceClient().get24hrChangeStatistics({
        type: 'FULL',
      });
      for (const t of tickers) {
        if (!('priceChangePercent' in t)) continue;
        add(t.symbol, {
          price: t.lastPrice,
          bid: extraNumber(t, 'bidPrice'),
          ask: extraNumber(t, 'askPrice'),
          change: t.priceChangePercent,
          high: t.highPrice,
          low: t.lowPrice,
          volume: t.volume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case 'bybit': {
      const params: GetTickersParamsV5<'spot'> = { category: 'spot' };
      const res = await new BybitClient().getTickers(params);
      check(res.retCode === 0, res.retMsg);
      for (const t of res.result.list) {
        add(t.symbol, {
          price: t.lastPrice,
          bid: extraNumber(t, 'bid1Price'),
          ask: extraNumber(t, 'ask1Price'),
          change: times(t.price24hPcnt, 100),
          high: t.highPrice24h,
          low: t.lowPrice24h,
          volume: t.volume24h,
          quoteVolume: t.turnover24h,
        });
      }
      break;
    }
    case 'okx': {
      const tickers = await new OkxClient().getTickers({ instType: 'SPOT' });
      for (const t of tickers) {
        add(t.instId, {
          price: t.last,
          bid: extraNumber(t, 'bidPx'),
          ask: extraNumber(t, 'askPx'),
          open: t.open24h,
          high: t.high24h,
          low: t.low24h,
          volume: t.vol24h,
          quoteVolume: t.volCcy24h,
        });
      }
      break;
    }
    case 'bitget': {
      const res = await new BitgetClient().getSpotTicker();
      check(res.code === '00000', res.msg);
      for (const t of res.data) {
        add(t.symbol, {
          price: t.lastPr,
          bid: extraNumber(t, 'bidPr'),
          ask: extraNumber(t, 'askPr'),
          open: t.open,
          high: t.high24h,
          low: t.low24h,
          volume: t.baseVolume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case 'kucoin': {
      const res = await new KucoinClient().getTickers();
      check(res.code === '200000', res.code);
      for (const t of res.data.ticker) {
        add(t.symbol, {
          price: t.last,
          bid: extraNumber(t, 'buy'),
          ask: extraNumber(t, 'sell'),
          change: times(t.changeRate, 100),
          high: t.high,
          low: t.low,
          volume: t.vol,
          quoteVolume: t.volValue,
        });
      }
      break;
    }
    case 'gateio': {
      const tickers = await new GateClient().getSpotTicker();
      for (const t of tickers) {
        add(t.currency_pair, {
          price: t.last,
          bid: extraNumber(t, 'highest_bid'),
          ask: extraNumber(t, 'lowest_ask'),
          change: t.change_percentage,
          high: t.high_24h,
          low: t.low_24h,
          volume: t.base_volume,
          quoteVolume: t.quote_volume,
        });
      }
      break;
    }
    case 'coinbase': {
      const params: GetAdvTradePublicProductsRequest = {
        product_type: 'SPOT',
        product_ids: [...wanted.keys()],
      };
      const res = await new CoinbaseClient().getPublicProducts(params);
      for (const t of res.products) {
        if (t.quote_currency_id !== 'USD') continue;
        add(t.product_id, {
          price: t.price,
          change: t.price_percentage_change_24h,
          high: extraNumber(t, 'high_24h'),
          low: extraNumber(t, 'low_24h'),
          volume: t.volume_24h,
          quoteVolume: t.approximate_quote_24h_volume,
        });
      }
      break;
    }
    case 'kraken': {
      const [pairs, res] = await Promise.all([
        getKrakenPairs(),
        kraken.getTicker(),
      ]);
      check(!res.error?.length, res.error);
      for (const [key, t] of Object.entries(res.result)) {
        const pair = pairs[key];
        if (!pair?.wsname || !wanted.has(pair.wsname)) continue;
        const asset = wanted.get(pair.wsname);
        if (asset === undefined) continue;
        // Kraken's opening price is the start of the current UTC day,
        // so the Spot ticker does not provide a rolling 24-hour change.
        result.set(asset, {
          symbol: key,
          bid: t.b[0],
          ask: t.a[0],
          price: t.c[0],
          high: t.h[1],
          low: t.l[1],
          volume: t.v[1],
          quoteVolume:
            num(t.v[1]) !== null && num(t.p[1]) !== null
              ? Number(t.v[1]) * Number(t.p[1])
              : null,
        });
      }
      break;
    }
    case 'htx': {
      const res = await new HtxClient().getTickers();
      check(res.status === 'ok', res.status);
      for (const t of res.data) {
        add(t.symbol, {
          price: t.close,
          open: t.open,
          high: t.high,
          low: t.low,
          volume: t.amount,
          quoteVolume: t.vol,
          bid: extraNumber(t, 'bid'),
          ask: extraNumber(t, 'ask'),
        });
      }
      break;
    }
  }
  if (exchange === 'coinbase') {
    const client = new CoinbaseClient();
    await Promise.all(
      [...result.values()].map(async (t) => {
        try {
          const book = await deadline(
            client.getPublicProductBook({ product_id: t.symbol, limit: 1 }),
            5000,
          );
          t.bid = book.pricebook.bids?.[0]?.price;
          t.ask = book.pricebook.asks?.[0]?.price;
        } catch {
          // Keep the ticker if its optional order book request fails.
        }
      }),
    );
  }
  return result;
}

async function fetchTickers(exchange: Exchange, assets: string[]) {
  const raw = await requestTickers(exchange, assets);
  const tickers: Ticker[] = [];
  const missing: string[] = [];
  for (const asset of assets) {
    const t = raw.get(asset);
    const price = num(t?.price);
    if (!t || price === null || price <= 0) {
      missing.push(asset);
      continue;
    }
    const open = num(t.open);
    const change =
      t.change !== undefined
        ? num(t.change)
        : open !== null && open > 0
          ? ((price - open) / open) * 100
          : null;
    const rawBid = num(t.bid);
    const rawAsk = num(t.ask);
    const bid = rawBid !== null && rawBid > 0 ? rawBid : null;
    const ask = rawAsk !== null && rawAsk > 0 ? rawAsk : null;
    const high = num(t.high);
    const low = num(t.low);
    const spread = bid !== null && ask !== null ? ask - bid : null;
    tickers.push({
      bid,
      ask,
      spread,
      spreadBps:
        spread !== null && bid !== null && ask !== null
          ? (spread / ((bid + ask) / 2)) * 10000
          : null,
      rangePositionPercent:
        high !== null && low !== null && high > low
          ? Math.max(0, Math.min(100, ((price - low) / (high - low)) * 100))
          : null,

      asset,
      exchange,
      symbol: t.symbol,
      quote:
        exchange === 'hyperliquid'
          ? 'USDC'
          : exchange === 'coinbase' || exchange === 'kraken'
            ? 'USD'
            : 'USDT',
      market: exchange === 'hyperliquid' ? 'perpetual' : 'spot',
      price,
      change24hPercent: change,
      high24h: num(t.high),
      low24h: num(t.low),
      volume24h: num(t.volume),
      quoteVolume24h: num(t.quoteVolume),
    });
  }
  return { tickers, missing };
}

const SORTS = ['order', 'change', 'volume', 'spread', 'exchange'] as const;
type Sort = (typeof SORTS)[number];

interface Query {
  assets: string[];
  exchanges: Exchange[];
  sort: Sort;
  maxSpreadBps: number | null;
  quote: 'USD' | 'USDC' | 'USDT' | null;
}

interface ExchangeResult {
  exchange: Exchange;
  fetchedAt: string | null;
  cache: 'fresh' | 'cached' | 'stale' | 'unavailable';
  tickers: Ticker[];
  missing: string[];
  error: string | null;
}

interface Summary {
  asset: string;
  quote: Ticker['quote'];
  exchanges: number;
  medianPrice: number;
  lowestPrice: number;
  highestPrice: number;
  dispersionBps: number;
  tightestSpreadExchange: Exchange | null;
}

interface Snapshot {
  generatedAt: string;
  network: 'mainnet' | 'testnet';
  partial: boolean;
  tickers: Ticker[];
  summaries: Summary[];
  exchanges: Omit<ExchangeResult, 'tickers'>[];
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function list(value: string, label: string): string[] {
  const parts = value.split(',').map((p) => p.trim());
  if (parts.some((p) => p === '')) throw new Error('Empty value in ' + label);
  return unique(parts);
}

function integer(
  value: string,
  label: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(n) || n < min || n > max)
    throw new Error(label + ' must be an integer from ' + min + ' to ' + max);
  return n;
}

interface QueryInput {
  assets?: string | undefined;
  exchanges?: string | undefined;
  sort?: string | undefined;
  maxSpreadBps?: string | undefined;
  quote?: string | undefined;
}

function parseQuery(input: QueryInput, testnet = false): Query {
  const assets = unique(
    list(input.assets ?? 'BTC,ETH,SOL', 'assets').map((a) => {
      if (!/^[A-Za-z0-9]{1,20}$/.test(a))
        throw new Error('Invalid asset: ' + a);
      return a.toUpperCase();
    }),
  );
  if (assets.length > 10) throw new Error('Request at most 10 assets');
  const exchanges = list(
    input.exchanges ?? (testnet ? 'hyperliquid' : EXCHANGES.join(',')),
    'exchanges',
  ).map((name): Exchange => {
    const found = EXCHANGES.find((e) => e === name.toLowerCase());
    if (!found) throw new Error('Unknown exchange: ' + name);
    if (testnet && found !== 'hyperliquid')
      throw new Error('Testnet mode supports only Hyperliquid');
    return found;
  });
  const sortValue = input.sort ?? 'order';
  const sort = SORTS.find((s) => s === sortValue);
  if (!sort) throw new Error('sort must be one of ' + SORTS.join(', '));
  let maxSpreadBps: number | null = null;
  if (input.maxSpreadBps !== undefined) {
    const n = Number(input.maxSpreadBps);
    if (!/^\d+(\.\d+)?$/.test(input.maxSpreadBps) || !Number.isFinite(n))
      throw new Error('maxSpreadBps must be a non-negative number');
    maxSpreadBps = n;
  }
  let quote: Query['quote'] = null;
  if (input.quote !== undefined) {
    const q = input.quote.toUpperCase();
    if (q !== 'USD' && q !== 'USDC' && q !== 'USDT')
      throw new Error('quote must be USD, USDC or USDT');
    quote = q;
  }
  return { assets, exchanges, sort, maxSpreadBps, quote };
}

async function deadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Exchange request timed out')),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type Loader = typeof fetchTickers;

function setNetwork(testnet: boolean): void {
  hyperliquidTestnet = testnet;
}

interface CacheEntry {
  time: number;
  data: Awaited<ReturnType<Loader>>;
}

interface CacheOptions {
  ttlMs?: number;
  staleMs?: number;
  timeoutMs?: number;
  testnet?: boolean;
  load?: Loader;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const right = sorted[mid];
  if (right === undefined) throw new Error('Cannot calculate an empty median');
  if (sorted.length % 2 === 1) return right;
  return ((sorted[mid - 1] ?? right) + right) / 2;
}

function summarise(tickers: Ticker[]): Summary[] {
  const groups = new Map<string, Ticker[]>();
  for (const t of tickers) {
    const key = t.asset + ':' + t.quote;
    const group = groups.get(key);
    if (group) group.push(t);
    else groups.set(key, [t]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0];
    if (!first) throw new Error('Empty ticker group');
    const prices = group.map((t) => t.price);
    const middle = median(prices);
    const lowest = Math.min(...prices);
    const highest = Math.max(...prices);
    const quoted = group
      .filter((t) => t.spreadBps !== null && t.spreadBps >= 0)
      .sort((a, b) => (a.spreadBps ?? 0) - (b.spreadBps ?? 0));
    return {
      asset: first.asset,
      quote: first.quote,
      exchanges: group.length,
      medianPrice: middle,
      lowestPrice: lowest,
      highestPrice: highest,
      dispersionBps: ((highest - lowest) / middle) * 10000,
      tightestSpreadExchange: quoted[0]?.exchange ?? null,
    };
  });
}

function sortTickers(tickers: Ticker[], query: Query): Ticker[] {
  const position = (t: Ticker): number =>
    query.assets.indexOf(t.asset) * EXCHANGES.length +
    query.exchanges.indexOf(t.exchange);
  const descending = (a: number | null, b: number | null): number => {
    if (a === null) return b === null ? 0 : 1;
    if (b === null) return -1;
    return b - a;
  };
  return [...tickers].sort((a, b) => {
    let result = 0;
    if (query.sort === 'change')
      result = descending(a.change24hPercent, b.change24hPercent);
    if (query.sort === 'volume') {
      // Volumes in different quote currencies are kept in separate groups.
      result =
        a.quote.localeCompare(b.quote) ||
        descending(a.quoteVolume24h, b.quoteVolume24h);
    }
    if (query.sort === 'spread') {
      if (a.spreadBps === null) result = b.spreadBps === null ? 0 : 1;
      else if (b.spreadBps === null) result = -1;
      else result = a.spreadBps - b.spreadBps;
    }
    if (query.sort === 'exchange')
      result = a.exchange.localeCompare(b.exchange);
    return result || position(a) - position(b);
  });
}

function createTickerService(options: CacheOptions = {}) {
  const ttl = options.ttlMs ?? 5000;
  const staleLimit = options.staleMs ?? 60000;
  const timeout = options.timeoutMs ?? 15000;
  const testnet = options.testnet ?? false;
  const load = options.load ?? fetchTickers;
  const cache = new Map<string, CacheEntry>();
  const pending = new Map<string, Promise<CacheEntry>>();
  const failures = new Map<string, { time: number; error: string }>();

  function trim<T>(map: Map<string, T>): void {
    while (map.size > 200) {
      const first = map.keys().next().value;
      if (first === undefined) break;
      map.delete(first);
    }
  }

  function fallback(
    exchange: Exchange,
    assets: string[],
    entry: CacheEntry | undefined,
    error: string,
  ): ExchangeResult {
    if (entry && Date.now() - entry.time <= staleLimit) {
      return {
        exchange,
        fetchedAt: new Date(entry.time).toISOString(),
        cache: 'stale',
        tickers: entry.data.tickers,
        missing: entry.data.missing,
        error,
      };
    }
    return {
      exchange,
      fetchedAt: null,
      cache: 'unavailable',
      tickers: [],
      missing: assets,
      error,
    };
  }

  async function getExchange(
    exchange: Exchange,
    assets: string[],
  ): Promise<ExchangeResult> {
    const ordered = [...assets].sort();
    const key = exchange + ':' + ordered.join(',');
    const entry = cache.get(key);
    if (entry && Date.now() - entry.time < ttl)
      return {
        exchange,
        fetchedAt: new Date(entry.time).toISOString(),
        cache: 'cached',
        tickers: entry.data.tickers,
        missing: entry.data.missing,
        error: null,
      };
    const failure = failures.get(key);
    if (failure && Date.now() - failure.time < ttl)
      return fallback(exchange, assets, entry, failure.error);

    try {
      let request = pending.get(key);
      if (!request) {
        if (pending.size >= 40)
          throw new Error('Too many concurrent exchange requests');
        request = deadline(
          Promise.resolve().then(() => load(exchange, ordered)),
          timeout,
        )
          .then((data) => {
            const value = { time: Date.now(), data };
            cache.delete(key);
            cache.set(key, value);
            trim(cache);
            failures.delete(key);
            return value;
          })
          .catch((error: unknown) => {
            failures.delete(key);
            failures.set(key, { time: Date.now(), error: message(error) });
            trim(failures);
            throw error;
          })
          .finally(() => {
            pending.delete(key);
          });
        pending.set(key, request);
      }
      const value = await request;
      return {
        exchange,
        fetchedAt: new Date(value.time).toISOString(),
        cache: 'fresh',
        tickers: value.data.tickers,
        missing: value.data.missing,
        error: null,
      };
    } catch (error) {
      return fallback(exchange, assets, cache.get(key), message(error));
    }
  }

  async function snapshot(query: Query): Promise<Snapshot> {
    const results = await Promise.all(
      query.exchanges.map((exchange) => getExchange(exchange, query.assets)),
    );
    const tickers = results
      .flatMap((r) => r.tickers)
      .filter(
        (t) =>
          (query.quote === null || t.quote === query.quote) &&
          (query.maxSpreadBps === null ||
            (t.spreadBps !== null &&
              t.spreadBps >= 0 &&
              t.spreadBps <= query.maxSpreadBps)),
      );
    const current = new Set(
      results
        .filter((r) => r.cache === 'fresh' || r.cache === 'cached')
        .flatMap((r) => r.tickers),
    );
    return {
      generatedAt: new Date().toISOString(),
      network: testnet ? 'testnet' : 'mainnet',
      partial: results.some((r) => r.error !== null || r.missing.length > 0),
      tickers: sortTickers(tickers, query),
      summaries: summarise(tickers.filter((t) => current.has(t))),
      exchanges: results.map((r) => ({
        exchange: r.exchange,
        fetchedAt: r.fetchedAt,
        cache: r.cache,
        missing: r.missing,
        error: r.error,
      })),
    };
  }
  return { snapshot };
}

type TickerService = ReturnType<typeof createTickerService>;

function safeCell(value: string | number | boolean | null): string {
  if (value === null) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r\n]/.test(text))
    text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

function csv(snapshot: Snapshot): string {
  const fields = [
    'asset',
    'exchange',
    'symbol',
    'market',
    'quote',
    'price',
    'bid',
    'ask',
    'spread',
    'spreadBps',
    'change24hPercent',
    'high24h',
    'low24h',
    'rangePositionPercent',
    'volume24h',
    'quoteVolume24h',
  ] as const;
  const rows = [fields.join(',') + ',fetchedAt,stale'];
  for (const t of snapshot.tickers) {
    const status = snapshot.exchanges.find((e) => e.exchange === t.exchange);
    rows.push(
      [
        ...fields.map((f) => safeCell(t[f])),
        safeCell(status?.fetchedAt ?? null),
        safeCell(status?.cache === 'stale'),
      ].join(','),
    );
  }
  return rows.join('\r\n') + '\r\n';
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function display(value: number | null, digits = 2): string {
  if (value === null) return 'n/a';
  return value.toLocaleString('en-GB', { maximumFractionDigits: digits });
}

function table(snapshot: Snapshot): string {
  return [
    'Asset  Exchange     Quote  Price        Bid          Ask          Spread bps  Change %',
    ...snapshot.tickers.map((t) => {
      const stale =
        snapshot.exchanges.find((e) => e.exchange === t.exchange)?.cache ===
        'stale';
      return (
        [
          t.asset.padEnd(6),
          t.exchange.padEnd(12),
          t.quote.padEnd(6),
          display(t.price, 8).padStart(12),
          display(t.bid, 8).padStart(12),
          display(t.ask, 8).padStart(12),
          display(t.spreadBps).padStart(11),
          display(t.change24hPercent).padStart(9),
        ].join(' ') + (stale ? ' (stale)' : '')
      );
    }),
  ].join('\n');
}

function dashboard(snapshot: Snapshot): string {
  const rows = snapshot.tickers
    .map((t) => {
      const state = snapshot.exchanges.find(
        (e) => e.exchange === t.exchange,
      )?.cache;
      return (
        '<tr>' +
        [
          t.asset,
          t.exchange,
          t.quote,
          display(t.price, 8),
          display(t.bid, 8),
          display(t.ask, 8),
          display(t.spreadBps),
          display(t.change24hPercent),
          state === 'stale' ? 'Stale' : 'Current',
        ]
          .map((v) => '<td>' + escapeHtml(v) + '</td>')
          .join('') +
        '</tr>'
      );
    })
    .join('');
  const warnings = snapshot.exchanges
    .filter((e) => e.error !== null || e.missing.length > 0)
    .map(
      (e) =>
        '<li>' +
        escapeHtml(
          e.exchange + ': ' + (e.error ?? 'Missing ' + e.missing.join(', ')),
        ) +
        '</li>',
    )
    .join('');
  return (
    '<!DOCTYPE html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="refresh" content="10"><title>Crypto tickers</title>' +
    '<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#222}table{border-collapse:collapse;width:100%}th,td{padding:.5rem;border-bottom:1px solid #ddd;text-align:right}th:nth-child(-n+2),td:nth-child(-n+2){text-align:left}.wrap{overflow:auto}</style>' +
    '</head><body><h1>Crypto tickers</h1><p>Generated ' +
    escapeHtml(snapshot.generatedAt) +
    ' (' +
    snapshot.network +
    '). This page refreshes every 10 seconds.</p>' +
    '<nav><a href="/?assets=BTC">Bitcoin</a> | <a href="/?assets=ETH">Ethereum</a> | ' +
    '<a href="/?sort=spread">Narrowest spreads</a> | <a href="/?sort=change">Largest changes</a> | ' +
    '<a href="/">Default tickers</a></nav><br><div class="wrap"><table><thead><tr>' +
    [
      'Asset',
      'Exchange',
      'Quote',
      'Price',
      'Bid',
      'Ask',
      'Spread (bps)',
      'Change (%)',
      'Status',
    ]
      .map((h) => '<th>' + h + '</th>')
      .join('') +
    '</tr></thead><tbody>' +
    rows +
    '</tbody></table></div>' +
    (warnings ? '<h2>Data notices</h2><ul>' + warnings + '</ul>' : '') +
    '</body></html>'
  );
}

function queryFromUrl(url: URL, testnet: boolean): Query {
  const allowed = ['assets', 'exchanges', 'sort', 'maxSpreadBps', 'quote'];
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key))
      throw new Error('Unknown query parameter: ' + key);
    if (url.searchParams.getAll(key).length > 1)
      throw new Error('Repeated query parameter: ' + key);
  }
  const get = (key: string): string | undefined =>
    url.searchParams.get(key) ?? undefined;
  return parseQuery(
    {
      assets: get('assets'),
      exchanges: get('exchanges'),
      sort: get('sort'),
      maxSpreadBps: get('maxSpreadBps'),
      quote: get('quote'),
    },
    testnet,
  );
}

function createTickerServer(
  service: TickerService,
  options: { testnet?: boolean; streamMs?: number; maxStreams?: number } = {},
) {
  const streams = new Set<ServerResponse>();
  const cleanups = new Set<() => void>();
  const server = createServer(async (req, res) => {
    const head = req.method === 'HEAD';
    const send = (
      status: number,
      body: string,
      type = 'application/json; charset=utf-8',
      headers: Record<string, string> = {},
    ): void => {
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        ...headers,
      });
      res.end(head ? undefined : body);
    };
    if (req.method !== 'GET' && !head) {
      send(405, JSON.stringify({ error: 'Use GET or HEAD' }), undefined, {
        Allow: 'GET, HEAD',
      });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const routes = [
      '/',
      '/api/tickers',
      '/api/tickers.csv',
      '/api/stream',
      '/api/exchanges',
      '/health',
      '/openapi.json',
    ];
    if (!routes.includes(url.pathname)) {
      send(404, JSON.stringify({ error: 'Not found' }));
      return;
    }
    if (url.pathname === '/health') {
      send(200, JSON.stringify({ status: 'ok' }));
      return;
    }
    if (url.pathname === '/api/exchanges') {
      send(
        200,
        JSON.stringify({
          exchanges: options.testnet ? ['hyperliquid'] : EXCHANGES,
          network: options.testnet ? 'testnet' : 'mainnet',
        }),
      );
      return;
    }
    if (url.pathname === '/openapi.json') {
      send(200, JSON.stringify(openApi));
      return;
    }
    let query: Query;
    try {
      query = queryFromUrl(url, options.testnet ?? false);
    } catch (error) {
      send(400, JSON.stringify({ error: message(error) }));
      return;
    }

    try {
      if (url.pathname === '/api/stream') {
        if (head) {
          send(200, '', 'text/event-stream; charset=utf-8');
          return;
        }
        if (streams.size >= (options.maxStreams ?? 20)) {
          send(503, JSON.stringify({ error: 'Too many stream connections' }));
          return;
        }
        streams.add(res);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
        });
        res.write('retry: 5000\n\n');
        let closed = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let sequence = 0;
        const cleanup = (): void => {
          if (closed) return;
          closed = true;
          if (timer !== undefined) clearTimeout(timer);
          streams.delete(res);
          cleanups.delete(cleanup);
          res.end();
        };
        cleanups.add(cleanup);
        res.on('close', cleanup);
        const interval = options.streamMs ?? 5000;
        const tick = async (): Promise<void> => {
          if (closed) return;
          try {
            const data = await service.snapshot(query);
            if (closed) return;
            sequence++;
            const ok = res.write(
              'id: ' +
                sequence +
                '\nevent: tickers\ndata: ' +
                JSON.stringify(data) +
                '\n\n',
            );
            if (!ok && res.writableLength > 1024 * 1024) {
              cleanup();
              return;
            }
          } catch (error) {
            if (!closed)
              res.write(
                'event: error\ndata: ' +
                  JSON.stringify({ error: message(error) }) +
                  '\n\n',
              );
          }
          if (!closed) timer = setTimeout(() => void tick(), interval);
        };
        void tick();
        return;
      }

      const data = await service.snapshot(query);
      let body: string;
      let type: string;
      let status = 200;
      if (url.pathname === '/') {
        body = dashboard(data);
        type = 'text/html; charset=utf-8';
      } else if (url.pathname === '/api/tickers.csv') {
        body = csv(data);
        type = 'text/csv; charset=utf-8';
      } else {
        body = JSON.stringify(data);
        type = 'application/json; charset=utf-8';
      }
      if (data.exchanges.every((e) => e.cache === 'unavailable')) status = 503;
      // The response timestamp changes even when the underlying data does not.
      const etagSource =
        url.pathname === '/api/tickers'
          ? JSON.stringify({
              ...data,
              generatedAt: null,
              exchanges: data.exchanges.map((e) => ({
                ...e,
                cache: e.cache === 'cached' ? 'fresh' : e.cache,
              })),
            })
          : body;
      const etag =
        'W/"' +
        createHash('sha256').update(etagSource).digest('base64url') +
        '"';
      if (status === 200 && req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
        res.end();
        return;
      }
      send(status, body, type, { ETag: etag });
    } catch (error) {
      if (!res.headersSent)
        send(500, JSON.stringify({ error: message(error) }));
      else res.end();
    }
  });

  const close = async (): Promise<void> => {
    for (const cleanup of [...cleanups]) cleanup();
    await new Promise<void>((done, reject) => {
      server.close((error) => (error ? reject(error) : done()));
      server.closeIdleConnections();
    });
  };
  return { server, close };
}

const openParameters = [
  {
    name: 'assets',
    description: 'Comma-separated assets, up to 10. Default: BTC,ETH,SOL',
    schema: { type: 'string' },
  },
  {
    name: 'exchanges',
    description: 'Comma-separated exchange names: ' + EXCHANGES.join(', '),
    schema: { type: 'string' },
  },
  {
    name: 'sort',
    description: 'Ticker sort order',
    schema: { type: 'string', enum: SORTS },
  },
  {
    name: 'maxSpreadBps',
    description: 'Maximum bid and ask spread in basis points',
    schema: { type: 'number', minimum: 0 },
  },
  {
    name: 'quote',
    description: 'Filter by quote currency',
    schema: { type: 'string', enum: ['USD', 'USDC', 'USDT'] },
  },
].map((p) => ({ ...p, in: 'query', required: false }));

const openApi = {
  openapi: '3.1.0',
  info: { title: 'Crypto Ticker API', version: '1.0.0' },
  paths: Object.fromEntries(
    [
      ['/api/tickers', 'Normalised crypto tickers', 'application/json'],
      ['/api/tickers.csv', 'Crypto tickers as CSV', 'text/csv'],
      ['/api/stream', 'Periodic crypto ticker stream', 'text/event-stream'],
    ].map(([path, summary, type]) => [
      path,
      {
        get: {
          summary,
          parameters: openParameters,
          responses: {
            '200': {
              description: 'Ticker data',
              content: { [String(type)]: { schema: {} } },
            },
            '400': { description: 'Invalid query' },
            '503': { description: 'Data unavailable or stream limit reached' },
          },
        },
      },
    ]),
  ),
};

const help = [
  'Usage: node crypto-ticker-api.mts [snapshot|watch|serve] [options]',
  '',
  '  --assets BTC,ETH       Comma-separated assets (default BTC,ETH,SOL)',
  '  --exchanges LIST       Comma-separated exchanges: ' + EXCHANGES.join(','),
  '  --sort ORDER           order, change, volume, spread or exchange',
  '  --quote CURRENCY       USD, USDC or USDT',
  '  --max-spread BPS       Maximum spread in basis points',
  '  --format FORMAT        table, json or csv (default table)',
  '  --out FILE             Append JSON lines for watch, or append a snapshot',
  '  --interval SECONDS     Refresh interval, 2 to 3600 (default 5)',
  '  --count NUMBER         Number of watch snapshots, 0 means unlimited',
  '  --cache SECONDS        Cache lifetime, 0 to 3600 (default 5)',
  '  --port NUMBER          Local server port (default 8787)',
  '  --testnet              Use Hyperliquid Testnet only',
  '  --help                 Show this help',
].join('\n');

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      assets: { type: 'string' },
      exchanges: { type: 'string' },
      sort: { type: 'string' },
      quote: { type: 'string' },
      'max-spread': { type: 'string' },
      format: { type: 'string' },
      out: { type: 'string' },
      interval: { type: 'string' },
      count: { type: 'string' },
      cache: { type: 'string' },
      port: { type: 'string' },
      testnet: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(help);
    return;
  }
  const command = positionals[0] ?? 'snapshot';
  if (
    positionals.length > 1 ||
    !['snapshot', 'watch', 'serve'].includes(command)
  )
    throw new Error('Unknown command. Use --help for usage.');
  const allowed: Record<string, string[]> = {
    snapshot: [
      'assets',
      'exchanges',
      'sort',
      'quote',
      'max-spread',
      'format',
      'out',
      'testnet',
    ],
    watch: [
      'assets',
      'exchanges',
      'sort',
      'quote',
      'max-spread',
      'format',
      'out',
      'interval',
      'count',
      'testnet',
    ],
    serve: ['interval', 'cache', 'port', 'testnet'],
  };
  for (const key of Object.keys(values))
    if (!allowed[command]?.includes(key))
      throw new Error('--' + key + ' is not available for ' + command);

  const testnet = values.testnet ?? false;
  setNetwork(testnet);
  const query = parseQuery(
    {
      assets: values.assets,
      exchanges: values.exchanges,
      sort: values.sort,
      quote: values.quote,
      maxSpreadBps: values['max-spread'],
    },
    testnet,
  );
  const format = values.format ?? 'table';
  if (!['table', 'json', 'csv'].includes(format))
    throw new Error('--format must be table, json or csv');
  if (command === 'watch' && format === 'csv')
    throw new Error('watch supports table or json format');
  const interval = integer(values.interval ?? '5', '--interval', 2, 3600);
  const count = integer(values.count ?? '0', '--count', 0, 1000000);
  const service = createTickerService({
    testnet,
    ttlMs:
      command === 'serve'
        ? integer(values.cache ?? '5', '--cache', 0, 3600) * 1000
        : 0,
  });

  if (command === 'serve') {
    const port = integer(values.port ?? '8787', '--port', 0, 65535);
    const app = createTickerServer(service, {
      testnet,
      streamMs: interval * 1000,
    });
    app.server.listen(port, '127.0.0.1', () => {
      const address = app.server.address();
      if (address && typeof address !== 'string')
        console.log('Crypto ticker API: http://127.0.0.1:' + address.port);
    });
    const stop = (): void => {
      void app.close().then(() => process.exit(0));
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return;
  }

  const controller = new AbortController();
  if (command === 'watch') {
    const stop = (): void => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
  let iteration = 0;
  do {
    const data = await service.snapshot(query);
    if (values.out) {
      const file = resolve(values.out);
      await mkdir(dirname(file), { recursive: true });
      await appendFile(file, JSON.stringify(data) + '\n', 'utf8');
    }
    if (format === 'json')
      console.log(
        command === 'watch'
          ? JSON.stringify(data)
          : JSON.stringify(data, null, 2),
      );
    else if (format === 'csv') process.stdout.write(csv(data));
    else console.log(table(data));
    for (const e of data.exchanges) {
      if (e.error) console.error(e.exchange + ': ' + e.cache + ': ' + e.error);
      else if (e.missing.length)
        console.error(e.exchange + ': missing ' + e.missing.join(', '));
    }
    if (data.exchanges.every((e) => e.cache === 'unavailable')) {
      if (command === 'snapshot') process.exitCode = 1;
    }
    iteration++;
    if (
      command !== 'watch' ||
      controller.signal.aborted ||
      (count > 0 && iteration >= count)
    )
      break;
    try {
      await sleep(interval * 1000, undefined, { signal: controller.signal });
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      break;
    }
  } while (!controller.signal.aborted);
}

export { createTickerService, createTickerServer, parseQuery, setNetwork, csv };
export type { Query, Snapshot, Ticker, Exchange };

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().then(
    () => {
      if (
        !process.argv.slice(2).includes('serve') ||
        process.argv.includes('--help')
      )
        process.exit(process.exitCode ?? 0);
    },
    (error: unknown) => {
      console.error(message(error));
      process.exit(1);
    },
  );
}
