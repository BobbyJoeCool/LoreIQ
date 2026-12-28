"""Each mode's model: the settings, where they're stored, and who uses them."""

import dataclasses
import json

import pytest
from test_chat import RecordingModel

import fake_ollama
from loreiq_core import model_settings
from loreiq_core.db import connect, database_path, utc_now
from loreiq_core.model_settings import (
    CONTEXT_BYTES_PER_TOKEN,
    LIVE_NUM_PREDICT,
    ModeConfig,
    memory_check,
    mode_config,
)
from loreiq_core.models import InstalledModel, RunOptions
from loreiq_core.pack import active_pack

GB = 1_000_000_000


def model_settings_of(client) -> dict:
    response = client.get("/api/model-settings")
    assert response.status_code == 200
    return response.json()


def change(client, mode, **fields):
    return client.put(f"/api/model-settings/{mode}", json=fields)


def new_campaign(client) -> int:
    return client.post("/api/campaigns", json={"name": "Vellmark", "description": ""}).json()["id"]


def reply_text(response) -> str:
    lines = [json.loads(line) for line in response.text.splitlines() if line]
    return "".join(event["text"] for event in lines if event["type"] == "token")


@pytest.fixture
def recording(make_client):
    model = RecordingModel()
    return model, make_client(model=model)


# --- What the Settings screen shows ----------------------------------------------------


def test_each_mode_starts_on_its_defaults(make_client):
    client = make_client(live_model=fake_ollama.SMALL_MODEL)
    body = model_settings_of(client)

    assert body["prep"] == {
        "model": "fake-model",
        "keep_alive": "5m",
        "default_model": "fake-model",
        "default_keep_alive": "5m",
        "num_ctx": 8192,
        "installed": True,
        "provider": "ollama",
        "alias": "smart",
        "default_alias": "smart",
    }
    assert body["live"] == {
        "model": "fake-small",
        "keep_alive": "30m",
        "default_model": "fake-small",
        "default_keep_alive": "30m",
        "num_ctx": 4096,
        "installed": True,
        "provider": "ollama",
        "alias": "fast",
        "default_alias": "fast",
    }
    assert body["keep_alives"] == ["5m", "15m", "30m", "1h", "2h"]
    assert body["ollama"] == "ok"


def test_the_installed_chat_models_are_listed_with_their_sizes(client):
    """The embedding model can't chat, so it isn't offered."""
    models = model_settings_of(client)["models"]

    assert [m["name"] for m in models] == ["fake-model:latest", "fake-small:latest"]
    assert models[1] == {
        "name": "fake-small:latest",
        "size": 3 * GB,
        "parameter_size": "4B",
        "recommended": [],
    }


def test_the_packs_recommended_models_are_marked(client, monkeypatch):
    pack = dataclasses.replace(
        active_pack(),
        recommended_models={"live": ("fake-small",), "prep": ("fake-model", "fake-small")},
    )
    monkeypatch.setattr(model_settings, "active_pack", lambda: pack)
    models = {m["name"]: m["recommended"] for m in model_settings_of(client)["models"]}

    assert models == {
        "fake-model:latest": ["prep"],
        "fake-small:latest": ["prep", "live"],
    }


def test_a_model_that_isnt_installed_is_flagged(make_client):
    body = model_settings_of(make_client(live_model="gemma3:4b"))

    assert body["live"]["installed"] is False
    assert body["prep"]["installed"] is True
    assert body["memory"] is None  # an uninstalled model has no size to count


def test_with_ollama_down_the_settings_still_show(make_client, refusing):
    body = model_settings_of(make_client(transport=refusing))

    assert body["ollama"] == "unavailable"
    assert body["models"] == [] and body["memory"] is None
    assert body["live"]["model"] == "fake-model" and body["live"]["installed"] is None


def test_the_memory_check_counts_both_models(client, monkeypatch):
    monkeypatch.setattr(model_settings, "total_memory", lambda: 24 * GB)
    change(client, "live", model="fake-small")
    memory = model_settings_of(client)["memory"]

    contexts = (8192 + 4096) * CONTEXT_BYTES_PER_TOKEN
    assert memory == {
        "needed": 8 * GB + 3 * GB + contexts,
        "limit": 18 * GB,
        "total": 24 * GB,
        "fits": True,
    }


# --- The memory check -------------------------------------------------------------------


def config(mode, model, num_ctx=4096) -> ModeConfig:
    return ModeConfig(mode=mode, model=model, keep_alive="5m", num_ctx=num_ctx, num_predict=None)


INSTALLED = [
    InstalledModel("big:latest", 10 * GB, "12B"),
    InstalledModel("small:latest", 3 * GB, "4B"),
]


def test_two_models_that_need_more_than_three_quarters_of_memory_dont_fit():
    check = memory_check([config("prep", "big"), config("live", "small")], INSTALLED, 16 * GB)

    assert check is not None
    assert check.limit == 12 * GB
    assert check.needed == 13 * GB + 2 * 4096 * CONTEXT_BYTES_PER_TOKEN
    assert check.fits is False


