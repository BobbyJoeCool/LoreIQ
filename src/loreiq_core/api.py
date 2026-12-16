"""The single /api router.

Every API route is registered on a router built here, so anything that must run
on every API call is one entry in SHARED_DEPENDENCIES instead of a change to
every route. Who may call the API (this Mac or a paired device) is decided before
routing, by access.AccessMiddleware, since it also covers the UI's pages and the
pairing link.
"""

from fastapi import APIRouter, params

from loreiq_core import (
    access,
    campaign_transfer,
    campaigns,
    continuation,
    conversations,
    fill_template,
    live_days,
    lore,
    model_settings,
    ollama_control,
    pack_api,
    prep,
    quick,
    status,
    suggest_edit,
    vault_api,
)

SHARED_DEPENDENCIES: list[params.Depends] = []


def build_api_router() -> APIRouter:
    """The /api router: every feature's routes under the shared dependencies."""
    router = APIRouter(prefix="/api", dependencies=SHARED_DEPENDENCIES)
    router.include_router(access.router)
    router.include_router(status.router)
    router.include_router(ollama_control.router)
    router.include_router(conversations.router)
    router.include_router(quick.router)
    router.include_router(prep.router)
    router.include_router(continuation.router)
    router.include_router(suggest_edit.router)
    router.include_router(fill_template.router)
    router.include_router(live_days.router)
    router.include_router(campaign_transfer.router)
    router.include_router(vault_api.lookup_router)  # before /campaigns/{campaign_id}
    router.include_router(campaigns.router)
    router.include_router(lore.router)
    router.include_router(pack_api.router)
    router.include_router(vault_api.router)
    router.include_router(model_settings.router)
    return router
