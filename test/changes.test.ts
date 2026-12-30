import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { compareSnapshots, parseSnapshot, type SavedSnapshot } from '../src/commands/changes.js';

function snapshot(): SavedSnapshot {
  return parseSnapshot({
    type: 'hyperliquid-market-screener',
    version: 1,
    capturedAt: '2026-12-30T10:00:00Z',
    network: 'mainnet',
    dex: 'primary',
    markets: ['BTC', 'ETH', 'SOL'].map((coin) => ({
      coin,
      markPx: 100,
      volume24hUsd: 1000,
      openInterestBase: 10,
      openInterestUsd: 1000,
      annualisedFundingPct: 5,
    })),
  });
}

function changed(): SavedSnapshot {
  const s = snapshot();
  s.capturedAt = '2026-12-30T11:00:00Z';
  s.markets = s.markets.filter((m) => m.coin !== 'SOL');
  const btc = s.markets[0]!;
  btc.markPx = 110;
  btc.openInterestUsd = 1210;
  btc.openInterestBase = 11;
  btc.annualisedFundingPct = -2;
  s.markets.push({ ...btc, coin: 'HYPE' });
  return s;
}

test('compares saved markets and detects listings, removals and funding reversals', () => {
  const report = compareSnapshots(snapshot(), changed(), { sort: 'oi' });
  const btc = report.changes.find((c) => c.coin === 'BTC')!;
  assert.ok(Math.abs(btc.priceChangePct! - 10) < 1e-8);
  assert.ok(Math.abs(btc.openInterestBaseChangePct! - 10) < 1e-8);
  assert.equal(btc.openInterestUsdChange, 210);
  assert.equal(btc.fundingReversed, true);
  assert.equal(report.changes.find((c) => c.coin === 'ETH')!.status, 'unchanged');
  assert.deepEqual(report.marketWide.added, ['HYPE']);
  assert.deepEqual(report.marketWide.removed, ['SOL']);
  assert.equal(report.elapsedSeconds, 3600);
});

test('rejects mismatched networks and DEXs and invalid snapshots', () => {
  const a = snapshot();
  assert.throws(() => compareSnapshots(a, { ...changed(), network: 'testnet' }), /Snapshot mismatch/);
  assert.throws(() => compareSnapshots(a, { ...changed(), dex: 'xyz' }), /Snapshot mismatch/);
  assert.throws(() => parseSnapshot({}), /Invalid snapshot/);
  const duplicate = snapshot();
  duplicate.markets.push(duplicate.markets[0]!);
  assert.throws(() => parseSnapshot(duplicate), /Duplicate market/);
  const bad = changed();
  bad.markets[0]!.markPx = Number.NaN;
  assert.throws(() => parseSnapshot(bad), /Invalid markPx/);
});

test('CLI compares offline snapshots, exports filtered rows and protects input files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-changes-'));
  try {
    const before = join(dir, 'before.json');
    const after = join(dir, 'after.json');
    const out = join(dir, 'changes.csv');
    writeFileSync(before, JSON.stringify(snapshot()));
    writeFileSync(after, JSON.stringify(changed()));
    const cli = resolve('dist/src/cli.js');
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'changes', '--before', before, '--against', after, ...args], { encoding: 'utf8' });
    const result = run('--coins', 'BTC', '--out', out, '--json');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).changes.length, 1);
    const csv = readFileSync(out, 'utf8');
    assert.match(csv, /BTC/);
    assert.doesNotMatch(csv, /HYPE/);
    const failed = run('--out', before);
    assert.equal(failed.status, 1);
    assert.deepEqual(JSON.parse(readFileSync(before, 'utf8')), snapshot());
    assert.equal(run('--unknown', '1').status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
