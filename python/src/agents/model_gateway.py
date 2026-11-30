"""Privacy-bounded provider gateway with explicit roles and one bounded retry.

Cross-provider fallback is opt-in through ``AI_FALLBACK_PROVIDERS``. Only a
configured, credentialed, task-compatible provider may receive the same prompt.
Prompt content, credentials, customer records, and raw provider errors never enter
logs or operational metrics.
"""
from __future__ import annotations

import importlib.util
import logging
import os
import re
import time
from contextvars import ContextVar
from typing import Any

import httpx

logger = logging.getLogger("rev.model_gateway")
_last_generation: ContextVar[dict | None] = ContextVar("rev_last_generation", default=None)
# Provider-reported usage of the most recent request in this context. Only
# token counts are kept; never prompts or output.
_last_usage: ContextVar[dict | None] = ContextVar("rev_last_usage", default=None)


def last_generation_metadata() -> dict | None:
    """Provider metadata for this request context; never includes prompts or content."""
    value = _last_generation.get()
    return dict(value) if isinstance(value, dict) else None


# Defaults track models that new Gemini API projects can actually call.
# ``gemini-2.5-flash`` is deprecated, restricted to existing users and is
# re-routed on 2026-12-01, so it is no longer a safe default. Deployments
# override these with GEMINI_MODEL / GEMINI_FAST_MODEL; the model that served
# each call is always recorded in telemetry and traces.
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "").strip() or "gemini-3.6-flash"
GEMINI_FAST_MODEL = os.environ.get("GEMINI_FAST_MODEL", "").strip() or "gemini-3.5-flash-lite"
RETRYABLE_CATEGORIES = frozenset({"timeout", "rate_limited", "provider_unavailable", "connection_failed"})
MODEL_NAME = re.compile(r"[A-Za-z0-9._:-]{1,120}\Z")
THINKING_LEVELS = ("minimal", "low", "medium", "high")
_GEMINI_VERSION = re.compile(r"gemini-(\d+)(?:\.(\d+))?")
_PROVIDER_ERROR_TYPE = re.compile(r"[A-Za-z_]{1,60}\Z")


def _gemini_version(model: str) -> tuple[int, int]:
    match = _GEMINI_VERSION.match(model or "")
    if not match:
        return 0, 0
    return int(match.group(1)), int(match.group(2) or 0)


def _supports_minimal_thinking(model: str) -> bool:
    major, minor = _gemini_version(model)
    # Gemini 4 models, 3.8 Flash and the Pro models reject ``minimal``.
    return major == 3 and minor <= 6 and "pro" not in model


def gemini_thinking_level(model: str, role: str) -> str | None:
    """Thinking level for Gemini 3+ models (``None`` for older families).

    Gemini 3 and later replace ``thinkingBudget`` with ``thinkingLevel`` and
    cannot disable thinking. Interactive roles default to the lowest level the
    model accepts; operators can raise it per role without a code change.
    """
    major, _minor = _gemini_version(model)
    if major < 3:
        return None
    env_name = "GEMINI_FAST_THINKING_LEVEL" if role == "fast" else "GEMINI_DEEP_THINKING_LEVEL"
    level = os.getenv(env_name, "minimal" if role == "fast" else "low").strip().lower()
    if level not in THINKING_LEVELS:
        level = "low"
    if level == "minimal" and not _supports_minimal_thinking(model):
        level = "low"
    return level


def gemini_generation_config(model: str, max_tokens: int, *, role: str) -> dict:
    """Model-family-aware ``generationConfig`` for the Gemini REST API.

    * Gemini 2.5 Flash/Flash-Lite: thinking disabled with ``thinkingBudget: 0``
      (2.5 Pro cannot disable thinking, so it is left at its default).
    * Gemini 3+/4: ``thinkingLevel``. Thinking tokens count against
      ``maxOutputTokens``, so a bounded headroom is added; otherwise a
      reasoning model can exhaust the limit before producing any answer.
    * No sampling parameters (temperature/top_p/top_k are deprecated on 3+).
    """
    config: dict[str, Any] = {"maxOutputTokens": int(max_tokens)}
    if model.startswith("gemini-2.5-flash"):
        config["thinkingConfig"] = {"thinkingBudget": 0}
        return config
    level = gemini_thinking_level(model, role)
    if level is not None:
        config["thinkingConfig"] = {"thinkingLevel": level}
        try:
            headroom = int(os.getenv("GEMINI_THINKING_HEADROOM_TOKENS", "2048"))
        except ValueError:
            headroom = 2048
        config["maxOutputTokens"] = int(max_tokens) + max(0, min(headroom, 16_384))
    return config


