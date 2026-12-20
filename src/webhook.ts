export interface ScreenerWebhookPayload {
  source: 'hyperliquid-market-screener';
  network: 'mainnet' | 'testnet';
  kind: 'price_move';
  timestamp: string;
  summary: string;
  data: Record<string, unknown>;
}

export function validateWebhookUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid --webhook URL: ' + trimmed);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Webhook URL must use https:// (insecure http:// URLs are rejected).');
  }
  return parsed.toString();
}

export async function dispatchWebhook(
  url: string,
  payload: ScreenerWebhookPayload,
  live: boolean,
): Promise<{ sent: boolean; status?: number }> {
  if (!live) {
    return { sent: false };
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      content: payload.summary,
      text: payload.summary,
      ...payload,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error('Webhook POST failed with HTTP ' + response.status);
  }
  return { sent: true, status: response.status };
}
