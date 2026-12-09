#!/bin/sh
# Toggle Ollama: start it if it's stopped, stop it if it's running (D155).
#
# Made for a macOS Shortcut with one "Run Shell Script" action (see the README),
# and fine to run in a terminal too. While LoreIQ is running, the script asks
# LoreIQ to start and stop Ollama, so LoreIQ owns the process: its Settings screen
# then offers Stop, and Ollama quits with LoreIQ. Without LoreIQ, it starts
# `ollama serve` in the background itself, and stops that one again next time.
# An Ollama started some other way is stopped the way it was started (the Ollama
# app, or `brew services`); anything else is left alone, with a message. It acts
# only on the Ollama at LOREIQ_OLLAMA_URL, which must be on this Mac: LoreIQ is
# asked only when it uses that URL too, the pid file only counts for the address
# it was started on, and brew and the app only for Ollama's default port.
#
# Settings, from the environment (the same names as LoreIQ's):
#   LOREIQ_PORT        LoreIQ's port (default 8000)
#   LOREIQ_OLLAMA_URL  where Ollama listens (default http://localhost:11434)

LOREIQ_URL="http://127.0.0.1:${LOREIQ_PORT:-8000}"
OLLAMA_URL="${LOREIQ_OLLAMA_URL:-http://localhost:11434}"
OLLAMA_URL="${OLLAMA_URL%/}"
# Seconds to wait for a started Ollama to answer, and for one to exit after
# SIGTERM before SIGKILL. The TOGGLE_OLLAMA_* names are for the tests.
START_WAIT="${TOGGLE_OLLAMA_START_WAIT:-15}"
STOP_WAIT="${TOGGLE_OLLAMA_STOP_WAIT:-5}"
# The port brew services and the Ollama app listen on.
DEFAULT_PORT="${TOGGLE_OLLAMA_DEFAULT_PORT:-11434}"

# host:port of OLLAMA_URL, as OLLAMA_HOST wants it; localhost spelled 127.0.0.1.
ADDRESS=$(printf '%s' "$OLLAMA_URL" | sed -e 's|^[a-z]*://||' -e 's|/.*$||' -e 's|^localhost|127.0.0.1|')
case "$ADDRESS" in
  \[*\]:*) ;;
  \[*\]) ADDRESS="$ADDRESS:11434" ;;
  *:*) ;;
  *) ADDRESS="$ADDRESS:11434" ;;
esac
HOST=${ADDRESS%:*}
PORT=${ADDRESS##*:}
# One record per address, so starting Ollama on another port never loses track
# of one already running.
KEY=$(printf '%s' "$ADDRESS" | tr -c 'A-Za-z0-9.' '-')
PID_FILE="${TMPDIR:-/tmp}/loreiq-toggle-ollama-$KEY.pid"
LOG_FILE="${TMPDIR:-/tmp}/loreiq-toggle-ollama-$KEY.log"
LOCK_FILE="${TMPDIR:-/tmp}/loreiq-toggle-ollama-$KEY.lock"
case "$HOST" in
  127.0.0.1 | "[::1]") ;;
  *)
    echo "Ollama is set to run on another machine ($OLLAMA_URL), so start and stop it there."
    exit 1
    ;;
esac
# Shortcuts runs scripts with a bare PATH: add Homebrew's, after what's there.
# (TOGGLE_OLLAMA_EXTRA_PATH replaces these folders; the tests set it empty.)
PATH="$PATH:${TOGGLE_OLLAMA_EXTRA_PATH-/opt/homebrew/bin:/usr/local/bin}"

