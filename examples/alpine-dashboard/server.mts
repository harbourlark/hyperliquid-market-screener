import { createServer, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RestClient,
  type GetOrderBookRequest,
  type PerpDex,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';
import { createTickerService, parseQuery } from './tickers.mts';

const testnet = process.argv.includes('--testnet');
const port = Number(process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const alpine = join(dirname(require.resolve('alpinejs/package.json')), 'dist', 'cdn.min.js');
const client = new RestClient({ testnet });
const tickers = createTickerService({ testnet });

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const cache = new Map<string, { time: number; value: Promise<unknown> }>();

function cached<T>(key: string, load: () => Promise<T>, ttl = 10000): Promise<T> {
  const current = cache.get(key);
  if (current && Date.now() - current.time < ttl) return current.value as Promise<T>;
  if (cache.size >= 200) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  const value = load().catch((error: unknown) => {
    if (cache.get(key)?.value === value) cache.delete(key);
    throw error;
  });
  cache.set(key, { time: Date.now(), value });
  return value;
}

function dexes(): Promise<string[]> {
  return cached('dexes', async () => {
    const values: Array<PerpDex | null> = await client.getPerpDexs();
    return ['', ...values.flatMap((d) => (d ? [d.name] : []))];
  }, 60000);
}

async function markets(dex: string) {
  if (!(await dexes()).includes(dex)) throw new HttpError(400, 'Unknown Hyperliquid DEX');
  return cached('markets:' + dex, async () => {
    const [meta, contexts]: PerpMetaAndAssetContexts = await client.getPerpAssetContexts(
      dex ? { dex } : undefined,
    );
    const rows = meta.universe.flatMap((asset, index) => {
      const c = contexts[index];
      if (!c || asset.isDelisted) return [];
      const mark = Number(c.markPx);
      const previous = Number(c.prevDayPx);
      return [{
        coin: asset.name,
        price: Number(c.midPx ?? c.markPx),
        markPrice: mark,
        change24hPercent: previous > 0 ? ((mark - previous) / previous) * 100 : null,
        fundingPercent: Number(c.funding) * 100,
        openInterestNotional: Number(c.openInterest) * mark,
        volume24h: Number(c.dayNtlVlm),
        maxLeverage: asset.maxLeverage,
      }];
    });
    return { dex, network: testnet ? 'testnet' : 'mainnet', generatedAt: new Date().toISOString(), rows };
  });
}

async function book(dex: string, coin: string) {
  const data = await markets(dex);
  if (!data.rows.some((row) => row.coin === coin)) throw new HttpError(404, 'Unknown Hyperliquid market');
  return cached('book:' + coin, async () => {
    const params: GetOrderBookRequest = { coin };
    const result = await client.getOrderBook(params);
    const convert = (levels: typeof result.levels[0]) => {
      let cumulative = 0;
      return levels.slice(0, 10).map((level) => {
        const price = Number(level.px);
        const size = Number(level.sz);
        cumulative += price * size;
        return { price, size, orders: level.n, cumulative };
      });
    };
    const bids = convert(result.levels[0]);
    const asks = convert(result.levels[1]);
    const bid = bids[0]?.price;
    const ask = asks[0]?.price;
    const spreadBps = bid !== undefined && ask !== undefined && bid + ask > 0
      ? ((ask - bid) / ((ask + bid) / 2)) * 10000
      : null;
    const bidDepth = bids.at(-1)?.cumulative ?? 0;
    const askDepth = asks.at(-1)?.cumulative ?? 0;
    return {
      coin,
      time: result.time,
      bids,
      asks,
      spreadBps,
      bidSharePercent: bidDepth + askDepth > 0 ? (bidDepth / (bidDepth + askDepth)) * 100 : null,
    };
  }, 5000);
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  });
  res.end(body);
}
function json(res: ServerResponse, status: number, value: unknown): void {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(value));
}

const server = createServer(async (req, res) => {
  try {
    const expected = new Set(['127.0.0.1:' + port, 'localhost:' + port]);
    if (!req.headers.host || !expected.has(req.headers.host)) throw new HttpError(403, 'Invalid host');
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
    const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
    const q = url.searchParams;
    switch (url.pathname) {
      case '/':
        return send(res, 200, 'text/html; charset=utf-8', await readFile(join(here, 'index.html')));
      case '/app.js':
        return send(res, 200, 'text/javascript; charset=utf-8', await readFile(join(here, 'app.js')));
      case '/alpine.js':
        return send(res, 200, 'text/javascript; charset=utf-8', await readFile(alpine));
      case '/api/config':
        return json(res, 200, { network: testnet ? 'testnet' : 'mainnet', dexes: await dexes() });
      case '/api/markets':
        return json(res, 200, await markets(q.get('dex') ?? ''));
      case '/api/book':
        return json(res, 200, await book(q.get('dex') ?? '', q.get('coin') ?? ''));
      case '/api/tickers': {
        const asset = q.get('asset') ?? 'BTC';
        let query;
        try {
          if (!/^[A-Z0-9]{1,20}$/.test(asset)) throw new Error('Invalid asset');
          query = parseQuery({ assets: asset }, testnet);
        } catch (error) {
          throw new HttpError(400, error instanceof Error ? error.message : String(error));
        }
        return json(res, 200, await tickers.snapshot(query));
      }
      default:
        throw new HttpError(404, 'Not found');
    }
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 502;
    json(res, status, { error: error instanceof Error ? error.message : String(error) });
  }
});
server.listen(port, '127.0.0.1', () => console.log('Dashboard: http://127.0.0.1:' + port));
