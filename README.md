# t3-usage-service

[![License: GPL v3](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/node-20%2B-blue.svg)]()
[![No dependencies](https://img.shields.io/badge/dependencies-none-brightgreen.svg)]()

An extension of the **usage limits** panel in [T3 Code](https://github.com/pingdotgg/t3code): feed it numbers it cannot read on its own - subscription windows, account balances, anything with a percentage.

T3 Code reads usage limits from endpoints it calls *HTTP quota sources*, but most providers publish their numbers in other shapes, behind dashboards, or not at all - so their threads just say `Limits: Unavailable`. This project is the missing adapter: one dependency-free JavaScript file (Node's own `http` and `fetch`) that serves T3 Code's format on a local endpoint.

Ships with two working feeds:

- **GLM Coding Plan** - the 5-hour and weekly windows of your Z.AI plan
- **DeepSeek** - account balance as a row with a low-balance warning

The same shape covers any other source; adding a feed is one function (see [Adding a feed](#adding-a-feed)).

Live, in the thread details card:

![GLM 5h, GLM 1w and DeepSeek rows in the T3 Code usage limits card](docs/screenshot.png)

## How it works

```mermaid
flowchart LR
  T3["T3 Code<br>thread details card"] -->|"GET http://127.0.0.1:8471/quota<br>every 5 minutes"| Q["usage_service.js --serve<br>on your machine"]
  Q -->|"Z.AI quota<br>with your key"| Z["api.z.ai"]
  Q -->|"account balance<br>with your key"| D["api.deepseek.com"]
```

- T3 Code polls the endpoint and draws one row per window: a bar of what is left, the percent left, and the reset time on hover.
- The endpoint asks each provider at most once a minute, however often it is polled.
- Feeds are independent and never drop rows: a feed that fails keeps its last good reading until it answers again.

## Requirements

- Node.js 20 or newer (built and tested on 22-24). No npm packages for the service itself.
- T3 Code, any provider instance. The rows follow every instance enabled in T3 Code, so they stay visible no matter which model or agent you switch to.
- A key for every feed you enable: `ZAI_API_KEY` for GLM, `DEEPSEEK_API_KEY` for DeepSeek.
- Optional: [pm2](https://pm2.keymetrics.io) as the process manager.

Tested with T3 Code 0.1.13 on Linux (Node 24).

## Install

### 1. Get the files

The service file expects the project in `~/programs/t3-usage-service`:

```sh
git clone https://github.com/Sect0R/t3-usage-service.git ~/programs/t3-usage-service
```

### 2. Put your keys in place

The file `.env.example` documents every setting. Copy it to `.env` next to the code and fill in your keys:

```sh
cd ~/programs/t3-usage-service
cp .env.example .env
nano .env        # ZAI_API_KEY is required, DEEPSEEK_API_KEY is optional
chmod 600 .env
```

Instead of the file you can also `export ZAI_API_KEY=your_key`. To watch a DeepSeek balance too, add a second line: `DEEPSEEK_API_KEY=your_key`.

### 3. Check that the feeds answer

```sh
node ~/programs/t3-usage-service/usage_service.js
```

It prints the numbers it found:

```
GLM Coding Plan (pro), 2026-12-01 10:26:04
5h: 1777/12000 used (14%), resets in 4.3h
1w: 10614/60000 used (17%), resets in 105.8h
```

### 4. Run the endpoint as a service

With pm2 (any OS, survives reboots after `pm2 startup` and `pm2 save`):

```sh
cd ~/programs/t3-usage-service
pm2 start pm2service.example.json
pm2 save
curl http://127.0.0.1:8471/quota
```

`curl` must print JSON that starts with `{"version": 1`.

On Linux the same works as a systemd user unit (`t3-usage-service.service` in this folder):

```sh
mkdir -p ~/.config/systemd/user
ln -s ~/programs/t3-usage-service/t3-usage-service.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now t3-usage-service.service
```

If systemd cannot find `node` (a PATH that skips nvm), replace `/usr/bin/env node` in the unit with the absolute path from `which node`.

### 5. Add the source in T3 Code

Open **Settings -> Providers** and press **Add HTTP source**:

| Field | Value |
| --- | --- |
| Endpoint URL | `http://127.0.0.1:8471/quota` |
| Bearer token | leave empty |
| Label | `GLM Coding Plan` |

Press **Add source**. The endpoint is read from the machine the T3 Code server runs on, so for a remote environment install it there.

Prefer to edit the file? Add this to `~/.t3/userdata/settings.json`, as a top-level key next to the others. T3 Code picks the change up by itself:

```json
"usageLimitSources": {
  "http-127.0.0.1": {
    "kind": "http",
    "label": "GLM Coding Plan",
    "url": "http://127.0.0.1:8471/quota",
    "managementKey": "",
    "enabled": true
  }
}
```

### 6. Check the card

Open the thread details card. Where it said `Limits: Unavailable` it now lists `GLM 5h`, `GLM 1w` and, with a DeepSeek key, `DS <balance>`. The rows show what is left, the bar fills with it, and the tooltip has the details. T3 Code re-reads the endpoint right after you save the settings, then every 5 minutes.

To update: `git pull` in the project folder, then `pm2 restart t3-usage-service` (or `systemctl --user restart t3-usage-service`).

## Windows

pm2 covers Windows as well; no systemd, no Task Scheduler needed:

```powershell
npm install -g pm2 pm2-windows-startup
git clone https://github.com/Sect0R/t3-usage-service.git C:\tools\t3-usage-service
cd C:\tools\t3-usage-service
copy .env.example .env          # fill in the keys, keep the file private
pm2 start pm2service.example.json
pm2 save
pm2 pm2-windows-startup install      # start pm2 at logon
curl http://127.0.0.1:8471/quota
```

Remove the service with `pm2 delete t3-usage-service`. A plain Task Scheduler task running `node usage_service.js --serve` works as an alternative.

## The row format

The endpoint answers with T3 Code's `HttpQuotaResponse`: one account per source, one window per row. A window carries:

| Field | Meaning |
| --- | --- |
| `kind` | `session`, `weekly`, `monthly` or `other` |
| `label` | the row's name in the card (kept short; the tooltip shows it in full) |
| `usedPercent` | 0-100, drawn as the *remaining* percent - T3 Code's convention for every limit row |
| `resetsAt` | optional ISO datetime; without it the row has no reset line |

Rows attach to provider instances through `providerInstanceId`. The service publishes one copy of its rows for **every provider instance enabled in T3 Code** (read from `~/.t3/userdata/settings.json`), so the panel follows you across models and agents - Qwen Code, Claude Code, anything you switch to; that is the point, the rows are how you pick the model. On providers that report their own limits (Claude Code) the two row sets render next to each other. Pin the list with `T3_PROVIDER_INSTANCES=a,b` or a single `T3_PROVIDER_INSTANCE`. The format has no currency and no model scoping.

## Built-in feeds

### GLM Coding Plan

The 5-hour and weekly windows of your Z.AI plan, from `api.z.ai/api/monitor/usage/quota/limit`. T3 Code's rows show what is **left**; Z.AI's own usage page shows the same windows as percent **used**, so the numbers there and here are two sides of one window. Sparse provider answers are tolerated: a missing reset time or usage denominator never breaks the row.

### DeepSeek balance

The T3 Code window format has no currency, so the balance is a percent of a reference amount: with `DEEPSEEK_BALANCE_REF = 100` a balance of 85.40 CNY shows as `DS 85.40 CNY  85%`. The bar and the low-balance coloring then mean exactly what they say. The full amount and currency are visible in the row tooltip.

## Adding a feed

Write one function that returns an account object and give it its own `cachedFeed()` block in `buildPayload()`, the way the DeepSeek feed does:

```js
async function openrouterAccount() {
  const { total, limit } = await readOpenRouterCredits();      // your API call
  return {
    id: 'openrouter',
    label: 'OpenRouter',
    windows: [{
      id: 'credits', kind: 'other',
      label: `OpenRouter ${total.toFixed(2)} USD`,
      usedPercent: Math.round((1 - total / limit) * 100 * 100) / 100,
    }],
  };
}
```

A feed that fails is skipped and logged; the others keep working. If a provider offers real windows, use `kind: "session"` or `"monthly"` and add `resetsAt` - the reset time appears in the tooltip.

## Configuration

| What | Where to change it | Default |
| --- | --- | --- |
| Host | `HOST` in `.env` | `127.0.0.1` |
| Port | `PORT` in `.env` | `8471` |
| Z.AI key | `ZAI_API_KEY` in `.env` | required |
| DeepSeek key | `DEEPSEEK_API_KEY` in `.env` | optional, no row without it |
| DeepSeek balance reference | `DEEPSEEK_BALANCE_REF` in `.env` | `100` |
| Provider refresh interval | `FETCH_EVERY` in `.env` | `60` seconds |
| Stale reading window | `STALE_AFTER` in `.env` | `900` seconds |
| Provider instances the rows follow | `T3_PROVIDER_INSTANCES` in `.env`, else all enabled in T3 Code | all enabled |

Restart the service after changing `usage_service.js` or the service-level settings (`HOST`, `PORT`, `FETCH_EVERY`, `STALE_AFTER`, `DEEPSEEK_BALANCE_REF`). Keys (`ZAI_API_KEY`, `DEEPSEEK_API_KEY`) are re-read on every refresh, so adding a key needs no restart.

## Tests and lint

`npm test` (runs `node --test` over `tests/`) - the suite covers the row mapping (including sparse provider answers), the balance math, key precedence between the env file and the environment, provider instance discovery and the independent-feeds behavior.

`npm run lint` - ESLint, config in `.eslintrc.cjs` (eslint 8, eslint-plugin-node). The code follows its formatting rules: braces on every branch, a blank line after declaration groups, 150-character lines.

## Uninstall

1. In T3 Code open **Settings -> Providers** and remove the source row. Or delete the `usageLimitSources` key from `~/.t3/userdata/settings.json`.
2. Stop and remove the service:

   ```sh
   pm2 delete t3-usage-service && pm2 save
   ```

   systemd variant: `systemctl --user disable --now t3-usage-service`, remove the unit symlink, `systemctl --user daemon-reload`.
3. Delete the project folder: `rm -rf ~/programs/t3-usage-service`.
4. Delete `~/programs/t3-usage-service/.env` if you created it.

Nothing else is touched: OpenCode's config and credentials stay as they were.

## Troubleshooting

**The card still says `Limits: Unavailable`.**

- `curl http://127.0.0.1:8471/quota` must print JSON. If not, check `pm2 status` and `pm2 logs t3-usage-service`.
- **Settings -> Providers** must list the source as an `HTTP quota source`.
- The rows follow every provider instance enabled in T3 Code; if you pin them with `T3_PROVIDER_INSTANCES`, the list must match your instances (keys of `providerInstances` in `~/.t3/userdata/settings.json`).
- Wait for the next read, up to 5 minutes.

**`No Z.AI key` in the logs.**

Create `.env` with `ZAI_API_KEY=your_key` (see step 2). Keys are re-read on every refresh - no restart needed.

**`Address already in use`.**

Another program listens on port 8471. Change `PORT`, update the endpoint URL in T3 Code and restart the service.

**The rows disappeared.**

Only a cold start with no working key at all leaves the card empty - every other failure keeps serving the last good reading per feed. `pm2 logs t3-usage-service` shows the provider response bodies of failed reads, so you can see exactly what the provider sent.

## Security and limits

- The keys live in the environment or in `.env` next to the code, are read when needed and sent only to the provider of each feed (`api.z.ai`, `api.deepseek.com`). They are never logged and never written anywhere by this program. The file is covered by `.gitignore` (`.env`) - do not force-add it.
- The endpoint listens on `127.0.0.1` only and has no token. It exposes the usage percentages of your accounts to programs running under your user.
- Both the provider endpoints and the T3 Code source format are undocumented and may change.

Not affiliated with T3 Code, Z.AI or DeepSeek.

## License

Released under the [GNU General Public License v3.0](LICENSE).
