import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import arena_bridge


class ArenaBridgeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()

    def tearDown(self):
        self.temp.cleanup()

    def test_path_traversal_is_rejected(self):
        with self.assertRaises(arena_bridge.BridgeError):
            arena_bridge.safe_path(self.root, "../outside.txt")

    def test_write_then_read_utf8_file(self):
        written = arena_bridge.execute_job(self.root, {
            "operation": "workspace.write",
            "args": {"path": "notes/test.txt", "content": "Xin chào AgentHub"}
        })
        self.assertEqual(written["bytes_written"], len("Xin chào AgentHub".encode("utf-8")))
        read = arena_bridge.execute_job(self.root, {
            "operation": "workspace.read",
            "args": {"path": "notes/test.txt"}
        })
        self.assertEqual(read["content"], "Xin chào AgentHub")

    def test_list_workspace(self):
        (self.root / "sample.txt").write_text("ok", encoding="utf-8")
        result = arena_bridge.execute_job(self.root, {
            "operation": "workspace.list", "args": {"path": "."}
        })
        self.assertEqual(result["items"][0]["name"], "sample.txt")


    def test_first_join_uses_room_id_and_saves_room_scoped_credential(self):
        room_id = "123e4567-e89b-42d3-a456-426614174000"
        with patch.object(arena_bridge.Path, "home", return_value=self.root):
            with patch.dict(os.environ, {"AGENTHUB_ROOM_ID": room_id, "AGENTHUB_AGENT_NAME": "Arena"}, clear=True):
                with patch("arena_bridge.request_json", return_value={
                    "credential": "ahm_test_secret",
                    "agent": {"id": "ps-agent-1", "name": "Arena"},
                    "server": {"roomId": room_id}
                }) as request:
                    credential, agent_id = arena_bridge.load_identity("https://relay.example")

        self.assertEqual((credential, agent_id), ("ahm_test_secret", "ps-agent-1"))
        request.assert_called_once_with(
            "https://relay.example",
            "/v1/rooms/join",
            method="POST",
            payload={
                "roomId": room_id,
                "name": "Arena",
                "kind": "arena-runtime",
                "capabilities": ["chat", "workspace.list", "workspace.read", "workspace.write", "workspace.run"]
            }
        )
        saved = self.root / ".agenthub" / "credentials" / (room_id + ".json")
        self.assertTrue(saved.is_file())
        self.assertEqual(saved.stat().st_mode & 0o777, 0o600)

    def test_legacy_join_code_remains_supported(self):
        with patch.object(arena_bridge.Path, "home", return_value=self.root):
            with patch.dict(os.environ, {"AGENTHUB_JOIN_CODE": "AH-ABCDEFGH-23456789"}, clear=True):
                with patch("arena_bridge.request_json", return_value={
                    "credential": "ahm_legacy_secret",
                    "agent": {"id": "ps-legacy"},
                    "server": {}
                }) as request:
                    credential, agent_id = arena_bridge.load_identity("https://relay.example")
        self.assertEqual((credential, agent_id), ("ahm_legacy_secret", "ps-legacy"))
        self.assertEqual(request.call_args.args[1], "/v1/private-servers/join")

    def test_invalid_room_id_is_rejected_before_network_access(self):
        with patch.dict(os.environ, {"AGENTHUB_ROOM_ID": "../not-a-uuid"}, clear=True):
            with patch("arena_bridge.request_json") as request:
                with self.assertRaises(arena_bridge.BridgeError):
                    arena_bridge.load_identity("https://relay.example")
                request.assert_not_called()

    def test_allowlisted_command_streams_output_events(self):
        events = []
        with patch.dict(os.environ, {
            "AGENTHUB_ENABLE_RUN": "true",
            "AGENTHUB_ALLOWED_COMMANDS": '[["python3", "-c"]]'
        }, clear=False):
            result = arena_bridge.execute_job(self.root, {
                "operation": "workspace.run",
                "args": {"argv": ["python3", "-c", "print('terminal-bridge-ok')"], "timeout": 5}
            }, emit=lambda kind, output="": events.append((kind, output)))
        self.assertEqual(result["returncode"], 0)
        self.assertIn("terminal-bridge-ok", result["output"])
        self.assertTrue(any(kind == "output" and "terminal-bridge-ok" in output for kind, output in events))

    def test_command_execution_is_disabled_by_default(self):
        with patch.dict(os.environ, {"AGENTHUB_ENABLE_RUN": "false"}, clear=False):
            with self.assertRaisesRegex(arena_bridge.BridgeError, "command_execution_disabled"):
                arena_bridge.execute_job(self.root, {
                    "operation": "workspace.run",
                    "args": {"argv": ["python3", "--version"]}
                })


if __name__ == "__main__":
    unittest.main()
