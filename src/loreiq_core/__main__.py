"""`loreiq` (or `python -m loreiq_core`) starts LoreIQ: the API and the built UI,
with the host and port from settings. `loreiq --lan` also listens on the home
network, so a paired phone can connect (D55); without it, only this Mac can.

It won't start when something already answers on its port (#101): macOS lets a
second server bind 127.0.0.1 beside another's 0.0.0.0, so this Mac's browser and
a phone would reach two different LoreIQs."""

import argparse
import os
import socket
import sys

import uvicorn

from loreiq_core.access import lan_enabled
from loreiq_core.settings import Settings

ALL_INTERFACES = "0.0.0.0"
LOOPBACK = "127.0.0.1"
# How long to wait for a listener to answer before taking the port as free.
PROBE_SECONDS = 0.5


def port_in_use(host: str, port: int) -> bool:
    """Whether something already accepts connections on the port: on this Mac's
    loopback (which a listener on every interface answers too), and on the host
    itself when it's a single other address."""
    targets = {LOOPBACK} if host in (ALL_INTERFACES, LOOPBACK) else {LOOPBACK, host}
    for target in targets:
        try:
            with socket.create_connection((target, port), timeout=PROBE_SECONDS):
                return True
        except OSError:
            continue
    return False


def already_running(port: int) -> str:
    """The message for a port something else already answers on, saying how to free it."""
    return (
        f"LoreIQ: port {port} is already in use, most likely by another LoreIQ."
        " Stop that one first (Ctrl+C in its terminal), or start this one on another"
        " port with LOREIQ_PORT."
    )


def main(argv: list[str] | None = None) -> None:
    """Start LoreIQ: read the command line and settings, refuse a taken port, then run uvicorn."""
    parser = argparse.ArgumentParser(prog="loreiq", description="Start LoreIQ.")
    parser.add_argument(
        "--lan",
        action="store_true",
        help="listen on the home network too, so a phone can pair (same as LOREIQ_HOST=0.0.0.0)",
    )
    args = parser.parse_args(argv)
    if args.lan:
        # The app builds its own Settings (uvicorn calls create_app), so the flag
        # goes through the environment, where both read it.
        os.environ["LOREIQ_HOST"] = ALL_INTERFACES
    settings = Settings()
    if port_in_use(settings.host, settings.port):
        print(already_running(settings.port), file=sys.stderr)
        raise SystemExit(1)
    if lan_enabled(settings):
        print(
            "LoreIQ: LAN access is on. To pair a phone, open Settings on this Mac"
            f" (http://127.0.0.1:{settings.port}/settings) and scan the QR code."
        )
    uvicorn.run(
        "loreiq_core.app:create_app",
        factory=True,
        host=settings.host,
        port=settings.port,
        log_level=settings.log_level,
    )


if __name__ == "__main__":
    main()