# Whether Ollama answers at its address.
ollama_up() { curl -fsS -m 2 "$OLLAMA_URL/api/version" >/dev/null 2>&1; }
# Whether LoreIQ is running at its address.
loreiq_up() { curl -fsS -m 2 "$LOREIQ_URL/api/health" >/dev/null 2>&1; }
# LoreIQ's Ollama report. Its own Ollama check gives up after 3 seconds, so this
# answers even while Ollama is hung; 8 leaves room for that.
loreiq_ollama() { curl -fsS -m 8 "$LOREIQ_URL/api/ollama" 2>/dev/null; }
# LoreIQ is running and set to this same Ollama URL, so it may be asked. Its
# report, read once, is kept in LOREIQ_STATE for the managed check.
loreiq_ours() {
  loreiq_up || return 1
  LOREIQ_STATE=$(loreiq_ollama) || return 1
  url=$(printf '%s' "$LOREIQ_STATE" | sed -n 's/.*"url": *"\([^"]*\)".*/\1/p' | head -n 1)
  [ "${url%/}" = "$OLLAMA_URL" ]
}

# POST to LoreIQ; print its message on failure. $1: start or stop.
ask_loreiq() {
  body=$(curl -sS -m 30 -X POST -w '\n%{http_code}' "$LOREIQ_URL/api/ollama/$1" 2>&1)
  status=$(printf '%s\n' "$body" | tail -n 1)
  if [ "$status" = "200" ]; then
    return 0
  fi
  message=$(printf '%s\n' "$body" | sed -n 's/.*"message":"\([^"]*\)".*/\1/p' | head -n 1)
  echo "LoreIQ couldn't $1 Ollama: ${message:-HTTP $status}"
  return 1
}

# When a process started, as `ps` says it: with its PID, this names one process,
# since a reused PID has a later start time.
started_at() { ps -o lstart= -p "$1" 2>/dev/null; }

# The `ollama serve` this script started last time at this address, if it's still
# running. The pid file holds its PID, start time and address; a live PID alone
# isn't proof, because the system may have given it to another program since. A
# file for another address is kept: that Ollama isn't the one asked about.
own_pid() {
  [ -f "$PID_FILE" ] || return 1
  pid=$(sed -n 1p "$PID_FILE")
  saved=$(sed -n 2p "$PID_FILE")
  address=$(sed -n 3p "$PID_FILE")
  if [ -n "$pid" ] && [ -n "$saved" ] && [ "$(started_at "$pid")" = "$saved" ]; then
    if [ "$address" = "$ADDRESS" ]; then
      echo "$pid"
      return 0
    fi
    return 1
  fi
  rm -f "$PID_FILE"
  return 1
}

# Stop the script's own Ollama, $1: SIGTERM, then SIGKILL. The pid file goes only
# once it has exited, so a failed stop can be retried.
stop_own() {
  kill "$1" 2>/dev/null
  if ! wait_exit "$1" "$STOP_WAIT"; then
    kill -9 "$1" 2>/dev/null
    wait_exit "$1" 5 || return 1
  fi
  rm -f "$PID_FILE"
}

# Until process $1 has exited, for up to $2 seconds.
wait_exit() {
  i=0
  while kill -0 "$1" 2>/dev/null; do
    [ $i -ge $(($2 * 4)) ] && return 1
    sleep 0.25
    i=$((i + 1))
  done
  return 0
}

# Until Ollama is up or down ($1), for up to START_WAIT seconds. $2: for "up", the
# pid that must stay alive meanwhile (a start that dies fails at once).
wait_for() {
  i=0
  while [ $i -lt $((START_WAIT * 4)) ]; do
    if [ "$1" = up ] && ollama_up; then return 0; fi
    if [ -n "$2" ] && ! kill -0 "$2" 2>/dev/null; then return 1; fi
    if [ "$1" = down ] && ! ollama_up; then return 0; fi
    sleep 0.25
    i=$((i + 1))
  done
  return 1
}