def provider_error_type(response: Any) -> str | None:
    """Bounded provider error *type* (e.g. INVALID_ARGUMENT); never message text."""
    try:
        body = response.json()
        error = body.get("error") or {}
        kind = str(error.get("status") or error.get("type") or "")
    except Exception:
        return None
    return kind[:60] if _PROVIDER_ERROR_TYPE.fullmatch(kind) else None


class ModelProviderError(RuntimeError):
    """Provider-safe failure object. String form intentionally omits details."""

    def __init__(self, provider: str, status: Any = None, *, category: str | None = None,
                 model: str | None = None, attempts: int = 1, fallback_used: bool = False):
        self.provider = provider
        self.model = model
        self.status = status
        self.attempts = max(1, min(int(attempts), 2))
        self.fallback_used = bool(fallback_used)
        self.provider_error_type: str | None = None
        if category is None:
            category = ("rate_limited" if status == 429 else
                        "authorization_failed" if status in {401, 403} else
                        "provider_unavailable" if status in {500, 502, 503, 504, "missing_key"} else
                        "invalid_request" if status == 404 else
                        "connection_failed" if status == "network" else
                        "timeout" if status == "timeout_budget_exhausted" else
                        "malformed_output" if status in {"invalid_response", "empty_text", "truncated"} else
                        "unsupported_capability" if status == "unsupported_capability" else
                        "invalid_request" if status in {"unsupported_provider", "invalid_model"} or isinstance(status, int) and 400 <= status < 500 else
                        "internal_error")
        self.category = category
        super().__init__(f"{provider} request failed ({category})")


def _has_key(provider: str) -> bool:
    return bool(os.getenv({"anthropic": "ANTHROPIC_API_KEY", "gemini": "GEMINI_API_KEY"}.get(provider, ""), "").strip())


def _sdk_available(provider: str) -> bool:
    if provider == "gemini":
        return True  # Gemini uses the already-required httpx transport.
    if provider != "anthropic":
        return False
    try:
        return importlib.util.find_spec("anthropic") is not None
    except (ImportError, ValueError):
        return "anthropic" in __import__("sys").modules


def _task_compatible(provider: str, *, web_search: bool) -> bool:
    # Grounded research is only implemented by Gemini. Do not silently erase
    # this response contract by sending the task to an ungrounded provider.
    return provider in {"anthropic", "gemini"} and (not web_search or provider == "gemini")


def _attempts(primary: str, role: str, *, web_search: bool) -> list[tuple[str, str]]:
    """Resolve a primary and at most one configured, task-compatible fallback."""
    candidates: list[tuple[str, str]] = []
    if _sdk_available(primary) and _has_key(primary) and _task_compatible(primary, web_search=web_search):
        candidates.append((primary, _model_for(primary, role)))
    fallback_providers = []
    for candidate in os.getenv("AI_FALLBACK_PROVIDERS", "").split(","):
        provider = candidate.strip().lower()
        if provider in {"anthropic", "gemini"} and provider != primary and provider not in fallback_providers:
            fallback_providers.append(provider)
    if fallback_providers:
        # Naming a fallback provider is explicit authorization for the prompt
        # to be processed there. Never infer cross-provider permission.
        for provider in fallback_providers:
            if _sdk_available(provider) and _has_key(provider) and _task_compatible(provider, web_search=web_search):
                candidates.append((provider, _model_for(provider, role)))
                break
    elif candidates:
        # Same-provider model failover preserves the data-processing boundary.
        env_name = "GEMINI_FALLBACK_MODEL" if primary == "gemini" else "ANTHROPIC_FALLBACK_MODEL"
        # An empty value (common in hosted env editors) means "use the default".
        fallback_model = (os.getenv(env_name) or "").strip() or _default_fallback_model(primary, role)
        if fallback_model and MODEL_NAME.fullmatch(fallback_model) and fallback_model != candidates[0][1]:
            candidates.append((primary, fallback_model))
    # A request gets at most two attempts, including the primary. Do not make
    # credentials/configuration discovery itself an unbounded retry mechanism.
    return candidates[:2]


