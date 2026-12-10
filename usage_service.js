// Usage metrics for T3 Code: GLM Coding Plan quota and DeepSeek balance today.
//
//   node usage_service.mjs           print the current windows and balance
//   node usage_service.mjs --serve   serve them at http://127.0.0.1:8471/quota
//
// T3 Code shows usage limits it reads from an "http" usage limit source, but it
// expects its own JSON shape and cannot read provider endpoints directly. This
// serves that shape, one independent feed per provider - see buildPayload() to
// add another.
//
// Keys come from the environment or from .env next to this file: ZAI_API_KEY
// (required) and DEEPSEEK_API_KEY (optional). They are only ever sent to the
// provider of each feed.
//
// Copyright (C) 2026 t3-usage-service contributors. License: GPL-3.0, see LICENSE.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ZAI_URL = 'https://api.z.ai/api/monitor/usage/quota/limit';
const DEEPSEEK_URL = 'https://api.deepseek.com/user/balance';
const HERE = path.dirname(fileURLToPath(import.meta.url));

export const ENV_FILE = path.join(HERE, '.env');
const T3_SETTINGS = path.join(os.homedir(), '.t3', 'userdata', 'settings.json');

// Fallback when the T3 Code settings file is unreadable.
export const T3_PROVIDER_INSTANCE = 'opencode';
// Z.AI window units seen so far: 3 = hours ("5-hour limit"), 6 = weeks ("Weekly limit"),
// as Z.AI's own usage page names them, with the T3 Code kinds they map to.
const UNIT = { 3: 'h', 6: 'w' };
const T3_KIND = { 3: 'session', 6: 'weekly' };

// Keys are re-read on every refresh, so an edited key needs no restart.
// The env file wins over the process environment: the service manager copies
// this same file into the environment at startup, so a fixed key would
// otherwise stay stale there.
export function loadEnvFile(file = ENV_FILE) {
  const map = new Map();
  let text = '';

  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return map;
  }
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (line.startsWith('export ')) { line = line.slice(7) }
    if (line.startsWith('#') || !line.includes('=')) { continue }
    const eq = line.indexOf('=');
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');

    if (key && !map.has(key)) { map.set(key, value) }
  }
  return map;
}

export function keyFor(name, fileMap = loadEnvFile()) {
  return fileMap.get(name) || process.env[name] || '';
}

// Service-level settings are read once at startup: env var wins over .env,
// then the default. Restart the service to pick up changes.
export function setting(name, defaultValue, fileMap = loadEnvFile()) {
  const raw = process.env[name] ?? fileMap.get(name);

  if (raw === undefined || raw === '') { return defaultValue }
  const cast = typeof defaultValue === 'number' ? Number(raw) : raw;

  if (Number.isNaN(cast)) {
    console.error(`${new Date().toISOString()} ignoring bad ${name}=${raw}, using default ${defaultValue}`);
    return defaultValue;
  }
  return cast;
}

const HOST = setting('HOST', '127.0.0.1');
const PORT = setting('PORT', 8471);
const FETCH_EVERY = setting('FETCH_EVERY', 60) * 1000;
const STALE_AFTER = setting('STALE_AFTER', 900) * 1000;
// The T3 Code window format has no currency, so the DeepSeek balance is shown as a
// percent of this reference amount; the balance itself rides in the label and tooltip.
const DEEPSEEK_BALANCE_REF = setting('DEEPSEEK_BALANCE_REF', 100.0);

export function fetchQuota(key) {
  return getJson(ZAI_URL, key, 'zai-coding-plan');
}

export function fetchBalance(key) {
  return getJson(DEEPSEEK_URL, key, 'deepseek');
}

async function getJson(url, key, feedId) {
  lastRaw.set(feedId, '');
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${key}` },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  const raw = await response.text();

  lastRaw.set(feedId, raw.slice(0, 4000));
  const data = JSON.parse(raw);

  if (!response.ok) { throw new Error(`HTTP ${response.status}: ${raw.slice(0, 200)}`) }
  return data;
}

export function summary(data) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    ` ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const lines = [`GLM Coding Plan (${data.data?.level ?? '?'}), ${stamp}`];

  for (const limit of data.data?.limits ?? []) {
    const unit = UNIT[limit.unit] ?? `u${limit.unit}`;
    const hours = limit.nextResetTime ? (limit.nextResetTime / 1000 - Date.now()) / 3.6e6 : null;
    const reset = hours == null ? '' : `, resets in ${hours.toFixed(1)}h`;

    lines.push(`${limit.number}${unit}: ${limit.currentValue}/${limit.usage} used (${limit.percentage}%)${reset}`);
  }
  return lines.join('\n');
}

export function glmAccount(data) {
  // Tolerates sparse answers: Z.AI omits nextResetTime around a window reset and
  // can drop the usage denominator, in which case its own percentage is used.
  const windows = [];

  for (const limit of data?.data?.limits ?? []) {
    const total = limit.usage;
    const used = limit.currentValue;
    let usedPercent;

    if (total) {
      usedPercent = Math.max(0, Math.min(100, (used / total) * 100));
    } else if (limit.percentage != null) {
      usedPercent = limit.percentage;
    } else {
      continue;
    }

    const unit = UNIT[limit.unit] ?? `u${limit.unit}`;
    const window = {
      id: `${limit.unit}-${limit.number}`,
      kind: T3_KIND[limit.unit] ?? 'other',
      label: `GLM ${limit.number}${unit}`,
      usedPercent: Math.round(usedPercent * 100) / 100,
    };

    if (limit.nextResetTime) {
      try {
        window.resetsAt = new Date(limit.nextResetTime).toISOString();
      } catch {
        // an unparsable reset time is omitted, the row keeps working
      }
    }
    windows.push(window);
  }
  return { id: 'zai-coding-plan', label: 'GLM Coding Plan', windows };
}

