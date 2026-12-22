import type { MarketSnapshot } from './metrics.js';
import type { LiquidityMetrics } from './orderbook.js';

export type AlertRule = 'funding_apr' | 'change_pct' | 'spread_bps';

export interface AlertThresholds {
  /** Absolute annualised funding APR threshold in percent. */
  fundingApr?: number;
  /** Absolute 24h price change threshold in percent. */
  changePct?: number;
  /** Bid-ask spread threshold in basis points (requires L2 book enrichment). */
  spreadBps?: number;
}

export interface ScreenAlert {
  rule: AlertRule;
  value: number;
  threshold: number;
  message: string;
}

export interface AlertableRow {
  market: MarketSnapshot;
  liquidity?: LiquidityMetrics;
}

export function hasAlertThresholds(thresholds: AlertThresholds): boolean {
  return (
    thresholds.fundingApr !== undefined ||
    thresholds.changePct !== undefined ||
    thresholds.spreadBps !== undefined
  );
}

export function validateAlertThresholds(thresholds: AlertThresholds): void {
  for (const [flag, value] of [
    ['alert-funding-apr', thresholds.fundingApr],
    ['alert-change-pct', thresholds.changePct],
    ['alert-spread-bps', thresholds.spreadBps],
  ] as const) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
      throw new Error('--' + flag + ' must be 0 or greater.');
    }
  }
}

function signed(value: number, decimals: number, suffix: string): string {
  return (value > 0 ? '+' : '') + value.toFixed(decimals) + suffix;
}

/** Returns every alert rule that the row triggers. A row matches when it triggers at least one rule. */
export function matchAlerts(row: AlertableRow, thresholds: AlertThresholds): ScreenAlert[] {
  validateAlertThresholds(thresholds);
  const alerts: ScreenAlert[] = [];
  const m = row.market;

  if (thresholds.fundingApr !== undefined && Math.abs(m.annualisedFundingPct) >= thresholds.fundingApr) {
    alerts.push({
      rule: 'funding_apr',
      value: m.annualisedFundingPct,
      threshold: thresholds.fundingApr,
      message:
        'Funding ' +
        signed(m.annualisedFundingPct, 2, '%') +
        ' APR (' +
        (m.annualisedFundingPct >= 0 ? 'longs pay' : 'shorts pay') +
        ')',
    });
  }

  if (thresholds.changePct !== undefined && Math.abs(m.change24hPct) >= thresholds.changePct) {
    alerts.push({
      rule: 'change_pct',
      value: m.change24hPct,
      threshold: thresholds.changePct,
      message: '24h change ' + signed(m.change24hPct, 2, '%'),
    });
  }

  if (thresholds.spreadBps !== undefined) {
    const spread = row.liquidity?.spreadBps;
    if (spread !== undefined && spread !== null && spread >= thresholds.spreadBps) {
      alerts.push({
        rule: 'spread_bps',
        value: spread,
        threshold: thresholds.spreadBps,
        message: 'Spread ' + spread.toFixed(2) + ' bps',
      });
    }
  }

  return alerts;
}
