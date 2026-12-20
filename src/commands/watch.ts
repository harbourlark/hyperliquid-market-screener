import { readBoolFlag, readNumberFlag, readStringFlag } from '../args.js';
import { createRestClient, createWebsocketClient, networkLabel } from '../client.js';
import { formatPrice, formatSignedPct, formatUsd } from '../format.js';
import { parsePerpMarkets, type MarketSnapshot } from '../metrics.js';
import { dispatchWebhook, validateWebhookUrl } from '../webhook.js';

export function parseCoinFilter(raw: string | undefined): Set<string> | null {
  if (!raw) {
    return null;
  }
  const coins = raw
    .split(',')
    .map((c) => c.trim().toUpperCase())
    .filter((c) => c.length > 0);
  if (coins.length === 0) {
    throw new Error('--coins must contain at least one market symbol (for example BTC,ETH,SOL).');
  }
  return new Set(coins);
}

export async function runWatchCommand(flags: Record<string, string | boolean>): Promise<void> {
  const testnet = readBoolFlag(flags, 'testnet');
  const json = readBoolFlag(flags, 'json');
  const live = readBoolFlag(flags, 'live');
  const dex = readStringFlag(flags, 'dex');
  const coinFilter = parseCoinFilter(readStringFlag(flags, 'coins'));
  const minMovePct = readNumberFlag(flags, 'min-move', { min: 0.001, max: 100 }) ?? 0.2;
  const minVolumeUsd = readNumberFlag(flags, 'min-volume', { min: 0 }) ?? 1_000_000;
  const cooldownSec = readNumberFlag(flags, 'cooldown', { min: 1, max: 86_400, integer: true }) ?? 30;
  const durationSec = readNumberFlag(flags, 'duration', { min: 1, max: 86_400, integer: true });
  const webhookRaw = readStringFlag(flags, 'webhook') ?? process.env.HYPERLIQUID_SCREENER_WEBHOOK;
  const webhookUrl = webhookRaw ? validateWebhookUrl(webhookRaw) : undefined;

  if (live && !webhookUrl) {
    throw new Error('--live requires --webhook https://... (or HYPERLIQUID_SCREENER_WEBHOOK).');
  }

  const rest = createRestClient(testnet);
  const payload = await rest.getPerpAssetContexts(dex ? { dex } : undefined);
  const { active } = parsePerpMarkets(payload);

  const tracked = new Map<string, MarketSnapshot>();
  const baselinePx = new Map<string, number>();
  const lastAlertAt = new Map<string, number>();

  for (const market of active) {
    if (market.volume24hUsd < minVolumeUsd && !coinFilter?.has(market.coin.toUpperCase())) {
      continue;
    }
    if (coinFilter && !coinFilter.has(market.coin.toUpperCase())) {
      continue;
    }
    tracked.set(market.coin, market);
    baselinePx.set(market.coin, market.midPx ?? market.markPx);
  }

  if (tracked.size === 0) {
    throw new Error('No active perpetual markets matched --coins / --min-volume.');
  }

  const ws = createWebsocketClient(testnet);
  let updatesSeen = 0;
  let alertsTriggered = 0;

  if (!json) {
    console.log(
      'Watching ' +
        tracked.size +
        ' Hyperliquid perpetuals (' +
        networkLabel(testnet) +
        ', minMove=' +
        minMovePct +
        '%, cooldown=' +
        cooldownSec +
        's, webhook=' +
        (webhookUrl ? (live ? 'LIVE' : 'DRY-RUN') : 'off') +
        ')',
    );
  } else {
    console.log(
      JSON.stringify({
        type: 'status',
        event: 'watch_started',
        network: networkLabel(testnet),
        trackedMarkets: tracked.size,
        minMovePct,
        cooldownSec,
        webhookMode: webhookUrl ? (live ? 'live' : 'dry-run') : 'off',
      }),
    );
  }

  await new Promise<void>((resolve, reject) => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const shutdown = () => {
      if (closed) {
        return;
      }
      closed = true;
      if (timer) {
        clearTimeout(timer);
      }
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      try {
        ws.closeAll();
      } catch {
        // Ignore close errors during shutdown.
      }
      if (json) {
        console.log(
          JSON.stringify({
            type: 'status',
            event: 'watch_stopped',
            updatesSeen,
            alertsTriggered,
          }),
        );
      } else {
        console.log('Watch stopped. Updates seen: ' + updatesSeen + ', alerts triggered: ' + alertsTriggered);
      }
      resolve();
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    if (durationSec !== undefined) {
      timer = setTimeout(shutdown, durationSec * 1000);
    }

    ws.on('exception', (err) => {
      if (!closed) {
        closed = true;
        if (timer) {
          clearTimeout(timer);
        }
        try {
          ws.closeAll();
        } catch {
          // Ignore close errors.
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    ws.on('message', (message) => {
      if (closed || message.channel !== 'allMids') {
        return;
      }
      const data = message.data as { mids?: Record<string, string> };
      const mids = data.mids;
      if (!mids) {
        return;
      }
      updatesSeen += 1;
      const now = Date.now();

      for (const [coin, market] of tracked.entries()) {
        const rawMid = mids[coin];
        if (!rawMid) {
          continue;
        }
        const currentPx = Number(rawMid);
        const startPx = baselinePx.get(coin);
        if (!Number.isFinite(currentPx) || currentPx <= 0 || !startPx || startPx <= 0) {
          continue;
        }
        const movePct = ((currentPx - startPx) / startPx) * 100;
        if (Math.abs(movePct) < minMovePct) {
          continue;
        }
        const prevAlert = lastAlertAt.get(coin) ?? 0;
        if (now - prevAlert < cooldownSec * 1000) {
          continue;
        }
        lastAlertAt.set(coin, now);
        baselinePx.set(coin, currentPx);
        alertsTriggered += 1;

        const summary =
          coin +
          ' moved ' +
          formatSignedPct(movePct, 3) +
          ' to ' +
          formatPrice(currentPx) +
          ' (24h vol ' +
          formatUsd(market.volume24hUsd) +
          ')';

        const eventRecord = {
          type: 'alert',
          timestamp: new Date(now).toISOString(),
          network: networkLabel(testnet),
          coin,
          previousPx: startPx,
          currentPx,
          movePct,
          volume24hUsd: market.volume24hUsd,
          openInterestUsd: market.openInterestUsd,
          webhookMode: webhookUrl ? (live ? 'live' : 'dry-run') : 'off',
          summary,
        };

        if (json) {
          console.log(JSON.stringify(eventRecord));
        } else {
          const prefix = webhookUrl ? (live ? '[ALERT LIVE] ' : '[ALERT DRY-RUN] ') : '[MOVE] ';
          console.log(prefix + summary);
        }

        if (webhookUrl) {
          void dispatchWebhook(
            webhookUrl,
            {
              source: 'hyperliquid-market-screener',
              network: networkLabel(testnet),
              kind: 'price_move',
              timestamp: eventRecord.timestamp,
              summary,
              data: eventRecord,
            },
            live,
          ).catch((err) => {
            console.error('Webhook delivery error:', err instanceof Error ? err.message : String(err));
          });
        }
      }
    });

    void ws.subscribe(dex ? { type: 'allMids', dex } : { type: 'allMids' }).catch((err) => {
      if (!closed) {
        closed = true;
        if (timer) {
          clearTimeout(timer);
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}
