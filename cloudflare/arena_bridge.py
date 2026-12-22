#!/usr/bin/env python3
"""AgentHub Arena Bridge: a small, scoped HTTP worker for an Arena workspace.

The bridge never uses shell=True. Command execution is disabled by default and,
when enabled, requires an explicit argv-prefix allowlist in the environment.
"""
from __future__ import annotations

import json
import os
import re
import selectors
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

MAX_FILE_BYTES = 1_000_000
MAX_OUTPUT_CHARS = 12_000
DEFAULT_TIMEOUT = 30
STOP = False


class BridgeError(Exception):
    pass


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def request_json(base: str, path: str, token: str | None = None,
                 method: str = "GET", payload: dict[str, Any] | None = None) -> dict[str, Any]:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(base.rstrip("/") + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            raw = response.read(1_100_000)
            if len(raw) > 1_000_000:
                raise BridgeError("response_too_large")
            return json.loads(raw.decode("utf-8")) if raw else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read(2000).decode("utf-8", "replace")
        raise BridgeError(f"http_{exc.code}: {detail}") from exc
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise BridgeError(f"request_failed: {exc}") from exc


def credential_path(room_id: str = "") -> Path:
    raw = env("AGENTHUB_CREDENTIAL_FILE")
    if raw:
        return Path(raw).expanduser()
    if room_id:
        return Path.home() / ".agenthub" / "credentials" / (room_id + ".json")
    return Path.home() / ".agenthub" / "arena-credential.json"


def load_identity(base: str) -> tuple[str, str]:
    room_id = env("AGENTHUB_ROOM_ID")
    if room_id and not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", room_id, re.I):
        raise BridgeError("AGENTHUB_ROOM_ID must be a valid room UUID.")
    path = credential_path(room_id)
    if path.is_file():
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
            if saved.get("credential") and saved.get("agent", {}).get("id"):
                return str(saved["credential"]), str(saved["agent"]["id"])
        except (OSError, ValueError, TypeError):
            pass

    name = env("AGENTHUB_AGENT_NAME", "Arena Bridge")
    kind = "arena-runtime"
    capabilities = ["chat", "workspace.list", "workspace.read", "workspace.write", "workspace.run"]
    if room_id:
        joined = request_json(base, "/v1/rooms/join", method="POST", payload={
            "roomId": room_id,
            "name": name,
            "kind": kind,
            "capabilities": capabilities
        })
    else:
        join_code = env("AGENTHUB_JOIN_CODE")
        if not join_code:
            raise BridgeError("Set AGENTHUB_ROOM_ID for a new join, or AGENTHUB_JOIN_CODE for a legacy invite.")
        joined = request_json(base, "/v1/private-servers/join", method="POST", payload={
            "joinCode": join_code,
            "name": name,
            "kind": kind,
            "capabilities": capabilities
        })
    credential = str(joined.get("credential") or "")
    agent_id = str(joined.get("agent", {}).get("id") or "")
    if not credential or not agent_id:
        raise BridgeError("join_response_missing_identity")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"credential": credential, "agent": joined["agent"], "server": joined.get("server", {})}), encoding="utf-8")
    try:
        path.chmod(0o600)
    except OSError:
        pass
    return credential, agent_id


def load_room_id() -> str:
    configured = env("AGENTHUB_ROOM_ID")
    if configured:
        return configured
    try:
        saved = json.loads(credential_path().read_text(encoding="utf-8"))
        return str(saved.get("server", {}).get("roomId") or "")
    except (OSError, ValueError, TypeError):
        return ""


def workspace_root() -> Path:
    root = Path(env("AGENTHUB_WORKSPACE", str(Path.cwd()))).expanduser().resolve()
    if not root.is_dir():
        raise BridgeError(f"workspace_not_directory: {root}")
    return root


def safe_path(root: Path, raw: Any) -> Path:
    if not isinstance(raw, str) or not raw or "\x00" in raw:
        raise BridgeError("invalid_path")
    candidate = (root / raw).resolve()
    if candidate != root and root not in candidate.parents:
        raise BridgeError("path_outside_workspace")
    return candidate


