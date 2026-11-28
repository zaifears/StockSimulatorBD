# Domain migration runbook

**Status (2026-11-28):** Phase 1 done (2026-08-23). Phase 2 mostly done (2026-11-28):
`stocksimulator.shahoriar.bd` serves the same site as www, with canonicals still on
www. Remaining Phase 2 items are listed under "Phase 2: what is still open".
Phases 2b to 5 not started.

This file is a working document for whoever (human or AI agent) picks up the
domain migration. It is tracked in git and lives in a public repo, but it is not
part of the app: root-level `.md` files are never served by Next.js, and nothing
links to it from the site. Keep it that way. Do not move it into `public/`, do
not link to it from any page, and do not paste its contents into a page.

---

## The situation

| Item | Value |
|---|---|
| Current (canonical) domain | `https://www.stocksimulator.tech` |
| Expiry | **2027-06-18** |
| Auto-renew | Off |
| Decision | Not renewing. Migrating to a subdomain of an owned domain. |
| Target domain | `https://stocksimulator.shahoriar.bd` (live as an alias since 2026-11-28) |
| Hosting | Oracle VM `shaho-shoily` (`129.225.126.188`), Caddy → Next on `127.0.0.1:3010`. Vercel is paused. Deploy with `scripts/deploy-vm.sh` (see `AGENTS.md`). |
| DNS / CDN | Cloudflare, two separate zones: `stocksimulator.tech` and `shahoriar.bd`. Cache rules, redirect rules and purges are per zone. |

`shahoriar.bd` was chosen over a free platform subdomain for three reasons: it
is owned rather than rented, `.bd` is a country TLD that matches the Bangladeshi
audience and acts as a geotargeting signal, and Google's Change of Address tool
supports domain-to-subdomain moves but **not** moves into a subdirectory of
another site.

If the plan changes and the target becomes a subdirectory
(`shahoriar.bd/stocksimulator`), the Change of Address tool cannot be used and the
migration relies on 301 redirects alone. That is slower and riskier. Prefer the
subdomain.

---

## Phase 1: make the codebase domain-agnostic (DONE 2026-08-23)

Every canonical, sitemap entry, OpenGraph URL, schema.org `url`, `robots.txt`
sitemap line and `/llms.txt` + `/llms-full.txt` derives from `lib/siteUrl.ts`,
which reads `NEXT_PUBLIC_MAIN_DOMAIN`.

**The switch in Phase 3 is one environment variable plus a rebuild.** Do not
reintroduce hardcoded domains. If you need an absolute URL, import from
`@/lib/siteUrl`:

```ts
import { SITE_URL, absoluteUrl } from '@/lib/siteUrl';

SITE_URL                      // https://www.stocksimulator.tech
absoluteUrl('/blog')          // https://www.stocksimulator.tech/blog
```

`NEXT_PUBLIC_*` values are inlined **at build time**. On the VM setup the build
runs on the local PC, so the switch means editing `.env.local` there and
rebuilding, not editing the VM's runtime `.env` alone (update both so they agree).

Verify nothing regressed with:

```bash
grep -rn "stocksimulator\.tech" app components lib hooks contexts | grep -v siteUrl.ts
```

Expected matches as of 2026-11-28, and what to do with each at switch time:

| Match | Action at Phase 3 |
|---|---|
| `app/blog/[slug]/page.tsx` (two FAQ answers, EN + BN, say "StockSimulatorBD (stocksimulator.tech)") | **Edit** to the new host, or drop the domain from the sentence. Crawled content. |
| `app/api/price-failsafe-sync/route.ts` (fallback literal behind `NEXT_PUBLIC_MAIN_DOMAIN`) | None, env wins. |
| `lib/seo/llms.ts` (migration notes) | None, they switch on automatically when `SITE_URL` contains `shahoriar.bd`. |
| `app/admin/seo/migration/page.tsx`, `app/api/admin/seo/overview/route.ts`, `lib/seo/*` (old-domain constants, user agents, GSC matching) | Admin-only. Review, no SEO impact. |
| `components/admin/AnnouncementsAndPollsManager.tsx`, comments | None. |

---

## Things Phase 1 could NOT fix

These are static files or external systems. Status as of 2026-11-28.

