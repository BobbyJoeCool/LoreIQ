"""Starting and stopping Ollama from LoreIQ (step 6.5, D152–D156).

Start runs `ollama serve` as LoreIQ's own child process (D152), listening where
`ollama_url` says, and stops it again when LoreIQ shuts down. Stop only ever stops
that child (D153): an Ollama started any other way (the Ollama app, `brew services`,
a terminal) is reported as running outside LoreIQ and left alone. Both work only
on macOS (D156) and only when `ollama_url` is on this machine, since LoreIQ can't
start a program anywhere else.

Who may call them (D154): Start from this Mac or a paired phone, since starting is
harmless and the phone is where the DM notices Ollama is down. Stop is admin, so
Mac only. The Shortcut script (`scripts/toggle-ollama.sh`, D155) calls these same
routes while LoreIQ is running, so LoreIQ owns the Ollama it starts. It reads
LoreIQ's Ollama URL from GET /api/ollama, which answers within PROBE_TIMEOUT even
when Ollama is hung.
"""

import asyncio
import contextlib
import logging
import os
import shutil
import sys
from collections import deque
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

import httpx2
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from loreiq_core.access import MAC_ONLY, require_mac
from loreiq_core.errors import api_error
from loreiq_core.models import ChatModel, ModelError, ModelUnavailable

log = logging.getLogger(__name__)

# Where an `ollama` binary lives when it isn't on PATH: Homebrew on Apple Silicon,
# Homebrew on Intel, and the copy inside the Ollama app.
CANDIDATES: tuple[Path, ...] = (
    Path("/opt/homebrew/bin/ollama"),
    Path("/usr/local/bin/ollama"),
    Path("/Applications/Ollama.app/Contents/Resources/ollama"),
)
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
START_TIMEOUT = 15.0  # seconds for a started Ollama to answer
STOP_TIMEOUT = 5.0  # seconds after SIGTERM before SIGKILL
POLL_INTERVAL = 0.25
PROBE_TIMEOUT = 3.0  # seconds one "is it up?" check may take
TAIL_LINES = 20  # Ollama's last lines, kept to explain a failed start

Control = Literal["available", "not_installed", "remote", "unsupported"]
ControlErrorCode = Literal[
    "ollama_not_installed",
    "ollama_remote",
    "ollama_unsupported",
    "ollama_start_failed",
    "ollama_start_timeout",
    "ollama_not_managed",
]


def find_binary() -> Path | None:
    """The `ollama` program: on PATH first, then the usual install places."""
    found = shutil.which("ollama")
    if found:
        return Path(found)
    for candidate in CANDIDATES:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    return None


def this_platform() -> str:
    """The OS LoreIQ runs on (sys.platform), so tests can stand in another."""
    return sys.platform


def is_local(url: str) -> bool:
    """Whether an Ollama URL points at this Mac."""
    return (urlsplit(url).hostname or "").lower() in LOCAL_HOSTS


def listen_address(url: str) -> str:
    """OLLAMA_HOST for `ollama serve`, so it listens where LoreIQ will look."""
    parts = urlsplit(url)
    host = parts.hostname or "127.0.0.1"
    if host == "localhost":
        host = "127.0.0.1"
    port = parts.port or 11434
    return f"[{host}]:{port}" if ":" in host else f"{host}:{port}"


class ControlError(Exception):
    def __init__(self, status: int, code: ControlErrorCode, message: str) -> None:
        """An error for the Start/Stop routes, with its HTTP status, code and message."""
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


