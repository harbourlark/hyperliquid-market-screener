# Hyperliquid Market Screener (`hl-screener`)

![Hyperliquid Market Screener live terminal demo](assets/demo.gif)

Zero-API-key TypeScript CLI for Hyperliquid stats, market screening, funding and basis analytics, L2 order book liquidity checks, funding and price alerts, and live WebSocket move alerts. Built on [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for the Hyperliquid API ([Hyperliquid TypeScript SDK docs](https://docs.siebly.com/hyperliquid/)).

## What it does

- **`stats`**: Market-wide Hyperliquid perpetuals overview covering total 24h notional volume, total open interest, active market count, median and extreme annualised funding rates, and top markets by volume, gainers, and losers.
- **`scan`**: Filter and sort all active perpetual markets by 24h volume (`--min-volume`), open interest (`--min-oi`), 24h price change (`--min-change`, `--max-change`), annualised funding rate (`--min-funding`, `--max-funding`), and mark-oracle basis (`--min-basis`). Add live L2 order book liquidity with `--book`, keep only markets that trigger funding, price, or spread alerts with `--alert-*`, and export results to JSONL, CSV, or JSON with `--out`.
- **`anomalies`**: Surface extreme annualised funding rates, the widest mark-versus-oracle basis dislocations, and the highest volume-to-open-interest turnover markets above an open interest floor.
- **`spot`**: Screen Hyperliquid Spot markets by quote token, volume, 24h price change and circulating value, with readable token pairs and API identifiers.
- **`watch`**: Stream live Hyperliquid WebSocket `allMids` updates (`WebsocketClient` with `connectionTimeout: 10_000`) to detect intraday price moves across filtered perpetual markets, with dry-run webhook alerts by default and `--live` opt-in. Append every move alert to a JSONL or CSV log with `--out`.

All four commands work out of the box with no API key, support `--testnet` for Hyperliquid testnet endpoints, accept `--dex <name>` for HIP-3 builder-deployed perpetual DEXs, and emit structured JSON or NDJSON with `--json`.

## Quick start

Requires Node.js 20 or newer.

From npm, with Node.js 20 or newer:

```bash
# Run without installing
npx --yes hyperliquid-market-screener --help

# Or install globally, which adds the hl-screener command
npm install -g hyperliquid-market-screener
hl-screener --help
```

Or from a clone of this repository:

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

# Add L2 order book spread, depth, and imbalance to the top markets by volume
node dist/cli.js scan --min-volume 5000000 --book --limit 8

# Keep tight, deep books and sort by the narrowest spread
node dist/cli.js scan --min-volume 2000000 --max-spread-bps 2 --min-depth-usd 100000 --sort spread --limit 8

# Alert on large funding APR or 24h moves and export the matches to CSV
node dist/cli.js scan --min-oi 1000000 --alert-funding-apr 20 --alert-change-pct 5 --limit 8 --out alerts.csv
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
| `--sort <field>` | `volume` | Sort by `volume`, `oi`, `change`, `funding`, `basis`, `spread`, or `depth` |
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

### L2 order book liquidity (`scan --book`)

`--book` fetches the live L2 order book for the top screened markets with `RestClient.getOrderBook()` (the Hyperliquid `l2Book` endpoint, up to 20 levels per side) and adds four columns:

- **SPREAD**: bid-ask spread in basis points relative to the book mid price, `((bestAsk - bestBid) / mid) * 10000`.
- **TOP DEPTH**: USD notional resting at the best bid plus the best ask.
- **DEPTH 50BPS**: USD notional of all bids and asks within 50 bps of the book mid. Change the band with `--depth-bps`.
- **IMBAL**: order book imbalance within the band, `(bidDepth - askDepth) / (bidDepth + askDepth)`, from `-1` (ask heavy) to `+1` (bid heavy).

A `*` after the depth value means the 20 returned levels end inside the band, so the true depth within the band may be higher.

| Flag | Default | Description |
| --- | --- | --- |
| `--book` | `false` | Fetch L2 books and show spread, top depth, band depth, and imbalance |
| `--max-spread-bps <bps>` | none | Keep markets whose bid-ask spread is at most this many bps (turns on `--book`) |
| `--min-depth-usd <usd>` | none | Keep markets with at least this much USD depth within the band (turns on `--book`) |
| `--depth-bps <bps>` | `50` | Band around the book mid used for depth and imbalance |
| `--book-limit <n>` | see below | Candidate markets whose books are fetched (1 to 100) |

Books are fetched with up to 4 requests in parallel. By default `--book` checks the top `--limit` markets after sorting. When `--max-spread-bps`, `--min-depth-usd`, or an `--alert-*` flag is set, the scan checks a wider pool (three times `--limit`, at least 30, at most 100) so that filtering still fills the requested rows. `--sort spread` orders by the narrowest spread first, and `--sort depth` orders by the deepest band depth first.

Example output (Hyperliquid mainnet):

```text
$ node dist/cli.js scan --min-volume 5000000 --book --limit 8
Hyperliquid Perpetuals Scan (mainnet, sort=volume, matches=8/178, books=8)
COIN        MARK  24H CHG   24H VOL  OPEN INT  FUNDING APR       BASIS  VOL/OI     SPREAD  TOP DEPTH  DEPTH 50BPS  IMBAL
----  ----------  -------  --------  --------  -----------  ----------  ------  ---------  ---------  -----------  -----
BTC   $45,571.00   +0.61%    $3.15B    $2.14B      +10.95%    -2.2 bps   1.47x   0.22 bps    $512.8K      $7.76M*  +0.22
ETH    $1,474.94   -1.40%  $650.90M    $1.03B       +4.41%    -5.4 bps   0.63x   0.68 bps    $719.6K     $19.66M*  -0.09
HYPE    $65.4450   -0.31%  $230.20M    $1.26B      +10.95%    -2.8 bps   0.18x   0.15 bps     $14.5K     $106.1K*  -0.48
ZEC    $614.6600   -4.59%  $180.37M  $175.99M      +10.95%    -4.1 bps   1.02x   0.33 bps     $16.9K     $123.8K*  -0.13
SOL     $57.6360   -0.59%   $98.39M  $273.13M      +10.95%    -4.2 bps   0.36x   0.17 bps     $25.1K     $338.4K*  +0.38
ONDO    $0.15525  -14.61%   $54.26M   $12.01M      -26.26%   -19.3 bps   4.52x   0.64 bps      $2.1K     $110.7K*  -0.06
NEAR     $2.1440   -5.12%   $26.14M   $58.87M       -0.44%    -7.4 bps   0.44x   0.47 bps     $10.9K     $165.6K*  +0.01
INIT    $0.18606  -43.08%   $25.87M    $1.94M    -1906.62%  -155.9 bps  13.33x  11.26 bps    $330.81       $11.9K  +0.31
* Depth may be understated: the 20 returned book levels end inside the 50 bps band.
IMBAL ranges from -1 (ask heavy) to +1 (bid heavy) within 50 bps of the book mid.
```

Example output with liquidity filters (Hyperliquid mainnet):

```text
$ node dist/cli.js scan --min-volume 2000000 --max-spread-bps 2 --min-depth-usd 100000 --sort spread --limit 8
Hyperliquid Perpetuals Scan (mainnet, sort=spread, matches=8/178, books=30)
COIN        MARK  24H CHG   24H VOL  OPEN INT  FUNDING APR     BASIS  VOL/OI    SPREAD  TOP DEPTH  DEPTH 50BPS  IMBAL
----  ----------  -------  --------  --------  -----------  --------  ------  --------  ---------  -----------  -----
XRP     $0.74970   -1.51%   $25.34M   $54.57M       +0.97%  -5.3 bps   0.46x  0.13 bps     $22.7K     $255.8K*  +0.04
ZEC    $614.6600   -4.59%  $180.37M  $175.99M      +10.95%  -4.1 bps   1.02x  0.16 bps     $16.9K     $183.9K*  -0.03
SOL     $57.6360   -0.59%   $98.39M  $273.13M      +10.95%  -4.2 bps   0.36x  0.17 bps     $30.3K     $359.6K*  +0.50
DOGE    $0.04764   -0.94%    $4.11M   $18.21M       +1.14%  -6.7 bps   0.23x  0.21 bps     $16.6K     $173.7K*  +0.14
BTC   $45,571.00   +0.61%    $3.15B    $2.14B      +10.95%  -2.2 bps   1.47x  0.22 bps    $405.5K      $8.96M*  +0.38
BNB    $444.1900   +0.28%    $3.28M   $18.54M       +9.19%  -4.3 bps   0.18x  0.23 bps     $15.0K     $319.9K*  -0.26
LTC     $41.7124   +0.31%    $2.93M   $13.09M       -2.40%  -7.8 bps   0.22x  0.24 bps      $2.7K     $142.3K*  +0.13
LIT      $2.2884   -7.15%    $7.57M   $59.02M      +10.95%  +0.4 bps   0.13x  0.44 bps     $37.8K     $143.6K*  +0.09
* Depth may be understated: the 20 returned book levels end inside the 50 bps band.
IMBAL ranges from -1 (ask heavy) to +1 (bid heavy) within 50 bps of the book mid.
```

### Alert filters and exports (`scan --alert-*`, `--out`)

Alert flags keep only the markets that trigger at least one of the supplied rules, and add an `ALERT` column describing each trigger. Thresholds compare absolute values, so `--alert-funding-apr 20` matches both `+20%` and `-20%` APR, and `--alert-change-pct 5` matches moves of `+5%` or more in either direction.

| Flag | Default | Description |
| --- | --- | --- |
| `--alert-funding-apr <pct>` | none | Match markets whose absolute annualised funding APR is at least this value |
| `--alert-change-pct <pct>` | none | Match markets whose absolute 24h price change is at least this value |
| `--alert-spread-bps <bps>` | none | Match markets whose bid-ask spread is at least this many bps (turns on `--book`) |
| `--out <file>` | none | Write the displayed rows to a file |
| `--format <fmt>` | by extension | `jsonl`, `csv`, or `json` (defaults to the `--out` extension, otherwise JSONL) |

Without alert flags, `--out` exports every displayed scan row, which makes it easy to save regular screening snapshots for downstream bots. JSONL writes one market per line, CSV writes a header row plus one row per market, and JSON writes a document with the timestamp, network, filters, and markets. Rows include `spreadBps`, `topDepthUsd`, `bidDepthUsd`, `askDepthUsd`, `depthUsd`, `depthBandBps`, and `imbalance` when books are loaded, and `alerts` plus `alertSummary` when alert flags are used.

Example output (Hyperliquid mainnet):

```text
$ node dist/cli.js scan --min-oi 1000000 --alert-funding-apr 20 --alert-change-pct 5 --limit 8 --out alerts.csv
Hyperliquid Perpetuals Scan (mainnet, sort=volume, matches=8/178)
COIN          MARK  24H CHG  24H VOL  OPEN INT  FUNDING APR       BASIS  VOL/OI  ALERT                                                 
-------  ---------  -------  -------  --------  -----------  ----------  ------  ------------------------------------------------------
ONDO      $0.15498  -14.76%  $54.31M   $12.00M      -30.85%   -17.4 bps   4.53x  Funding -30.85% APR (shorts pay); 24h change -14.76%  
NEAR       $2.1425   -5.19%  $26.15M   $58.82M       -1.11%    -7.0 bps   0.44x  24h change -5.19%                                     
INIT      $0.18368  -43.81%  $25.88M    $1.90M    -1877.84%  -128.0 bps  13.60x  Funding -1877.84% APR (shorts pay); 24h change -43.81%
STRK      $0.04678   -9.38%  $10.31M   $15.04M       -8.96%    -8.5 bps   0.69x  24h change -9.38%                                     
WLD       $0.25563   +7.01%  $10.08M   $27.88M       -8.87%    -9.4 bps   0.36x  24h change +7.01%                                     
LIT        $2.2802   -7.48%   $7.60M   $58.79M      +10.95%    +0.5 bps   0.13x  24h change -7.48%                                     
kPEPE    $0.003912   -0.94%   $4.97M   $14.32M      -32.89%    -7.7 bps   0.35x  Funding -32.89% APR (shorts pay)                      
USELESS   $0.10968  -10.49%   $2.93M    $4.41M      +54.00%   +13.7 bps   0.66x  Funding +54.00% APR (longs pay); 24h change -10.49%   
Wrote 8 rows to alerts.csv (csv).
```

`alerts.csv` from the same run:

```csv
timestamp,coin,markPx,change24hPct,volume24hUsd,openInterestUsd,annualisedFundingPct,basisBps,turnoverRatio,alerts,alertSummary
2026-12-22T09:33:53.194Z,ONDO,0.15498,-14.7619,54314798.26,11996222.25,-30.8516,-17.3913,4.5277,funding_apr|change_pct,Funding -30.85% APR (shorts pay); 24h change -14.76%
2026-12-22T09:33:53.194Z,NEAR,2.1425,-5.1907,26147853.3,58816089.54,-1.1134,-6.9963,0.4446,change_pct,24h change -5.19%
2026-12-22T09:33:53.194Z,INIT,0.18368,-43.8064,25883432.27,1903677.15,-1877.8387,-127.9688,13.5965,funding_apr|change_pct,Funding -1877.84% APR (shorts pay); 24h change -43.81%
2026-12-22T09:33:53.194Z,STRK,0.04678,-9.3762,10311690.59,15041788.2,-8.9645,-8.5434,0.6855,change_pct,24h change -9.38%
2026-12-22T09:33:53.194Z,WLD,0.25563,7.0119,10083431.32,27877788.85,-8.8712,-9.3798,0.3617,change_pct,24h change +7.01%
2026-12-22T09:33:53.194Z,LIT,2.280207,-7.4779,7604441.68,58787033.64,10.95,0.4693,0.1294,change_pct,24h change -7.48%
2026-12-22T09:33:53.194Z,kPEPE,0.003912,-0.9369,4972856.88,14317445.15,-32.8871,-7.6628,0.3473,funding_apr,Funding -32.89% APR (shorts pay)
2026-12-22T09:33:53.194Z,USELESS,0.10968,-10.4872,2926374.84,4406948.76,53.9959,13.6949,0.664,funding_apr|change_pct,Funding +54.00% APR (longs pay); 24h change -10.49%
```

### `sectors`

Compare crypto, stock, commodity, index, forex and other sectors across the primary perpetual DEX and every HIP-3 DEX. Uncategorised primary markets are treated as crypto; other markets without a category appear as `uncategorised`.

```bash
hl-screener sectors
hl-screener sectors --sector stocks,commodities --min-volume 1000000 --sort oi --limit 20
hl-screener sectors --search nvidia --view markets --out nvidia.csv
hl-screener sectors --view cross-listed --out cross-listed.json
hl-screener sectors --dex xyz --testnet --json
```

- `--view summary` is the default without filters. With `--sector` or `--search`, the default view lists markets.
- `--sector` accepts comma-separated sector names. `--search` matches market names, display names and keywords.
- `--view cross-listed` groups markets with the same ticker and sector on different DEXs. Contract definitions can differ between DEXs.
- For markets, `--sort` accepts `volume`, `oi`, `gainers`, `losers` or `funding`.
- `--min-volume` filters markets before aggregation. `--limit` defaults to 20 output rows.
- `--out` exports JSON, JSONL or CSV according to the file extension, or the explicit `--format`.

Sector change is weighted by 24-hour trading volume. If one DEX fails, the command returns the remaining DEXs, reports the failure and exits with code 2.

### `spot`

Screen public Hyperliquid Spot markets with no API key. The command uses `RestClient.getSpotAssetContexts()` from `@siebly/hyperliquid-api` and translates internal identifiers such as `@107` into readable token pairs. The API identifier is retained for order book, candle and WebSocket requests.

```bash
hl-screener spot --min-volume 100000 --limit 20
hl-screener spot --search hype
hl-screener spot --sort gainers --min-volume 50000 --out spot-gainers.csv
hl-screener spot --max-change -5 --sort losers --json
hl-screener spot --quote all --include-inactive --testnet --out spot.json
```

| Flag | Default | Description |
| --- | --- | --- |
| --quote <token> | USDC | Quote token, or `all` for every quote token |
| --search <text> | none | Match the pair, API identifier, token name or token ID |
| --min-volume <amount> | none | Minimum 24-hour volume in the quote token |
| --min-change <pct> | none | Minimum 24-hour price change percentage |
| --max-change <pct> | none | Maximum 24-hour price change percentage |
| --include-inactive | false | Include pairs with no trading volume in the last 24 hours |
| --sort <field> | volume | Sort by volume, change (absolute), gainers, losers or market-cap |
| --limit <n> | 20 | Maximum rows (1 to 5000) |
| --out <file> | none | Export to CSV, JSON or JSONL; --format overrides the file extension |

Also accepts --testnet and --json. Prices, volume and circulating value are expressed in the quote token. With --quote all, values in different quote tokens are not converted, so compare them accordingly. Circulating value is the circulating supply multiplied by the spot mark price.

See the [Hyperliquid SDK documentation](https://docs.siebly.com/hyperliquid/) for building applications with these public market data methods.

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
| `--out <file>` | none | Append each move alert to a JSONL or CSV log (CSV writes a header for new files) |
| `--format <fmt>` | by extension | `jsonl` or `csv` for the `--out` log |

Example output (Hyperliquid mainnet):

```text
$ node dist/cli.js watch --coins BTC,ETH,SOL,HYPE --min-move 0.01 --duration 30 --out watch-alerts.jsonl
Watching 4 Hyperliquid perpetuals (mainnet, minMove=0.01%, cooldown=30s, webhook=off, log=watch-alerts.jsonl)
[MOVE] BTC moved -0.064% to $45,400.50 (24h vol $3.18B)
[MOVE] ETH moved -0.116% to $1,466.25 (24h vol $652.52M)
[MOVE] SOL moved -0.059% to $57.3945 (24h vol $98.47M)
[MOVE] HYPE moved -0.051% to $65.2435 (24h vol $230.52M)
Watch stopped. Updates seen: 3, alerts triggered: 4, alerts logged: 4 (watch-alerts.jsonl)
```

`watch-alerts.jsonl` from the same run:

```json
{"type":"alert","timestamp":"2026-12-22T09:33:57.201Z","network":"mainnet","coin":"BTC","previousPx":45429.5,"currentPx":45400.5,"movePct":-0.06383517318042241,"volume24hUsd":3175863444.726749,"openInterestUsd":2128643604.8148,"webhookMode":"off","summary":"BTC moved -0.064% to $45,400.50 (24h vol $3.18B)"}
{"type":"alert","timestamp":"2026-12-22T09:33:57.201Z","network":"mainnet","coin":"ETH","previousPx":1467.95,"currentPx":1466.25,"movePct":-0.11580775911986413,"volume24hUsd":652515907.5048603,"openInterestUsd":1025192140.8919989,"webhookMode":"off","summary":"ETH moved -0.116% to $1,466.25 (24h vol $652.52M)"}
{"type":"alert","timestamp":"2026-12-22T09:33:57.201Z","network":"mainnet","coin":"SOL","previousPx":57.4285,"currentPx":57.3945,"movePct":-0.059204053736383364,"volume24hUsd":98471039.12379995,"openInterestUsd":272131064.3165401,"webhookMode":"off","summary":"SOL moved -0.059% to $57.3945 (24h vol $98.47M)"}
{"type":"alert","timestamp":"2026-12-22T09:33:57.201Z","network":"mainnet","coin":"HYPE","previousPx":65.2765,"currentPx":65.2435,"movePct":-0.05055418106056736,"volume24hUsd":230519324.58568,"openInterestUsd":1253223330.7905498,"webhookMode":"off","summary":"HYPE moved -0.051% to $65.2435 (24h vol $230.52M)"}
```

Safety guards:
- Webhooks default to **dry-run** mode. Pass `--live` explicitly to send outbound POST requests.
- Insecure `http://` webhook URLs are rejected; only `https://` endpoints are accepted.
- Invalid `--sort` values, `--book-limit` above 100, negative thresholds, and inverted `--min-*` / `--max-*` bounds exit with a non-zero status code before making network calls.

### Snapshots and market changes

`snapshot` saves every active perpetual market. `changes` reads the network and HIP-3 DEX from that file, downloads current data and reports changes in price, open interest, rolling 24-hour volume and funding. It also lists newly active markets, removed markets and funding rate reversals.

```sh
hl-screener snapshot --out snapshots/markets.json
hl-screener changes --before snapshots/markets.json --sort oi --limit 20
hl-screener changes --before snapshots/markets.json --coins BTC,ETH,SOL --sort price --out changes.csv

# Compare two saved snapshots without downloading market data
hl-screener changes --before snapshots/markets.json --against snapshots/later.json --json

# Show only markets whose funding changed between positive and negative
hl-screener changes --before snapshots/markets.json --funding-reversals --update
```

Sort with `--sort oi`, `price`, `volume` or `funding`, by descending absolute change. `--min-volume` keeps markets whose 24-hour volume reaches that USD amount in either snapshot. The market-wide totals and the lists of added and removed markets always cover the whole DEX. `--update` replaces the saved baseline after calculating the comparison. To track a HIP-3 DEX, save its snapshot with `hl-screener snapshot --dex xyz --out snapshots/xyz.json`.

## Alpine.js browser dashboard

The [Alpine.js dashboard](examples/alpine-dashboard/) adds an interactive browser view for Hyperliquid and HIP-3 perpetual markets and L2 order books, with persistent favourites and price comparisons across all 10 exchanges supported by Siebly SDKs. It has its own dependencies and requires Node.js 24 or later.

## Development

```bash
npm run typecheck
npm test
npm run build
```

## Resources

- [Hyperliquid TypeScript SDK docs](https://docs.siebly.com/hyperliquid/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Siebly](https://siebly.com) and [siebly.io](https://siebly.io) for JavaScript and TypeScript exchange SDKs

## Licence

MIT
