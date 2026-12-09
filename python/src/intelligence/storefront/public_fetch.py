"""HTTPS GET for public websites only.

Rev reads storefronts that merchants name, so the URL is untrusted input. The
fetcher must never be steerable at private infrastructure:

* https only, default port, a real public hostname (no IP literals, no
  ``localhost``/``.internal``-style names, no credentials in the URL);
* the hostname is resolved once, every answer must be a public address, and
  the connection is pinned to that address (TLS still verifies the real
  hostname through SNI), so DNS rebinding cannot swap in a private address
  between the check and the connection;
* redirects are followed by hand and every hop is re-validated;
* bodies are size-capped while streaming and requests are time-bounded.
"""
from __future__ import annotations

import ipaddress
import json as _json
import socket
import time
from dataclasses import dataclass, field
from typing import Any, Callable
from urllib.parse import urljoin, urlsplit, urlunsplit

import httpx

USER_AGENT = "Mozilla/5.0 (compatible; RevlumaRev/1.0; +https://getrevluma.com)"
MAX_REDIRECTS = 4
DEFAULT_TIMEOUT = 10.0
DEFAULT_MAX_BYTES = 6 * 1024 * 1024
_BLOCKED_SUFFIXES = (".localhost", ".local", ".internal", ".intranet", ".lan", ".home",
                     ".corp", ".private", ".onion", ".test", ".invalid", ".example")


class FetchBlocked(Exception):
    """The URL or its resolved address is not a public website."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class FetchFailed(Exception):
    """The site could not be read (network, timeout, size)."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass
class FetchResult:
    url: str
    status: int
    headers: dict = field(default_factory=dict)
    body: bytes = b""
    elapsed_ms: int = 0

    @property
    def content_type(self) -> str:
        return str(self.headers.get("content-type") or "").split(";")[0].strip().lower()

    def text(self) -> str:
        return self.body.decode("utf-8", errors="replace")


class ScopedCookieJar:
    """In-memory ephemeral cookie jar bound strictly to one storefront host."""

    def __init__(self, origin_host: str) -> None:
        self.origin_host = (origin_host or "").lower().rstrip(".")
        self.cookies: dict[str, str] = {}

    def _matches_host(self, host: str) -> bool:
        h = (host or "").lower().rstrip(".")
        return bool(h and self.origin_host and (h == self.origin_host or h.endswith("." + self.origin_host)))

    def ingest_from_headers(self, headers_obj: Any, request_host: str) -> None:
        if not headers_obj or not self._matches_host(request_host):
            return
        raw_list: list[str] = []
        if hasattr(headers_obj, "get_list"):
            raw_list = list(headers_obj.get_list("set-cookie"))
        elif isinstance(headers_obj, dict):
            for k, v in headers_obj.items():
                if str(k).lower() == "set-cookie":
                    raw_list.extend(v if isinstance(v, list) else [str(v)])
        for raw in raw_list:
            parts = [p.strip() for p in str(raw or "").split(";") if p.strip()]
            if not parts or "=" not in parts[0]:
                continue
            name, value = parts[0].split("=", 1)
            name, value = name.strip(), value.strip()
            if not name:
                continue
            expired = any(
                part.lower().startswith("max-age=") and (part.split("=", 1)[1].strip().lstrip("-").isdigit()
                                                        and int(part.split("=", 1)[1].strip()) <= 0)
                for part in parts[1:]
            )
            if expired or not value:
                self.cookies.pop(name, None)
            else:
                self.cookies[name] = value

    def header_for_host(self, target_host: str) -> str:
        if not self._matches_host(target_host) or not self.cookies:
            return ""
        return "; ".join(f"{k}={v}" for k, v in self.cookies.items())


