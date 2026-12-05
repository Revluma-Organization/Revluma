# Turning on Sentry

The code is installed and live. It is **inert**: with no DSN it does nothing,
costs nothing, and cannot break the app. This is the last step — four short
tasks, about fifteen minutes, no code.

Read this once before starting. The order matters because each step verifies
the previous one.

---

## What you are doing, and why it is worth it

Revluma has had three production outages that looked like this:

> a merchant says "the overview page went blank"

and the only evidence was a screenshot. No stack trace, no idea which merchant,
no idea whether it happened once or to everyone.

After this, the same crash arrives as a ticket containing the component that
threw, the page it was on, the browser, and which deploy introduced it — usually
before the merchant finishes typing the message.

**Two projects, not one.** The dashboard (browser, `@sentry/react`) and the API
(Node, `@sentry/node`) get separate DSNs. It is tempting to reuse one. Don't:
a browser crash and a server crash in the same inbox means you cannot answer
"is this hitting everyone or one merchant with an old tab open?", which is the
first question either way.

---

## Before you start: pick a region

Sentry stores data in **either the US or the EU**, and you choose when you
create the organization. **This cannot be changed later** — the only fix is a
new organization.

- Choose **US** unless you have a specific reason for the EU.
- If you do choose EU, note that your ingest host is
  `o123456.ingest.de.sentry.io`, **not** `...us.sentry.io`.

This matters more than it sounds: sending to the wrong region fails with an
HTTP 403 that looks exactly like a broken key, and the SDK hides transport
errors on purpose, so every event is dropped silently. You would find out
months later. The check script in step 4 exists to catch precisely this.

---

## Step 1 — Create the account and the two projects

1. Go to <https://sentry.io/signup/> and sign up. The free **Developer** plan is
   enough: 5,000 errors a month, 1 user, 30-day history. No credit card.
   - You get a 14-day Business trial automatically. Let it lapse to Developer;
     you do not need to cancel anything.
2. Create the organization when prompted, choosing your region.
3. Create the first project:
   - Platform: **JavaScript → React**
   - Name: `revluma-dashboard`
4. Create the second project:
   - Platform: **Node.js** (or "JavaScript → Node.js")
   - Name: `revluma-api`

### If Sentry shows you an agent/coding-assistant screen

Sentry's onboarding may greet you with **"Set up Sentry using your coding
agent"** and a one-time `sntryh_…` handoff code. **Skip it.** Click **Skip
setup**, or the **"Prefer to do it yourself? Set up manually"** link underneath.

That flow installs the Sentry CLI, runs a sign-in against your account, and
then tries to add the SDK to your source. The SDK is already committed and
live here — running it would at best do nothing and at worst add a second,
conflicting initialisation. The handoff code is also single-use and has to be
pasted into a shell that can reach `cli.sentry.dev`; this guide needs neither.

You are only after two strings, the DSNs. Nothing else on that screen is
useful to you.

### Where the DSN actually is

**Settings → Projects → `<project>` → SDK Setup → Client Keys (DSN).** The
value looks like `https://abc123@o456.ingest.us.sentry.io/7890123`.

Ignore any generated snippet; you are not pasting code anywhere.

---

## Step 2 — Copy the two DSNs

For each project: **Settings → Projects → `<project>` → SDK Setup → Client Keys
(DSN)**.

You want the value that looks like:

```
https://abc123def456@o123456.ingest.us.sentry.io/7890123
```

Copy each one somewhere safe, labelled. They are not secrets in the way a
password is — a DSN can only submit events, not read them — so pasting into
Render/Vercel is fine. Do not commit them to the repository.

---

## Step 3 — Verify both DSNs before configuring anything

This repository has a script that sends a real event the same way the SDK does
and reports whether Sentry accepted it. Run it **before** wiring anything up, so
a bad copy fails here and not silently in production.

From the repository root:

```bash
node scripts/verify-sentry.mjs --dsn 'https://...dashboard dsn...' --tag dashboard
node scripts/verify-sentry.mjs --dsn 'https://...api dsn...'       --tag api
```

**Expected:** `PASS` and an event id. Then open the project in Sentry and confirm
you can see `Revluma Sentry verification (dashboard)` in the issue stream.

**If it says FAIL**, the message names the cause. The common ones:

