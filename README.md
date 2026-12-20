# Hyperliquid Market Screener (`hl-screener`)

![Hyperliquid Market Screener live terminal demo](assets/demo.gif)

Zero-API-key TypeScript CLI for Hyperliquid stats, market screening, funding and basis analytics, and live WebSocket move alerts. Built on [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for the Hyperliquid API ([Hyperliquid SDK documentation](https://docs.siebly.com/hyperliquid/)).

## What it does

- **`stats`**: Market-wide Hyperliquid perpetuals overview covering total 24h notional volume, total open interest, active market count, median and extreme annualised funding rates, and top markets by volume, gainers, and losers.
- **`scan`**: Filter and sort all active perpetual markets by 24h volume (`--min-volume`), open interest (`--min-oi`), 24h price change (`--min-change`, `--max-change`), annualised funding rate (`--min-funding`, `--max-funding`), and mark-oracle basis (`--min-basis`).
- **`anomalies`**: Surface extreme annualised funding rates, the widest mark-versus-oracle basis dislocations, and the highest volume-to-open-interest turnover markets above an open interest floor.
- **`watch`**: Stream live Hyperliquid WebSocket `allMids` updates (`WebsocketClient` with `connectionTimeout: 10_000`) to detect intraday price moves across filtered perpetual markets, with dry-run webhook alerts by default and `--live` opt-in.

All four commands work out of the box with no API key, support `--testnet` for Hyperliquid testnet endpoints, accept `--dex <name>` for HIP-3 builder-deployed perpetual DEXs, and emit structured JSON or NDJSON with `--json`.

## Quick start

Requires Node.js 20 or newer.

```bash
git clone https://github.com/harbourlark/hyperliquid-market-screener.git
cd hyperliquid-market-screener
npm install
npm run build
```

Run any command directly with `node dist/cli.js` (or `npm link` to expose `hl-screener` globally):

```bash
# Market-wide Hyperliquid stats overview
node dist/cli.js stats --top 5

# Screen liquid perpetuals sorted by absolute annualised funding APR
node dist/cli.js scan --min-volume 5000000 --min-oi 1000000 --sort funding --limit 15

# Scan for extreme funding, mark-oracle basis dislocations, and high Vol/OI turnover
node dist/cli.js anomalies --min-oi 250000 --limit 8

# Stream live WebSocket moves as pure NDJSON (dry-run webhook mode)
node dist/cli.js watch --coins BTC,ETH,SOL,HYPE --min-move 0.05 --duration 30 --json
```

## Commands and options

### `stats`

Fetches all perpetual market metadata and live asset contexts via `RestClient.getPerpAssetContexts()`, excludes delisted markets, and prints exchange-wide totals alongside top-N volume, gainer, and loser tables.

| Flag | Default | Description |
| --- | --- | --- |
| `--top <n>` | `5` | Number of rows shown in each top table (1 to 50) |
| `--dex <name>` | primary | Query a specific HIP-3 perpetual DEX |
| `--testnet` | `false` | Use Hyperliquid testnet endpoints |
| `--json` | `false` | Emit machine-readable JSON |

### `scan`

Filters active Hyperliquid perpetual markets and sorts matching rows.

| Flag | Default | Description |
| --- | --- | --- |
| `--min-volume <usd>` | none | Minimum 24h notional volume in USD |
| `--min-oi <usd>` | none | Minimum open interest in USD (`openInterest * markPx`) |
| `--min-change <pct>` | none | Minimum 24h price change percentage |
| `--max-change <pct>` | none | Maximum 24h price change percentage |
| `--min-funding <pct>` | none | Minimum annualised funding rate percentage |
| `--max-funding <pct>` | none | Maximum annualised funding rate percentage |
| `--min-basis <bps>` | none | Minimum absolute mark-versus-oracle basis in bps |
| `--sort <field>` | `volume` | Sort by `volume`, `oi`, `change`, `funding`, or `basis` |
| `--limit <n>` | `20` | Maximum rows to return (1 to 250) |
| `--dex <name>` | primary | Query a specific HIP-3 perpetual DEX |
| `--testnet` | `false` | Use Hyperliquid testnet endpoints |
| `--json` | `false` | Emit machine-readable JSON |

Examples:

```bash
# High-liquidity markets with at least 10 bps mark-oracle dislocation
node dist/cli.js scan --min-oi 5000000 --min-basis 10 --sort basis --limit 10

# Negative-funding markets with over $10M 24h volume
node dist/cli.js scan --min-volume 10000000 --max-funding -5 --sort funding --json
```

### `anomalies`

Screens perpetuals above `--min-oi` (default `$100,000`) and ranks the top outliers across three analytics tables:

1. **Extreme Annualised Funding Rates**: ranked by `|funding * 24 * 365 * 100|`.
2. **Largest Mark vs Oracle Basis Dislocations**: ranked by `|((markPx - oraclePx) / oraclePx) * 10000|`.
3. **Highest Volume-to-OI Turnover**: ranked by `dayNtlVlm / (openInterest * markPx)`.

| Flag | Default | Description |
| --- | --- | --- |
| `--min-oi <usd>` | `100000` | Open interest floor in USD to exclude dust markets |
| `--limit <n>` | `8` | Rows per anomaly category (1 to 50) |
| `--dex <name>` | primary | Query a specific HIP-3 perpetual DEX |
| `--testnet` | `false` | Use Hyperliquid testnet endpoints |
| `--json` | `false` | Emit machine-readable JSON |

### `watch`

Loads an initial perpetuals snapshot via `RestClient.getPerpAssetContexts()`, then subscribes to the Hyperliquid WebSocket `allMids` feed via `WebsocketClient` (`connectionTimeout: 10_000` and a silent logger so `--json` produces pure NDJSON). Whenever a tracked market moves by at least `--min-move` percent from its baseline, an alert is printed and the baseline resets after `--cooldown` seconds.

| Flag | Default | Description |
| --- | --- | --- |
| `--coins <list>` | all active | Comma-separated market symbols (for example `BTC,ETH,SOL,HYPE`) |
| `--min-move <pct>` | `0.2` | Minimum absolute move percentage to trigger an alert |
| `--min-volume <usd>` | `1000000` | 24h volume floor when `--coins` is not specified |
| `--cooldown <sec>` | `30` | Per-market alert cooldown in seconds |
| `--duration <sec>` | unlimited | Optional stop timer in seconds for scripted runs |
| `--webhook <url>` | env | Optional `https://` webhook URL (or `HYPERLIQUID_SCREENER_WEBHOOK`) |
| `--live` | `false` | Dispatch live HTTP POST requests to `--webhook` (dry-run by default) |
| `--dex <name>` | primary | Stream a specific HIP-3 perpetual DEX |
| `--testnet` | `false` | Connect to Hyperliquid testnet WebSocket and REST endpoints |
| `--json` | `false` | Emit newline-delimited JSON (NDJSON) |

Safety guards:
- Webhooks default to **dry-run** mode. Pass `--live` explicitly to send outbound POST requests.
- Insecure `http://` webhook URLs are rejected; only `https://` endpoints are accepted.
- Invalid `--sort` values, negative thresholds, and inverted `--min-*` / `--max-*` bounds exit with a non-zero status code before making network calls.

## Development

```bash
npm run typecheck
npm test
npm run build
```

## Resources

- [Hyperliquid SDK documentation](https://docs.siebly.com/hyperliquid/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Siebly](https://siebly.com) and [siebly.io](https://siebly.io) for JavaScript and TypeScript exchange SDKs

## Licence

MIT
