import logging

from loreiq_core.app import configure_logging, create_app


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
    from fastapi.testclient import TestClient

    class Closable:
        closed = False

        async def list_models(self):
            return []

        def chat_stream(self, model, messages):
            raise NotImplementedError

        async def aclose(self):
            self.closed = True

    model = Closable()
    with TestClient(create_app(settings, chat_model=model)):
        assert not model.closed

    assert model.closed
