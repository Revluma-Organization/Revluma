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
import socket
from dataclasses import dataclass, field
from typing import Callable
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

    @property
    def content_type(self) -> str:
        return str(self.headers.get("content-type") or "").split(";")[0].strip().lower()

    def text(self) -> str:
        return self.body.decode("utf-8", errors="replace")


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


def public_get(url: str, *, timeout: float = DEFAULT_TIMEOUT, max_bytes: int = DEFAULT_MAX_BYTES,
               accept: str = "*/*", resolver: Resolver | None = None,
               transport: httpx.BaseTransport | None = None) -> FetchResult:
    """GET a public https URL with pinned, re-validated hops.

    ``resolver``/``transport`` are injectable for tests; production uses the
    system resolver and a real TLS connection pinned to the checked address.
    """
    resolve = resolver or _system_addresses
    current = url
    with httpx.Client(timeout=httpx.Timeout(timeout, connect=min(5.0, timeout)),
                      follow_redirects=False, transport=transport) as client:
        for _hop in range(MAX_REDIRECTS + 1):
            normalized, host = validate_url(current)
            # The public check runs on every hop whoever supplies the addresses.
            address = pick_public_address(resolve(host))
            parts = urlsplit(normalized)
            netloc = f"[{address}]" if ":" in address else address
            pinned = urlunsplit(("https", netloc, parts.path or "/", parts.query, ""))
            request = client.build_request(
                "GET", pinned,
                headers={"Host": host, "User-Agent": USER_AGENT, "Accept": accept,
                         "Accept-Language": "en"},
                extensions={"sni_hostname": host})
            try:
                response = client.send(request, stream=True)
            except httpx.TimeoutException as exc:
                raise FetchFailed("timeout") from exc
            except httpx.HTTPError as exc:
                raise FetchFailed("network_error") from exc
            try:
                if response.status_code in (301, 302, 303, 307, 308) and response.headers.get("location"):
                    current = urljoin(normalized, response.headers["location"])
                    continue
                chunks: list[bytes] = []
                size = 0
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
                return FetchResult(url=normalized, status=response.status_code,
                                   headers={k.lower(): v for k, v in response.headers.items()},
                                   body=b"".join(chunks))
            finally:
                response.close()
    raise FetchFailed("too_many_redirects")
