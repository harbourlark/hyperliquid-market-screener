# Alpine.js dashboard for Hyperliquid and 9 other exchanges

An interactive, read-only market dashboard built with Alpine.js 3 and a Node.js TypeScript server, without a frontend build step. Browse Hyperliquid perpetual markets and HIP-3 DEXs, inspect L2 order books, save favourite markets in your browser and compare prices across 10 exchanges.

No API keys are required. The server listens only on `127.0.0.1`.

## Run

Use Node.js 24 or later. From this directory:

```bash
npm ci
npm start
```

Open http://127.0.0.1:4173. Set `PORT` to use another port.

```bash
npm run testnet
npm run typecheck
```

Testnet mode uses only Hyperliquid Testnet data and keeps a separate list of favourites.

## How it works

- The dashboard refreshes every 15 seconds while the browser tab is visible. Refreshes can be paused, and results from earlier requests are ignored after changing the selected market or DEX.
- The server caches market data and shares pending requests. Alpine.js is served locally from npm.
- Hyperliquid shows the perpetual midpoint, or the mark price if there is no midpoint. The other exchanges show the last traded Spot price. Quote currencies are USD, USDC or USDT, so cross-exchange prices are not directly interchangeable.
- If one exchange fails, the comparison still shows the remaining exchanges.
- If you extend this example with authenticated endpoints, use strict IP whitelists on API keys and grant only the minimum permissions required.

## SDKs

All 10 active Siebly TypeScript SDKs:

- Hyperliquid: [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api)
- Binance: [`binance`](https://github.com/sieblyio/binance)
- Bybit: [`bybit-api`](https://github.com/sieblyio/bybit-api)
- OKX: [`okx-api`](https://github.com/sieblyio/okx-api)
- Bitget: [`bitget-api`](https://github.com/sieblyio/bitget-api)
- KuCoin: [`kucoin-api`](https://github.com/sieblyio/kucoin-api)
- Gate.io: [`gateio-api`](https://github.com/sieblyio/gateio-api)
- Coinbase: [`coinbase-api`](https://github.com/sieblyio/coinbase-api)
- Kraken: [`@siebly/kraken-api`](https://github.com/sieblyio/kraken-api)
- HTX: [`@siebly/htx-api`](https://github.com/sieblyio/htx-api)

See [Siebly documentation](https://docs.siebly.com/), [siebly.com](https://siebly.com) and [siebly.io](https://siebly.io).
