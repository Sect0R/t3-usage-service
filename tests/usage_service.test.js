import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as usage from '../usage_service.js';

// Shapes of real provider answers.
const ZAI = { code: 200, data: { level: 'pro', limits: [
  { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 12000, currentValue: 200,
    remaining: 11799, percentage: 1, nextResetTime: 1796125309554 },
  { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 60000, currentValue: 9037,
    remaining: 50962, percentage: 15, nextResetTime: 1796490963983 },
] } };

const DS = { is_available: true, balance_infos: [
  { currency: 'USD', total_balance: '85.40',
    granted_balance: '10.00', topped_up_balance: '75.40' } ] };

// The service reads .env for settings at import; these keep tests deterministic
// regardless of what the real env file or environment carries.
function stubFetch(handler) {
  const original = globalThis.fetch;

  globalThis.fetch = async (url, options) => handler(String(url), options);
  return () => { globalThis.fetch = original };
}

test('glm windows map a full answer', () => {
  const account = usage.forInstances(usage.glmAccount(ZAI), ['opencode'])[0];

  assert.equal(account.providerInstanceId, 'opencode');
  const [five, month] = account.windows;

  assert.deepEqual(
    { id: five.id, kind: five.kind, label: five.label },
    { id: '3-5', kind: 'session', label: 'GLM 5h' });
  assert.equal(five.usedPercent, 1.67);
  assert.equal(five.resetsAt, '2026-12-01T11:41:49.554Z');
  assert.deepEqual(
    { id: month.id, kind: month.kind, label: month.label, usedPercent: month.usedPercent },
    { id: '6-1', kind: 'weekly', label: 'GLM 1w', usedPercent: 15.06 });
  assert.equal(month.resetsAt, '2026-12-05T17:16:03.983Z');
});

test('over quota stays in schema bounds', () => {
  const over = structuredClone(ZAI);

  over.data.limits[0].currentValue = 13000;
  assert.equal(usage.glmAccount(over).windows[0].usedPercent, 100);
});

test('unknown unit falls back', () => {
  const odd = structuredClone(ZAI);

  odd.data.limits[0].unit = 9;
  const window = usage.glmAccount(odd).windows[0];

  assert.deepEqual({ kind: window.kind, label: window.label }, { kind: 'other', label: 'GLM 5u9' });
});

test('glm tolerates missing fields', () => {
  const sparse = { data: { limits: [
    { unit: 3, number: 5, usage: 12000, currentValue: 300 },   // no nextResetTime
    { unit: 6, number: 1, percentage: 25 },                     // no usage denominator
  ] } };
  const [five, week] = usage.glmAccount(sparse).windows;

  assert.equal(five.usedPercent, 2.5);
  assert.ok(!('resetsAt' in five));
  assert.equal(week.usedPercent, 25);
});

test('deepseek balance maps to a percent-of-reference row', () => {
  const account = usage.deepseekAccount(DS, 100);

  assert.equal(account.id, 'deepseek');
  const window = account.windows[0];

  assert.deepEqual(
    { id: window.id, kind: window.kind, label: window.label },
    { id: 'balance', kind: 'other', label: 'DS 85.40 USD' });
  assert.equal(window.usedPercent, 14.6);
  assert.ok(!('resetsAt' in window));
  const copy = usage.forInstances(account, ['opencode'])[0];

  assert.equal(copy.providerInstanceId, 'opencode');
});

test('deepseek over reference clamps to full', () => {
  const info = structuredClone(DS);

  info.balance_infos[0].total_balance = '120.00';
  assert.equal(usage.deepseekAccount(info, 100).windows[0].usedPercent, 0);
});

test('deepseek zero balance is spent', () => {
  const info = structuredClone(DS);

  info.balance_infos[0].total_balance = '0.00';
  assert.equal(usage.deepseekAccount(info, 100).windows[0].usedPercent, 100);
});

test('deepseek without balances is skipped', () => {
  assert.equal(usage.deepseekAccount({ balance_infos: [] }, 100), null);
});

test('cached feed keeps the last good reading and the raw body', async () => {
  const savedGood = new Map(usage.lastGood);
  const savedRaw = new Map(usage.lastRaw);

  usage.lastGood.set('f1', [{ id: 'x' }]);
  usage.lastRaw.set('f1', '{"oops": true}');

  const broken = async () => { throw new Error('nextResetTime') };


  try {
    const out = await usage.cachedFeed('f1', broken, ['opencode']);

    assert.deepEqual(out, [{ id: 'x' }]);
    assert.equal(usage.lastRaw.get('f1'), '{"oops": true}');
  } finally {
    usage.lastGood.clear();
    for (const [k, v] of savedGood) { usage.lastGood.set(k, v) }
    usage.lastRaw.clear();
    for (const [k, v] of savedRaw) { usage.lastRaw.set(k, v) }
  }
});