def _default_fallback_model(primary: str, role: str) -> str:
    """Same-provider fallback when none is configured: the *other* role's model.

    Both are operator-configured Gemini models, so the data-processing
    boundary is unchanged; using the deprecated 2.5 Flash here would make the
    fallback fail for every new API project.
    """
    if primary != "gemini":
        return ""
    return (GEMINI_FAST_MODEL if role != "fast" else GEMINI_MODEL).strip()


def _model_for(provider: str, role: str) -> str:
    if role not in {"fast", "deep"}:
        raise ModelProviderError(provider, "unsupported_provider", category="invalid_request")
    if provider == "gemini":
        return (GEMINI_FAST_MODEL if role == "fast" else GEMINI_MODEL).strip()
    env_name = "ANTHROPIC_FAST_MODEL" if role == "fast" else "ANTHROPIC_DEEP_MODEL"
    default = "claude-haiku-4-5-20251001" if role == "fast" else "claude-sonnet-4-6"
    return os.getenv(env_name, default).strip()


def _gemini_request(model: str, prompt: str, *, role: str, max_tokens: int,
                    timeout: float, key: str, image_base64: str | None,
                    image_media_type: str | None, web_search: bool,
                    media_parts: list[dict] | None = None) -> str:
    parts: list[dict[str, Any]] = [{"text": prompt}]
    if image_base64 and image_media_type:
        parts.append({"inline_data": {"mime_type": image_media_type, "data": image_base64}})
    for media in media_parts or []:
        # Images, video and audio inline (base64) or by URI (public YouTube).
        if media.get("data"):
            parts.append({"inline_data": {"mime_type": media["mime_type"], "data": media["data"]}})
        elif media.get("file_uri"):
            parts.append({"file_data": {"file_uri": media["file_uri"]}})
    payload: dict[str, Any] = {"contents": [{"role": "user", "parts": parts}],
                               "generationConfig": gemini_generation_config(model, max_tokens, role=role)}
    if web_search:
        payload["tools"] = [{"google_search": {}}]
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    try:
        with httpx.Client(timeout=httpx.Timeout(timeout, connect=min(5.0, timeout))) as client:
            response = client.post(url, headers={"x-goog-api-key": key}, json=payload)
    except httpx.TimeoutException as exc:
        raise ModelProviderError("gemini", "timeout_budget_exhausted", model=model) from exc
    except httpx.HTTPError as exc:
        raise ModelProviderError("gemini", "network", model=model) from exc
    if response.status_code >= 400:
        error = ModelProviderError("gemini", response.status_code, model=model)
        error.provider_error_type = provider_error_type(response)
        raise error
    try:
        data = response.json()
        usage = data.get("usageMetadata") or {}
        if usage:
            from ..intelligence.operational_metrics import record_token_usage
            record_token_usage("gemini", model,
                               input_tokens=int(usage.get("promptTokenCount") or 0),
                               output_tokens=int(usage.get("candidatesTokenCount") or 0))
            _last_usage.set({"input_tokens": int(usage.get("promptTokenCount") or 0),
                             "output_tokens": int(usage.get("candidatesTokenCount") or 0)})
        candidates = data.get("candidates") or []
        candidate = candidates[0] if candidates else {}
        output = "".join(part.get("text", "") for part in
                         (candidate.get("content", {}).get("parts", []))
                         if isinstance(part, dict) and not part.get("thought"))
    except (ValueError, TypeError, AttributeError, KeyError) as exc:
        raise ModelProviderError("gemini", "invalid_response", model=model) from exc
    if not output.strip():
        raise ModelProviderError("gemini", "empty_text", model=model)
    if str(candidate.get("finishReason") or "").upper() in {"MAX_TOKENS", "LENGTH", "TRUNCATED"}:
        raise ModelProviderError("gemini", "truncated", model=model)
    if web_search:
        sources = []
        for chunk in (candidate.get("groundingMetadata") or {}).get("groundingChunks", []):
            uri = (chunk.get("web") or {}).get("uri", "")
            if uri.startswith("https://") and uri not in sources:
                sources.append(uri)
        output += ("\n\nSources:\n" + "\n".join("- " + uri for uri in sources[:5])
                   if sources else "\n\n(Web search returned no verifiable sources.)")
    return output.strip()