| Message | What it means |
|---|---|
| `HTTP 403` mentioning region | The DSN is for the other region. Re-copy from the correct dashboard. |
| `HTTP 401` | The key is disabled or was rotated. Check Client Keys. |
| `project ... not found` | A digit is missing from the DSN — paste it again from the source. |
| `not a URL` / `no project id` | Only part of the DSN was copied. |
| `Could not reach` | No network, or the host is misspelled. |

Note: this script needs to reach `*.ingest.sentry.io`. It will not work from a
locked-down environment that blocks outbound HTTPS.

---

## Step 4 — Configure the dashboard (Vercel)

The dashboard is built by Vercel, so the DSN has to exist **at build time**.
Setting it on a running deployment does nothing until you rebuild.

1. Vercel → project **revluma** → **Settings → Environment Variables**
2. **Add New**:
   - Key: `VITE_SENTRY_DSN`
   - Value: the **dashboard** DSN
   - Environments: **Production** and **Preview**
3. Save.
4. **Deployments → the top deployment → ⋯ → Redeploy.** (Or push any commit.)
   - Uncheck "use existing build cache" if offered, otherwise the old build
     without the DSN may be reused.

**Expect nothing to change visually.** The dashboard looks identical whether or
not reporting is on. That is by design.

---

## Step 5 — Configure the backend (Render)

1. Render → service **Revluma-backend** (the one at `api.getrevluma.com`)
2. **Environment → Add Environment Variable**
3. Key: `SENTRY_DSN`, value: the **api** DSN
4. Save. Render redeploys automatically.

Optional (safe defaults are already correct, set only if you want them):

| Variable | Default | Notes |
|---|---|---|
| `SENTRY_ENVIRONMENT` | `production`/`development` from `NODE_ENV` | Labels events |
| `SENTRY_RELEASE` | `RENDER_GIT_COMMIT` | Which deploy an error came from |
| `SENTRY_TRACES_SAMPLE_RATE` | `0` | Leave at 0. Tracing would spend the error quota. |

---

## Step 6 — Source maps (optional, but this is what makes a stack trace useful)

Without this, a production crash reads:

```
TypeError: Cannot read properties of undefined (reading 'replaceAll')
    at index-Brcdg1ep.js:412:8891
```

which tells you *which build* broke and nothing about *where*. With it, the
same event points at `findingDisplay.ts:70`. Worth ten minutes.

You need one more thing from Sentry: a **build auth token**, which is different
from the DSN and can upload source maps.

1. Sentry → **Settings → Auth Tokens → Create New Token**
2. Scopes: **`project:releases`** (add `org:read` if the project picker is
   awkward). Nothing else.
3. Copy it — it is shown once.

Then in Vercel, add three more environment variables (Production + Preview):

| Key | Value |
|---|---|
| `SENTRY_AUTH_TOKEN` | the token from the list above |
| `SENTRY_ORG` | your organization slug (in the URL: `sentry.io/organizations/<slug>/`) |
| `SENTRY_PROJECT` | `revluma-dashboard` |

Redeploy. The build log will mention `@sentry/vite-plugin`; if the upload
succeeds, stacks are readable in Sentry.

**If you skip this step, nothing breaks.** Builds run exactly as before and
stack traces stay minified. The variable is optional on purpose: a monitoring
tool must never be able to fail a deploy.

**This is safe to get wrong.** If the token is invalid or revoked the build
still succeeds, the upload fails, and the source maps are **deleted from the
output anyway** — so a bad token costs you readable stack traces, never a leak
of the dashboard's source. That is verified in the test suite.

## Step 7 — Prove it works end to end

Do both. A reporter you have not seen receive an event is a reporter you do not
know works.

### Dashboard

1. Open <https://getrevluma.com/dashboard> and sign in.
2. Open the browser console (F12 → Console).
3. Paste this and press Enter:

```js
setTimeout(() => { throw new Error("Revluma Sentry test — safe to ignore"); }, 0);
```

4. Within about ten seconds the error appears in the `revluma-dashboard` project,
   tagged with the route you were on and the release SHA.

**Why `setTimeout`:** Sentry installs default global handlers, so a thrown error
is captured automatically — but React's dev overlay and some bundler error
handling can swallow a directly-thrown one. Deferring it by a tick makes the
throw happen where nothing else is listening. This is a real thrown error, not
a Sentry API call, so it tests the same path a merchant's crash takes.

5. Afterwards, in Sentry, **Archive** or **Resolve** that issue so it does not
   pollute the inbox.

### Backend

The backend reports only genuine server faults (no status, or status ≥ 500).
Expected user mistakes — a bad password, a failed validation — are deliberately
excluded, because they are not incidents and would bury the real ones.

