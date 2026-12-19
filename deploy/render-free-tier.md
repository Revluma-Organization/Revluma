# Render free plan: keeping inside 750 hours

## Two free limits, not one — check BOTH mid-month

The instance-hours budget below is only half of Render's free ceiling. The
Hobby workspace also gets **5 GB of outbound bandwidth per month**, and
hitting either limit suspends **every** free service in the workspace until
the monthly reset:

| Limit | Hit on | Evidence |
|---|---|---|
| 750 instance hours | 2026-10-16 | Render: "[Important] Your free services have been suspended" |
| 5 GB bandwidth | 2026-11-07 | Render: "Workspace suspended — free bandwidth limit reached" |
| Suspected again ~2026-12-11 | backend down since; no hours math can explain it (two services max out at 48 h/day, so 750 h needs 15+ days) | wake workflow failing since 2026-12-11 |

Both limits reset on the 1st and services resume automatically — no email
action needed, but **restore any paused Supabase project first**, or the
backend crash-loops on a dead database the moment it wakes.

**Around the 15th of every month: Render → Billing → check instance hours
*and* bandwidth on one screen.** If bandwidth is past ~3 GB with half the
month left, pause background syncs or cut `STORE_SYNC` frequency before the
suspension cuts you off. While the service is suspended the database sees no
traffic, so Supabase Free also auto-pauses it after 7 days
("Revluma-Database", paused 2026-12-18) — restore it in the Supabase
dashboard before Render comes back.

## Keeping inside 750 hours

> **Active — nothing has moved to Cloudflare.** Both services run on
> Render's free plan behind Cloudflare free DNS. A Cloudflare Containers
> migration is fully prepared but **staged only**: it requires the paid
> Workers plan (~$5/month), see deploy/cloudflare.md. The nightly nap and
> `.github/workflows/backend-wake.yml` below are live policy.

Both services run on Render's free plan in one workspace:

| Service | URL |
|---|---|
| Revluma-backend (Node) | https://api.getrevluma.com (app traffic, see api-custom-domain.md) and https://revluma-backend-lqve.onrender.com |
| Revluma-Python (FastAPI) | https://revluma-python-swwk.onrender.com |

Render Free gives **750 instance hours per workspace per month**. When they run
out, Render suspends **every** free service in the workspace until the 1st.
Two services awake around the clock need 1,488 hours in a 31-day month (1,440 in
a 30-day month), about twice the allowance. So they are no longer both kept
awake.

## The policy

1. **Backend: awake around the clock**, except a short nightly nap. Its
   keep-alive (`Backend/src/utils/keepAlive.js`) pings its own `/health` every
   10 minutes so Render never puts it to sleep. The waitlist, sign-in,
   dashboard and Shopify webhooks stay instant.
2. **Python: on demand.** Nothing pings it any more. It wakes when someone uses
   Rev and Render puts it back to sleep after 15 minutes without traffic.
   - The first Rev request after it has slept waits for one wake-up call (about
     a minute) instead of failing (`Backend/src/services/pythonPresence.js`).
   - Opening Rev (the conversation list) starts the wake-up in the background,
     so Python is usually up by the time a question is sent.
   - Scheduler jobs that call Python (business state, recommendation outcomes,
     alerts, morning briefings, feature, recovery and churn queues, intelligence
     automation) run only while Python is in use and for 5 minutes after. While
     it sleeps they skip their tick quietly: no failure is recorded and no alert
     is raised. Their work waits in Postgres and runs the next time Python is
     awake.
   - Store sync and webhook recovery always run. Their Python calls (RFM, cart
     scoring) defer while Python sleeps. Webhook RFM calls never wake it.
   - `/ready` no longer wakes Python. It reports `python_sleeping: true` and
     stays `ready` while Python is asleep on purpose.
3. **Nightly backend nap**, ending at 05:30 UTC (06:30 Lagos). The backend skips
   its own ping, so Render puts it to sleep about 15 minutes later.
   `.github/workflows/backend-wake.yml` wakes it at 05:31 UTC, with a second try
   at 05:47. GitHub Actions is free for this public repository.
   - December 2026: 150 minutes (03:00 to 05:30 UTC). December started with both
     services awake 24/7, so about 50 hours were already used by 2 December.
   - Other months: 90 minutes (04:00 to 05:30 UTC).
   - During the nap the first visitor waits about a minute while the backend
     wakes. The waitlist page retries for up to about 90 seconds and says
     "Starting up" instead of showing an error.

On demand mode switches on by itself on Render (Render sets `RENDER=true`).
Local development and CI behave exactly as before.

## Settings (Render, Revluma-backend, Environment)

| Variable | Default | Effect |
|---|---|---|
| `PYTHON_ALWAYS_ON` | unset | `true`: old behaviour. Python is pinged, every job runs on schedule, and there is no nap. Use this once Python is on a paid instance. |
| `PYTHON_ON_DEMAND` | on when `RENDER=true` | `false` turns on demand mode off. |
| `KEEPALIVE_NAP_MINUTES` | 150 in Dec 2026, 90 otherwise | Nap length in minutes, ending at 05:30 UTC (max 360). `0` means no nap. |
| `KEEPALIVE_NAP` | unset | `off` disables the nap. |
| `PYTHON_BACKGROUND_WINDOW_MS` | 300000 | How long after real use background Python jobs may run. |
| `PYTHON_WAKE_TIMEOUT_MS` | 90000 | How long a Rev request waits for Python to wake. |

## The hours

The figures assume Rev keeps being used at about November's pace: 40 active hours
across the month, so roughly 30 to 55 hours of Python awake time.

| Month | Before (both 24/7) | Backend | Python budget left | Total at ~40 h Python | Cut |
|---|---|---|---|---|---|
| December 2026 | 1,488 h | ~50 h already used + ~644 h | ~56 h | ~734 h | ~51% |
| 31-day month | 1,488 h | 744 h - 46.5 h nap = 697.5 h | 52.5 h | ~737.5 h | ~50.4% |
| 30-day month | 1,440 h | 720 h - 45 h nap = 675 h | 75 h | ~715 h | ~50.3% |

The cut is never below **49.6%**, which is the 750-hour cap divided by 1,488.
Each hour Rev is not used saves another hour.

**Check Render, then Billing, around the 15th.** If Revluma-Python is already
past about half its budget (about 28 hours in December), set
`KEEPALIVE_NAP_MINUTES=210` on the backend for the rest of the month.

## When to change this

When the first real merchant connects a store, Rev must answer at any hour.
Move Python to a paid instance (Render Starter is $7 a month) and set
`PYTHON_ALWAYS_ON=true` on the backend.