| What | Where | Status / note |
|---|---|---|
| LLM site guide + full context | `app/llms.txt/route.ts`, `app/llms-full.txt/route.ts` → `lib/seo/llms.ts` | **Dynamic now, nothing to edit.** Both read `SITE_URL`; once it is the new host they print a "moved from www.stocksimulator.tech" line automatically. Before the switch they deliberately do **not** announce the future host (removed in 4.4.33: answer engines would cite a host that is not canonical yet). |
| PWA manifest | `public/site.webmanifest` | **Done (4.4.34):** `start_url` and `scope` are relative (`/`), so they work on both hosts. |
| Android APK | [GitHub Release](https://github.com/zaifears/StockSimulatorBD/releases) (`tech.stocksimulator.zaifears`) | **Hardcoded to the old origin. Must be rebuilt.** See below. |
| Transactional email sender | `RESEND_FROM_EMAIL` env var, fallback in `lib/resendAdmin.ts` | Currently `hello@shahoriar.bd`. Verify the sending domain in Resend before relying on the fallback. |
| Links inside emails | `NEXT_PUBLIC_APP_URL` (falls back to `SITE_URL`) in `app/api/boss/send-request-email`, `app/api/coins/send-recharge-email`; password reset uses `SITE_URL` | Follow the env switch. If `NEXT_PUBLIC_APP_URL` is set, change it with `NEXT_PUBLIC_MAIN_DOMAIN`. |
| README badges | `README.md` | Live demo and APK download links |
| Firebase Auth authorized domains | Firebase console → Authentication → Settings | **Done 2026-11-28.** |
| Google OAuth client, JavaScript origins | Google Cloud Console → APIs & Services → Credentials | **Done 2026-11-28.** Needed by Google One Tap (`components/GoogleOneTap.tsx`). |
| reCAPTCHA (Enterprise key `StockSim_recap`) | Google Cloud → reCAPTCHA → key → Domain list | **Done 2026-11-28.** Server verifies with `RECAPTCHA_SECRET_KEY` (legacy secret of the same key, same value locally and on the VM), not domain-scoped. |
| Firebase auth handler domain | `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` (+ the `/__/auth` rewrite in `next.config.mjs`) | Currently `skilldash-c588d.firebaseapp.com`, so it is **not** tied to the site host and needs no change on switch day. Only if it is ever moved to the site host (see `docs/login-facebook-and-in-app-browsers.md`) does it have to move with the domain. |
| Google OAuth redirect URI | Google Cloud Console → OAuth client → **Authorized redirect URIs** | Only `https://skilldash-c588d.firebaseapp.com/__/auth/handler` is needed while the auth domain above is `firebaseapp.com`. No change. |
| GitHub OAuth app | GitHub → Developer settings → OAuth Apps → callback URL | Points at the `firebaseapp.com` handler, so no change while the auth domain stays there. Google, Facebook and GitHub sign-in were all tested working on the new host on 2026-11-28. |
| **Meta app (Log in with Facebook)** | developers.facebook.com → the StockSimulatorBD app | **App domains done 2026-11-28** (both hosts listed). Privacy policy / Terms / Data deletion URLs move on switch day (Phase 3). Dead policy URLs = Meta can restrict the app. |
| Email sign-in links | Firebase authorized domains | Covered by the row above. Links emailed before the switch still point at the old host and work during the Phase 4 hold. |
| Sync triggers | cron-job.org, 4 jobs (inventoried 2026-11-28, all `https://www.stocksimulator.tech/...`): **StockSimulatorBD - Category Sync** `/api/category-sync` (daily 10:15), **LankaBangla Sector Sync** `/api/lanka-sector-sync` (Mondays 10:20), **StockSimulatorBD Price Failsafe** `/api/price-failsafe-sync` (from 10:00 on trading days), **StockSimulator DSE Scraper** `/api/stock-sync` (from 10:00 on trading days). `price-feed` on the scraper VPS writes prices directly and is not domain-bound. | Edit all four URLs to the new host the same day as the redirect flip. Silent breakage otherwise. |
| Google Search Console | console | **Done 2026-11-28:** `shahoriar.bd` Domain property + `stocksimulator.shahoriar.bd` Domain property; `https://www.stocksimulator.tech/` URL-prefix property added for the move. Change of Address on switch day (Phase 3). |
| Bing Webmaster Tools | console | **Done 2026-11-28:** `shahoriar.bd` site added next to `stocksimulator.tech`. Use **Site Move** on switch day. Bing also feeds ChatGPT search and Copilot. |
| Contentful | Settings → Webhooks → revalidate webhook URL | Blog publishes stop revalidating and stop pinging IndexNow if missed. |
| IndexNow key file | `public/d05b525162794ca2b873dfa47648be57.txt` | Already served on the new host too (same app). `keyLocation` and submitted URLs must share a host, so after the switch submissions must use the new host. See `lib/indexNow.ts`. |
| Cloudflare purge in deploys | `scripts/deploy-vm.sh` (`CF_TOKEN_FILE`/`CF_ZONE_NAME`, `CF_ALIAS_TOKEN_FILE`/`CF_ALIAS_ZONE_NAME`/`ALIAS_HOST`) | **Done 2026-11-28:** purges both hosts on every deploy. At Phase 3 swap the roles (new host = `SITE_URL`, old zone purge until expiry), and drop the old-zone purge after Phase 5. |

### The APK is the biggest non-web risk

The Android APK (package id `tech.stocksimulator.zaifears`, distributed via
[GitHub Releases](https://github.com/zaifears/StockSimulatorBD/releases)) is a
TWA wrapping a specific origin. When `stocksimulator.tech` stops resolving,
**every installed copy breaks** and shows an error or whatever the new domain
owner serves.

The APK must be rebuilt against the new origin with new Digital Asset Links
(`public/.well-known/assetlinks.json`), and because it is distributed as a
direct download rather than through Play, existing installs will not
auto-update. Plan an in-app notice for app users well before the switch. The
signing keystore for this package lives outside this repo — whoever holds it
is the only one who can publish a rebuilt version that Android will accept as
a legitimate update.

---

## Phase 2: stand up the new domain (DONE 2026-11-28)

What was done, so nobody repeats it:

1. **DNS** (Cloudflare zone `shahoriar.bd`): the old `stocksimulator` CNAME to
   Vercel (which answered `402 DEPLOYMENT_DISABLED`) was replaced by
   `A stocksimulator → 129.225.126.188`, **Proxied**.
2. **Caddy** on the VM: the site block is now
   `www.stocksimulator.tech, stocksimulator.shahoriar.bd { … reverse_proxy 127.0.0.1:3010 … }`.
   Backup of the previous file: `/etc/caddy/Caddyfile.bak-2026-11-28-*`. Let's
   Encrypt issued the certificate through Cloudflare's proxy (HTTP-01) within
   seconds. The apex `stocksimulator.tech` block still redirects to www.
3. **Serve, not redirect.** Both hosts serve the same app. Because
   `NEXT_PUBLIC_MAIN_DOMAIN` still says www, every page on the new host emits
   `canonical: https://www.stocksimulator.tech/...` (verified on `/stocks/gp`),
   so Google keeps one canonical site and there is no duplicate-content problem.
   **Do not "helpfully" set the new domain as canonical before Phase 3.**
4. **Cloudflare cache rules** (zone `shahoriar.bd`, every rule scoped to
   `http.host eq "stocksimulator.shahoriar.bd"` so `live.` and `dse.` are not
   affected), in order: SS bypass API → SS public APIs (respect origin headers) →
   SS static assets (`/_next/static/`, 1 month) → SS public pages (1 day) →
   SS sitemap & llms (1 hour). Verified HIT/DYNAMIC as intended.
5. **Sign-in allowlists**: Firebase authorized domains, Google OAuth JavaScript
   origins, reCAPTCHA key domain list. Google, Facebook and GitHub sign-in tested
   working on the new host. (Google One Tap cannot be tested in Brave, which has
   no FedCM; use Chrome or Edge.)
6. `proxy.ts` `ALLOWED_ORIGINS` already includes the new host (API CORS).
7. **Google Search Console**: `shahoriar.bd` added as a Domain property and
   `stocksimulator.shahoriar.bd` as its own Domain property. They will
   show almost nothing until Phase 3, which is expected.
8. **Cloudflare purge on deploy**: `E:\.ssh\cloudflare-token_2.txt` (long-lived,
   Zone Read + Cache Purge on `shahoriar.bd`). `scripts/deploy-vm.sh` purges the
   whole `stocksimulator.tech` zone and only the `stocksimulator.shahoriar.bd`
   hostname (that zone also holds `live.` and `dse.`).
9. **Bing Webmaster Tools**: `shahoriar.bd` added (its numbers so far are the
   other `shahoriar.bd` sites, not this app).
10. **Sync triggers inventoried**: the four cron-job.org jobs in the table above.
11. **Change of Address path checked**: the `stocksimulator.tech` Domain
    property cannot start a move (it is still the target of an old move from
    `skilldash.live`, a domain no longer owned). The URL-prefix property
    `https://www.stocksimulator.tech/` (added 2026-11-28) shows the normal
    Change of address form, so the move is started from there in Phase 3.
12. **Meta app**: App domains now list `stocksimulator.tech` and
    `stocksimulator.shahoriar.bd`. Privacy policy, Terms and the data deletion
    URL (`/policy#data-deletion`) still point at www and move in Phase 3.

### Phase 2: what is still open

Nothing blocking. One reminder:

- **Search Console export**: done 2026-11-28 (Performance on Search and
  Generative AI features, kept outside the repo). Export again just before
  Phase 3 for the latest weeks.

## Phase 2b: tell users (about 3 weeks before Phase 3)

Site-wide notice on the current domain: the new address, why, and a link so people
can click through and bookmark it. Keep it a banner. **Do not use an interstitial
that blocks navigation**, and never put one in a redirect path later.

---

## Phase 3: the switch (target: 2027-01, one sitting, outside DSE hours)

Order matters. Everything in Phase 2 should be done first.

**Before you start:** take a crawl snapshot of the old site (every URL in
`sitemap.xml` plus the top pages from the GSC export) so you can check that
every one of them 301s to the same path on the new host afterwards.

1. **Canonical switch.** In `.env.local` (build-time) set
   `NEXT_PUBLIC_MAIN_DOMAIN=https://stocksimulator.shahoriar.bd` (and
   `NEXT_PUBLIC_APP_URL` if set); mirror it in the VM's
   `~/stocksimulator-web/.env`. Edit the two hardcoded FAQ answers in
   `app/blog/[slug]/page.tsx`. Rebuild and deploy (`bash scripts/deploy-vm.sh`).
   Verify on the new host: canonical, `sitemap.xml` `<loc>`s, `robots.txt`
   `Sitemap:` line and `/llms.txt` all show the new host, and `/llms-full.txt`
   prints the "Former Domain … 301-redirected" line.
2. **Redirect the old domain, path-preserving 301.** On the VM change the Caddy
   block so www stops serving and redirects:
   ```
   stocksimulator.shahoriar.bd {
   	encode zstd gzip
   	reverse_proxy 127.0.0.1:3010 { … same headers … }
   }
   www.stocksimulator.tech, stocksimulator.tech {
   	redir https://stocksimulator.shahoriar.bd{uri} permanent
   }
   ```
   (`caddy validate`, then `systemctl reload caddy`.) Alternatively a Cloudflare
   Single Redirect in the `stocksimulator.tech` zone, wildcard
   `http*://*stocksimulator.tech/*` → `https://stocksimulator.shahoriar.bd/${3}`,
   301, preserve query string. Pick one, not both.
   Then **purge both Cloudflare zones**, and test several deep URLs from the
   crawl snapshot: `/blog/x` must land on `/blog/x`, `/stocks/gp` on
   `/stocks/gp`, query strings kept, one hop (no chains through apex → www →
   new host), status **301**.
3. **Cache rules**: move the stocksimulator.tech page rules' intent to the
   `shahoriar.bd` zone (already done as "SS …" rules) and reduce the
   stocksimulator.tech zone to the redirect. Update `AGENTS.md` (deploy section,
   cache rules) and `scripts/deploy-vm.sh` `CF_ZONE_NAME`.
4. **Sync triggers**: in cron-job.org, edit the URL of all four jobs (Category
   Sync, LankaBangla Sector Sync, Price Failsafe, DSE Scraper) to the new host. Same day as step 2. Both cron routes are gated by `CRON_SECRET`; only
   the URL changes. The 301 would carry a GET through during the hold, but don't
   rely on it: once the domain lapses this silently stops price/category sync.
5. **Contentful** → Settings → Webhooks: revalidate webhook target → new host
   (`app/api/contentful/revalidate/route.ts`).
6. **Google Search Console** → the `https://www.stocksimulator.tech/`
   **URL-prefix** property (not the Domain property, which an old
   skilldash.live move blocks; see Phase 2 item 11) → Settings → **Change of
   address** → select `stocksimulator.shahoriar.bd` → Validate & update. The
   form on the new property's own Settings page is for moving *away from* it;
   don't use it. It validates the homepage redirect. Then submit the new
   `sitemap.xml` in the new property, and **keep the old sitemap submitted** in
   the old property for a few weeks: it makes Google recrawl the old URLs and
   see the 301s faster.
7. **Bing Webmaster Tools** → **Site Move** (old → new), submit the new sitemap.
8. **IndexNow**: submit the new URLs (`pnpm indexnow`, which must now run with the
   new `SITE_URL`); Bing, Yandex and others pick up the move quickly.
9. **LLM layer**: nothing to edit (dynamic). Confirm step 1's checks. Retrieval
   based AI systems read the "moved from" line literally; it is the closest thing
   to a change-of-address signal for them.
10. Update `README.md` and any profile links you control (GitHub repo URL field,
    LinkedIn, directories).
11. Rebuild and republish the APK against the new origin (new Digital Asset
    Links, see the APK note; existing installs won't auto-update).
12. Rotate the Resend sending domain if needed — verify it in Resend first, then
    update `RESEND_FROM_EMAIL`.
13. **Meta app**: change **Privacy policy URL** and **Terms of Service URL** to
    `https://stocksimulator.shahoriar.bd/policy`, and **Data deletion
    instructions URL** to `https://stocksimulator.shahoriar.bd/policy#data-deletion`.
    Test Log in with Facebook on the new host: desktop popup and the Messenger
    in-app browser.
14. Verification sweep — services that are **not** domain-scoped, so this is
    "confirm nothing needs changing" rather than an action:
    - **GA4 / Google Tag Manager**: check GTM for triggers or tags that hardcode
      the old domain.
    - **Cloudflare Web Analytics**: enable it on the `shahoriar.bd` zone if you
      want continuity (the CSP already allows its beacon since 4.4.34).
    - **Microsoft Clarity**, **LinkedIn Insight Tag**, **Sentry**: not
      domain-restricted; no action expected.
    - **Firebase Auth email templates**: only if a custom action URL was ever set.
    - Contentful content: author bios or in-body links hardcoding the old domain.

---

## Phase 4: hold (2027-01 to 2027-06)

- **Do not touch the redirects.** This is where the ranking transfer happens.
- Keep the old domain's Cloudflare zone, DNS and Caddy redirect alive until
  expiry. Keep the old GSC property verified so you can watch it drain.
- Move the notice to the new domain: "You are on our new home, please update your
  bookmark."
- Update backlinks you control: LinkedIn, GitHub repo and README, directories.
- Watch the new GSC property (Pages report: "Page with redirect" growing on the
  old property, indexed pages growing on the new one). Most rankings move in 4
  to 8 weeks.

## Phase 5: expiry (2027-06-18)

Let it lapse. By then Google has been serving the new URLs for months. Assume the
old domain will be picked up by someone else, so nothing should still depend on it.

Before it lapses, remove the old host from the Meta app (App domains, Valid OAuth
Redirect URIs), from the Google OAuth client's JavaScript origins, Firebase
authorized domains, the reCAPTCHA domain list, `ALLOWED_ORIGINS` in `proxy.ts`
and the Caddyfile. Whoever registers the domain next must not be able to receive
OAuth redirects meant for our app.

---

## Background for an agent picking this up cold

- **301 vs 302:** 301 means moved permanently and transfers ranking. 302 is
  temporary and does not. Caddy's `redir … permanent` and a Cloudflare
  redirect with status 301 both produce a 301.
- **Search Console properties do not merge.** The new property starts with no
  history. Historical data stays in the old property and is lost at expiry. The
  Change of Address tool is a declaration that accelerates re-indexing; the actual
  authority transfer is done by the 301s.
- **Why the timing matters:** once the domain expires there are no redirects at
  all. Every link, ranking and AI citation pointing at it dies at once. The whole
  plan is built around having months of live 301s before that date.
- **Why serving both hosts now is safe:** canonicals, sitemap and llms files all
  name www until the switch, so the new host is an alias, not a competitor.
- **If renewal becomes affordable, renewing is strictly better** than any
  migration. The best migration is the one you do not do. Roughly 50 USD/year for
  `.tech`. Auto-renew is currently off, so this needs a deliberate decision either
  way.
