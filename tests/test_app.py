"""Building and starting the app: logging, the database at startup, and closing the model client
on shutdown."""

import logging
import sqlite3

import pytest
from fastapi.testclient import TestClient

from loreiq_core.app import configure_logging, create_app
from loreiq_core.db import DatabaseError


def test_loreiq_logs_get_one_handler_at_the_configured_level(settings):
    logger = logging.getLogger("loreiq_core")
    saved = logger.handlers[:], logger.level
    logger.handlers.clear()
    try:
        create_app(settings.model_copy(update={"log_level": "debug"}))
        configure_logging("warning")

        assert len(logger.handlers) == 1
        assert logger.level == logging.WARNING
    finally:
        logger.handlers[:], level = saved
        logger.setLevel(level)


def test_the_model_client_is_closed_on_shutdown(settings):
    class Closable:
        closed = False

        async def list_models(self):
            return []

        def chat_stream(self, model, messages, options=None):
            raise NotImplementedError

        async def aclose(self):
            self.closed = True

    model = Closable()
    with TestClient(create_app(settings, chat_model=model)):
        assert not model.closed

    assert model.closed


def test_starting_the_app_creates_its_database_in_the_data_folder(settings):
    app = create_app(settings)
    assert app.state.db_path == settings.data_dir / "loreiq.db"
    assert not app.state.db_path.exists()  # building the app alone touches nothing

    with TestClient(app):
        assert app.state.db_path.exists()


def test_the_app_refuses_to_start_on_a_database_from_a_newer_version(settings):
    settings.data_dir.mkdir(parents=True)
    connection = sqlite3.connect(settings.data_dir / "loreiq.db")
    connection.execute("PRAGMA user_version = 99")
    connection.close()

    with (
        pytest.raises(DatabaseError, match="newer version of LoreIQ"),
        TestClient(create_app(settings)),
    ):
        pass
