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

    def test_command_execution_is_disabled_by_default(self):
        with patch.dict(os.environ, {"AGENTHUB_ENABLE_RUN": "false"}, clear=False):
            with self.assertRaisesRegex(arena_bridge.BridgeError, "command_execution_disabled"):
                arena_bridge.execute_job(self.root, {
                    "operation": "workspace.run",
                    "args": {"argv": ["python3", "--version"]}
                })


if __name__ == "__main__":
    unittest.main()