def _anthropic_request(model: str, prompt: str, *, max_tokens: int, timeout: float,
                       key: str, image_base64: str | None,
                       image_media_type: str | None,
                       media_parts: list[dict] | None = None) -> str:
    if not MODEL_NAME.fullmatch(model):
        raise ModelProviderError("anthropic", "invalid_model", category="invalid_request")
    try:
        import anthropic
    except ImportError as exc:
        raise ModelProviderError("anthropic", "missing_sdk", category="provider_unavailable") from exc
    blocks: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
    if image_base64 and image_media_type:
        blocks.insert(0, {"type": "image", "source": {
            "type": "base64", "media_type": image_media_type, "data": image_base64}})
    # Claude reads images but not video or audio; those parts are skipped and
    # callers learn which provider served the request from the metadata.
    images = [media for media in media_parts or []
              if media.get("data") and str(media.get("mime_type", "")).startswith("image/")]
    blocks[0:0] = [{"type": "image", "source": {"type": "base64", "media_type": media["mime_type"],
                                                "data": media["data"]}} for media in images[:8]]
    try:
        client = anthropic.Anthropic(api_key=key, timeout=httpx.Timeout(timeout, connect=min(5.0, timeout)))
        result = client.messages.create(model=model, max_tokens=max_tokens,
                                        messages=[{"role": "user", "content": blocks}])
    except Exception as exc:
        status = getattr(exc, "status_code", None)
        name = type(exc).__name__.lower()
        if isinstance(exc, httpx.TimeoutException) or "timeout" in name:
            status = "timeout_budget_exhausted"
        elif isinstance(exc, httpx.NetworkError) or "connection" in name:
            status = "network"
        raise ModelProviderError("anthropic", status, model=model) from exc
    usage = getattr(result, "usage", None)
    if usage is not None:
        from ..intelligence.operational_metrics import record_token_usage
        record_token_usage("anthropic", model,
                           input_tokens=int(getattr(usage, "input_tokens", 0) or 0),
                           output_tokens=int(getattr(usage, "output_tokens", 0) or 0))
        _last_usage.set({"input_tokens": int(getattr(usage, "input_tokens", 0) or 0),
                         "output_tokens": int(getattr(usage, "output_tokens", 0) or 0)})
    output = "".join(block.text for block in result.content
                     if getattr(block, "type", "") == "text").strip()
    if not output:
        raise ModelProviderError("anthropic", "empty_text", model=model)
    if getattr(result, "stop_reason", None) == "max_tokens":
        raise ModelProviderError("anthropic", "truncated", model=model)
    return output


def _telemetry_model_call(provider: str, model: str | None, elapsed_ms: float, usage: dict | None, *,
                          category: str | None, outcome: str, attempt: int, fallback_used: bool,
                          error: "ModelProviderError | None" = None) -> None:
    """Report one model attempt to the request-scoped execution recorder."""
    try:
        from ..intelligence.execution_telemetry import record_model_call
        record_model_call(provider=provider, model=model, duration_ms=elapsed_ms,
                          input_tokens=(usage or {}).get("input_tokens"),
                          output_tokens=(usage or {}).get("output_tokens"),
                          attempt=attempt, fallback_used=fallback_used, outcome=outcome, category=category,
                          http_status=getattr(error, "status", None),
                          provider_error_type=getattr(error, "provider_error_type", None))
    except Exception:
        pass


