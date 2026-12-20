export function formatUsd(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000_000) {
    return sign + '$' + (abs / 1_000_000_000).toFixed(2) + 'B';
  }
  if (abs >= 1_000_000) {
    return sign + '$' + (abs / 1_000_000).toFixed(2) + 'M';
  }
  if (abs >= 1_000) {
    return sign + '$' + (abs / 1_000).toFixed(1) + 'K';
  }
  return sign + '$' + abs.toFixed(2);
}

export function formatPrice(value: number): string {
  if (!Number.isFinite(value) || value === 0) {
    return '$0.00';
  }
  const abs = Math.abs(value);
  if (abs >= 1000) {
    return '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (abs >= 1) {
    return '$' + value.toFixed(4);
  }
  if (abs >= 0.01) {
    return '$' + value.toFixed(5);
  }
  return '$' + value.toFixed(6);
}

export function formatSignedPct(value: number, decimals = 2): string {
  const sign = value > 0 ? '+' : '';
  return sign + value.toFixed(decimals) + '%';
}

export function formatSignedBps(value: number, decimals = 1): string {
  const sign = value > 0 ? '+' : '';
  return sign + value.toFixed(decimals) + ' bps';
}

export function formatRatio(value: number): string {
  return value.toFixed(2) + 'x';
}