def test_one_model_for_both_modes_counts_once_at_the_larger_context():
    check = memory_check(
        [config("prep", "small", 8192), config("live", "small:latest", 4096)], INSTALLED, 16 * GB
    )

    assert check is not None
    assert check.needed == 3 * GB + 8192 * CONTEXT_BYTES_PER_TOKEN
    assert check.fits is True


def test_the_memory_check_needs_the_computers_memory():
    assert memory_check([config("prep", "big")], INSTALLED, None) is None


def test_the_computers_memory_is_known_here():
    assert (model_settings.total_memory() or 0) > GB


# --- Changing a mode --------------------------------------------------------------------


def test_picking_a_model_saves_it_for_that_mode_only(client):
    response = change(client, "live", model="fake-small")

    assert response.status_code == 200
    assert response.json()["live"]["model"] == "fake-small"
    assert response.json()["live"]["default_model"] == "fake-model"
    body = model_settings_of(client)
    assert body["live"]["model"] == "fake-small"
    assert body["prep"]["model"] == "fake-model"


def test_a_keep_alive_is_saved_without_touching_the_model(client):
    change(client, "live", model="fake-small")
    response = change(client, "live", keep_alive="2h")

    assert response.json()["live"]["keep_alive"] == "2h"
    assert response.json()["live"]["model"] == "fake-small"


def test_null_resets_a_setting_to_its_default(client, settings):
    change(client, "prep", model="fake-small", keep_alive="1h")
    response = change(client, "prep", model=None)

    assert response.json()["prep"]["model"] == "fake-model"
    assert response.json()["prep"]["keep_alive"] == "1h"
    change(client, "prep", keep_alive=None)
    connection = connect(database_path(settings.data_dir))
    try:
        assert connection.execute("SELECT count(*) FROM app_settings").fetchone()[0] == 0
    finally:
        connection.close()


def test_a_reset_follows_a_later_change_to_the_default(make_client):
    """Only changed settings are stored, so a new .env default applies after a reset."""
    first = make_client()
    change(first, "live", model="fake-small")
    change(first, "live", model=None)
    later = make_client(live_model="fake-small")

    assert model_settings_of(later)["live"]["model"] == "fake-small"


def test_a_saved_choice_outlasts_a_restart_and_beats_the_default(make_client):
    change(make_client(), "live", model="fake-small")

    assert model_settings_of(make_client(live_model="fake-model"))["live"]["model"] == "fake-small"


def test_a_model_that_isnt_installed_cant_be_picked(client):
    response = change(client, "live", model="gemma3:27b")

    assert response.status_code == 422
    assert response.json()["detail"] == {
        "code": "model_not_installed",
        "message": 'The model "gemma3:27b" isn\'t installed. Run `ollama pull gemma3:27b` first.',
    }
    assert model_settings_of(client)["live"]["model"] == "fake-model"


def test_a_model_named_without_its_tag_is_found(client):
    assert change(client, "live", model="fake-small:latest").status_code == 200
    assert change(client, "live", model="fake-small").status_code == 200


def test_with_ollama_down_a_model_cant_be_checked_but_a_keep_alive_can_change(
    make_client, refusing
):
    client = make_client(transport=refusing)

    response = change(client, "live", model="fake-small")
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "ollama_unavailable"
    assert change(client, "live", keep_alive="1h").status_code == 200


@pytest.mark.parametrize(
    ("mode", "fields"),
    [
        ("live", {"keep_alive": "10m"}),
        ("live", {"keep_alive": -1}),
        ("live", {"model": ""}),
        ("live", {"model": "x" * 201}),
        ("recap", {"model": "fake-small"}),
    ],
)
def test_bad_changes_are_refused(client, mode, fields):
    assert change(client, mode, **fields).status_code == 422


def test_an_empty_change_changes_nothing(client):
    response = client.put("/api/model-settings/live", json={})

    assert response.status_code == 200
    assert response.json()["live"]["model"] == "fake-model"


def test_a_stored_keep_alive_this_version_doesnt_offer_falls_back_to_the_default(client, settings):
    path = database_path(settings.data_dir)
    connection = connect(path)
    try:
        with connection:
            connection.execute(
                "INSERT INTO app_settings VALUES ('live.keep_alive', '10m', ?)", (utc_now(),)
            )
    finally:
        connection.close()

    assert mode_config("live", settings, path).keep_alive == "30m"
    assert model_settings_of(client)["live"]["keep_alive"] == "30m"


# --- Who uses them ----------------------------------------------------------------------


def test_each_mode_runs_with_its_own_options(settings, client):
    path = database_path(settings.data_dir)

    assert mode_config("prep", settings, path).options() == RunOptions(
        num_ctx=8192, num_predict=None, keep_alive="5m"
    )
    assert mode_config("live", settings, path).options() == RunOptions(
        num_ctx=4096, num_predict=LIVE_NUM_PREDICT, keep_alive="30m"
    )


