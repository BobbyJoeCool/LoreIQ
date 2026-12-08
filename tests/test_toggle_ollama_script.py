"""scripts/toggle-ollama.sh, the script behind the macOS Shortcut (D155).

Runs the real script with `sh`, against the fake `ollama serve`
(fake_ollama_serve.py), a fake LoreIQ answering the Ollama routes, and stand-ins
for `brew`, `pgrep` and `osascript` that record how they were called.
"""

import json
import os
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "toggle-ollama.sh"
SERVE = Path(__file__).parent / "fake_ollama_serve.py"


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def answers(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return True
    except OSError:
        return False


def wait_for(check, seconds: float = 10) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if check():
            return True
        time.sleep(0.1)
    return check()


def executable(path: Path, text: str) -> None:
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


class FakeLoreIQ:
    """Answers /api/health and the Ollama routes like LoreIQ, recording POSTs."""

    def __init__(self) -> None:
        self.port = free_port()
        self.managed = False
        self.url = ""  # the Ollama URL it's set to; the loreiq fixture fills it in
        # Seconds GET /api/ollama takes (its Ollama check is bounded at 3), and
        # whether /api/status hangs, as it does while LoreIQ's Ollama is hung.
        self.ollama_delay = 0.0
        self.status_hangs = False
        self.start_error: tuple[int, str] | None = None
        self.posts: list[str] = []
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def reply(self, status: int, body: dict) -> None:
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(body, separators=(",", ":")).encode())

            def state(self) -> dict:
                return {
                    "state": "running",
                    "managed": fake.managed,
                    "can_start": True,
                    "url": fake.url,
                }

            def do_GET(self) -> None:
                if self.path == "/api/health":
                    self.reply(200, {"status": "ok", "version": "test"})
                elif self.path == "/api/status":
                    if fake.status_hangs:
                        time.sleep(10)
                    self.reply(200, {"ollama": {"reachable": True, "url": fake.url}})
                elif self.path == "/api/ollama":
                    time.sleep(fake.ollama_delay)
                    self.reply(200, self.state())
                else:
                    self.reply(404, {})

            def do_POST(self) -> None:
                fake.posts.append(self.path)
                if self.path == "/api/ollama/start" and fake.start_error:
                    status, message = fake.start_error
                    self.reply(status, {"detail": {"code": "x", "message": message}})
                elif self.path == "/api/ollama/start":
                    fake.managed = True
                    self.reply(200, self.state())
                elif self.path == "/api/ollama/stop":
                    fake.managed = False
                    self.reply(200, {**self.state(), "state": "stopped"})

            def log_message(self, format: str, *args: object) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", self.port), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def ollama_port() -> int:
    return free_port()


@pytest.fixture
def env(tmp_path, ollama_port) -> dict[str, str]:
    """PATH holds the stand-ins (and the fake `ollama`) ahead of the system's
    tools; the script's pid and log files go in a temporary TMPDIR."""
    folder = tmp_path / "bin"
    folder.mkdir()
    calls = tmp_path / "calls.log"
    executable(folder / "ollama", f'#!/bin/sh\nexec "{sys.executable}" "{SERVE}" "$@"\n')
    executable(
        folder / "brew",
        f'#!/bin/sh\necho "brew $*" >> "{calls}"\n'
        'if [ "$1 $2" = "services list" ]; then\n'
        '  echo "Name   Status  User File"\n'
        '  echo "ollama ${BREW_OLLAMA:-none}"\n'
        "fi\n"
        'if [ "$1 $2" = "services stop" ]; then kill "$OUTSIDE_PID"; fi\n',
    )
    executable(
        folder / "pgrep",
        f'#!/bin/sh\necho "pgrep $*" >> "{calls}"\n[ -n "$OLLAMA_APP" ]\n',
    )
    executable(
        folder / "osascript",
        f'#!/bin/sh\necho "osascript $*" >> "{calls}"\nkill "$OUTSIDE_PID"\n',
    )
    tmp = tmp_path / "tmp"
    tmp.mkdir()
    return {
        "PATH": f"{folder}{os.pathsep}/usr/bin{os.pathsep}/bin",
        "TMPDIR": str(tmp),
        "HOME": str(tmp_path),
        "TOGGLE_OLLAMA_EXTRA_PATH": "",  # never a real Homebrew Ollama
        "LOREIQ_PORT": str(free_port()),  # nothing listens there: LoreIQ is off
        "LOREIQ_OLLAMA_URL": f"http://localhost:{ollama_port}",
    }


