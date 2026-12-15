"""Who's asking: the Mac running LoreIQ, a paired device, or neither (D55, D72).

LoreIQ listens only on this Mac unless it was started with `loreiq --lan` (or
LOREIQ_HOST=0.0.0.0). With LAN access on, a phone on the home Wi-Fi pairs by
scanning the QR code on the Mac's Settings screen: the code opens
`/pair?token=...`, which leaves the pairing token in a cookie. One token, saved
in `app_settings`, pairs every device; "Unpair all devices" replaces it (D109).

Every request passes one check (AccessMiddleware):

- The Host header must name this Mac (localhost, its addresses, its .local
  name), so a web page can't reach LoreIQ through DNS rebinding.
- A change (anything but GET, HEAD, OPTIONS) whose Origin names another site is
  refused, 403 `cross_origin`: a page elsewhere can still make the Mac's browser
  submit a form to 127.0.0.1, which would otherwise pass as the Mac itself.
- A request from one of the Mac's own addresses is the Mac (D112). Anything else
  needs the pairing cookie for the API; without it the API answers 401
  `not_paired`, and the UI shows how to pair (D110).
- Obsidian's desktop app (origin `app://obsidian.md`) is the one other origin
  allowed, and only on the Mac itself, for the LoreIQ plugin (#108). Its API
  requests get CORS headers, its preflights are answered here, and the request
  is marked as coming from Obsidian (`client`), so its chats are labelled.
  From any other address that origin is another site like any other.
- Admin stays with the Mac (D72): `require_mac` guards settings, pairing and
  deleting a campaign; the vault path has its own check (vault_api.py).

GET  /api/access        who's asking (renews a paired device's cookie)
GET  /api/lan           the phone address and its QR code (Mac only)
POST /api/lan/unpair    a new token, so every paired device must scan again (Mac only)
GET  /pair?token=...    where the QR code leads: pairs the device and opens the app
"""

import io
import logging
import secrets
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Literal
from urllib.parse import parse_qs, urlsplit

import segno
from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field
from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import JSONResponse, PlainTextResponse, RedirectResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from loreiq_core.db import connect, utc_now
from loreiq_core.errors import api_error
from loreiq_core.settings import Settings

logger = logging.getLogger(__name__)

router = APIRouter(tags=["access"])

LOOPBACK = {"127.0.0.1", "::1"}
LOOPBACK_NAMES = LOOPBACK | {"localhost"}
TOKEN_KEY = "lan.pairing_token"
COOKIE = "loreiq_pairing"
# A year, renewed whenever the app opens, so a phone used at games stays paired (D111).
COOKIE_MAX_AGE = 365 * 24 * 60 * 60
# How long the Mac's addresses are trusted before they're looked up again: Wi-Fi
# can hand the Mac a new one while LoreIQ runs.
ADDRESS_TTL = 30.0
# API paths an unpaired device may call: health, and "who am I", which tells the
# UI to show the pairing screen.
OPEN_PATHS = {"/api/health", "/api/access"}
# Requests that change nothing; any other method is checked for its Origin.
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}

# The Obsidian desktop app's pages, the LoreIQ plugin's included.
OBSIDIAN_ORIGIN = "app://obsidian.md"
# What a preflight from Obsidian may ask for: the API's methods, and JSON bodies.
CORS_METHODS = "GET, POST, PUT, PATCH, DELETE"
CORS_HEADERS = "content-type"
CORS_MAX_AGE = "600"

Device = Literal["mac", "paired", "unpaired"]
Client = Literal["web", "obsidian"]


def lan_enabled(settings: Settings) -> bool:
    """LAN access is on when LoreIQ listens beyond this Mac."""
    return settings.host not in LOOPBACK_NAMES


