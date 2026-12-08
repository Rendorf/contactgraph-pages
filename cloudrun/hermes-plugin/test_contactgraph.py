"""Security checks for the Hermes ContactGraph plugin without live credentials."""

import importlib.util
import os
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch


session = {}
gateway = types.ModuleType("gateway")
session_context = types.ModuleType("gateway.session_context")
session_context.get_session_env = lambda name: session.get(name, "")
sys.modules.setdefault("gateway", gateway)
sys.modules.setdefault("gateway.session_context", session_context)
spec = importlib.util.spec_from_file_location("contactgraph_plugin", Path(__file__).parent / "contactgraph" / "__init__.py")
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)


class IdentityTests(unittest.TestCase):
    def setUp(self):
        session.clear()

    def test_private_telegram_owner(self):
        session.update(HERMES_SESSION_PLATFORM="telegram", HERMES_SESSION_ACTOR_ID="123", HERMES_SESSION_CHAT_ID="123")
        with patch.dict(os.environ, {"CONTACTGRAPH_OWNER_TELEGRAM_ID": "123"}):
            self.assertEqual(plugin._chat_identity(), "telegram:123")
            session["HERMES_SESSION_ACTOR_ID"] = "999"
            with self.assertRaises(PermissionError):
                plugin._chat_identity()

    def test_web_requires_prefixed_session(self):
        session.update(HERMES_SESSION_PLATFORM="api_server", HERMES_SESSION_ID="cg_valid")
        self.assertEqual(plugin._chat_identity(), "web:cg_valid")
        session["HERMES_SESSION_ID"] = "telegram_session"
        with self.assertRaises(PermissionError):
            plugin._chat_identity()

    def test_local_and_background_sessions_denied(self):
        for platform in ("cli", "cron", ""):
            session["HERMES_SESSION_PLATFORM"] = platform
            with self.assertRaises(PermissionError):
                plugin._chat_identity()

    def test_only_user_command_can_commit(self):
        tools = {}
        commands = {}

        class Context:
            def register_tool(self, **kwargs):
                tools[kwargs["name"]] = kwargs["handler"]

            def register_command(self, name, handler, **_kwargs):
                commands[name] = handler

            def ask_choice(self, *_args):
                return "cancel"

        plugin.register(Context())
        self.assertEqual(set(tools), {"contactgraph_read", "contactgraph_prepare"})
        with patch.object(plugin, "_call", return_value={"preview": {"kind": "update", "collection": "contacts", "id": "a"}}) as call:
            self.assertIn("not applied", commands["cgapprove"]("test-1"))
            self.assertEqual(call.call_count, 1)


if __name__ == "__main__":
    unittest.main()
