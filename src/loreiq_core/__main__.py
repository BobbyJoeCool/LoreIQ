"""`loreiq` (or `python -m loreiq_core`) starts LoreIQ: the API and the built UI,
with the host and port from settings. `loreiq --lan` also listens on the home
network, so a paired phone can connect (D55); without it, only this Mac can."""

import argparse
import os

import uvicorn

from loreiq_core.access import lan_enabled
from loreiq_core.settings import Settings

ALL_INTERFACES = "0.0.0.0"


def main(argv: list[str] | None = None) -> None:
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
