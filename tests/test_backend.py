import asyncio
import importlib.util
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path


class _Routes:
    def post(self, _path):
        return lambda function: function

    def delete(self, _path):
        return lambda function: function


class _Web:
    @staticmethod
    def json_response(payload, status=200):
        return {"payload": payload, "status": status}


server_module = types.ModuleType("server")
server_module.PromptServer = type(
    "PromptServer",
    (),
    {"instance": types.SimpleNamespace(routes=_Routes())},
)
aiohttp_module = types.ModuleType("aiohttp")
aiohttp_module.web = _Web
sys.modules.setdefault("server", server_module)
sys.modules.setdefault("aiohttp", aiohttp_module)

module_path = Path(__file__).resolve().parents[1] / "__init__.py"
spec = importlib.util.spec_from_file_location("mmh3_preset_backend", module_path)
backend = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backend)


class _Request:
    def __init__(self, payload):
        self.payload = payload

    async def json(self):
        return self.payload


class BackendTests(unittest.TestCase):
    def test_name_validation(self):
        self.assertEqual(backend._validate_preset_name("  Dareties  "), "Dareties")
        with self.assertRaises(ValueError):
            backend._validate_preset_name("   ")

    def test_removes_legacy_empty_none_preset(self):
        config = {"version": 1, "presets": {"None": [], "Turbo": [{"target": {"id": 1}}]}}
        self.assertTrue(backend._remove_legacy_none_preset(config))
        self.assertEqual(list(config["presets"]), ["Turbo"])
        self.assertFalse(backend._remove_legacy_none_preset(config))

    def test_save_conflict_and_overwrite(self):
        with tempfile.TemporaryDirectory() as directory:
            preset_path = Path(directory) / "presets.json"
            preset_path.write_text(
                json.dumps({"version": 1, "defaults": [], "presets": {}}),
                encoding="utf-8",
            )
            original_path = backend.PRESETS_PATH
            backend.PRESETS_PATH = preset_path
            try:
                first = asyncio.run(
                    backend.save_mmh3_preset(
                        _Request({"name": "New", "actions": [{"target": {"id": 1}}]})
                    )
                )
                self.assertEqual(first["status"], 200)

                conflict = asyncio.run(
                    backend.save_mmh3_preset(
                        _Request({"name": "New", "actions": [{"target": {"id": 2}}]})
                    )
                )
                self.assertEqual(conflict["status"], 409)

                overwritten = asyncio.run(
                    backend.save_mmh3_preset(
                        _Request(
                            {
                                "name": "New",
                                "actions": [{"target": {"id": 2}}],
                                "overwrite": True,
                            }
                        )
                    )
                )
                self.assertEqual(overwritten["status"], 200)
                saved = json.loads(preset_path.read_text(encoding="utf-8"))
                self.assertEqual(saved["presets"]["New"][0]["target"]["id"], 2)
            finally:
                backend.PRESETS_PATH = original_path

    def test_delete_preset_including_final_preset(self):
        with tempfile.TemporaryDirectory() as directory:
            preset_path = Path(directory) / "presets.json"
            preset_path.write_text(
                json.dumps(
                    {
                        "version": 1,
                        "defaults": [],
                        "presets": {"Keep": [], "Delete Me": []},
                    }
                ),
                encoding="utf-8",
            )
            original_path = backend.PRESETS_PATH
            backend.PRESETS_PATH = preset_path
            try:
                deleted = asyncio.run(
                    backend.delete_mmh3_preset(_Request({"name": "Delete Me"}))
                )
                self.assertEqual(deleted["status"], 200)
                saved = json.loads(preset_path.read_text(encoding="utf-8"))
                self.assertEqual(list(saved["presets"]), ["Keep"])

                final = asyncio.run(
                    backend.delete_mmh3_preset(_Request({"name": "Keep"}))
                )
                self.assertEqual(final["status"], 200)
                saved = json.loads(preset_path.read_text(encoding="utf-8"))
                self.assertEqual(saved["presets"], {})
            finally:
                backend.PRESETS_PATH = original_path


if __name__ == "__main__":
    unittest.main()
