/**
 * Revluma API router — Cloudflare Containers (deploy/cloudflare.md).
 *
 * One Worker, two container-backed Durable Object classes on the
 * `durable_object` scheduling policy (raw Durable Object Container API):
 *
 *   RevlumaNodeContainer    Express API (Backend/)         port 8080
 *   RevlumaPythonContainer  FastAPI intelligence (python/)  port 8000
 *
 * Routing: everything except /_py/* goes to Node. /_py/* is stripped and
 * proxied to Python — that is what PYTHON_SERVICE_URL
 * (https://api.getrevluma.com/_py) points Node at, so Node's existing calls
 * to `${PYTHON_SERVICE_URL}/health`, `/rev/stream`, … need no changes.
 *
 * Proxy headers (set here, before the Durable Object rewrites the URL to the
 * container's internal origin): the original hostname rides in
 * x-forwarded-host — Backend/src/utils/publicApiHost.js prefers it over the
 * container's internal Host — and x-forwarded-for is normalised to the real
 * client IP from CF-Connecting-IP so Express's trust-proxy rate limiting sees
 * exactly one honest hop.
 *
 * Environment: every string in the Worker environment (wrangler.toml [vars]
 * plus `wrangler secret put` values) is passed to the container process on
 * every start, so containers never bake secrets into the image.
 */
import { DurableObject } from "cloudflare:workers";

const NODE_PORT = 8080;
const PYTHON_PORT = 8000;
const PYTHON_PREFIX = "/_py";
// 1/4 vCPU, 1 GiB — the size these services ran at on Render free.
const NODE_INSTANCE = "basic";
const PYTHON_INSTANCE = "basic";
// Stop after 15 idle minutes (platform max is 6 h). The keep-alive ping
// every 10 minutes keeps Node awake; Python sleeps like it did on Render
// free and wakes when Rev is used.
const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
// First Node boot runs `prisma migrate deploy` before it listens; Python
// imports its ML stack. Either way /health must answer within this window.
const READY_DEADLINE_MS = 90 * 1000;

/** Plain entries of the Worker env — vars and secrets — plus overrides. */
function containerEnv(env, overrides = {}) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === null || value === undefined || typeof value === "object") continue;
    out[key] = String(value);
  }
  return Object.assign(out, overrides);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Shared behaviour of both services: start the container with this Worker's
 * env, wait until the app answers /health, proxy requests, and stop the
 * container after idle minutes.
 */
class ContainerService extends DurableObject {
  port = 0;
  instance = "lite";
  starting = null;

  constructor(ctx, env) {
    super(ctx, env);
    const container = this.ctx.container;
    if (container?.running) {
      // A Durable Object restart (deploy, eviction) does not carry the idle
      // timeout over — re-arm it for the container that is already running.
      void this.ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(IDLE_TIMEOUT_MS));
    }
  }

  async fetch(request) {
    await this.ensureStarted();
    // The container only ever sees the internal origin; x-forwarded-* already
    // carries what the app needs to reconstruct the public request.
    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return this.ctx.container.getTcpPort(this.port).fetch(forwarded);
  }

  async ensureStarted() {
    if (this.starting) return this.starting;
    if (this.ctx.container?.running) return;
    // Concurrent first requests share one start + readiness wait.
    this.starting = this.startContainer().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async startContainer() {
    const container = this.ctx.container;
    if (!container) throw new Error("no container binding for this Durable Object");
    if (container.running) return;
    container.start({
      image: container.images.base,
      instance: this.instance,
      enableInternet: true, // Shopify, email, AI providers, keep-alive hairpin
      env: containerEnv(this.env, { PORT: String(this.port) }),
    });
    await container.setInactivityTimeout(IDLE_TIMEOUT_MS);
    await this.waitUntilReady();
  }

  async waitUntilReady() {
    const port = this.ctx.container.getTcpPort(this.port);
    const deadline = Date.now() + READY_DEADLINE_MS;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        const response = await port.fetch("http://container/health", {
          signal: AbortSignal.timeout(2000),
        });
        await response.body?.cancel();
        if (response.ok) return;
        lastError = new Error(`health returned ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      await sleep(500);
    }
    throw new Error(`container did not become ready on port ${this.port}`, { cause: lastError });
  }
}

export class RevlumaNodeContainer extends ContainerService {
  port = NODE_PORT;
  instance = NODE_INSTANCE;
}

export class RevlumaPythonContainer extends ContainerService {
  port = PYTHON_PORT;
  instance = PYTHON_INSTANCE;
}

/** The request to hand to a Durable Object, with the proxy headers added. */
function proxied(request, targetUrl) {
  const url = targetUrl ? targetUrl.toString() : request.url;
  const init = {
    method: request.method,
    headers: new Headers(request.headers),
    redirect: request.redirect,
  };
  // A body on GET/HEAD would make the Request constructor throw; the edge
  // never needs one.
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
  }
  const forwarded = new Request(url, init);
  forwarded.headers.set("x-forwarded-host", new URL(request.url).hostname);
  forwarded.headers.set("x-forwarded-proto", "https");
  const clientIp = request.headers.get("cf-connecting-ip");
  if (clientIp) forwarded.headers.set("x-forwarded-for", clientIp);
  return forwarded;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isPython =
      url.pathname === PYTHON_PREFIX || url.pathname.startsWith(`${PYTHON_PREFIX}/`);
    let target = null;
    if (isPython) {
      target = new URL(request.url);
      target.pathname = url.pathname.slice(PYTHON_PREFIX.length) || "/";
    }
    // One fixed instance per service: the scheduler and sync leases assume a
    // single writer (same as the single Render instances they replace).
    const binding = isPython ? env.REVLUMA_PYTHON : env.REVLUMA_NODE;
    const name = isPython ? "revluma-python" : "revluma-node";
    const stub = binding.get(binding.idFromName(name));
    return stub.fetch(proxied(request, target));
  },
};
