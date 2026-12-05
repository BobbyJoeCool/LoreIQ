"""The fake Ollama must behave like the real one for the parts LoreIQ uses."""

import json

import pytest

import fake_ollama

pytestmark = pytest.mark.anyio


def chat_body(content: str, model: str = fake_ollama.MODEL, stream: bool = True) -> dict:
    return {"model": model, "messages": [{"role": "user", "content": content}], "stream": stream}


async def stream_lines(client, body: dict) -> list[dict]:
    async with client.stream("POST", "/api/chat", json=body) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("application/x-ndjson")
        return [json.loads(line) async for line in response.aiter_lines() if line]


async def test_tags_lists_the_fake_model(fake_ollama_client):
    response = await fake_ollama_client.get("/api/tags")

    assert response.status_code == 200
    assert [m["name"] for m in response.json()["models"]] == [
        "fake-model:latest",
        "fake-small:latest",
        "fake-embed:latest",
    ]


@pytest.mark.parametrize("model", ["fake-model", "fake-model:latest"])
async def test_chat_streams_a_reply_about_the_last_message(fake_ollama_client, model):
    lines = await stream_lines(fake_ollama_client, chat_body("a shady innkeeper", model=model))

    *pieces, last = lines
    text = "".join(p["message"]["content"] for p in pieces)
    assert len(pieces) > 3
    assert all(p["done"] is False for p in pieces)
    assert text.startswith("Here are three ideas about: a shady innkeeper")
    assert "1." in text and "2." in text and "3." in text
    assert last["done"] is True
    assert last["done_reason"] == "stop"


async def test_chat_without_streaming_returns_one_object(fake_ollama_client):
    response = await fake_ollama_client.post("/api/chat", json=chat_body("a tavern", stream=False))

    data = response.json()
    assert data["done"] is True
    assert data["message"]["content"].startswith("Here are three ideas about: a tavern")


async def test_unknown_model_gets_ollamas_not_found_error(fake_ollama_client):
    response = await fake_ollama_client.post("/api/chat", json=chat_body("hi", model="gemma3:12b"))

    assert response.status_code == 404
    assert response.json() == {"error": 'model "gemma3:12b" not found, try pulling it first'}


async def test_error_control_sends_an_error_line_partway(fake_ollama_client):
    lines = await stream_lines(fake_ollama_client, chat_body("a rumor [fake:error]"))

    assert len(lines) == 4
    assert all("message" in line for line in lines[:3])
    assert lines[-1] == {"error": fake_ollama.ERROR_MESSAGE}


async def test_controls_are_left_out_of_the_reply(fake_ollama_client, monkeypatch):
    monkeypatch.setattr(fake_ollama, "SLOW_DELAY", 0)
    lines = await stream_lines(fake_ollama_client, chat_body("a name [fake:slow]"))

    text = "".join(line["message"]["content"] for line in lines)
    assert "[fake:" not in text
    assert text.startswith("Here are three ideas about: a name")


def test_words_split_joins_back_to_the_original():
    text = "One two\n\nthree. **Four**"

    assert "".join(fake_ollama.words(text)) == text


@pytest.mark.parametrize(
    ("system", "expected"),
    [
        ('Co-DM.\n\nThe campaign is "The "Iron" Coast".\n', 'Campaign: The "Iron" Coast'),
        ('Persona.\n\nThe campaign is "Zaonus".\nAbout it:\nLow magic.\n', "Campaign: Zaonus"),
        ("No campaign here.", "Campaign: none"),
    ],
)
async def test_campaign_control_names_the_campaign_in_the_system_message(
    fake_ollama_client, system, expected
):
    body = {
        "model": fake_ollama.MODEL,
        "stream": False,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": "which one? [fake:campaign]"},
        ],
    }

    response = await fake_ollama_client.post("/api/chat", json=body)

    assert response.json()["message"]["content"] == expected


# --- Embeddings ------------------------------------------------------------------------


def cosine(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


async def embed(client, texts, model=fake_ollama.EMBED_MODEL) -> list[list[float]]:
    response = await client.post("/api/embed", json={"model": model, "input": texts})
    assert response.status_code == 200
    body = response.json()
    assert body["model"] == model
    return body["embeddings"]


async def test_embed_returns_one_unit_vector_per_input(fake_ollama_client):
    vectors = await embed(fake_ollama_client, ["Borin the smith", "A port on the cliffs"])

    assert len(vectors) == 2
    for vector in vectors:
        assert len(vector) == fake_ollama.EMBED_DIMENSIONS
        assert cosine(vector, vector) == pytest.approx(1.0)


async def test_embed_accepts_a_single_string(fake_ollama_client):
    assert len(await embed(fake_ollama_client, "Borin the smith")) == 1


@pytest.mark.parametrize("model", ["fake-embed", "fake-embed:latest"])
async def test_embed_answers_to_the_model_with_or_without_its_tag(fake_ollama_client, model):
    assert len(await embed(fake_ollama_client, "Borin", model=model)) == 1


async def test_texts_sharing_words_are_closer_than_unrelated_ones(fake_ollama_client):
    question, related, unrelated = await embed(
        fake_ollama_client,
        [
            "Who runs the forge in Brinemoor?",
            "Borin runs the forge by the east gate of Brinemoor.",
            "Tidecalling pulls the sea a few feet up a beach.",
        ],
    )

    assert cosine(question, related) > cosine(question, unrelated)


async def test_embeddings_are_the_same_every_time(fake_ollama_client):
    first = await embed(fake_ollama_client, ["The Grey Between"])
    second = await embed(fake_ollama_client, ["The Grey Between"])

    assert first == second


async def test_case_and_stopwords_dont_change_the_vector(fake_ollama_client):
    plain, noisy = await embed(fake_ollama_client, ["grey between", "The GREY between, it is"])

    assert plain == noisy


async def test_a_text_with_no_words_gets_a_zero_vector(fake_ollama_client):
    (vector,) = await embed(fake_ollama_client, ["the ... !"])

    assert set(vector) == {0.0}


async def test_embed_with_an_unknown_model_gets_ollamas_not_found_error(fake_ollama_client):
    response = await fake_ollama_client.post(
        "/api/embed", json={"model": "nomic-embed-text", "input": "hi"}
    )

    assert response.status_code == 404
    assert "not found" in response.json()["error"]


async def test_the_chat_model_cant_embed(fake_ollama_client):
    response = await fake_ollama_client.post(
        "/api/embed", json={"model": fake_ollama.MODEL, "input": "hi"}
    )

    assert response.status_code == 404


def test_the_lore_control_names_the_entries_in_the_system_message():
    system = (
        "Persona.\n\n## Borin Ironhand (NPC)\n\nRace: Dwarf\n\n## Brinemoor (Location)\n\nA port."
    )

    assert fake_ollama.reply_for("who? [fake:lore]", system) == "Lore: Borin Ironhand, Brinemoor"
    assert fake_ollama.reply_for("who? [fake:lore]", "Persona.") == "Lore: none"