class OllamaControl:
    """The one Ollama child process LoreIQ may own."""

    def __init__(
        self,
        url: str,
        ping: Callable[[], Awaitable[bool]],
        *,
        platform: str | None = None,
        find: Callable[[], Path | None] | None = None,
        start_timeout: float = START_TIMEOUT,
    ) -> None:
        """Control the Ollama at url, checking whether it answers with ping; tests can set the
        platform, the binary lookup and the start timeout."""
        self.url = url
        self._ping = ping
        # Looked up on each use (not bound here), so tests can stand in for them.
        self._platform = platform
        self._find_override = find
        self._start_timeout = start_timeout
        self._process: asyncio.subprocess.Process | None = None
        self._reader: asyncio.Task[None] | None = None
        self._tail: deque[str] = deque(maxlen=TAIL_LINES)
        self._lock = asyncio.Lock()

    def _find(self) -> Path | None:
        """The ollama binary on this Mac, or None."""
        return (self._find_override or find_binary)()

    def control(self) -> Control:
        """Whether Start can work here, and if not, why not."""
        if (self._platform or this_platform()) != "darwin":
            return "unsupported"
        if not is_local(self.url):
            return "remote"
        if self._find() is None:
            return "not_installed"
        return "available"

    @property
    def managed(self) -> bool:
        """LoreIQ's own child is alive."""
        return self._process is not None and self._process.returncode is None

    async def running(self) -> bool:
        """Whether Ollama answers now."""
        return await self._ping()

    async def start(self) -> None:
        """Start `ollama serve` and wait until it answers. Does nothing when Ollama
        already answers, however it was started."""
        async with self._lock:
            self._check_can_start()
            if await self._ping():
                return
            if self.managed:
                # Our own child is alive but not answering: stop it first, or the
                # new one can't take its port and the old one is out of reach.
                log.info("Ollama, which LoreIQ started, stopped answering: restarting it")
                await self._end()
            binary = self._find()
            assert binary is not None  # _check_can_start saw it
            self._tail.clear()
            env = {**os.environ, "OLLAMA_HOST": listen_address(self.url)}
            # Its own session: Ctrl+C in LoreIQ's terminal reaches LoreIQ, which
            # then stops Ollama itself on shutdown, in order.
            self._process = await asyncio.create_subprocess_exec(
                str(binary),
                "serve",
                env=env,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                start_new_session=True,
            )
            self._reader = asyncio.create_task(self._read_output(self._process))
            log.info("Starting Ollama (%s serve, pid %s)", binary, self._process.pid)
            await self._wait_until_up(self._process)
            log.info("Started Ollama at %s", self.url)

    async def stop(self) -> None:
        """Stop LoreIQ's own Ollama. Anything else is refused (D153)."""
        async with self._lock:
            if not self.managed:
                raise ControlError(
                    409,
                    "ollama_not_managed",
                    "Ollama is running outside LoreIQ (the Ollama app, `brew services` or a"
                    " terminal), so stop it there.",
                )
            await self._end()
            log.info("Stopped Ollama")

    async def shutdown(self) -> None:
        """At LoreIQ's shutdown: the child goes with it (D152)."""
        async with self._lock:
            if self.managed:
                await self._end()
                log.info("Stopped Ollama, which LoreIQ started, as LoreIQ shuts down")
            self._process = None

    def _check_can_start(self) -> None:
        """Raise the ControlError that says why LoreIQ can't start Ollama here (not macOS, remote,
        not installed), if any."""
        control = self.control()
        if control == "unsupported":
            raise ControlError(
                409,
                "ollama_unsupported",
                "LoreIQ can start Ollama only on macOS. Run `ollama serve` instead.",
            )
        if control == "remote":
            raise ControlError(
                409,
                "ollama_remote",
                f"Ollama is set to run on another machine ({self.url}), so LoreIQ can't start it.",
            )
        if control == "not_installed":
            raise ControlError(
                409,
                "ollama_not_installed",
                "LoreIQ can't find Ollama on this Mac. Install it from https://ollama.com.",
            )

    async def _wait_until_up(self, process: asyncio.subprocess.Process) -> None:
        """Wait for the started Ollama to answer. One that exits first, or doesn't answer in time,
        raises a ControlError with its last output."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self._start_timeout
        while True:
            if process.returncode is not None:
                await self._finish_reader()
                self._process = None
                raise ControlError(
                    502,
                    "ollama_start_failed",
                    f"Ollama didn't start (it exited with code {process.returncode})."
                    + self._tail_text(),
                )
            if await self._ping():
                return
            if loop.time() >= deadline:
                await self._end()
                raise ControlError(
                    504,
                    "ollama_start_timeout",
                    f"Ollama didn't answer within {self._start_timeout:g} seconds, so LoreIQ"
                    " stopped it." + self._tail_text(),
                )
            await asyncio.sleep(POLL_INTERVAL)

    async def _end(self) -> None:
        """Stop the Ollama LoreIQ started: terminate, then kill if it doesn't exit in time."""
        process = self._process
        self._process = None
        if process is None or process.returncode is not None:
            await self._finish_reader()
            return
        with contextlib.suppress(ProcessLookupError):
            process.terminate()
        try:
            await asyncio.wait_for(process.wait(), STOP_TIMEOUT)
        except TimeoutError:
            with contextlib.suppress(ProcessLookupError):
                process.kill()
            await process.wait()
        await self._finish_reader()

    async def _read_output(self, process: asyncio.subprocess.Process) -> None:
        """Keep the started Ollama's last lines of output, for error messages, and log them."""
        assert process.stdout is not None
        async for raw in process.stdout:
            line = raw.decode(errors="replace").rstrip()
            if line:
                self._tail.append(line)
                log.debug("ollama: %s", line)

    async def _finish_reader(self) -> None:
        """Let the output reader finish (or cancel it), once the process has ended."""
        reader, self._reader = self._reader, None
        if reader is not None:
            with contextlib.suppress(asyncio.CancelledError):
                await asyncio.wait_for(reader, 1)
            if not reader.done():
                reader.cancel()

    def _tail_text(self) -> str:
        """The started Ollama's last few lines of output, for an error message."""
        lines = list(self._tail)[-3:]
        return f" Its last output: {' / '.join(lines)}" if lines else ""


