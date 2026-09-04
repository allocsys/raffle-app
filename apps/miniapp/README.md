# apps/miniapp

Telegram Mini App frontend (Vite + React + TypeScript). Deployed as its own Cloudflare Worker
using Static Assets — see `wrangler.toml`. Independent deploy target from `apps/bot-api` (not yet
scaffolded); see plan.md "Tech Stack" for the full monorepo/deployment rationale.

## Dev

```sh
npm install
npm run dev
```

Running outside Telegram (e.g. a plain browser during local dev) is supported — `lib/telegram.ts`
no-ops gracefully when `window.Telegram.WebApp` isn't present, so the design-system defaults in
`styles/global.css` apply instead of Telegram's theme params.

## Build & deploy

```sh
npm run build   # outputs static bundle to ./dist
npm run deploy  # build + wrangler deploy
```

## Status

Scaffold only: app shell, bottom tab bar (Feed / Watchlist / Wallet / Profile), design-token CSS
variables, and Telegram WebApp SDK bootstrap (`ready`, `expand`, theme sync, `initData` passthrough
for the backend to validate). No screens are implemented yet — see design.md for approved mockups
to build against, and plan.md "initData validation" for how the backend authenticates requests
using the `initData` this app forwards.