def is_public_address(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if isinstance(ip, ipaddress.IPv6Address) and ip in ipaddress.ip_network("64:ff9b::/96"):
        return False  # NAT64 can map onto private IPv4 space
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


def validate_url(url: str) -> tuple[str, str]:
    """Return (normalized_url, hostname) or raise FetchBlocked."""
    try:
        parts = urlsplit(url)
    except ValueError as exc:
        raise FetchBlocked("invalid_url") from exc
    if parts.scheme != "https":
        raise FetchBlocked("https_only")
    if parts.username or parts.password:
        raise FetchBlocked("credentials_not_allowed")
    try:
        port = parts.port
    except ValueError as exc:
        raise FetchBlocked("invalid_port") from exc
    if port not in (None, 443):
        raise FetchBlocked("default_port_only")
    host = (parts.hostname or "").rstrip(".").lower()
    if not host:
        raise FetchBlocked("missing_host")
    try:
        ipaddress.ip_address(host)
        raise FetchBlocked("ip_literal_not_allowed")
    except ValueError:
        pass
    if "." not in host or host == "localhost" or host.endswith(_BLOCKED_SUFFIXES):
        raise FetchBlocked("not_a_public_hostname")
    path = parts.path or "/"
    return urlunsplit(("https", host, path, parts.query, "")), host


def _system_addresses(host: str) -> list[str]:
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise FetchFailed("domain_not_found") from exc
    return [info[4][0] for info in infos]


def pick_public_address(addresses: list[str]) -> str:
    """Every resolved address must be public (no DNS-rebinding mix); IPv4 first."""
    addresses = list(dict.fromkeys(str(address) for address in addresses or []))
    if not addresses or not all(is_public_address(address) for address in addresses):
        raise FetchBlocked("private_address")
    # Prefer IPv4: some hosts publish AAAA records the runtime cannot route.
    addresses.sort(key=lambda address: ":" in address)
    return addresses[0]


Resolver = Callable[[str], list]


def public_request(method: str, url: str, *, json_body: Any = None,
                   cookies: ScopedCookieJar | None = None, headers: dict[str, str] | None = None,
                   allow_redirects: bool = True, timeout: float = DEFAULT_TIMEOUT,
                   max_bytes: int = DEFAULT_MAX_BYTES, accept: str = "*/*",
                   resolver: Resolver | None = None,
                   transport: httpx.BaseTransport | None = None) -> FetchResult:
    """Issue a bounded HTTP request to a public https URL with pinned, re-validated hops.

    Supports ``GET``, ``HEAD`` and stateless/ephemeral ``POST`` (used only for
    public anonymous Shopify storefront cart JSON validation). ``resolver`` and
    ``transport`` are injectable for deterministic offline tests.
    """
    upper_method = (method or "GET").upper()
    if upper_method not in {"GET", "HEAD", "POST"}:
        raise FetchBlocked("method_not_allowed")
    resolve = resolver or _system_addresses
    current = url
    body_bytes = _json.dumps(json_body).encode("utf-8") if json_body is not None else None
    started_at = time.monotonic()

    with httpx.Client(timeout=httpx.Timeout(timeout, connect=min(5.0, timeout)),
                      follow_redirects=False, transport=transport) as client:
        for _hop in range(MAX_REDIRECTS + 1):
            normalized, host = validate_url(current)
            # The public check runs on every hop whoever supplies the addresses.
            address = pick_public_address(resolve(host))
            parts = urlsplit(normalized)
            netloc = f"[{address}]" if ":" in address else address
            pinned = urlunsplit(("https", netloc, parts.path or "/", parts.query, ""))
            req_headers = {
                "Host": host, "User-Agent": USER_AGENT, "Accept": accept, "Accept-Language": "en",
            }
            if headers:
                req_headers.update({k: v for k, v in headers.items() if k.lower() not in {"host", "cookie"}})
            if body_bytes is not None:
                req_headers.setdefault("Content-Type", "application/json")
            if cookies is not None:
                cookie_header = cookies.header_for_host(host)
                if cookie_header:
                    req_headers["Cookie"] = cookie_header
            request = client.build_request(
                upper_method, pinned, headers=req_headers, content=body_bytes,
                extensions={"sni_hostname": host})
            try:
                response = client.send(request, stream=True)
            except httpx.TimeoutException as exc:
                raise FetchFailed("timeout") from exc
            except httpx.HTTPError as exc:
                raise FetchFailed("network_error") from exc
            try:
                if cookies is not None:
                    cookies.ingest_from_headers(response.headers, host)
                if allow_redirects and response.status_code in (301, 302, 303, 307, 308) and response.headers.get("location"):
                    current = urljoin(normalized, response.headers["location"])
                    if response.status_code == 303:
                        upper_method = "GET"
                        body_bytes = None
                    continue
                chunks: list[bytes] = []
                size = 0
                if upper_method != "HEAD":
                    try:
                        for chunk in response.iter_bytes():
                            size += len(chunk)
                            if size > max_bytes:
                                raise FetchFailed("response_too_large")
                            chunks.append(chunk)
                    except httpx.TimeoutException as exc:
                        raise FetchFailed("timeout") from exc
                    except httpx.HTTPError as exc:
                        raise FetchFailed("network_error") from exc
                elapsed_ms = int((time.monotonic() - started_at) * 1000)
                return FetchResult(url=normalized, status=response.status_code,
                                   headers={k.lower(): v for k, v in response.headers.items()},
                                   body=b"".join(chunks), elapsed_ms=elapsed_ms)
            finally:
                response.close()
    raise FetchFailed("too_many_redirects")


def public_get(url: str, *, timeout: float = DEFAULT_TIMEOUT, max_bytes: int = DEFAULT_MAX_BYTES,
               accept: str = "*/*", resolver: Resolver | None = None,
               transport: httpx.BaseTransport | None = None) -> FetchResult:
    """GET a public https URL with pinned, re-validated hops."""
    return public_request("GET", url, timeout=timeout, max_bytes=max_bytes, accept=accept,
                          resolver=resolver, transport=transport)


def public_post(url: str, *, json_body: Any = None, cookies: ScopedCookieJar | None = None,
                headers: dict[str, str] | None = None, timeout: float = DEFAULT_TIMEOUT,
                max_bytes: int = 256 * 1024, accept: str = "application/json, */*",
                resolver: Resolver | None = None,
                transport: httpx.BaseTransport | None = None) -> FetchResult:
    """POST JSON cleanly to a public https URL with origin-pinned hops and scoped cookies."""
    return public_request("POST", url, json_body=json_body, cookies=cookies, headers=headers,
                          allow_redirects=False, timeout=timeout, max_bytes=max_bytes, accept=accept,
                          resolver=resolver, transport=transport)


def public_head(url: str, *, timeout: float = 4.0, accept: str = "*/*",
                resolver: Resolver | None = None,
                transport: httpx.BaseTransport | None = None) -> FetchResult:
    """HEAD a public https URL with pinned, re-validated hops."""
    return public_request("HEAD", url, timeout=timeout, max_bytes=4096, accept=accept,
                          resolver=resolver, transport=transport)