def model_ping(chat_model: ChatModel) -> Callable[[], Awaitable[bool]]:
    """Ollama is up when it answers the model list at all, within PROBE_TIMEOUT.

    An answer that's an error still means it's up. A connection that's refused,
    dropped or never answered means it isn't, and the check never waits longer
    than PROBE_TIMEOUT, so a hung Ollama can't stall Start's own deadline.
    """

    async def ping() -> bool:
        """Whether Ollama answers: a reply of any kind counts, a timeout or refused connection
        doesn't."""
        try:
            await asyncio.wait_for(chat_model.list_models(), PROBE_TIMEOUT)
        except (ModelUnavailable, TimeoutError):
            return False
        except ModelError as error:
            # Failed on the way (a timeout, a dropped connection): no answer.
            # Otherwise Ollama answered, just not usefully.
            return not isinstance(error.__cause__, httpx2.TransportError)
        return True

    return ping


# --- The API -------------------------------------------------------------------------

router = APIRouter(prefix="/ollama", tags=["ollama"])


class OllamaState(BaseModel):
    state: Literal["running", "stopped"]
    managed: bool = Field(description="Running as LoreIQ's own child, so LoreIQ can stop it")
    can_start: bool = Field(description="Start can work here: macOS, a local URL, Ollama found")
    control: Control = Field(description="Why Start can or can't work here")
    url: str = Field(description="The Ollama URL LoreIQ uses (LOREIQ_OLLAMA_URL)")


class ControlErrorDetail(BaseModel):
    code: ControlErrorCode
    message: str


class ControlErrorResponse(BaseModel):
    detail: ControlErrorDetail


CONTROL_ERRORS = {
    409: {"model": ControlErrorResponse, "description": "Ollama can't be controlled here"},
    502: {"model": ControlErrorResponse, "description": "Ollama exited while starting"},
    504: {"model": ControlErrorResponse, "description": "Ollama didn't answer in time"},
}


def get_control(request: Request) -> OllamaControl:
    """The app's OllamaControl, as a route dependency."""
    return request.app.state.ollama_control


Ctl = Annotated[OllamaControl, Depends(get_control)]


async def state_of(control: OllamaControl) -> OllamaState:
    """Ollama's state as Settings shows it: running or stopped, whether LoreIQ started it, and
    whether it can."""
    how = control.control()
    return OllamaState(
        state="running" if await control.running() else "stopped",
        managed=control.managed,
        can_start=how == "available",
        control=how,
        url=control.url,
    )


def as_api_error(error: ControlError):
    """A ControlError as the API's error response."""
    return api_error(error.status, error.code, error.message)


@router.get("")
async def get_ollama(control: Ctl) -> OllamaState:
    """Is Ollama running, did LoreIQ start it, and can LoreIQ start it here?"""
    return await state_of(control)


@router.post("/start", responses=CONTROL_ERRORS)
async def start_ollama(control: Ctl) -> OllamaState:
    """Start Ollama as LoreIQ's child (this Mac or a paired phone), once it answers."""
    try:
        await control.start()
    except ControlError as error:
        raise as_api_error(error) from None
    return await state_of(control)


@router.post("/stop", dependencies=[Depends(require_mac)], responses={**CONTROL_ERRORS, **MAC_ONLY})
async def stop_ollama(control: Ctl) -> OllamaState:
    """Stop the Ollama LoreIQ started. Mac only (D154)."""
    try:
        await control.stop()
    except ControlError as error:
        raise as_api_error(error) from None
    return await state_of(control)
