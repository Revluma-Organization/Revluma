# Revluma Python service on Koyeb (free)

This moves the Python service off Render, so the backend is the only service on
Render's free plan.

## Why

- Render Free gives **750 instance hours a month per workspace**. That's enough
  for one service running all month, not two. When the hours run out, Render
  suspends every free service until the 1st.
- The backend keepalive (`Backend/src/utils/keepAlive.js`) pings both services
  every 10 minutes, so both run around the clock. That's about 1,488 hours a month.
- Koyeb's free Hobby plan includes **one free web service**: 512 MB RAM and
  0.1 vCPU, the same size as Render Free. It normally needs no card, though
  Koyeb asks for one in some regions; that is a $1 verification hold, not a
  charge.
- Result: Render runs one service (about 744 hours, under 750). Python runs on
  Koyeb at the same speed as today. No application code changes.

The image is `python/Dockerfile` (Python 3.11.9). Its start command and
`/health` were tested locally.

## Setup (about 15 minutes)

1. Sign up at koyeb.com with **GitHub** and pick the free **Hobby** plan.
2. Click **Create Service**, choose **Web service**, then **GitHub**.
   - Install the Koyeb GitHub app on `Revluma-Organization`, with access to the
     `Revluma` repo only.
   - Repository: `Revluma`. Branch: `main`.
3. **Builder:** choose **Dockerfile**.
   - Dockerfile location: `python/Dockerfile`
   - Work directory: `python`
4. **Environment variables:** copy **every** variable from Render (open
   Revluma-Python, then Environment) with the same names and values. That
   includes `DATABASE_URL`, `ML_INTERNAL_KEY`, `REDIS_URL`,
   `MLFLOW_TRACKING_URI`, `GEMINI_API_KEY`, `BACKEND_URL` and the rest.
   `python/.env.example` lists the names.
   - Mark the keys and URLs as **Secret**.
   - Do not copy `PORT`.
5. **Instance:** **Free**. **Region:** **Frankfurt**, the closest to our
   Supabase database in Ireland.
6. **Ports / health check:** port `8000`, protocol HTTP. Set the health check
   to HTTP path `/health`.
7. **Service name:** `revluma-python`. Click **Deploy**. The first build takes
   about 5 to 10 minutes.
8. **Test it.** Open `https://<your-app>.koyeb.app/health`. It should return
   `"status": "ok"`. After the models load, `model_status` should match what
   Render shows today (`beta_ready`).
9. **Switch the backend.** In Render, open Revluma-backend, then Environment.
   Set `PYTHON_SERVICE_URL` to `https://<your-app>.koyeb.app` with no trailing
   slash. Save; Render redeploys.
10. **Verify.** Open `https://revluma-backend-lqve.onrender.com/ready`. Check
    that it shows `python_ready: true` and `python_model_status: beta_ready`.
    Then send Rev one chat message in the dashboard.
11. **Stop the old service.** In Render, open Revluma-Python, Settings, then
    **Suspend Service**. Suspended services use no hours. Delete it after a
    week with no problems.

**Rollback:** set `PYTHON_SERVICE_URL` back to
`https://revluma-python-swwk.onrender.com` and resume the Render service.

## Updates

Koyeb redeploys automatically on every push to `main`. To limit rebuilds to
Python changes, open the service, then Settings, Build, and set the
watched paths to `python/**` if that option is available.

## Good to know

- If Koyeb puts the free service to sleep when idle, the backend's 10-minute
  keepalive keeps it awake, as it does on Render today.
- `/health` may show `"build": "unknown"`, because the Docker image has no git
  metadata. That is cosmetic.
- Every endpoint except `/health` requires the `x-internal-key` header, same
  as on Render.