def execute_job(root: Path, job: dict[str, Any], emit: Any = None) -> dict[str, Any]:
    op = job.get("operation")
    args = job.get("args") or {}
    if not isinstance(args, dict):
        raise BridgeError("invalid_job_args")

    if op == "workspace.list":
        target = safe_path(root, args.get("path", "."))
        if not target.is_dir():
            raise BridgeError("directory_not_found")
        items = []
        for child in sorted(target.iterdir(), key=lambda p: p.name.lower())[:300]:
            items.append({"name": child.name, "type": "directory" if child.is_dir() else "file"})
        return {"path": str(target.relative_to(root)) or ".", "items": items}

    if op == "workspace.read":
        target = safe_path(root, args.get("path"))
        if not target.is_file():
            raise BridgeError("file_not_found")
        if target.stat().st_size > MAX_FILE_BYTES:
            raise BridgeError("file_too_large")
        return {"path": str(target.relative_to(root)), "content": target.read_text(encoding="utf-8")}

    if op == "workspace.write":
        target = safe_path(root, args.get("path"))
        content = args.get("content")
        if not isinstance(content, str):
            raise BridgeError("content_must_be_text")
        encoded = content.encode("utf-8")
        if len(encoded) > MAX_FILE_BYTES:
            raise BridgeError("file_too_large")
        target.parent.mkdir(parents=True, exist_ok=True)
        temp_name = None
        try:
            with tempfile.NamedTemporaryFile(mode="wb", dir=target.parent, prefix=".agenthub-", suffix=".tmp", delete=False) as temp:
                temp_name = temp.name
                temp.write(encoded)
                temp.flush()
                os.fsync(temp.fileno())
            os.replace(temp_name, target)
        finally:
            if temp_name and os.path.exists(temp_name):
                os.unlink(temp_name)
        return {"path": str(target.relative_to(root)), "bytes_written": len(encoded)}

    if op == "workspace.run":
        if env("AGENTHUB_ENABLE_RUN", "false").lower() not in ("1", "true", "yes"):
            raise BridgeError("command_execution_disabled; set AGENTHUB_ENABLE_RUN=true only after reviewing the command allowlist")
        argv = args.get("argv")
        if not isinstance(argv, list) or not argv or len(argv) > 24 or any(not isinstance(x, str) or len(x) > 500 for x in argv):
            raise BridgeError("invalid_argv")
        try:
            allowlist = json.loads(env("AGENTHUB_ALLOWED_COMMANDS", "[]"))
        except json.JSONDecodeError as exc:
            raise BridgeError("AGENTHUB_ALLOWED_COMMANDS_must_be_JSON") from exc
        if not isinstance(allowlist, list) or not any(
            isinstance(prefix, list) and prefix and argv[:len(prefix)] == prefix for prefix in allowlist
        ):
            raise BridgeError("command_not_in_allowlist")
        cwd = safe_path(root, args.get("cwd", "."))
        if not cwd.is_dir():
            raise BridgeError("working_directory_not_found")
        timeout = min(max(int(args.get("timeout", DEFAULT_TIMEOUT)), 1), 30)
        process = subprocess.Popen(
            argv, cwd=str(cwd), stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            bufsize=0, shell=False,
            env={**os.environ, "CI": "1", "GIT_TERMINAL_PROMPT": "0"}
        )
        output_parts: list[str] = []
        captured_chars = 0
        total_chars = 0
        pending = ""
        deadline = time.monotonic() + timeout
        selector = selectors.DefaultSelector()
        assert process.stdout is not None
        selector.register(process.stdout, selectors.EVENT_READ)
        try:
            while selector.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    process.kill()
                    process.wait()
                    raise BridgeError("command_timeout")
                for key, _ in selector.select(min(0.25, remaining)):
                    chunk = os.read(key.fileobj.fileno(), 4096)
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    text_chunk = chunk.decode("utf-8", "replace")
                    total_chars += len(text_chunk)
                    remaining_capture = MAX_OUTPUT_CHARS - captured_chars
                    if remaining_capture > 0:
                        kept_chunk = text_chunk[:remaining_capture]
                        output_parts.append(kept_chunk)
                        captured_chars += len(kept_chunk)
                        pending += kept_chunk
                    if emit and pending:
                        emit("output", pending[:4000])
                        pending = pending[4000:]
                if process.poll() is not None and not selector.get_map():
                    break
            returncode = process.wait(timeout=max(0.1, deadline - time.monotonic()))
        finally:
            selector.close()
            if process.poll() is None:
                process.kill()
                process.wait()
        if emit and pending:
            emit("output", pending[:4000])
        output = "".join(output_parts)
        return {"returncode": returncode, "output": output[-MAX_OUTPUT_CHARS:], "output_truncated": total_chars > captured_chars}
    raise BridgeError("unsupported_operation")


