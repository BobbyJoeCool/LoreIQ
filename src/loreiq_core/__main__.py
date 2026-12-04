"""`loreiq` (or `python -m loreiq_core`) starts LoreIQ: the API and the built UI,
with the host and port from settings."""

import uvicorn

from loreiq_core.settings import Settings


def main() -> None:
    settings = Settings()
    uvicorn.run(
        "loreiq_core.app:create_app",
        factory=True,
        host=settings.host,
        port=settings.port,
        log_level=settings.log_level,
    )


if __name__ == "__main__":
    main()
