import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { RestClient, WebsocketClient } from '@siebly/hyperliquid-api';

export function loadDotEnv(): void {
  if (existsSync('.env')) {
    try {
      loadEnvFile('.env');
    } catch {
      // Explicit environment variables still apply when .env cannot be read.
    }
  }
}

export function createRestClient(testnet: boolean): RestClient {
  return new RestClient({ testnet });
}

const quietLogger = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warning: () => undefined,
  error: (...params: unknown[]) => {
    console.error(...params);
  },
};

/** WebSocket client with a 10 second connection timeout and silent info logs for clean NDJSON output. */
export function createWebsocketClient(testnet: boolean): WebsocketClient {
  return new WebsocketClient({ testnet, connectionTimeout: 10_000 }, quietLogger);
}

export function networkLabel(testnet: boolean): 'mainnet' | 'testnet' {
  return testnet ? 'testnet' : 'mainnet';
}
