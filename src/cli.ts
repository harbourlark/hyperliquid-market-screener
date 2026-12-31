#!/usr/bin/env node
import { parseArgs, readBoolFlag } from './args.js';
import { loadDotEnv } from './client.js';
import { runChangesCommand, runSnapshotCommand } from './commands/changes.js';
import { runAnomaliesCommand } from './commands/anomalies.js';
import { runScanCommand } from './commands/scan.js';
import { runStatsCommand } from './commands/stats.js';
import { runSectorsCommand } from './commands/sectors.js';
import { runSpotCommand } from './commands/spot.js';
import { runWatchCommand } from './commands/watch.js';

function printHelp(): void {
  console.log(`hyperliquid-market-screener (hl-screener)
Zero-API-key TypeScript CLI screener, stats overview, anomaly scanner, and WebSocket watcher for Hyperliquid perpetuals.

Usage:
  hl-screener <command> [options]

Commands:
  stats       Market-wide perpetuals overview (24h volume, open interest, funding, top movers)
  scan        Filter and sort perpetual markets by volume, OI, 24h change, funding APR, or basis
              (--book adds L2 spread, depth, and imbalance; --alert-* filters; --out exports)
  anomalies   Surface extreme funding rates, mark-oracle basis dislocations, and high Vol/OI turnover
  sectors     Compare sectors across the primary DEX and all HIP-3 DEXs (--sector, --view, --out)
  spot        Screen Hyperliquid spot pairs by volume, 24h change, quote token or circulating value
  snapshot    Save all active perpetual markets to a file (--out <file>)
  changes     Compare current markets with a saved snapshot (--before <file>)
  watch       Stream live WebSocket allMids moves with dry-run webhook alerts (--live to dispatch)
              (--out <file> appends each alert to a JSONL or CSV log)

Global options:
  --testnet   Connect to Hyperliquid testnet endpoints
  --dex NAME  Query a specific HIP-3 perpetual DEX (defaults to primary perp DEX)
  --json      Emit structured JSON (or NDJSON for watch)
  -h, --help  Show this help message

Examples:
  hl-screener stats --top 5
  hl-screener scan --min-volume 5000000 --min-oi 1000000 --sort funding --limit 15
  hl-screener anomalies --min-oi 250000 --limit 8
  hl-screener watch --coins BTC,ETH,SOL --min-move 0.05 --duration 15 --json
  hl-screener scan --min-volume 5000000 --book --max-spread-bps 5 --sort spread --limit 10
  hl-screener scan --min-oi 1000000 --alert-funding-apr 20 --alert-change-pct 5 --out alerts.jsonl
`);
}

async function main(): Promise<void> {
  loadDotEnv();
  const parsed = parseArgs(process.argv.slice(2));

  if (!parsed.command || readBoolFlag(parsed.flags, 'help') || parsed.command === 'help') {
    printHelp();
    return;
  }

  switch (parsed.command) {
    case 'stats':
      await runStatsCommand(parsed.flags);
      return;
    case 'scan':
      await runScanCommand(parsed.flags);
      return;
    case 'anomalies':
      await runAnomaliesCommand(parsed.flags);
      return;
    case 'sectors':
      await runSectorsCommand(parsed.flags);
      return;
    case 'spot':
      if (parsed.positionals.length) throw new Error('Unexpected argument for spot: ' + parsed.positionals[0]);
      await runSpotCommand(parsed.flags);
      return;
    case 'snapshot':
      await runSnapshotCommand(parsed.flags);
      return;
    case 'changes':
      await runChangesCommand(parsed.flags);
      return;
    case 'watch':
      await runWatchCommand(parsed.flags);
      return;
    default:
      throw new Error('Unknown command: ' + parsed.command + '. Run with --help for usage.');
  }
}

main().catch((err) => {
  console.error('Error:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