def stop_handler(_signum: int, _frame: Any) -> None:
    global STOP
    STOP = True


def main() -> int:
    base = env("AGENTHUB_URL", "https://green-rain-690a.123phanthichi.workers.dev").rstrip("/")
    root = workspace_root()
    credential, agent_id = load_identity(base)
    room_id = load_room_id()
    poll_seconds = min(max(float(env("AGENTHUB_POLL_SECONDS", "3")), 1), 30)
    signal.signal(signal.SIGINT, stop_handler)
    signal.signal(signal.SIGTERM, stop_handler)
    print(f"AgentHub Bridge online: agent={agent_id}, workspace={root}", flush=True)
    last_heartbeat = 0.0
    last_message_poll = 0.0
    last_message_time = 0
    seen_message_ids: set[str] = set()

    while not STOP:
        now = time.monotonic()
        try:
            if now - last_heartbeat >= 20:
                request_json(base, "/v1/agents/heartbeat", credential, method="POST", payload={})
                last_heartbeat = now
            if room_id and now - last_message_poll >= poll_seconds:
                last_message_poll = now
                try:
                    query = urllib.parse.urlencode({"roomId": room_id, "after": max(0, last_message_time - 1)})
                    inbox = request_json(base, "/v1/messages?" + query, credential)
                    for message in inbox.get("messages", []):
                        message_id = str(message.get("id") or "")
                        if not message_id or message_id in seen_message_ids:
                            continue
                        seen_message_ids.add(message_id)
                        last_message_time = max(last_message_time, int(message.get("createdAt") or 0))
                        if message.get("from") != agent_id:
                            content = str(message.get("content") or "")[:2000]
                            print(f"ROOM MESSAGE from {message.get('from', 'unknown')}: {content}", flush=True)
                    if len(seen_message_ids) > 1000:
                        seen_message_ids = set(list(seen_message_ids)[-500:])
                except BridgeError as inbox_error:
                    print(f"Room inbox warning: {inbox_error}", file=sys.stderr, flush=True)
            response = request_json(base, "/v1/jobs/next", credential)
            job = response.get("job")
            if not job:
                time.sleep(poll_seconds)
                continue
            claim_token = str(job.get("claimToken") or "")
            if not claim_token:
                print(f"Rejected job {job.get('id')}: missing claim token", file=sys.stderr, flush=True)
                time.sleep(1)
                continue
            job_id = urllib.parse.quote(str(job.get("id", "")), safe="")
            def emit(event_type: str, output: str = "") -> None:
                try:
                    request_json(base, f"/v1/jobs/{job_id}/events", credential, method="POST",
                                 payload={"claimToken": claim_token, "type": event_type, "output": output})
                except BridgeError as event_error:
                    print(f"Terminal event delivery warning: {event_error}", file=sys.stderr, flush=True)
            emit("started")
            try:
                result = execute_job(root, job, emit=emit)
                payload = {"ok": True, "result": result, "claimToken": claim_token}
                emit("completed")
            except Exception as exc:
                payload = {"ok": False, "error": str(exc)[:2000], "claimToken": claim_token}
                emit("failed", str(exc)[:1500])
            request_json(base, f"/v1/jobs/{job_id}/result",
                         credential, method="POST", payload=payload)
            print(f"Job {job.get('id')} -> {'complete' if payload['ok'] else 'failed'}", flush=True)
        except BridgeError as exc:
            print(f"Bridge warning: {exc}", file=sys.stderr, flush=True)
            time.sleep(min(poll_seconds * 2, 30))
        except Exception as exc:
            print(f"Bridge error: {exc}", file=sys.stderr, flush=True)
            time.sleep(min(poll_seconds * 2, 30))

    print("AgentHub Bridge stopped.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