Easiest real trigger, signed in as a merchant, hit an endpoint that is not
allowed to fail. If you would rather not poke production, the alternative is:

```bash
curl -i -X POST https://api.getrevluma.com/api/waitlist/application \
  -H 'Content-Type: application/json' -d '{"not":"valid"}'
```

A 400 from this is **expected and will not report** — that is correct
behaviour, not a failure. To see a report you need a 5xx. If nothing 5xx's
naturally, the honest option is to wait for the first real one and confirm it
arrives; the verification script in step 3 already proved the DSN and key work.

---

## Step 8 — Turn on the quota guards (2 minutes, do not skip)

The free plan drops every event after 5,000 in a month. **The quota is consumed
fastest during an incident** — the bug that fires 5,000 times in an afternoon is
exactly the one you need reports for, and it is the one that turns the lights
off for the rest of the month. Two settings make that much less likely:

1. **Spike protection** — Settings → **Spike Protection**, per project, on. This
   drops sudden floods above a threshold derived from normal traffic.
2. **Inbound filters** — Settings → **Inbound Filters**, per project: enable
   *filter out errors known to be caused by browser extensions* and *filter out
   localhost*. This is free volume back.
3. Optional: **Client Keys → Rate Limits** → 150 events/day per key. Enough for
   a real incident, not enough to burn the month in an hour.

Tracing is already off (`tracesSampleRate: 0`), so transaction events cannot eat
the error quota. Leave it that way until there is a reason.

---

## What you get when an error arrives

For a dashboard crash:

- the exception and its stack
- the **component** that threw, from the React component stack
- the **route** it happened on
- the **release** (commit SHA), so you can see which deploy introduced it
- whether it is one merchant or many — via the event count and breadcrumbs

For a server error:

- the exception and stack
- `request_id` — the same id written to the `unhandled_error` log line and
  returned to the client, so a Sentry event joins to the exact response
- method, route, and user id

**What is never collected:** cookies, request bodies, HTTP headers, form input,
and URL query *values*. Query parameter *names* are kept, so `?finding=` still
explains a crash without revealing which finding a merchant was reading. This
matters because the dashboard shows merchant revenue.

---

## Troubleshooting

**Events do not appear, but the script passed.**
Build-time variable not picked up. Confirm `VITE_SENTRY_DSN` is set for
*Production*, then redeploy **without** the build cache. Check the deployed
bundle contains the DSN: open DevTools → Sources, search for `ingest.sentry.io`.
If it is absent, the build did not see the variable.

**The dashboard works but you see no `revluma-dashboard` events at all after a
week of real traffic.** That may simply be accurate — the overview crashes were
fixed in #649–#651. Confirm with the test throw in step 7.

**Backend events never arrive.** Check `SENTRY_DSN` is on the **web** service,
not a worker or the Python service. Render logs a startup line; if the DSN were
malformed the app still boots (reporting is inert), so an empty inbox is not
proof of a bad DSN — run the script from step 3 with the same value.

**Everything is a duplicate.** Expected. React StrictMode double-renders in
development, and Sentry deduplicates by fingerprint. Production does not
double-render.

---

## If you would rather not do this now

Nothing breaks. The code ships inert, costs nothing, reports nothing. But the
next outage will be diagnosed from a screenshot again — which is the exact
problem this was built to end. Fifteen minutes now is the trade.

---

## Reference: what the code does

| File | Role |
|---|---|
| `Frontend/Dashboard/src/lib/monitoring/sentry.ts` | Dynamic-imports `@sentry/react` only when `VITE_SENTRY_DSN` is set; boundary captures; scrubbing |
| `Frontend/Dashboard/src/components/ErrorBoundary.tsx` | `componentDidCatch` → `captureBoundaryError` with component stack + route |
| `Frontend/Dashboard/vite.config.ts` | Passes `VITE_SENTRY_RELEASE` into the bundle; `VITE_RELEASE` fallback from commit SHA |
| `Backend/src/configs/sentry.js` | `initSentry`, `captureError`, scrubbing; inert without `SENTRY_DSN` |
| `Backend/server.js` | Initialises before any other module, so boot failures are reported |
| `Backend/src/middlewares/globalHandler.js` | Reports only no-status or ≥500, tagged with `request_id` |
| `scripts/verify-sentry.mjs` | Sends a real envelope and tells you whether Sentry accepted it |