export function deepseekAccount(info, reference = DEEPSEEK_BALANCE_REF) {
  // The balance as a percent-of-reference window; the amount rides in the label.
  // The T3 Code window format has no currency, so the row reads "how much of my
  // reference amount is left". Returns null when the answer lists no balances.
  const balances = (info.balance_infos ?? []).map((b) => ({
    total: Number(b.total_balance || 0),
    currency: b.currency || '',
  }));

  if (!balances.length) { return null }
  const first = balances.find((b) => b.total) ?? balances[0];
  const used = reference > 0
    ? Math.max(0, Math.min(100, (1 - first.total / reference) * 100))
    : 100;

  return {
    id: 'deepseek',
    label: 'DeepSeek',
    windows: [{
      id: 'balance',
      kind: 'other',
      label: `DS ${first.total.toFixed(2)} ${first.currency}`.trim(),
      usedPercent: Math.round(used * 100) / 100,
    }],
  };
}

export function providerInstances(settingsFile = T3_SETTINGS) {
  // Every provider instance the rows should show on. The env override wins,
  // then every instance enabled in the T3 Code settings file.
  const file = loadEnvFile();
  const override = (process.env.T3_PROVIDER_INSTANCES ?? file.get('T3_PROVIDER_INSTANCES') ?? '').trim()
    || (process.env.T3_PROVIDER_INSTANCE ?? file.get('T3_PROVIDER_INSTANCE') ?? '').trim();

  if (override) {
    const names = [];

    for (let name of override.split(',')) {
      name = name.trim();
      if (name && !names.includes(name)) { names.push(name) }
    }
    if (names.length) { return names }
  }
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    const enabled = Object.entries(settings.providerInstances ?? {})
      .filter(([, v]) => v && v.enabled !== false)
      .map(([k]) => k);

    if (enabled.length) {
      return enabled;
    }
  } catch {
    // unreadable settings fall back to the default instance
  }
  return [T3_PROVIDER_INSTANCE];
}

export const forInstances = (account, instances) =>
  instances.map((instance) => ({ ...account, providerInstanceId: instance }));

// Per-feed last good reading and raw response body: rows never disappear over
// a hiccup, and a failure log shows what the provider actually sent.
export const lastGood = new Map();
export const lastRaw = new Map();

export async function cachedFeed(feedId, producer, instances) {
  try {
    const account = await producer();

    if (account) {
      const accounts = forInstances(account, instances);

      lastGood.set(feedId, accounts);
      return accounts;
    }
    console.error(`${new Date().toISOString()} ${feedId}: no data, keeping the last reading`);
  } catch (e) {
    console.error(`${new Date().toISOString()} could not read ${feedId}: ${e.message}`);
  }
  const body = lastRaw.get(feedId);

  if (body) { console.error(`${new Date().toISOString()} ${feedId} response body: ${body.slice(0, 2000)}`) }
  return lastGood.get(feedId) ?? [];
}

export async function buildPayload(instances = providerInstances()) {
  let accounts = await cachedFeed(
    'zai-coding-plan',
    async () => glmAccount(await fetchQuota(keyFor('ZAI_API_KEY'))),
    instances,
  );

  if (keyFor('DEEPSEEK_API_KEY')) {
    accounts = accounts.concat(await cachedFeed(
      'deepseek',
      async () => deepseekAccount(await fetchBalance(keyFor('DEEPSEEK_API_KEY'))),
      instances,
    ));
  }
  if (!accounts.length) { throw new Error('no usage source answered') }
  return { version: 1, accounts };
}

export async function serve() {
  console.log(`Serving usage metrics for T3 Code on http://${HOST}:${PORT}/quota`);
  const good = { at: 0, body: null };
  let refreshing = null;
  const refresh = () => {
    if (refreshing) { return refreshing }
    refreshing = (async () => {
      try {
        good.body = JSON.stringify(await buildPayload());
        good.at = Date.now();
      } catch (e) {
        console.error(`${new Date().toISOString()} could not build usage payload: ${e.message}`);
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  };
  const server = http.createServer(async (req, res) => {
    if (Date.now() - good.at >= FETCH_EVERY) { await refresh() }
    const fresh = good.body !== null && Date.now() - good.at <= STALE_AFTER;

    res.writeHead(fresh ? 200 : 502, { 'Content-Type': 'application/json' });
    res.end(fresh ? good.body : '');
  });

  server.listen(PORT, HOST);
}

if (process.argv.includes('--serve')) {
  serve();
} else {
  try {
    console.log(summary(await fetchQuota(keyFor('ZAI_API_KEY'))));
  } catch (e) {
    console.error(`error: ${e.message}`);
    // eslint-disable-next-line node/no-process-exit, no-process-exit
    process.exit(1);
  }
}