test('provider instances come from the T3 settings file', async () => {
  const dir = fs.mkdtempSync('t3-test-');
  const file = dir + '/settings.json';

  fs.writeFileSync(file, JSON.stringify({ providerInstances: {
    opencode: { enabled: true },
    acpRegistry_qwen_code: { enabled: true },
    codex: { enabled: false },
  } }));
  const saved = [process.env.T3_PROVIDER_INSTANCES, process.env.T3_PROVIDER_INSTANCE];

  delete process.env.T3_PROVIDER_INSTANCES;
  delete process.env.T3_PROVIDER_INSTANCE;
  try {
    assert.deepEqual(usage.providerInstances(file), ['opencode', 'acpRegistry_qwen_code']);
    process.env.T3_PROVIDER_INSTANCES = 'a, b , a';
    assert.deepEqual(usage.providerInstances(file), ['a', 'b']);   // override wins, deduped
    process.env.T3_PROVIDER_INSTANCES = '   ';
    process.env.T3_PROVIDER_INSTANCE = 'pinned';
    assert.deepEqual(usage.providerInstances(file), ['pinned']);   // empty override is ignored
  } finally {
    for (const [i, name] of ['T3_PROVIDER_INSTANCES', 'T3_PROVIDER_INSTANCE'].entries()) {
      if (saved[i] === undefined) { delete process.env[name] } else { process.env[name] = saved[i] }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('provider instances fall back when the settings file is unreadable', () => {
  assert.deepEqual(usage.providerInstances('/nonexistent/settings.json'), [usage.T3_PROVIDER_INSTANCE]);
});

test('setting prefers the environment, casts, and falls back', () => {
  const saved = process.env.PORT;

  process.env.PORT = '9000';
  try {
    assert.equal(usage.setting('PORT', 8471, new Map()), 9000);                    // env wins
    assert.equal(usage.setting('FETCH_EVERY', 60, new Map([['FETCH_EVERY', '30']])), 30);
    assert.equal(usage.setting('STALE_AFTER', 900, new Map([['STALE_AFTER', 'oops']])), 900);
    assert.equal(usage.setting('DEEPSEEK_BALANCE_REF', 100.0, new Map([['DEEPSEEK_BALANCE_REF', '25.5']])), 25.5);
    assert.equal(usage.setting('HOST', '127.0.0.1', new Map()), '127.0.0.1');      // absent -> default
  } finally {
    if (saved === undefined) { delete process.env.PORT } else { process.env.PORT = saved }
  }
});

test('the env file wins over the environment for keys', () => {
  const saved = process.env.ZAI_API_KEY;

  process.env.ZAI_API_KEY = 'from-env';
  try {
    assert.equal(usage.keyFor('ZAI_API_KEY', new Map([['ZAI_API_KEY', 'from-file']])), 'from-file');
    assert.equal(usage.keyFor('ZAI_API_KEY', new Map()), 'from-env');              // env is the fallback
  } finally {
    if (saved === undefined) { delete process.env.ZAI_API_KEY } else { process.env.ZAI_API_KEY = saved }
  }
});

test('a missing key names the env file', async () => {
  const savedGood = new Map(usage.lastGood);

  usage.lastGood.clear();
  const errors = [];
  const originalError = console.error;

  console.error = (...args) => errors.push(args.join(' '));
  const broken = async () => {
    throw new Error(`No Z.AI key. Put ZAI_API_KEY=your_key into ${usage.ENV_FILE} (chmod 600).`);
  };

  try {
    const out = await usage.cachedFeed('zai-coding-plan', broken, ['opencode']);

    assert.deepEqual(out, []);
    assert.ok(errors.some((line) => line.includes(usage.ENV_FILE)), 'the error names the env file');
  } finally {
    console.error = originalError;
    usage.lastGood.clear();
    for (const [k, v] of savedGood) { usage.lastGood.set(k, v) }
  }
});

test('summary lists every window', () => {
  const lines = usage.summary(ZAI).split('\n');

  assert.equal(lines.length, 3);
  assert.match(lines[0], /^GLM Coding Plan \(pro\), \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.ok(lines[1].startsWith('5h: 200/12000 used (1%), resets in '), lines[1]);
  assert.ok(lines[2].startsWith('1w: 9037/60000 used (15%), resets in '), lines[2]);
});

test('build payload keeps the source that answers', async () => {
  const restore = stubFetch((url) => (url.includes('deepseek')
    ? { ok: true, status: 200, text: async () => JSON.stringify(DS) }
    : { ok: false, status: 500, text: async () => 'down' }));
  const savedGood = new Map(usage.lastGood);

  usage.lastGood.clear();
  try {
    const out = await usage.buildPayload(['opencode']);

    assert.deepEqual(out.accounts.map((a) => a.id), ['deepseek']);
  } finally {
    restore();
    usage.lastGood.clear();
    for (const [k, v] of savedGood) { usage.lastGood.set(k, v) }
  }
});

test('build payload keeps glm when deepseek fails', async () => {
  const restore = stubFetch((url) => (url.includes('deepseek')
    ? { ok: false, status: 500, text: async () => 'down' }
    : { ok: true, status: 200, text: async () => JSON.stringify(ZAI) }));
  const savedGood = new Map(usage.lastGood);

  usage.lastGood.clear();
  try {
    const out = await usage.buildPayload(['opencode']);

    assert.deepEqual(out.accounts.map((a) => a.id), ['zai-coding-plan']);
    assert.deepEqual(out.accounts[0].windows.map((w) => w.label), ['GLM 5h', 'GLM 1w']);
  } finally {
    restore();
    usage.lastGood.clear();
    for (const [k, v] of savedGood) { usage.lastGood.set(k, v) }
  }
});

test('build payload fails when nothing answers', async () => {
  const restore = stubFetch(async () => ({ ok: false, status: 500, text: async () => 'down' }));
  const savedGood = new Map(usage.lastGood);

  usage.lastGood.clear();
  try {
    await assert.rejects(() => usage.buildPayload(['opencode']), /no usage source answered/);
  } finally {
    restore();
    usage.lastGood.clear();
    for (const [k, v] of savedGood) { usage.lastGood.set(k, v) }
  }
});

