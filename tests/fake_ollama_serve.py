"""A stand-in for `ollama serve`, for the tests of starting and stopping Ollama.

tests/test_ollama_control.py puts a script named `ollama` on a temporary PATH that
runs this file. Like the real `ollama serve`, it listens where OLLAMA_HOST says
(host:port) and answers GET /api/version and GET /api/tags. It prints a line or two
first, as Ollama does, so tests can see the output kept for a failed start.

FAKE_OLLAMA_SERVE picks how it behaves:

- "ok" (the default): listen and answer until stopped.
- "hang": print, then never listen (a start that times out).
- "exit": print an error and exit with code 1 (a start that fails).
- "stubborn": like "ok", but ignore SIGTERM, so only SIGKILL stops it.
- "mute": accept connections but never answer them (a hung Ollama).

FAKE_OLLAMA_IGNORE_TERM=1 makes any mode ignore SIGTERM too.
"""

import json
import os
import signal
import socket
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        bodies = {"/api/version": {"version": "0.0.0-fake"}, "/api/tags": {"models": []}}
        body = bodies.get(self.path)
        self.send_response(200 if body is not None else 404)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(body or {"error": "not found"}).encode())

    def log_message(self, format: str, *args: object) -> None:
        print(f"GIN | {format % args}", flush=True)


def main() -> None:
    if sys.argv[1:] != ["serve"]:
        print(f"fake ollama: expected 'serve', got {sys.argv[1:]}", flush=True)
        sys.exit(2)
    mode = os.environ.get("FAKE_OLLAMA_SERVE", "ok")
    address = os.environ.get("OLLAMA_HOST", "127.0.0.1:11434")
    print(f"fake ollama: starting on {address}", flush=True)
    if os.environ.get("FAKE_OLLAMA_IGNORE_TERM"):
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
    if mode == "hang":
        while True:
            time.sleep(1)
    if mode == "exit":
        print("Error: listen tcp: address already in use", flush=True)
        sys.exit(1)
    if mode == "mute":
        host, _, port = address.rpartition(":")
        listener = socket.create_server((host.strip("[]"), int(port)))
        held = []
        print("fake ollama: listening, but never answering", flush=True)
        while True:
            held.append(listener.accept()[0])
    if mode == "stubborn":
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
    host, _, port = address.rpartition(":")
    server = ThreadingHTTPServer((host.strip("[]"), int(port)), Handler)
    print("fake ollama: listening", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