@pytest.fixture
def calls(tmp_path) -> Path:
    return tmp_path / "calls.log"


@pytest.fixture
def loreiq(env) -> Iterator[FakeLoreIQ]:
    fake = FakeLoreIQ()
    fake.url = env["LOREIQ_OLLAMA_URL"]
    env["LOREIQ_PORT"] = str(fake.port)
    yield fake
    fake.close()


@pytest.fixture
def outside(ollama_port) -> Iterator[subprocess.Popen]:
    """An Ollama already running, started by someone else."""
    process = subprocess.Popen(
        [sys.executable, str(SERVE), "serve"],
        env={**os.environ, "OLLAMA_HOST": f"127.0.0.1:{ollama_port}"},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    assert wait_for(lambda: answers(ollama_port))
    yield process
    process.terminate()
    process.wait(5)


def pid_file(env: dict[str, str]) -> Path:
    """The script's record of the Ollama it started at the env's address."""
    port = env["LOREIQ_OLLAMA_URL"].rsplit(":", 1)[1]
    return Path(env["TMPDIR"]) / f"loreiq-toggle-ollama-127.0.0.1-{port}.pid"


def toggle(env: dict[str, str]) -> subprocess.CompletedProcess:
    return subprocess.run(["sh", str(SCRIPT)], env=env, capture_output=True, text=True, timeout=60)


def test_without_loreiq_it_starts_ollama_serve_then_stops_it(env, ollama_port):
    started = toggle(env)
    assert started.returncode == 0, started.stdout + started.stderr
    assert started.stdout.strip() == "Started Ollama."
    assert answers(ollama_port)

    stopped = toggle(env)
    assert stopped.returncode == 0, stopped.stdout + stopped.stderr
    assert stopped.stdout.strip() == "Stopped Ollama."
    assert wait_for(lambda: not answers(ollama_port))


def test_with_loreiq_running_it_asks_loreiq_to_start(env, loreiq, ollama_port):
    result = toggle(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert loreiq.posts == ["/api/ollama/start"]
    assert "LoreIQ runs it" in result.stdout
    assert not answers(ollama_port)  # the script didn't start one itself


def test_a_failed_start_in_loreiq_says_why(env, loreiq):
    loreiq.start_error = (504, "Ollama didn't answer within 15 seconds, so LoreIQ stopped it.")

    result = toggle(env)

    assert result.returncode == 1
    assert "LoreIQ couldn't start Ollama: Ollama didn't answer within 15 seconds" in result.stdout


def test_an_ollama_loreiq_started_is_stopped_through_loreiq(env, loreiq, outside):
    loreiq.managed = True

    result = toggle(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert loreiq.posts == ["/api/ollama/stop"]
    assert result.stdout.strip() == "Stopped Ollama."


def test_a_brew_service_is_stopped_with_brew(env, outside, calls, ollama_port):
    env["BREW_OLLAMA"] = "started"
    env["TOGGLE_OLLAMA_DEFAULT_PORT"] = str(ollama_port)
    env["OUTSIDE_PID"] = str(outside.pid)

    result = toggle(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "brew services stop ollama" in calls.read_text()
    assert "brew services" in result.stdout
    assert not answers(ollama_port)


def test_the_ollama_app_is_quit(env, outside, calls, ollama_port):
    env["OLLAMA_APP"] = "1"
    env["TOGGLE_OLLAMA_DEFAULT_PORT"] = str(ollama_port)
    env["OUTSIDE_PID"] = str(outside.pid)

    result = toggle(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "pgrep -x Ollama" in calls.read_text()
    assert 'osascript -e quit app "Ollama"' in calls.read_text()
    assert result.stdout.strip() == "Quit the Ollama app."
    assert not answers(ollama_port)


def test_an_ollama_started_elsewhere_is_left_alone(env, outside, ollama_port, calls):
    result = toggle(env)

    assert result.returncode == 1
    assert "Stop it where it was started" in result.stdout
    assert answers(ollama_port)
    assert "osascript" not in (calls.read_text() if calls.exists() else "")


def test_an_ollama_that_exits_at_once_is_reported_without_waiting(env, ollama_port):
    env["FAKE_OLLAMA_SERVE"] = "exit"
    began = time.monotonic()

    result = toggle(env)

    assert result.returncode == 1
    assert "Ollama didn't start" in result.stdout
    assert "address already in use" in result.stdout
    assert time.monotonic() - began < 10


def test_without_ollama_installed_it_says_so(env, tmp_path):
    (tmp_path / "bin" / "ollama").unlink()

    result = toggle(env)

    assert result.returncode == 1
    assert "https://ollama.com" in result.stdout


@pytest.fixture
def unrelated() -> Iterator[subprocess.Popen]:
    """Some other program, holding whatever PID it got."""
    process = subprocess.Popen(["sleep", "60"])
    yield process
    process.kill()
    process.wait(5)


def test_a_saved_pid_without_its_start_time_is_not_trusted(env, outside, unrelated):
    """A pid file that names a live process isn't proof the script started it: the
    PID may have been reused (Codex on #93)."""
    pid_file(env).write_text(f"{unrelated.pid}\n")

    result = toggle(env)

    assert result.returncode == 1
    assert unrelated.poll() is None  # still running
    assert "Stop it where it was started" in result.stdout


def test_a_saved_pid_whose_start_time_differs_is_not_trusted(env, outside, unrelated):
    saved = pid_file(env)
    saved.write_text(f"{unrelated.pid}\nMon Jan  1 00:00:00 2001\n")

    result = toggle(env)

    assert result.returncode == 1
    assert unrelated.poll() is None
    assert not saved.exists()


def test_its_own_ollama_that_ignores_sigterm_is_killed(env, ollama_port):
    """Stopped means gone: one that ignores SIGTERM gets SIGKILL, and the pid file
    stays until it has exited (Codex on #93)."""
    env["FAKE_OLLAMA_SERVE"] = "stubborn"
    env["TOGGLE_OLLAMA_STOP_WAIT"] = "1"
    assert toggle(env).returncode == 0
    assert answers(ollama_port)

    result = toggle(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.strip() == "Stopped Ollama."
    assert wait_for(lambda: not answers(ollama_port), 3)
    assert not pid_file(env).exists()


def test_a_start_that_times_out_kills_an_ollama_ignoring_sigterm(env, ollama_port):
    """Stopping after a failed start confirms the exit too (Codex on #93)."""
    env["FAKE_OLLAMA_SERVE"] = "mute"
    env["FAKE_OLLAMA_IGNORE_TERM"] = "1"
    env["TOGGLE_OLLAMA_START_WAIT"] = "1"
    env["TOGGLE_OLLAMA_STOP_WAIT"] = "1"

    result = toggle(env)

    assert result.returncode == 1
    assert "didn't answer" in result.stdout
    assert wait_for(lambda: not answers(ollama_port), 3)  # the process is gone
    assert not pid_file(env).exists()


def test_an_ollama_on_another_machine_is_never_touched(env, calls):
    """The script starts and stops only an Ollama on this Mac (Codex on #93)."""
    env["LOREIQ_OLLAMA_URL"] = "http://192.0.2.50:11434"

    result = toggle(env)

    assert result.returncode == 1
    assert "another machine" in result.stdout
    assert not pid_file(env).exists()
    assert not calls.exists()


def test_its_own_ollama_on_another_port_is_left_alone(env, ollama_port, outside_on):
    """The pid file belongs to the address it was started on: after LOREIQ_OLLAMA_URL
    moves to another port, that Ollama isn't stopped in its place (Codex on #93)."""
    assert toggle(env).returncode == 0
    other = outside_on(free_port())
    env["LOREIQ_OLLAMA_URL"] = f"http://localhost:{other}"

    result = toggle(env)

    assert result.returncode == 1
    assert "Stop it where it was started" in result.stdout
    assert answers(ollama_port)  # the script's own, still running
    env["LOREIQ_OLLAMA_URL"] = f"http://localhost:{ollama_port}"
    assert toggle(env).stdout.strip() == "Stopped Ollama."


def test_loreiq_set_to_another_ollama_is_not_asked(env, loreiq, ollama_port):
    loreiq.url = "http://localhost:1"

    result = toggle(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert loreiq.posts == []
    assert result.stdout.strip() == "Started Ollama."
    assert answers(ollama_port)
    assert toggle(env).stdout.strip() == "Stopped Ollama."


def test_brew_and_the_app_are_only_for_the_default_port(env, outside, calls, ollama_port):
    """brew services and the Ollama app listen on Ollama's default port; on another
    port they aren't the Ollama the script was asked about (Codex on #93)."""
    env["BREW_OLLAMA"] = "started"
    env["OLLAMA_APP"] = "1"
    env["OUTSIDE_PID"] = str(outside.pid)

    result = toggle(env)

    assert result.returncode == 1
    assert "Stop it where it was started" in result.stdout
    logged = calls.read_text() if calls.exists() else ""
    assert "brew services stop" not in logged
    assert "osascript" not in logged
    assert answers(ollama_port)


@pytest.fixture
def outside_on() -> Iterator:
    started: list[subprocess.Popen] = []

    def start(port: int) -> int:
        process = subprocess.Popen(
            [sys.executable, str(SERVE), "serve"],
            env={**os.environ, "OLLAMA_HOST": f"127.0.0.1:{port}"},
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        started.append(process)
        assert wait_for(lambda: answers(port))
        return port

    yield start
    for process in started:
        process.terminate()
        process.wait(5)


def test_each_address_keeps_its_own_record(env, ollama_port):
    """Starting on a second port doesn't lose the first: switching back still stops
    it (Codex on #93)."""
    first = ollama_port
    second = free_port()
    assert toggle(env).stdout.strip() == "Started Ollama."
    env["LOREIQ_OLLAMA_URL"] = f"http://localhost:{second}"
    assert toggle(env).stdout.strip() == "Started Ollama."
    assert answers(first) and answers(second)

    env["LOREIQ_OLLAMA_URL"] = f"http://localhost:{first}"
    back = toggle(env)
    assert back.stdout.strip() == "Stopped Ollama.", back.stdout
    assert wait_for(lambda: not answers(first), 3)

    env["LOREIQ_OLLAMA_URL"] = f"http://localhost:{second}"
    assert toggle(env).stdout.strip() == "Stopped Ollama."
    assert wait_for(lambda: not answers(second), 3)


def test_its_own_ollama_that_stops_answering_is_replaced(env, ollama_port):
    """A script-started Ollama that's alive but not answering is stopped before a new
    one starts, never left running out of reach (Codex on #93)."""
    env["TOGGLE_OLLAMA_STOP_WAIT"] = "1"
    assert toggle(env).stdout.strip() == "Started Ollama."
    first = int(pid_file(env).read_text().splitlines()[0])
    os.kill(first, signal.SIGSTOP)  # alive, but no longer answering
    try:
        result = toggle(env)

        assert result.returncode == 0, result.stdout + result.stderr
        assert "Started Ollama." in result.stdout
        assert wait_for(lambda: not _alive(first), 5)
        assert answers(ollama_port)
        assert int(pid_file(env).read_text().splitlines()[0]) != first
    finally:
        if _alive(first):
            os.kill(first, signal.SIGKILL)
    assert toggle(env).stdout.strip() == "Stopped Ollama."


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # A killed child of an exited shell is reaped by init; a zombie counts as gone.
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True)
    return bool(state.stdout.strip()) and not state.stdout.strip().startswith("Z")


def lock_file(env: dict[str, str]) -> Path:
    port = env["LOREIQ_OLLAMA_URL"].rsplit(":", 1)[1]
    return Path(env["TMPDIR"]) / f"loreiq-toggle-ollama-127.0.0.1-{port}.lock"


def test_a_toggle_already_running_for_the_address_is_not_raced(env, ollama_port, unrelated):
    """Two toggles at once can't both start one and lose track of it: the second
    sees the first's lock and stops there (Codex on #93)."""
    lock = lock_file(env)
    lock.write_text(f"{unrelated.pid}\n")  # held by a live process

    result = toggle(env)

    assert result.returncode == 1
    assert "already running" in result.stdout
    assert not answers(ollama_port)
    assert lock.exists()  # still the other one's


def test_the_lock_holds_even_where_mkdir_reports_success_twice(env, ollama_port, unrelated):
    """uutils coreutils' mkdir (newer Ubuntu, GitHub's runners) can tell both of two
    racing calls that it made the folder, so the lock can't rest on mkdir (#95)."""
    executable(Path(env["PATH"].split(os.pathsep)[0]) / "mkdir", "#!/bin/sh\nexit 0\n")
    lock = lock_file(env)
    lock.write_text(f"{unrelated.pid}\n")  # held by a live process

    result = toggle(env)

    assert result.returncode == 1
    assert "already running" in result.stdout
    assert not answers(ollama_port)


def test_a_lock_left_by_a_toggle_that_died_is_taken_over(env, ollama_port):
    lock = lock_file(env)
    dead = subprocess.Popen(["true"])
    dead.wait()
    lock.write_text(f"{dead.pid}\n")

    result = toggle(env)

    assert result.stdout.strip() == "Started Ollama."
    assert not lock.exists()  # released when done
    assert toggle(env).stdout.strip() == "Stopped Ollama."


def test_a_lock_folder_left_by_the_earlier_script_is_taken_over(env, ollama_port):
    """The script's earlier version locked with a folder holding a pid file; one
    left by a toggle that died mustn't block every toggle after an update (Codex on #96)."""
    lock = lock_file(env)
    lock.mkdir()
    dead = subprocess.Popen(["true"])
    dead.wait()
    (lock / "pid").write_text(f"{dead.pid}\n")

    result = toggle(env)

    assert result.stdout.strip() == "Started Ollama."
    assert not lock.exists()  # released when done
    assert toggle(env).stdout.strip() == "Stopped Ollama."


def test_a_lock_folder_held_by_a_live_earlier_toggle_is_respected(env, ollama_port, unrelated):
    lock = lock_file(env)
    lock.mkdir()
    (lock / "pid").write_text(f"{unrelated.pid}\n")

    result = toggle(env)

    assert result.returncode == 1
    assert "already running" in result.stdout
    assert not answers(ollama_port)
    assert (lock / "pid").exists()


def test_two_toggles_at_once_leave_one_ollama_the_script_can_stop(env, ollama_port):
    # Each trace line carries the shell's pid. Not the time: a $(date) in PS4
    # resets $? after an assignment like pid=$(own_pid) and changes the run (#95).
    traced = {**env, "PS4": "+ $$ "}
    both = [
        subprocess.Popen(
            ["sh", "-x", str(SCRIPT)],
            env=traced,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        for _ in range(2)
    ]
    finished = [process.communicate(timeout=60) for process in both]
    outputs = [out.strip() for out, _ in finished]
    # Everything needed to explain a failure: each run's trace, the record, the log.
    tmp = Path(env["TMPDIR"])
    record = pid_file(env).read_text() if pid_file(env).exists() else "(no pid file)"
    logs = {path.name: path.read_text() for path in tmp.glob("*.log")}
    system = subprocess.run(
        [
            "sh",
            "-c",
            'uname -a; stat -f -c %T "$TMPDIR"; mkdir --version | head -n 1; ls -la "$TMPDIR"',
        ],
        env=env,
        capture_output=True,
        text=True,
    ).stdout
    trace = (
        f"outputs={outputs}\nrecord={record!r}\nlogs={logs}\nsystem={system}\n"
        + "\n----\n".join(err for _, err in finished)
    )

    assert outputs.count("Started Ollama.") == 1, trace
    assert answers(ollama_port)
    assert toggle(env).stdout.strip() == "Stopped Ollama."
    assert wait_for(lambda: not answers(ollama_port), 3)


def test_loreiq_is_asked_even_while_its_ollama_is_hung(env, loreiq):
    """LoreIQ's Ollama URL comes from /api/ollama, whose Ollama check is bounded,
    not from /api/status, which waits on a hung Ollama (Codex on #93)."""
    loreiq.status_hangs = True
    loreiq.ollama_delay = 3.5  # just over the bounded check, well under the wait

    result = toggle(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert loreiq.posts == ["/api/ollama/start"]


def test_a_brew_stop_that_leaves_ollama_running_is_a_failure(env, outside, calls, ollama_port):
    """The brew and app branches report what happened, not what was asked for
    (Codex on #93)."""
    env["BREW_OLLAMA"] = "started"
    env["TOGGLE_OLLAMA_DEFAULT_PORT"] = str(ollama_port)
    env["TOGGLE_OLLAMA_START_WAIT"] = "1"
    # No OUTSIDE_PID: the stand-in's stop leaves Ollama running.

    result = toggle(env)

    assert result.returncode == 1
    assert "brew services stop ollama" in calls.read_text()
    assert "Couldn't stop Ollama with brew services" in result.stdout
    assert answers(ollama_port)


def test_an_app_quit_that_leaves_ollama_running_is_a_failure(env, outside, calls, ollama_port):
    env["OLLAMA_APP"] = "1"
    env["TOGGLE_OLLAMA_DEFAULT_PORT"] = str(ollama_port)
    env["TOGGLE_OLLAMA_START_WAIT"] = "1"
    env["OUTSIDE_PID"] = ""  # the stand-in's quit leaves Ollama running

    result = toggle(env)

    assert result.returncode == 1
    assert "Couldn't quit the Ollama app" in result.stdout
    assert answers(ollama_port)