def primary_address() -> str | None:
    """The Mac's address on the home network: the one it would send from. A UDP
    connect only picks the route; nothing is sent."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("192.0.2.1", 80))  # TEST-NET-1: never a real host
            address = probe.getsockname()[0]
    except OSError:
        return None
    if address.startswith("127.") or address == "0.0.0.0":
        return None
    return address


def own_addresses() -> set[str]:
    """Every address requests from this Mac can come from."""
    addresses = set(LOOPBACK)
    try:
        infos = socket.getaddrinfo(socket.gethostname(), None)
    except OSError:
        infos = []
    for info in infos:
        addresses.add(str(info[4][0]).split("%")[0])  # IPv6 scope ids aside
    if primary := primary_address():
        addresses.add(primary)
    return addresses


def local_name() -> str | None:
    """The Mac's Bonjour name, e.g. "Bobs-Mac.local"."""
    name = ""
    if sys.platform == "darwin":
        try:
            name = subprocess.run(
                ["scutil", "--get", "LocalHostName"],
                capture_output=True,
                text=True,
                timeout=2,
                check=True,
            ).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            name = ""
    if not name:
        name = socket.gethostname().split(".")[0]
    return f"{name}.local" if name else None


def host_of(header: str) -> str:
    """The host part of a Host header: "[::1]:8000" -> "::1", "a.local:8000" -> "a.local"."""
    if header.startswith("["):
        return header[1:].split("]")[0]
    return header.rsplit(":", 1)[0] if header.count(":") == 1 else header


class Access:
    """The Mac's addresses and name, and the pairing token. One per app."""

    def __init__(self, settings: Settings, db_path: Path) -> None:
        """Keep the settings and database path; addresses, the .local name and the pairing token are
        looked up when first needed."""
        self.settings = settings
        self.db_path = db_path
        self.lan = lan_enabled(settings)
        self._addresses: set[str] = set(LOOPBACK)
        self._looked_up = float("-inf")
        self._name: str | None = None
        self._named = False
        self._token: str | None = None

    def addresses(self) -> set[str]:
        """This Mac's own addresses: loopback only without LAN access, else every interface's,
        looked up again after ADDRESS_TTL."""
        if not self.lan:
            return set(LOOPBACK)
        now = time.monotonic()
        if now - self._looked_up > ADDRESS_TTL:
            self._addresses = own_addresses()
            self._looked_up = now
        return self._addresses

    def name(self) -> str | None:
        """This Mac's .local name with LAN access on (looked up once), or None."""
        if not self._named:
            self._name = local_name() if self.lan else None
            self._named = True
        return self._name

    def is_mac(self, client_host: str | None) -> bool:
        """Whether a request came from this Mac itself, by its client address."""
        return client_host is not None and client_host in self.addresses()

    def allowed_host(self, header: str | None) -> bool:
        """Whether a Host header names this Mac (loopback, or with LAN access one of its addresses
        or its .local name). Others are refused, against DNS rebinding."""
        if not header:
            return False
        host = host_of(header).lower()
        if host in LOOPBACK_NAMES:
            return True
        if not self.lan:
            return False
        name = self.name()
        return host in self.addresses() or (name is not None and host == name.lower())

    def token(self) -> str:
        """The pairing token, made the first time it's needed."""
        if self._token is None:
            connection = connect(self.db_path)
            try:
                row = connection.execute(
                    "SELECT value FROM app_settings WHERE key = ?", (TOKEN_KEY,)
                ).fetchone()
                self._token = row[0] if row else self._save(connection, secrets.token_urlsafe(32))
            finally:
                connection.close()
        return self._token

    def new_token(self) -> str:
        """Make and save a new pairing token, which unpairs every device paired with the old one."""
        connection = connect(self.db_path)
        try:
            self._token = self._save(connection, secrets.token_urlsafe(32))
        finally:
            connection.close()
        return self._token

    def _save(self, connection, token: str) -> str:
        """Store the pairing token in app_settings and return it."""
        with connection:
            connection.execute(
                "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)"
                " ON CONFLICT (key) DO UPDATE SET value = excluded.value,"
                " updated_at = excluded.updated_at",
                (TOKEN_KEY, token, utc_now()),
            )
        return token

    def allowed_origin(self, origin: str | None) -> bool:
        """Whether a change may come from a page at `origin`: no Origin (not a
        browser page), or one of this Mac's own names. "null" (a sandboxed page,
        a file) is another site."""
        if origin is None:
            return True
        parts = urlsplit(origin)
        return parts.scheme in ("http", "https") and self.allowed_host(parts.netloc)

    def paired(self, cookie: str | None) -> bool:
        """Whether a pairing cookie matches the current token (compared in constant time)."""
        return cookie is not None and secrets.compare_digest(cookie, self.token())


