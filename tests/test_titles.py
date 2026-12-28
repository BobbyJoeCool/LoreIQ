"""Chat titles written by the model (step 5.2)."""

import asyncio

import pytest
from conftest import wait_for_titles
from test_chat import RecordingModel
from test_conversations import EXPANDED, chat, conversation_id, latest, new_campaign

from loreiq_core import db
from loreiq_core.models import ModelError
from loreiq_core.titles import (
    MAX_TITLE,
    REPLY_CHARS,
    TITLE_TOKENS,
    TitleWriter,
    clean_title,
    short_title,
    title_input,
)


@pytest.fixture
def recording(make_client):
    model = RecordingModel(pieces=("Three ", "ideas."))
    return model, make_client(model=model)


def title_prompt(model: RecordingModel) -> str:
    (_, messages, _) = model.title_requests[0]
    assert len(messages) == 1 and messages[0].role == "user"
    return messages[0].content


# --- Writing titles -------------------------------------------------------------------------


def test_the_model_titles_a_new_chat_from_its_first_prompt_and_reply(recording):
    model, client = recording
    campaign = new_campaign(client)

    chat(client, campaign, "an NPC")
    wait_for_titles(client)

    assert latest(client, campaign)["title"] == "A test title"
    prompt = title_prompt(model)
    assert prompt.startswith("Write a title for this conversation")
    assert "The DM asked:\nan NPC\n\nThe Co-DM answered:\nThree ideas." in prompt
    assert "sentence case" in prompt


def test_titles_use_the_prep_model_with_few_tokens_and_no_thinking(make_client):
    model = RecordingModel()
    client = make_client(model=model, prep_model="fake-model", live_model="fake-small")
    campaign = new_campaign(client)

    # Even a chat asked in Live mode is titled by the Prep model (D128).
    client.post(f"/api/campaigns/{campaign}/chat", json={"message": "hi", "mode": "live"})
    wait_for_titles(client)

    (used, _, options) = model.title_requests[0]
    assert used == "fake-model"
    assert options is not None and options.num_predict == TITLE_TOKENS
    # A thinking model would spend the few tokens thinking and leave no title.
    assert options.think is False


def test_only_a_new_chats_first_reply_is_titled(recording):
    model, client = recording
    campaign = new_campaign(client)
    first = conversation_id(chat(client, campaign, "an NPC"))

    chat(client, campaign, "older", conversation=first)
    chat(client, campaign, "taller", conversation=first)
    wait_for_titles(client)

    assert len(model.title_requests) == 1


def test_an_expanded_chat_is_titled_from_its_card(recording):
    model, client = recording
    campaign = new_campaign(client)

    client.post(
        f"/api/campaigns/{campaign}/chat",
        json={"message": "Tell me more about option 2.", "earlier": EXPANDED},
    )
    wait_for_titles(client)

    prompt = title_prompt(model)
    assert "The DM asked:\nNPC in Brinemoor\n\nThe Co-DM answered:\n1. Mara" in prompt


def test_the_models_title_is_cleaned_up(client):
    campaign = new_campaign(client)

    chat(client, campaign, "a smuggler")  # the fake answers '"About a smuggler."'
    wait_for_titles(client)

    assert latest(client, campaign)["title"] == "About a smuggler"


def test_a_failed_title_keeps_the_first_message(make_client):
    class NoTitles(RecordingModel):
        async def chat_stream(self, model, messages, options=None):
            if messages[0].role != "system":
                raise ModelError("out of memory")
            async for piece in super().chat_stream(model, messages, options):
                yield piece

    client = make_client(model=NoTitles())
    campaign = new_campaign(client)

    chat(client, campaign, "an NPC")
    wait_for_titles(client)

    assert latest(client, campaign)["title"] == "an NPC"


def test_a_reply_that_failed_partway_isnt_titled(client):
    campaign = new_campaign(client)

    chat(client, campaign, "a rumor [fake:error]")
    wait_for_titles(client)

    assert latest(client, campaign)["title"] == "a rumor [fake:error]"


