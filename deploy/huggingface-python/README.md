---
title: Revluma Intelligence
emoji: 📈
colorFrom: blue
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---

# Revluma Python service on Hugging Face (free)

The Python service moves from Render to a free Hugging Face Docker Space, so
the Render backend becomes the only service on Render's free plan.

## Why

- Render Free gives **750 instance hours a month per workspace**, enough for one
  service running all month, not two. Once they run out, Render suspends every
  free service until the 1st.
- The backend keepalive (`Backend/src/utils/keepAlive.js`) pings both services
  every 10 minutes, so both run around the clock: about 1,488 hours a month.
- A free Hugging Face Space (CPU basic) costs $0, needs no card and gives
  2 vCPU and 16 GB RAM. Render Free gives 0.1 CPU and 512 MB. It sleeps only
  after 48 hours with no traffic, and the existing 10-minute keepalive keeps it
  awake.
- Result: Render runs one service (about 744 hours a month, under 750) and the
  Python service gets more CPU and memory. No code changes are needed.

## Setup (about 15 minutes)

1. **GitHub read-only token.** On GitHub, go to Settings, Developer settings,
   Fine-grained tokens, Generate new token.
   - Resource owner: `Revluma-Organization`.
   - Repository access: only `Revluma`.
   - Permissions: Contents **Read-only**.
   - Expiry: the longest available. Copy the token.
2. **Create the Space.** On huggingface.co, go to New Space.
   - Name: `revluma-intelligence`.
   - SDK: **Docker**, Blank template.
   - Hardware: **CPU basic (free)**.
   - Visibility: **Public**. Only this Dockerfile and README are in the Space;
     the code stays private on GitHub, and every endpoint except `/health`
     needs `x-internal-key`.
3. **Upload the two files.** In the Space, open Files, then "Add file", then
   "Upload files". Upload `Dockerfile` and `README.md` from this folder.
4. **Secrets.** In the Space, go to Settings, then "Variables and secrets".
   - Add a **secret** `GITHUB_TOKEN` with the token from step 1.
   - Copy **every** environment variable from Render (Revluma-Python,
     Environment) as Space **secrets**, with the same names and values:
     `DATABASE_URL`, `ML_INTERNAL_KEY`, `REDIS_URL`, `MLFLOW_TRACKING_URI`,
     `GEMINI_API_KEY`, `BACKEND_URL` and the rest (`python/.env.example`
     lists the names).
   - Do not copy `PORT`.
5. **Wait for the build.** It takes about 5 to 10 minutes. The status turns
   **Running**. Open `https://<your-hf-username>-revluma-intelligence.hf.space/health`;
   it should return `"status": "ok"`.
6. **Switch the backend.** In Render, open Revluma-backend, then Environment.
   Set `PYTHON_SERVICE_URL` to `https://<your-hf-username>-revluma-intelligence.hf.space`
   (no trailing slash). Save; Render redeploys the backend.
7. **Verify.** Open `https://revluma-backend-lqve.onrender.com/ready`.
   - `python_ready` must be `true`, with `python_build` showing the latest commit.
   - Then send Rev one chat message from the dashboard.
8. **Turn the old service off.** In Render, open Revluma-Python, Settings, then
   **Suspend Service**. Delete it after a week of no problems. Suspending stops
   it using free hours.

**Rollback:** set `PYTHON_SERVICE_URL` back to
`https://revluma-python-swwk.onrender.com` and resume the Render service.

## Updating the code

The Space builds from `main` on GitHub. Choose one way to rebuild after a merge
that changes `python/`:

- **Manual:** in the Space, open Settings, then **Factory rebuild**.
- **Automatic:** add a GitHub repo secret `HF_TOKEN` (a Hugging Face token with
  *write* access) and a repo variable `HF_SPACE_ID` (for example
  `your-hf-username/revluma-intelligence`). The workflow
  `.github/workflows/deploy-python-hf.yml` then rebuilds the Space on every
  push to `main` that touches `python/`.

## Good to know

- Hugging Face can restart free Spaces for maintenance, as Render does. The
  backend's `/ready` page shows whether Python is reachable.
- Never put secrets in the Dockerfile or the README. Space files are public.
