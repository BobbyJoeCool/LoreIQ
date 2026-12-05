"""The single /api router.

Every API route is registered on a router built here, so anything that must run
on every API call (for example authentication, if LAN access ever needs it) is
one entry in SHARED_DEPENDENCIES instead of a change to every route.
"""

from fastapi import APIRouter, params

from loreiq_core import (
    campaigns,
    chat,
    lore,
    model_settings,
    pack_api,
    quick,
    status,
    vault_api,
)

SHARED_DEPENDENCIES: list[params.Depends] = []


def build_api_router() -> APIRouter:
    router = APIRouter(prefix="/api", dependencies=SHARED_DEPENDENCIES)
    router.include_router(status.router)
    router.include_router(chat.router)
    router.include_router(quick.router)
    router.include_router(campaigns.router)
    router.include_router(lore.router)
    router.include_router(pack_api.router)
    router.include_router(vault_api.router)
    router.include_router(model_settings.router)
    return router