# One toggle at a time per address, held from the first check to the end: two at
# once (a double-tapped Shortcut) would each start an Ollama and lose track of one.
# The lock is a file the shell itself creates with noclobber (set -C), which fails
# when the file exists: the open is exclusive. Not mkdir: some mkdir programs
# (uutils coreutils, on newer Ubuntu) can report success to both of two racing
# calls. A lock whose holder has died is taken over.
take_lock() {
  if (set -C; echo $$ >"$LOCK_FILE") 2>/dev/null; then
    return 0
  fi
  if [ -d "$LOCK_FILE" ]; then
    # A folder: the lock as the script's earlier version made it, with a pid file inside.
    holder=$(cat "$LOCK_FILE/pid" 2>/dev/null)
  else
    holder=$(cat "$LOCK_FILE" 2>/dev/null)
  fi
  # No pid yet: another toggle has only just taken it.
  if [ -z "$holder" ] || kill -0 "$holder" 2>/dev/null; then
    return 1
  fi
  rm -rf "$LOCK_FILE"
  (set -C; echo $$ >"$LOCK_FILE") 2>/dev/null
}
if ! take_lock; then
  echo "Toggle Ollama is already running for $OLLAMA_URL. Try again in a moment."
  exit 1
fi
trap 'rm -f "$LOCK_FILE"' EXIT
trap 'exit 130' INT TERM

if ollama_up; then
  if loreiq_ours && printf '%s' "$LOREIQ_STATE" | grep -q '"managed": *true'; then
    ask_loreiq stop || exit 1
    echo "Stopped Ollama."
  elif pid=$(own_pid); then
    if ! stop_own "$pid"; then
      echo "Couldn't stop Ollama (pid $pid)."
      exit 1
    fi
    wait_for down
    echo "Stopped Ollama."
  elif [ "$PORT" = "$DEFAULT_PORT" ] && command -v brew >/dev/null 2>&1 &&
    brew services list 2>/dev/null | awk '$1 == "ollama" && $2 == "started" { found = 1 } END { exit !found }'; then
    if brew services stop ollama >/dev/null && wait_for down; then
      echo "Stopped Ollama (brew services)."
    else
      echo "Couldn't stop Ollama with brew services: it's still answering at $OLLAMA_URL."
      exit 1
    fi
  elif [ "$PORT" = "$DEFAULT_PORT" ] && pgrep -x Ollama >/dev/null 2>&1; then
    if osascript -e 'quit app "Ollama"' && wait_for down; then
      echo "Quit the Ollama app."
    else
      echo "Couldn't quit the Ollama app: Ollama is still answering at $OLLAMA_URL."
      exit 1
    fi
  else
    echo "Ollama is running, but not from LoreIQ, this script, the Ollama app or brew services. Stop it where it was started (a terminal?)."
    exit 1
  fi
else
  # The script's own Ollama is alive but not answering (hung, or suspended): stop
  # it first, or a new one can't take the port and the old one is out of reach.
  if pid=$(own_pid); then
    if ! stop_own "$pid"; then
      echo "Ollama (pid $pid) stopped answering and couldn't be stopped."
      exit 1
    fi
    echo "Stopped an Ollama that had stopped answering."
  fi
  if loreiq_ours; then
    ask_loreiq start || exit 1
    echo "Started Ollama (LoreIQ runs it, and stops it when LoreIQ quits)."
  else
    if ! command -v ollama >/dev/null 2>&1; then
      echo "Can't find Ollama. Install it from https://ollama.com."
      exit 1
    fi
    OLLAMA_HOST="$ADDRESS" nohup ollama serve >"$LOG_FILE" 2>&1 &
    pid=$!
    { echo "$pid"; started_at "$pid"; echo "$ADDRESS"; } >"$PID_FILE"
    if wait_for up "$pid"; then
      echo "Started Ollama."
    elif ! kill -0 "$pid" 2>/dev/null; then
      rm -f "$PID_FILE"
      echo "Ollama didn't start. Its output is in $LOG_FILE: $(tail -n 1 "$LOG_FILE")"
      exit 1
    elif stop_own "$pid"; then
      echo "Ollama didn't answer within $START_WAIT seconds, so it was stopped. Its output is in $LOG_FILE."
      exit 1
    else
      echo "Ollama didn't answer within $START_WAIT seconds, and couldn't be stopped (pid $pid). Its output is in $LOG_FILE."
      exit 1
    fi
  fi
fi