def test_the_quick_buttons_use_the_live_model_and_the_chat_the_prep_model(client):
    campaign = new_campaign(client)
    change(client, "live", model="fake-small")

    live = client.post(f"/api/campaigns/{campaign}/quick/npc", json={"input": "[fake:model]"})
    chat = client.post(
        f"/api/campaigns/{campaign}/chat",
        json={"message": "[fake:model]"},
    )

    assert reply_text(live) == "Model: fake-small"
    assert reply_text(chat) == "Model: fake-model"


def test_live_and_prep_requests_carry_their_options(recording):
    model, client = recording
    campaign = new_campaign(client)
    change(client, "live", model="fake-small", keep_alive="1h")

    client.post(f"/api/campaigns/{campaign}/quick/npc", json={})
    assert model.model == "fake-small"
    assert model.options == RunOptions(num_ctx=4096, num_predict=LIVE_NUM_PREDICT, keep_alive="1h")

    client.post(f"/api/campaigns/{campaign}/chat", json={"message": "hi"})
    assert model.model == "fake-model"
    assert model.options == RunOptions(num_ctx=8192, num_predict=None, keep_alive="5m")


def test_a_change_applies_to_the_next_request(client):
    campaign = new_campaign(client)
    tap = lambda: client.post(  # noqa: E731
        f"/api/campaigns/{campaign}/quick/npc", json={"input": "[fake:model]"}
    )

    assert reply_text(tap()) == "Model: fake-model"
    change(client, "live", model="fake-small")
    assert reply_text(tap()) == "Model: fake-small"


def test_the_live_context_window_sizes_the_lore(make_client):
    """Live's smaller window leaves less room for lore than Prep's."""
    model = RecordingModel()
    client = make_client(model=model, live_num_ctx=2048)
    campaign = new_campaign(client)
    long_body = "\n\n".join(f"## Part {n}\n\n" + "The forge burns hot. " * 70 for n in range(8))
    client.post(
        f"/api/campaigns/{campaign}/lore",
        json={"type": "npc", "name": "Borin Ironhand", "body": long_body},
    )

    client.post(f"/api/campaigns/{campaign}/quick/npc", json={"input": "Borin Ironhand"})
    live_prompt = len(model.sent[0].content)
    client.post(
        f"/api/campaigns/{campaign}/chat",
        json={"message": "Borin Ironhand"},
    )

    assert live_prompt < len(model.sent[0].content)


# --- Warming a mode up ------------------------------------------------------------------


def test_warming_a_mode_loads_its_model_with_its_options(recording):
    model, client = recording
    change(client, "live", model="fake-small")

    response = client.post("/api/model-settings/live/warm")

    assert response.status_code == 204
    assert model.loaded == [
        ("fake-small", RunOptions(num_ctx=4096, num_predict=LIVE_NUM_PREDICT, keep_alive="30m"))
    ]


def test_warming_against_the_fake_ollama_works(client):
    assert client.post("/api/model-settings/live/warm").status_code == 204


def test_warming_a_model_that_isnt_installed_says_which_and_where_to_fix_it(make_client):
    response = make_client(live_model="gemma3:4b").post("/api/model-settings/live/warm")

    assert response.status_code == 503
    assert response.json()["detail"] == {
        "code": "model_not_found",
        "message": 'The Live model "gemma3:4b" isn\'t installed. Pick another in Settings,'
        " or run `ollama pull gemma3:4b`.",
    }


def test_warming_with_ollama_down_is_a_503(make_client, refusing):
    response = make_client(transport=refusing).post("/api/model-settings/live/warm")

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "ollama_unavailable"


# --- A request can name its mode (for clients other than the web app) -------------------


def test_a_quick_button_asked_in_prep_mode_runs_on_preps_model_with_its_prep_prompt(recording):
    """As a tap that starts a Prep chat: the Prep persona and the button's Prep template."""
    model, client = recording
    campaign = new_campaign(client)
    change(client, "live", model="fake-small")

    client.post(f"/api/campaigns/{campaign}/quick/npc", json={"mode": "prep"})

    assert model.model == "fake-model"
    assert model.options == RunOptions(num_ctx=8192, num_predict=None, keep_alive="5m")
    assert model.sent[0].content.startswith(active_pack().persona("prep").rstrip())
    prep_template = active_pack().template("npc-prep").text.split("{", 1)[0]
    assert model.sent[-1].content.startswith(prep_template)


def test_a_chat_asked_in_live_mode_runs_on_lives_model_with_the_prep_persona(recording):
    model, client = recording
    campaign = new_campaign(client)
    change(client, "live", model="fake-small")

    client.post(
        f"/api/campaigns/{campaign}/chat",
        json={"mode": "live", "message": "hi"},
    )

    assert model.model == "fake-small"
    assert model.options == RunOptions(num_ctx=4096, num_predict=LIVE_NUM_PREDICT, keep_alive="30m")
    assert model.sent[0].content.startswith(active_pack().persona("prep").rstrip())


@pytest.mark.parametrize("path", ["chat", "quick/npc"])
def test_an_unknown_mode_is_refused(client, path):
    campaign = new_campaign(client)
    body = {"mode": "recap", "message": "hi"}
    assert client.post(f"/api/campaigns/{campaign}/{path}", json=body).status_code == 422