def test_a_title_changed_meanwhile_is_kept(make_client):
    """The model's title only replaces the stand-in, never a title set since (5.5)."""
    release = asyncio.Event()

    class SlowTitles(RecordingModel):
        async def chat_stream(self, model, messages, options=None):
            if messages[0].role != "system":
                await release.wait()
            async for piece in super().chat_stream(model, messages, options):
                yield piece

    client = make_client(model=SlowTitles())
    campaign = new_campaign(client)
    first = conversation_id(chat(client, campaign, "an NPC"))

    connection = db.connect(client.app.state.db_path)
    try:
        connection.execute("UPDATE conversations SET title = 'Mine' WHERE id = ?", (first,))
        connection.commit()
    finally:
        connection.close()
    assert client.portal is not None
    client.portal.call(release.set)
    wait_for_titles(client)

    assert latest(client, campaign)["title"] == "Mine"


def test_a_pack_without_a_title_template_keeps_the_first_message(make_client, monkeypatch):
    model = RecordingModel()
    client = make_client(model=model)
    monkeypatch.delitem(client.app.state.pack.templates, "title")
    campaign = new_campaign(client)

    chat(client, campaign, "an NPC")
    wait_for_titles(client)

    assert latest(client, campaign)["title"] == "an NPC"
    assert model.title_requests == []


# --- Cleaning and limits ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "title"),
    [
        ("Guild revenge after the fire", "Guild revenge after the fire"),
        ('"Borin\'s unpaid debt."', "Borin's unpaid debt"),
        ("Title: The drowned bell", "The drowned bell"),
        ("**Smugglers in Brinemoor**", "Smugglers in Brinemoor"),
        ("## A tavern brawl\n\nThis title names the scene.", "A tavern brawl"),
        ("\n\n  Wex the fence!  ", "Wex the fence"),
        ("“A quiet heist”", "A quiet heist"),
    ],
)
def test_a_models_answer_is_cleaned_to_a_title(raw, title):
    assert clean_title(raw) == title


@pytest.mark.parametrize("raw", ["", "   \n  ", '""', "Title:", "..."])
def test_an_answer_with_no_title_in_it_is_none(raw):
    assert clean_title(raw) is None


def test_a_long_title_is_cut_like_the_stand_in():
    title = clean_title("word " * 30)

    assert title is not None and len(title) <= MAX_TITLE and title.endswith("…")


def test_the_model_reads_only_the_start_of_a_long_reply():
    text = title_input("an NPC", "x" * (REPLY_CHARS * 3))

    assert text.count("x") == REPLY_CHARS
    assert text.endswith("…")


def test_short_title_keeps_a_short_text_as_it_is():
    assert short_title("  a shady\n innkeeper ") == "a shady innkeeper"


@pytest.mark.anyio
async def test_a_job_that_crashes_is_logged(caplog):
    async def broken():
        raise RuntimeError("bug")

    writer = TitleWriter()
    writer.start(broken())
    await writer.wait()

    assert "a title job failed" in caplog.text
    assert "RuntimeError: bug" in caplog.text


@pytest.mark.anyio
async def test_a_second_job_with_the_same_key_is_dropped_while_the_first_runs():
    ran = []
    gate = asyncio.Event()

    async def job(name):
        ran.append(name)
        await gate.wait()

    writer = TitleWriter()
    writer.start(job("first"), key="day-1")
    writer.start(job("second"), key="day-1")
    writer.start(job("other"), key="day-2")
    await asyncio.sleep(0)
    gate.set()
    await writer.wait()
    writer.start(job("again"), key="day-1")  # the first has finished
    await writer.wait()

    assert ran == ["first", "other", "again"]


@pytest.mark.anyio
async def test_waiting_ends_when_a_job_has_only_just_finished():
    """The job is done but still in the set: its callbacks haven't run yet. The time limit
    can't stop a spinning loop, so a regression hangs here instead of in some other test."""
    writer = TitleWriter()
    finished = asyncio.Event()

    async def job() -> None:
        """Finish at once."""
        finished.set()

    async def waiter() -> bool:
        """Wait from the moment the job ends.

        Returns:
            Whether the job was done but not yet dropped, so the test means something.
        """
        await finished.wait()
        just_finished = [task.done() for task in writer.tasks] == [True]
        await writer.wait()
        return just_finished

    waiting = asyncio.create_task(waiter())
    await asyncio.sleep(0)  # let it reach finished.wait() before the job starts
    writer.start(job())

    assert await waiting
    assert not writer.tasks