def set_pairing_cookie(response: Response, token: str) -> None:
    # HttpOnly: page scripts never see it. SameSite=Strict: another site can't
    # make the phone send it. Not Secure: LAN access is plain HTTP (D54).
    """Set the pairing cookie that marks a paired phone."""
    response.set_cookie(
        COOKIE, token, max_age=COOKIE_MAX_AGE, httponly=True, samesite="strict", path="/"
    )


class AccessMiddleware:
    """The one check every request passes (see the module docstring)."""

    def __init__(self, app: ASGIApp, access: Access) -> None:
        """Wrap the app with the access checks."""
        self.app = app
        self.access = access

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Check each HTTP request: a known Host, a same-origin change (or Obsidian on this Mac),
        and a device allowed the path. Records the device and the client app on the request
        for the routes."""
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        if not self.access.allowed_host(headers.get("host")):
            await PlainTextResponse("Invalid host header", status_code=400)(scope, receive, send)
            return
        client = scope.get("client")
        is_mac = self.access.is_mac(client[0] if client else None)
        path: str = scope["path"]
        origin = headers.get("origin")
        obsidian = origin == OBSIDIAN_ORIGIN and is_mac and path.startswith("/api/")
        method = scope.get("method", "GET")
        if method not in SAFE_METHODS and not obsidian and not self.access.allowed_origin(origin):
            response = JSONResponse(
                {
                    "detail": {
                        "code": "cross_origin",
                        "message": "LoreIQ only accepts changes from its own pages.",
                    }
                },
                status_code=403,
            )
            await response(scope, receive, send)
            return
        if obsidian:
            if method == "OPTIONS" and "access-control-request-method" in headers:
                await preflight(headers)(scope, receive, send)
                return
            send = with_cors(send)

        device: Device
        if is_mac:
            device = "mac"
        else:
            if path == "/pair":
                await self.pair(scope, receive, send)
                return
            cookie = _cookie(headers.get("cookie"), COOKIE)
            device = "paired" if self.access.paired(cookie) else "unpaired"
            if device == "unpaired" and path.startswith("/api/") and path not in OPEN_PATHS:
                response = JSONResponse(
                    {
                        "detail": {
                            "code": "not_paired",
                            "message": "This device isn't paired. On the Mac running LoreIQ,"
                            " open Settings and scan the QR code.",
                        }
                    },
                    status_code=401,
                )
                await response(scope, receive, send)
                return
        state = scope.setdefault("state", {})
        state["device"] = device
        state["client"] = "obsidian" if obsidian else "web"
        await self.app(scope, receive, send)

    async def pair(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Where the QR code leads: the right token pairs the device and opens the
        app; a stale one opens the pairing screen, which says so."""
        query = parse_qs(scope.get("query_string", b"").decode("latin-1"))
        token = (query.get("token") or [""])[0]
        if token and secrets.compare_digest(token, self.access.token()):
            response = RedirectResponse("/", status_code=303)
            set_pairing_cookie(response, token)
            logger.info("paired a device from %s", (scope.get("client") or ("?",))[0])
        else:
            response = RedirectResponse("/?pairing=expired", status_code=303)
        await response(scope, receive, send)


def preflight(headers: Headers) -> Response:
    """The answer to Obsidian's CORS preflight: which methods and headers it may send. Chromium asks
    separately before a page reaches a local address; that's allowed too."""
    allow = {
        "access-control-allow-origin": OBSIDIAN_ORIGIN,
        "access-control-allow-methods": CORS_METHODS,
        "access-control-allow-headers": CORS_HEADERS,
        "access-control-max-age": CORS_MAX_AGE,
        "vary": "Origin",
    }
    if headers.get("access-control-request-private-network") == "true":
        allow["access-control-allow-private-network"] = "true"
    return Response(status_code=204, headers=allow)


def with_cors(send: Send) -> Send:
    """`send`, adding the headers that let Obsidian read the response, streamed ones included."""

    async def send_with_cors(message) -> None:
        """Add the CORS headers to the response's start."""
        if message["type"] == "http.response.start":
            headers = MutableHeaders(scope=message)
            headers["access-control-allow-origin"] = OBSIDIAN_ORIGIN
            headers.append("vary", "Origin")
        await send(message)

    return send_with_cors


def _cookie(header: str | None, name: str) -> str | None:
    """The named cookie's value from a Cookie header, or None."""
    for part in (header or "").split(";"):
        key, _, value = part.strip().partition("=")
        if key == name:
            return value
    return None