def generate(prompt: str, *, role: str = "fast", max_tokens: int = 500,
             timeout: float = 30.0, image_base64: str | None = None,
             image_media_type: str | None = None, web_search: bool = False,
             correlation_id: str | None = None, execution_id: str | None = None,
             media_parts: list[dict] | None = None) -> str:
    """Generate under one monotonic latency budget and no more than one retry.

    ``media_parts`` carries several images, videos or audio clips as
    ``{"mime_type", "data"}`` (base64) or ``{"mime_type", "file_uri"}``.
    """
    _last_generation.set(None)
    _last_usage.set(None)
    primary = os.getenv("AI_PROVIDER", "anthropic").strip().lower()
    if primary not in {"anthropic", "gemini"}:
        raise ModelProviderError(primary or "unknown", "unsupported_provider", category="invalid_request")
    from ..intelligence.trace_context import correlation_id_var, execution_id_var
    correlation_id = correlation_id or correlation_id_var.get()
    execution_id = execution_id or execution_id_var.get()
    correlation_id = correlation_id if isinstance(correlation_id, str) and re.fullmatch(r"[A-Za-z0-9._:-]{1,100}", correlation_id) else None
    execution_id = execution_id if isinstance(execution_id, str) and re.fullmatch(r"[A-Za-z0-9._:-]{1,100}", execution_id) else None
    attempts = _attempts(primary, role, web_search=web_search)
    if not attempts:
        category = "unsupported_capability" if not _task_compatible(primary, web_search=web_search) else "provider_unavailable"
        error = ModelProviderError(primary, "unsupported_capability" if category == "unsupported_capability" else "missing_key",
                                   category=category)
        logger.warning("model_provider_unavailable provider=%s role=%s category=%s correlation_id=%s execution_id=%s",
                       primary, role, category, correlation_id, execution_id)
        _telemetry_model_call(primary, None, 0, None, category=category, outcome="unavailable", attempt=1,
                              fallback_used=False)
        try:
            from ..intelligence.operational_metrics import record_counter, record_stage
            record_counter("provider_model_failures_total", labels={"provider": primary, "model": "unknown", "category": category})
            record_stage("model_inference", 0, labels={
                "provider": primary, "model": "unknown", "outcome": "unavailable"})
        except Exception:
            pass
        raise error
    budget = min(max(float(timeout), 0.05), 120.0)
    deadline = time.monotonic() + budget
    media_kwargs = {"media_parts": media_parts} if media_parts else {}
    last_error: ModelProviderError | None = None
    attempts_made = 0
    attempt_log: list[dict] = []
    for attempt, (provider, model) in enumerate(attempts):
        attempts_made += 1
        if attempt > 0 or provider != primary:
            try:
                from ..intelligence.operational_metrics import record_counter
                previous_provider, previous_model = attempts[attempt - 1] if attempt > 0 else (primary, "unknown")
                record_counter("provider_fallbacks_total", labels={
                    "from_provider": previous_provider, "to_provider": provider,
                    "from_model": previous_model, "to_model": model,
                })
            except Exception:
                pass
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        # Reserve an equal share for each configured attempt. A fast permanent
        # failure must not hand the fallback the entire original deadline, and
        # slow attempts remain strictly bounded by the overall timeout.
        attempt_timeout = max(0.05, min(remaining, budget / len(attempts)))
        if not MODEL_NAME.fullmatch(model):
            raise ModelProviderError(provider, "invalid_model", category="invalid_request", model="invalid")
        logger.info("model_provider_attempt_start provider=%s model=%s role=%s attempt=%d timeout_seconds=%.2f correlation_id=%s execution_id=%s",
                    provider, model, role, attempt + 1, attempt_timeout, correlation_id, execution_id)
        started = time.monotonic()
        try:
            if provider == "gemini":
                output = _gemini_request(model, prompt, role=role, max_tokens=max_tokens,
                                         timeout=attempt_timeout, key=os.environ["GEMINI_API_KEY"],
                                         image_base64=image_base64, image_media_type=image_media_type,
                                         web_search=web_search, **media_kwargs)
            else:
                output = _anthropic_request(model, prompt, max_tokens=max_tokens,
                                            timeout=attempt_timeout, key=os.environ["ANTHROPIC_API_KEY"],
                                            image_base64=image_base64, image_media_type=image_media_type,
                                            **media_kwargs)
        except ModelProviderError as exc:
            last_error = exc
            elapsed_ms = int((time.monotonic() - started) * 1000)
            error_type = type(exc.__cause__).__name__ if exc.__cause__ else "ProviderResponseError"
            if not re.fullmatch(r"[A-Za-z][A-Za-z0-9]{0,63}", error_type):
                error_type = "ProviderResponseError"
            logger.warning("model_provider_attempt_failed provider=%s model=%s role=%s status=%s category=%s error_type=%s elapsed_ms=%d attempt=%d correlation_id=%s execution_id=%s",
                           provider, model, role, exc.status, exc.category, error_type, elapsed_ms,
                           attempt + 1, correlation_id, execution_id)
            try:
                from ..intelligence.operational_metrics import record_counter, observe_latency, record_stage
                record_counter("provider_requests_total", labels={"provider": provider, "model": model, "outcome": "failure"})
                record_stage("model_inference", elapsed_ms,
                             labels={"provider": provider, "model": model, "outcome": "failure"})
                record_counter("provider_model_failures_total", labels={"provider": provider, "model": model, "category": exc.category})
                observe_latency("provider_request", elapsed_ms)
            except Exception:
                pass
            _telemetry_model_call(provider, model, elapsed_ms, None, category=exc.category, outcome="failure",
                                  attempt=attempt + 1, fallback_used=attempt > 0 or provider != primary,
                                  error=exc)
            attempt_log.append({"provider": provider, "model": model, "outcome": "failure",
                                "category": exc.category, "duration_ms": elapsed_ms,
                                "http_status": exc.status if isinstance(exc.status, int) else None,
                                "provider_error_type": exc.provider_error_type})
            if exc.category not in RETRYABLE_CATEGORIES or attempt + 1 >= len(attempts):
                break
            next_provider, next_model = attempts[attempt + 1]
            try:
                from ..intelligence.operational_metrics import record_counter
                record_counter("rev_execution_retries_total", labels={
                    "stage": "model_inference", "category": exc.category})
                record_counter("rev_execution_fallbacks_total", labels={
                    "stage": "model_inference", "category": exc.category})
            except Exception:
                pass
            logger.warning("model_provider_fallback_selected from_provider=%s to_provider=%s to_model=%s role=%s category=%s attempt=%d correlation_id=%s execution_id=%s",
                           provider, next_provider, next_model, role, exc.category, attempt + 2,
                           correlation_id, execution_id)
            continue
        elapsed_ms = int((time.monotonic() - started) * 1000)
        fallback_used = attempt > 0 or provider != primary
        logger.info("model_provider_attempt_success provider=%s model=%s role=%s elapsed_ms=%d attempt=%d fallback_used=%s correlation_id=%s execution_id=%s",
                    provider, model, role, elapsed_ms, attempt + 1, fallback_used,
                    correlation_id, execution_id)
        try:
            from ..intelligence.operational_metrics import record_counter, observe_latency, record_stage
            record_counter("provider_requests_total", labels={"provider": provider, "model": model, "outcome": "success"})
            record_stage("model_inference", elapsed_ms,
                         labels={"provider": provider, "model": model, "outcome": "success"})
            observe_latency("provider_request", elapsed_ms)
        except Exception:
            pass
        usage = _last_usage.get()
        _last_generation.set({"provider": provider, "model": model, "role": role,
                              "duration_ms": elapsed_ms, "attempts": attempt + 1,
                              "fallback_used": fallback_used,
                              "usage": dict(usage) if usage else None})
        _telemetry_model_call(provider, model, elapsed_ms, usage, category=None, outcome="success",
                              attempt=attempt + 1, fallback_used=fallback_used)
        return output
    if last_error is None:
        last_error = ModelProviderError(primary, "timeout_budget_exhausted")
        try:
            from ..intelligence.operational_metrics import record_counter, observe_latency
            record_counter("provider_model_failures_total", labels={"provider": primary, "model": "unknown", "category": last_error.category})
            observe_latency("provider_request", int((budget - max(0.0, deadline - time.monotonic())) * 1000))
        except Exception:
            pass
    last_error.attempts = min(2, max(1, attempts_made))
    last_error.fallback_used = attempts_made > 1 or last_error.provider != primary
    last_error.attempt_log = attempt_log
    raise last_error
