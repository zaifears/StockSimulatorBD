# AGENTS.md

Project context for AI coding agents (Antigravity, Gemini, or any LLM agent) working in this repo. Read this before making changes — it'll save you from re-discovering things the hard way.

## What this is

**StockSimulatorBD** ([stocksimulator.tech](https://www.stocksimulator.tech)) — a free, risk-free paper-trading simulator for the Dhaka Stock Exchange (DSE). Next.js 16 / React 19 / TypeScript, Firebase (Auth + Firestore + Admin SDK) backend, self-hosted on an Oracle VM behind Caddy + Cloudflare (see Deployment), `pnpm` package manager, Tailwind CSS 3.

Audience: students learning the market, and increasingly new investors moving from safer instruments (Sanchayapatra, fixed deposits) into stocks and feeling nervous about it. Keep both framings in mind when touching user-facing copy — don't drop one for the other.

Built and maintained solo by Md Al Shahoriar Hossain (`zaifears`). No automated test suite exists — verification is `tsc --noEmit`, `pnpm build` plus manual/browser checks.

## Repo layout

```
app/
  page.tsx                                Homepage
  trade/                                  Main trading terminal (client-heavy, real-time)
  stocks/[symbol]/                        Per-stock page: candlestick chart + trade panel
  portfolio/                              Portfolio screen: Holdings, Orders, Insights (Boss gated)
  boss/                                   Boss Tier hub: pricing, 14-feature audit, bKash verification
  coins/                                  Balance + bKash recharge UI (+10% Boss bonus calculation)
  profile/                                User profile & subscription status
  auth/                                   Login/signup (email, Google, Google One Tap)
  blog/, blog/[slug]/                     Contentful-backed articles
  admin/                                  Admin dashboard (custom-claim & role gated)
    tier/                                 Boss subscription queue, email search & manual grants
    recharge/{pending,approved,rejected}/ Recharge queue review
    users/{most-active,going-quiet,top-coin-holders}/ Full exportable user lists
    survey/                               Community poll responses
    promo-codes/                          Promo code generation and audit
  policy/                                 Privacy Policy + Terms + trading/virtual-currency disclaimers
  api/                                    Next.js route handlers (see below)
api/                                      Vercel PYTHON serverless functions (NOT under app/api) —
  dse_chart.py                            scrapes dsebd.org day-end archive for chart candles
  market_sync.py                          live price sync (primary, dsebd.org)
  category_sync.py                        DSE market-category (A/B/G/N/Z) sync — see note below
  lanka_sector_sync.py                    industry sector sync (Scraper A, lankabd.com) — see note below
  lanka_price_sync.py                     price failsafe (Scraper B, lankabd.com) — see note below
  run_market.py, run_chart.py             related sync entry points
components/
  admin/                                  SiteAnalyticsSection.tsx, TierList.tsx, RechargeList.tsx, UserExportList.tsx
  portfolio/                              PortfolioInsights.tsx, PortfolioSummary.tsx, HoldingsList.tsx, OrdersList.tsx
  ui/                                     BossBadge.tsx, CoinDisplay.tsx
  simulator/trade/                        TradeModal.tsx
  shared/                                 Footer.tsx, Navbar.tsx etc.
lib/
  firebaseAdmin.ts                        Firebase Admin SDK init — side-effect import shared by every server route
  resendAdmin.ts                          Resend email dispatcher for admin alerts (recharges, boss upgrades)
  utils/                                  money.ts, marketHours.ts, dhakaTime.ts, geoBucket.ts,
                                          persistentRateLimit.ts, simulatorBalances.ts, fetchWithToken.ts,
                                          adminVerification.ts, portfolio.ts
  contentful.ts, contentful-blog.ts       blog CMS client
  dseStocks.ts, dseCompanyNames.ts, bangladeshHolidays.ts
firestore.rules
```

---

## Account Tiers: Bro (Free) vs. Boss (Pro)

The application operates a clear two-tier model:

1. **Bro Tier (Standard / Free)**:
   - Default tier assigned to all newly created accounts (`accountTier = 'Bro'`).
   - 100% Free core DSE trading forever: live market data, full candlestick charts, portfolio holdings, and basic order history.
2. **Boss Tier (Pro)**:
   - **Pricing**: ৳20 for 1 Month (31 Days) or ৳99 for 6 Months (185 Days, Save 18%).
   - **Perks**:
     - **Portfolio Insights & Risk Radar** (`components/portfolio/PortfolioInsights.tsx`): Banked Realized P&L, 21 DSE Industry Sector exposure radar, concentration risk alerts (40%+ single-holding warning), and lifetime commission audit (0.4% brokerage cost tracking).
     - **+10% Extra Coins for Free**: Automatically credited on every approved bKash coin recharge.
     - **Visual Recognition**: Metallic gold `BossBadge` across profile, navbar, and order history.
     - **Upcoming**: PDF Portfolio Statement generation, isolated sandbox slots.

### Real-Time Tier Synchronization & Auto-Downgrade (`contexts/AuthContext.tsx`, `lib/tier.ts`, `lib/serverTier.ts`)
- **Single Source of Truth (`lib/tier.ts`)**: Evaluates `isBossActive()`, `isBossExpired()`, and `isBossLifetime()`. A user is ONLY active Boss if `bossUntil > Date.now()` (timed) OR (`accountTier === 'Boss'` and `bossUntil` is 0/null, i.e. permanent). Expired subscriptions (`bossUntil > 0 && bossUntil <= now`) are strictly treated as `Bro` tier in memory, regardless of what `accountTier` says in Firestore.
- **Server-Side Auto-Downgrade (`lib/serverTier.ts` & `app/api/auth/sync-tier`)**: When an expired user's session is active or when the Admin Tier directory runs (`app/api/admin/tier/route.ts`), the system automatically batch-downgrades expired user documents in Firestore from `accountTier: 'Boss'` to `accountTier: 'Bro'` via Firebase Admin SDK.
- **Real-Time UI Update**: `AuthContext` runs an active `onSnapshot` listener on `users/{user.uid}`. Whenever a downgrade occurs or a subscription reaches expiry, `accountTier` and `isBoss` update **instantly in the active browser session** without requiring a page refresh.

### Insights Memory & DOM Isolation (`app/portfolio/page.tsx`)
- `getPortfolioInsights()` in `app/portfolio/page.tsx` is wrapped in `isBoss ? getPortfolioInsights(...) : null`.
- For Bro tier accounts, analytics are **never computed or stored in the React tree**.
- DevTools element un-hiding or CSS blur removal reveals only static marketing placeholder examples — actual user portfolio insights physically do not exist in memory or the DOM unless `isBoss === true`.
- The *"Preview Demo"* bypass button and `demoUnlocked` state have been removed.

---

## One Currency & Authoritative Bonus

`artifacts/{appId}/users/{uid}/simulator/state.balance` is the only currency in the app — the real BDT-equivalent trading balance. `appId` = `process.env.NEXT_PUBLIC_SIMULATOR_APP_ID || 'stocksimulatorbd-dse-v1'`. Credited by bKash recharge approval (`app/api/admin/recharge/route.ts`) and the welcome bonus (`app/api/auth/grant-social-bonus/route.ts`), spent/earned by trading.

- **Standard Recharge Rate**: 20 BDT = 10,000 coins (500 coins per taka). Minimum 20 BDT, maximum 5,000 BDT per request, multiples of 20.
- **Boss +10% Bonus**: Boss users automatically receive 10% extra coins (550 coins / taka).
- **Authoritative Server Credit (`app/api/admin/recharge/route.ts`)**:
  - The admin approval transaction inspects `userData.accountTier === 'Boss' || userData.bossUntil > now` directly from the Firestore user document via Firebase Admin SDK.
  - Client-submitted bonus numbers or flags are ignored — the server authoritatively credits `baseCoins + 10%` for verified Boss users.

---

## Sign-in & Welcome Bonus

- **Welcome bonus eligibility** lives in one place, `lib/welcomeBonusEligibility.ts`: verified email **or** a Google/GitHub/Facebook sign-in (Firebase marks GitHub/Facebook emails unverified). `app/api/auth/grant-social-bonus` enforces it against the Auth user record; `AuthContext` uses the same rule to decide when to ask. Sign-in itself never depends on it.
- **Client rate limit** (`lib/authUtils.ts` `rateLimit`) must only be called after local validation passes, so typos never lock people out. Password rules shown live come from `PASSWORD_RULES` — keep in step with `validatePassword`.
- **Passwords**: one set of rules (`PASSWORD_RULES` / `validatePassword`) for sign-up, reset and change; shared fields live in `components/auth/PasswordFields.tsx`. Rules mirror the Firebase Auth password policy (8–64 chars, uppercase + lowercase, enforcement on, "force upgrade on sign-in" on): change both together. A user whose old password no longer qualifies gets `auth/password-does-not-meet-requirements` at sign-in, and `app/auth/page.tsx` sends them to the forgot-password view with an explanation. Email inputs use `autoComplete="username"` (and the hidden account field on reset/change is `sr-only`, not `hidden`) so password managers file and fill correctly.
  - *Forgot password*: its own view inside `/auth` (`/auth?forgot=1` opens it). `lib/passwordReset.ts` posts to `app/api/auth/password-reset`, which verifies reCAPTCHA itself, rate-limits per IP and per address, answers the same whether or not the account exists, and emails (Resend, `lib/passwordResetEmail.ts`) a link to `/auth/reset?oobCode=…` built from `SITE_URL`, never the Host header. If Resend is missing or fails, the browser falls back to Firebase's own reset email.
  - *Reset page* (`app/auth/reset`): checks the code, saves the new password, signs the browser out.
  - *Change / set password* (`components/profile/ChangePasswordForm.tsx`): accounts with a password re-enter the current one; Google/GitHub/Facebook-only accounts get "Set Password" (`setInitialPassword`), and if Firebase asks for a fresh sign-in they are offered the emailed link (the route accepts their ID token instead of reCAPTCHA and only mails their own address). Every password change ends with a sign-out and a return to `/auth`; Firebase revokes the other sessions itself.
- **Facebook login** is wired but off until `NEXT_PUBLIC_ENABLE_FACEBOOK_LOGIN=true`. **Auth domain proxy**: `next.config.mjs` rewrites `/__/auth/*` and `/__/firebase/*` to `<project>.firebaseapp.com`; it only takes effect when `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` is the site host. Setup steps and rollback: `docs/login-facebook-and-in-app-browsers.md`.
- **Sign-in button tracker**: `lib/authMethodTracking.ts` sends a `click` when a button starts a sign-in and remembers it in sessionStorage; `AuthContext` reports `success` when a user appears. `app/api/auth/method-event` verifies the token (fresh `auth_time`, provider must match the button), counts each sign-in once (`auth_method_seen/{uid}`), and increments server-only `auth_method_stats/day_YYYY-MM-DD` (kept 30 days; older days are deleted by `app/api/admin/auth-methods` when it runs). Shown on `/admin` by `components/admin/AuthMethodStats.tsx` only after "Turn on Analytics", with Today / 7 / 30-day ranges. Method list: `lib/authMethods.ts`.
- Facebook/Messenger/Instagram browsers: Google sign-in is blocked by Google there, so `components/SocialAuth.tsx` shows "open in browser" guidance plus Facebook/GitHub (only when the auth domain is same-site).

## Trading is Fully Server-Side

`hooks/useSimulator.ts`'s `executeTrade()` does **not** write Firestore directly — it POSTs to `app/api/simulator/trade/route.ts`, which is the only handler allowed to write `simulator/state`. That route:
- re-derives price from `artifacts/{appId}/public/data/market_info/latest` (never trusts a client-submitted price)
- **slippage guard** (`lib/utils/slippage.ts`): the client sends optional `quotedPrice` (the price on screen). It is only compared, never used for the fill: if the Firestore price moved more than max(0.5%, ৳0.10) it answers `409 { code: 'PRICE_MOVED', currentPrice }` and `useSimulator` re-reads Firestore so the trader can confirm again
- recomputes commission (`lib/utils/money.ts`, `COMMISSION_RATE = 0.004`)
- enforces T+2 (categories A/B/G/N) or T+3 (Z) settlement, counted in trading days, **per purchase lot** (`portfolio[].lots[]`, not just an aggregate `purchaseDate`)
- enforces market hours via `lib/utils/marketHours.ts`'s `isMarketOpenServer()`
- re-enforces `SANE_BALANCE_CAP` (100,000,000) on the SELL path by hand, because **Admin SDK writes bypass `firestore.rules` entirely**

---

## Admin Pipeline & Subscriptions Management (`/admin` & `/admin/tier`)

- **Main Dashboard (`app/admin/page.tsx`)**:
  - Top-priority **Boss Tier Subscriptions** card displays active Boss count and pending requests.
  - **Direct 1-Click Verification**: If pending Boss requests exist, renders an interactive table with Trader Name, Email, Plan, bKash TrxID, and 1-click **"Approve"** and **"Reject"** buttons.
  - **Direct Email Upgrade Bar**: Look up any registered user by email, select duration, and grant Boss access instantly.
  - Listener on `boss_requests` is strictly gated behind `isAdminMode === true` to prevent unauthenticated console errors.
- **Dedicated Subscriptions Manager (`app/admin/tier/page.tsx` & `components/admin/TierList.tsx`)**:
  - 4 KPI metric cards: Action Needed (pulsing indicator), Active Boss Users, Approved Subscriptions, Rejected Subscriptions.
  - Tabs: `Pending Requests`, `Approved`, `Rejected`, and `Search Email / UID & Grant`.
  - Search filter bar for fast matching on trader name, email, plan, or bKash TrxID.
  - 1-click bKash TrxID copy button.
- **Admin Tier Route Handler (`app/api/admin/tier/route.ts`)**:
  - `GET ?search=...`: Resolves user documents by UID, Firestore email query (case-insensitive), or Firebase Admin Auth lookup.
  - `POST action: 'approve'`: Runs an atomic transaction that sets `accountTier: 'Boss'`, calculates `bossUntil`, updates request to `approved`, and logs the admin ID.
  - `POST action: 'manual_grant'`: Accepts either `userId` or `email`, clamps duration through `safeDays()`, and updates the tier.
  - `POST action: 'revoke'`: Reverts user document to `'Bro'` tier and zeroes `bossUntil`.
  - **Safe Days Whitelist**: `ALLOWED_DAYS = [7, 31, 185, 365]`. Invalid or arbitrary day counts (e.g. 100 years) are clamped safely.
- **Rejections (Boss & recharge)**: every admin Reject button opens `components/admin/RejectReasonDialog.tsx` (preset reasons in `lib/rejectionReasons.ts` + custom text). The reject routes flip the status inside a transaction, then `lib/rejectionEmail.ts` emails the trader the reason plus the `https://wa.me/zaifears` dispute link and stores `rejectionEmailSent`. The recipient is the trader's **Firebase Auth** email, never the request doc's client-written `userEmail`. Traders see the reason on `/coins` (top banner + Recent Requests) and `/boss` (`components/boss/BossRequestHistory.tsx`).
- **No composite indexes**: the repo has no `firestore.indexes.json`. `boss_requests` listeners filter on one field and sort client-side; don't add `where(...) + orderBy(...)` on another field without creating the index.

---

## Security Architecture & Anti-Tamper Lockdown

### Firestore Security Rules (`firestore.rules`)
All client SDK writes are strictly validated:
1. **Protected User Fields**:
   ```javascript
   function protectedUserFields() {
     return [
       'admin', 'welcomeBonusGranted', 'role', 'isGodMode',
       'disclaimerAgreedAt', 'promoCodeRedeemedAt', 'tradeSurveyCompletedAt',
       'bossUntil', 'bossSince', 'lastBossPlan'
     ];
   }
   ```
2. **Users Collection (`/users/{userId}`)**:
   - `create`: Client is only allowed to create with `accountTier == 'Bro'` and cannot include any `protectedUserFields`.
   - `update`: Client cannot touch any `protectedUserFields`. If `accountTier` is touched, it is only allowed if both the new value and existing value are `'Bro'`.
   - Direct console writes (`db.collection('users').doc(uid).update({ accountTier: 'Boss' })` or `role: 'admin'`) are **strictly rejected with `permission-denied`**.
   - Deletion of `accountTier` via `FieldValue.delete()` is also blocked by the `== 'Bro'` evaluation.
3. **Server-Only Collections**:
   - `coinTransactions`: `allow create, update, delete: if false;` (all writes happen server-side via Admin SDK).
   - `simulator/state`: `allow create, update, delete: if false;` (trades and state creation are server-only).
   - `recharge_requests` and `boss_requests`: Status must be `'pending'`, amounts and durations must match whitelisted pricing (`[20, 99]` BDT, `[31, 185]` days). Updates and deletes are blocked.
   - `short_links`: Click incrementing requires `isAuthenticated()`.

---

## Admin Notification System (`lib/resendAdmin.ts` & `lib/telegramAdmin.ts`)

- **Dual-Channel Dispatch**: Admin alerts are fired concurrently via Resend Email, Telegram Bot API, and optional Uptime Kuma push monitor ping.
- **Telegram Bot Integration (`lib/telegramAdmin.ts`)**:
  - Direct delivery to Telegram via `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` (supports optional `TELEGRAM_TOPIC_ID`).
  - Sends formatted HTML alerts with emoji status, user identity, amount in BDT, coins/duration, payment method, monospace TrxID, sender WhatsApp number, and direct link to review in `/admin/tier` or `/admin/recharge/pending`.
  - Supports optional `UPTIME_KUMA_PUSH_URL` (pings `status.shahoriar.bd` push monitor on every request).
- **Email Notifications (`lib/resendAdmin.ts`)**:
  - Powered by [Resend](https://resend.com) with HTML email templates and admin alert styling.
- **Concurrent Non-Blocking Execution**: Both route handlers (`app/api/boss/send-request-email/route.ts` and `app/api/coins/send-recharge-email/route.ts`) execute email and Telegram dispatches via `Promise.allSettled`, ensuring neither provider's outage blocks the trader's request.

---

## Deployment (production, when the user asks)

`stocksimulator.shahoriar.bd` serves the same app as an alias (same Caddy site block, canonicals still on www); the domain move is planned in `REDIRECT.md`. Production is a single Oracle VM `shaho-shoily` (`ubuntu@129.225.126.188`, key `E:\.ssh\ssh-shaho-shoily-2026-11-14.key`) running `stocksimulator-web.service` behind Caddy and Cloudflare. It is no longer on Vercel (Vercel is paused; sections below about Vercel limits are legacy). Release layout: `~/stocksimulator-web/releases/{current,prev}` plus a shared `.env`. The VM has 1 GB RAM: **never build there**.

**Preferred: `bash scripts/deploy-vm.sh`** (Git Bash, repo root). It does the steps below, but extracts to `releases/next` and boots it on port 3011 first, so a broken bundle never reaches users; it refuses to swap during DSE hours without `--force`, rolls back automatically if the new release fails after the swap, and purges Cloudflare: the whole `stocksimulator.tech` zone, plus only the `stocksimulator.shahoriar.bd` hostname in the `shahoriar.bd` zone (that zone also holds `live.`/`dse.`, so never purge it whole). `--stage-only` stops after the smoke test, `--skip-build` reuses `.next`. It reuses `current/node_modules`, so a release that adds or upgrades a server dependency still needs `node_modules` refreshed by hand.

Cloudflare (Free plan) cache rules, in order: bypass `/api/`; `/_next/static/` 31 days; public pages and static shells (`/`, `/stocks`, `/stocks/*`, `/blog*`, `/trade`, `/portfolio`, `/auth`, `/coins`, `/boss`, `/profile`, `/policy`) 1 day at the edge; public read-only APIs (`chart-data`, `market-overview`, `market-news`, `fundamentals/*`, `holidays`, `companies/search`) respect origin headers; `sitemap.xml`, `robots.txt`, `llms*.txt` 1 hour. A new page is not edge-cached until it is added to the rule, and only prerendered pages with no per-user HTML may be added. Smart Tiered Cache and Always Online are on.

Manual procedure:
1. Build locally: `SELF_HOST=1 pnpm build` (the flag is read in `next.config.mjs`).
2. Stage `.next/standalone/{.next,server.js,package.json}` + `.next/static` into `.next/static`, plus `public` (without `node_modules`). Tar it and `scp` it to the VM.
3. On the VM **stop the service first** (a running Next process recreates `current/.next/cache` and breaks the directory swap), move `current` to `prev`, extract to `current`, `cp -al prev/node_modules current/node_modules`, `cp -an prev/.next/static/. current/.next/static/ || true` (keeps old chunks for open tabs; GNU `cp -n` can exit non-zero), start the service.
4. Check `curl http://127.0.0.1:3010/`, then purge the Cloudflare cache. Tokens (Zone Read + Cache Purge, long-lived; never print or commit them): `E:\.ssh\cloudflare-token.txt` for `stocksimulator.tech`, `E:\.ssh\cloudflare-token_2.txt` for `shahoriar.bd`.
5. If it fails, copy `prev` back to `current` and start again.

GitHub (`git push origin main`) is the source of truth for code; it no longer triggers a deploy by itself. Firestore rules are still deployed separately with the Firebase CLI.

---

## Market Feeds, Scrapers & DSE Modern Architecture

- **Hosts**: `dsebd.org`, `www.dsebd.org` and `new.dsebd.org` are one CloudFront distribution serving identical data. Use `www.dsebd.org` (apex `dsebd.org` as the second attempt); `new.dsebd.org` is not needed. Every legacy `.php` page (`latest_share_price_scroll_l.php`, `latest_share_price_scroll_group.php`, `company_listing.php`, `day_end_archive.php`) returns **HTTP 410 Gone** — there is no HTML fallback anymore.
- **Where scrapers run**: the Python scrapers run on the Oracle VPS (`scripts/vps/`, served at `https://dse.shahoriar.bd`); root `api/*.py` are copies kept in step for local dev (`dev.ps1`) and are excluded from Vercel by `.vercelignore`. The sync routes (`app/api/stock-sync`, `category-sync`, `lanka-sector-sync`, `price-failsafe-sync`) call the VPS first; stock-sync and category-sync fall back to fetching DSE directly (`lib/dseDirect.ts`) when it is down.
- **price-feed (`services/price-feed/`, Rust, scraper VPS, primary writer since 2026-11-19 night)**: the single writer of `market_info/latest` while DSE is live (adaptive polling; DSE's own data changes about every 2 min), serving the same document at `live.shahoriar.bd/v1/snapshot.json` only after the Firestore write. Its transform must stay identical to `market_sync.py` + stock-sync's carry-forward: golden tests in `services/price-feed/tests/` compare it to the Python parser, so regenerate them when `market_sync.py` changes. stock-sync skips its run when `PRICE_FEED_HEALTH_URL` (set on the web VM) answers `healthy`. Browsers (`hooks/useSimulator.ts`, cadence rules in `lib/utils/livePolling.ts`) poll the snapshot every 20 s around the session on trading days when `NEXT_PUBLIC_LIVE_SNAPSHOT_URL` is set at build time (in `.env.local`; its origin is added to the CSP `connect-src` by `next.config.mjs`), and fall back to Firestore when it fails or is stale. **Rollback: `sudo systemctl stop price-feed` on the scraper VPS**; stock-sync resumes on its next tick (tested). Plan and rollout: `docs/live-prices-plan.md`.
- **Primary Live Price Sync (`api/market_sync.py`)**:
  - Reads `https://www.dsebd.org/api/live/prices`. The second attempt adds a cache-busting query string, because CloudFront (~15s TTL) occasionally caches a transient empty response and the query string is part of its cache key.
  - **Pre-open gap**: between DSE's pre-open reset (~9:00 BST) and the session start, the feed omits ~24 corporate bonds/debentures (`*PBOND`, `DEB*`, `BEXGSUKUK`). stock-sync carries such symbols forward as "not traded today" rows (`missingSince`, dropped after 7 days) and category-sync keeps their last category, so holdings never vanish or get valued at ৳0.
  - **Government Securities Filter**: Strictly excludes all 215 Treasury Bonds (`assetType: GOVDBT`, `sector: TBond`, `board: YIELDDBT`, `symbol.startswith('TB')`), preserving pure equity/corporate trading parity.
  - **Failover**: Tries the next dsebd.org host on an outage, timeout, or low stock count (`< 50`).
  - **Real-Time Market Status**: Extracts authoritative exchange matching engine state from `session.isOpen` (`"Open"` vs `"Closed"`).
- **Stock Categories Sync (`api/category_sync.py`)**:
  - **Instant Single-Pass Engine**: Consumes `/api/live/prices` to map all 419 instruments to categories (`A`, `B`, `N`, `Z`) in < 200ms in a single request, eliminating fragile multi-threaded HTML scraping.
  - **Health Monitoring Parity**: Fully compatible with `app/api/health/route.ts` and Uptime Kuma monitoring (`scrapers.categorySync.status == 'healthy'`).
- **Industry Sectors (`api/lanka_sector_sync.py`)**: 21 LankaBangla sectors sync with audit changelog.
- **Price Failsafe (`api/lanka_price_sync.py`)**: Backup price scraper activating only when primary heartbeat is stale.

### DSE Endpoints & Discovered Feeds (`www.dsebd.org`)
- **`/api/live/depth?code=[symbol]`**: Real-time Level 2 Market Depth (Bids & Asks Order Book with price, quantity, order count, and spread).
- **`/api/live/news`**: 500-item live feed of Price Sensitive Information (PSI), dividend declarations, and corporate disclosures in clean JSON.
- **`/api/live/market`**: Official real-time indices (`DSEX`, `DS30`, `DSES`), market breadth (`advanced`, `declined`, `unchanged`), market turnover, volume, and top movers.
- **`/api/live/companies/search?q=`**: Fast scrip code to legal company name lookup.
- **`/company/[symbol]` RSC Payload**: Embedded fundamentals stream containing audited P/E, annual EPS, NAVPS, market cap, dividend yield %, 52-week high/low, 10-year dividend history, 8-year financials, 30-day P/E trend, and shareholding pattern (% Sponsor, % Institute, % Foreign, % Public).

### Oracle Always Free Tier VPS Integration
- **Role**: 24/7 background scraping, heavy crawler tasks, and static API caching.
- **Overnight Fundamentals Crawler**: Crawls all 400 company profiles at 3:00 AM BST without Vercel's 60s timeout limits.
- **Zero Firebase Cost**: Serves `fundamentals.json` or order book data directly as an edge cache mirror with sub-30ms latency, keeping Firebase Spark tier usage at zero.

---

## Search & GEO/LLM Intelligence Control Center (`/admin/seo`)

A self-hosted Search Intelligence and Generative Engine Optimization (GEO) control center that operates with **$0 paid API spend** while keeping all SEO state isolated from the production database.

### 1. Dual Firebase Project Architecture (`lib/firebaseSeoAdmin.ts`)
- **Production Firebase**: Contains user accounts, auth, trading state, and balances.
- **SEO Intelligence Firebase**: Strictly isolated database (`seo-intelligence` named app initialized via `SEO_FIREBASE_PROJECT_ID`, `SEO_FIREBASE_CLIENT_EMAIL`, and `SEO_FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n')`).
- **Zero Database Contamination**: The production database never stores SEO snapshots, audits, or crawl logs.
- **Lockdown Security (`firestore-seo.rules`)**:
  ```javascript
  rules_version = '2';
  service cloud.firestore {
    match /databases/{database}/documents {
      match /{document=**} {
        allow read, write: if false; // All access server-only via Admin SDK
      }
    }
  }
  ```
- **Health Verification**: `/api/admin/seo/health` tests end-to-end admin custom claim auth, Admin SDK initialization, and write/read confirmation on `seo_config/health_check`.

### 2. Single Domain Source of Truth (`lib/siteUrl.ts`)
- All canonicals, sitemaps, robots.txt, schema.org JSON-LD, OpenGraph tags, and `/llms.txt` derive **exclusively** from `SITE_URL` and `absoluteUrl()` in `lib/siteUrl.ts` (configured via `NEXT_PUBLIC_MAIN_DOMAIN`).
- No conflicting or competing URL variables exist. During domain migration to `https://stocksimulator.shahoriar.bd`, changing `NEXT_PUBLIC_MAIN_DOMAIN` automatically updates every system.

### 3. Dynamic Knowledge Layer (`/llms.txt` & `/llms-full.txt`)
- Replaced static text files with dynamic route handlers:
  - `app/llms.txt/route.ts`: Concise, entity-clear platform summary.
  - `app/llms-full.txt/route.ts`: Comprehensive guide with selected stock directory, blog articles, and DSE trading rules.
- Automatically injects Change-of-Address notes for retrieval-based AI engines during migration.

### 4. Zero-Dollar API & Engine Stack (`lib/seo/`)
- **Google Search Console**: OAuth connect (`/api/admin/seo/gsc/connect`), callback (`/api/admin/seo/gsc/callback`), and sync (`/api/admin/seo/gsc/sync`). Refresh tokens are encrypted with AES-256-GCM (`lib/seo/crypto.ts`) using `SEO_TOKEN_ENCRYPTION_KEY` before saving to Firestore. OAuth flow enforces RFC 6749 CSRF state verification via `httpOnly` secure cookies.
- **Bing Webmaster Tools**: Official REST API client (`lib/seo/bing.ts`) tracking web, Bing chat traffic, queries, crawl health, and external backlinks. API keys are symmetrically encrypted at rest with AES-256-GCM.
- **Resumable Crawler (`lib/seo/crawler.ts`)**: State machine backed by `seo_jobs/{jobId}` with cursor persistence. Crawls in chunks of 20 URLs to avoid Vercel serverless timeouts. Extracts headings, word counts, schema, and link graphs. All fetches are guarded with `AbortSignal.timeout(6000)`.
- **Internal Link Authority (`lib/seo/authority.ts`)**: Evaluates inbound links, referring pages, click depth, and orphan page penalties without third-party APIs.
- **Opportunity Engine (`lib/seo/opportunities.ts`)**: Derives high-impression/low-CTR opportunities, striking-distance positions (4–15), rising queries, and orphan links.
- **Manual AI / GEO Lab (`lib/seo/aiLab.ts`)**: Generic domain and URL extraction for ChatGPT, Gemini, Perplexity, and Claude responses. Identifies arbitrary competitor citations and tracks empirical visibility without fake scores. Prompts persist in `ai_prompts`.
- **Change Management & Runtime Resolver (`lib/seo/metadataResolver.ts` & `app/api/admin/seo/changes/route.ts`)**: Safe Level 1 metadata overrides (`seo_overrides`) seamlessly consumed by public pages (`app/stocks/[symbol]/page.tsx`, `app/blog/[slug]/page.tsx`, `app/page.tsx`). Includes canonical path normalization (`normalizeSeoPath`), surgical single-URL ISR revalidation (`revalidatePath(cleanPath)` strictly protecting Vercel Hobby 200k ISR write quotas), automated post-apply validation (HTTP 200 check), and clean 1-click rollback.
- **True SEO Change-Impact Engine (`lib/seo/changeImpact.ts`)**: Real baseline tracking without synthetic multipliers; monitors 7d/14d/28d Search Console impact following applied overrides.
- **Domain Migration Center (`lib/seo/migration.ts`)**: Preflight shadow mode tester comparing `stocksimulator.tech` vs `stocksimulator.shahoriar.bd` with strict path preservation (`/stocks/gp` -> `/stocks/gp`), bounded to 10 parallel paths with 4s timeouts.
- **Automated Retention (`app/api/admin/seo/retention/route.ts`)**: Cleans up crawl jobs older than 30d, raw AI responses older than 60d, and audits older than 90d using Firestore `.count().get()` aggregations to ensure free Firestore tier limits are never exceeded.

---

## Legacy: Vercel Deployment & Functions Storage Architecture (10 GB Hobby Limit)

> Historical. Production now runs on the Oracle VM (see Deployment above); this applies only if the site returns to Vercel.

Under Vercel Hobby, total Deployment Storage is capped at 10 GB and Vercel unconditionally protects and retains the **3 most recent production deployments**.
A single unoptimized deployment consumes ~2.89 GB across 539 functions (5 Python scrapers at 13.3 MB each + 422 stock ISR lambda wrappers at 5.01 MB each + ~112 app/API routes). Multiplied by 3 retained production builds, this consumes 8.67 GB (~97.4% full). Simply deleting preview deployments or adjusting preview retention does not solve this because the 3 production builds alone consume almost the entire 10 GB ceiling.

To permanently keep single deployments under ~850 MB (leaving ~7.5 GB free headroom across 3 retained builds), execute the following 3 optimization steps:

1. **Step 2: Prune `generateStaticParams` for Stocks (`app/stocks/[symbol]/page.tsx`)**:
   - `generateStaticParams` pre-renders all 422 DSE stock routes at build time. On Vercel, every pre-rendered ISR route creates a separate 5.01 MB lambda bundle ($422 \times 5.01\text{ MB} = 2.11\text{ GB}$).
   - Pruning `generateStaticParams` to return only the Top 30-50 most actively traded tickers (e.g. `GP`, `BATBC`, `SQURPHARMA`, `BEXIMCO`, `BRACBANK`, etc.) preserves instant pre-rendering for core traffic.
   - `dynamicParams = true` remains active: the other ~390 stocks generate on-demand upon first visit and cache on Vercel's Edge CDN via ISR (`revalidate = 86400`).
   - SEO is 100% preserved (`app/sitemap.ts` continues to list all 422 stock URLs).
   - Drops ~390 functions, saving **1.95 GB per deployment**.
2. **Step 3: Offload 5 Python Scrapers to Oracle Always Free VPS**:
   - Root `api/` contains 5 Python serverless functions (`category_sync.py`, `dse_chart.py`, `lanka_price_sync.py`, `lanka_sector_sync.py`, `market_sync.py`). Each is packaged as a 13.3 MB lambda bundle (66.5 MB total) and is subject to Vercel's 60s timeout limit.
   - Migrate scraper execution to the Oracle VPS (running via systemd timer or cron with 0 timeout restrictions and direct Firestore Admin SDK credentials). Remove or exclude the Python functions from Vercel deployments.
   - Saves **66.5 MB per deployment** (~200 MB across 3 deployments) and eliminates Vercel serverless execution timeouts.
3. **Step 4: Add `outputFileTracingExcludes` in `next.config.mjs`**:
   - Add explicit tracing exclusion rules in `next.config.mjs` for unused compiler binaries, dev-only packages, and heavy build artifacts (e.g. `@swc/core-win32-x64-msvc`, `@esbuild`, `webpack`, `terser`).
   - Keeps serverless trace artifacts strictly minimal.

---

## Verification & Build Standards

- **Cross-File Type Checking**:
  ```bash
  pnpm type-check
  # or
  pnpm tsc --noEmit
  ```
- **Production Build**:
  ```bash
  pnpm build
  ```
- **Deploying Firestore Security Rules**:
  ```bash
  npx -y firebase-tools@latest deploy --only firestore:rules
  ```
  *(Remember: Vercel deploys code on push, but Firestore rules must be deployed via Firebase CLI).*
- **Commit Message Convention**:
  Every commit must begin with a version number:
  ```bash
  git commit -m "3.8.1 security: plug all audit loopholes..."
  ```

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