def get_access(request: Request) -> Access:
    """The app's Access, as a route dependency."""
    return request.app.state.access


def device_of(request: Request) -> Device:
    """Who made the request (mac, paired or unpaired), as the middleware decided."""
    return getattr(request.state, "device", "unpaired")


def client_of(request: Request) -> Client:
    """Which app made the request: the Obsidian plugin, or the web app (anything else)."""
    return getattr(request.state, "client", "web")


def require_mac(request: Request) -> None:
    """For admin routes (D72): only the Mac running LoreIQ may use them."""
    if device_of(request) != "mac":
        raise api_error(403, "mac_only", "Only the Mac running LoreIQ can do this.")


# --- The API -------------------------------------------------------------------------


class AccessInfo(BaseModel):
    device: Device = Field(description="Who's asking: this Mac, a paired device, or neither")
    lan: bool = Field(description="Whether LoreIQ listens on the home network")


class LanInfo(BaseModel):
    enabled: bool = Field(description="Whether LoreIQ was started with LAN access on")
    port: int
    address_url: str | None = Field(
        description="The phone address by IP, e.g. http://192.168.1.20:8000; null if off"
        " or the Mac has no network address"
    )
    name_url: str | None = Field(description="The same by the Mac's .local name; null if off")
    address_qr_svg: str | None = Field(
        description="An SVG QR code that pairs a phone at the IP address; null with no address"
    )
    name_qr_svg: str | None = Field(
        description="The same at the .local name. A browser keeps the pairing per address,"
        " so a phone paired at one isn't paired at the other"
    )


class AccessErrorDetail(BaseModel):
    code: Literal["mac_only", "not_paired", "cross_origin"]
    message: str


class AccessErrorResponse(BaseModel):
    detail: AccessErrorDetail


MAC_ONLY = {403: {"model": AccessErrorResponse, "description": "Only the Mac may do this"}}


def qr_svg(text: str) -> str:
    """A QR code for `text` as an SVG document (no XML declaration), black on
    white with the standard quiet zone, so any phone camera reads it."""
    buffer = io.BytesIO()
    segno.make(text, error="m").save(
        buffer, kind="svg", scale=6, dark="#000", light="#fff", xmldecl=False
    )
    return buffer.getvalue().decode("utf-8")


def lan_info(access: Access) -> LanInfo:
    """What Settings shows under Phone access: the LAN URLs and their pairing QR codes, or that LAN
    access is off."""
    port = access.settings.port
    if not access.lan:
        return LanInfo(
            enabled=False,
            port=port,
            address_url=None,
            name_url=None,
            address_qr_svg=None,
            name_qr_svg=None,
        )
    address = primary_address()
    name = access.name()
    address_url = f"http://{address}:{port}" if address else None
    name_url = f"http://{name}:{port}" if name else None

    def pairing_qr(url: str | None) -> str | None:
        """The pairing QR code (SVG) for a URL, or None when there is no URL."""
        return qr_svg(f"{url}/pair?token={access.token()}") if url else None

    # One code per address (D114): the pairing cookie belongs to the address that
    # set it, so the IP code pairs the IP address and the .local code the name.
    return LanInfo(
        enabled=True,
        port=port,
        address_url=address_url,
        name_url=name_url,
        address_qr_svg=pairing_qr(address_url),
        name_qr_svg=pairing_qr(name_url),
    )


@router.get("/access")
def who_is_asking(request: Request, response: Response) -> AccessInfo:
    """Who's asking. A paired device's cookie is renewed for another year (D111)."""
    access = get_access(request)
    device = device_of(request)
    if device == "paired":
        set_pairing_cookie(response, access.token())
    return AccessInfo(device=device, lan=access.lan)


@router.get("/lan", responses=MAC_ONLY)
def get_lan(request: Request) -> LanInfo:
    """The phone address and the QR code that pairs a phone with it."""
    require_mac(request)
    return lan_info(get_access(request))


@router.post("/lan/unpair", responses=MAC_ONLY)
def unpair_all(request: Request) -> LanInfo:
    """A new pairing token: every paired device must scan the new QR code."""
    require_mac(request)
    access = get_access(request)
    access.new_token()
    logger.info("unpaired every device")
    return lan_info(access)
