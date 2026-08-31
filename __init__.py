"""A tiny frontend-driven preset controller for ComfyUI workflows."""

import asyncio
import json
import os
import tempfile
from pathlib import Path

from aiohttp import web
from server import PromptServer


PRESETS_PATH = Path(__file__).resolve().parent / "web" / "presets.json"
DEFAULT_PRESETS_PATH = Path(__file__).resolve().parent / "web" / "presets.default.json"
_PRESET_WRITE_LOCK = asyncio.Lock()


def _validate_preset_name(value):
    name = str(value or "").strip()
    if not name:
        raise ValueError("Preset name cannot be empty")
    if len(name) > 120:
        raise ValueError("Preset name must be 120 characters or fewer")
    if any(ord(character) < 32 for character in name):
        raise ValueError("Preset name cannot contain control characters")
    return name


def _atomic_write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_path = tempfile.mkstemp(
        prefix="presets.", suffix=".tmp", dir=path.parent
    )
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary_path, path)
    except Exception:
        try:
            os.unlink(temporary_path)
        except FileNotFoundError:
            pass
        raise


def _remove_legacy_none_preset(config):
    """Remove the empty sentinel preset used by releases before 2026-08-31."""
    presets = config.get("presets") if isinstance(config, dict) else None
    if isinstance(presets, dict) and presets.get("None") == []:
        del presets["None"]
        return True
    return False


if not PRESETS_PATH.exists():
    with DEFAULT_PRESETS_PATH.open("r", encoding="utf-8") as _default_handle:
        _atomic_write_json(PRESETS_PATH, json.load(_default_handle))
else:
    with PRESETS_PATH.open("r", encoding="utf-8") as _preset_handle:
        _existing_config = json.load(_preset_handle)
    if _remove_legacy_none_preset(_existing_config):
        _atomic_write_json(PRESETS_PATH, _existing_config)


@PromptServer.instance.routes.post("/mmh3_preset_controller/presets")
async def save_mmh3_preset(request):
    try:
        body = await request.json()
        name = _validate_preset_name(body.get("name"))
        actions = body.get("actions")
        overwrite = body.get("overwrite") is True

        if not isinstance(actions, list) or not actions:
            raise ValueError("The preset draft is empty")
        if len(actions) > 1000:
            raise ValueError("A preset cannot contain settings for more than 1000 nodes")

        async with _PRESET_WRITE_LOCK:
            with PRESETS_PATH.open("r", encoding="utf-8") as handle:
                config = json.load(handle)
            presets = config.get("presets")
            if not isinstance(presets, dict):
                raise ValueError('presets.json needs a "presets" object')
            if name in presets and not overwrite:
                return web.json_response(
                    {"ok": False, "error": "preset_exists", "name": name},
                    status=409,
                )

            presets[name] = actions
            _atomic_write_json(PRESETS_PATH, config)

        return web.json_response({"ok": True, "name": name})
    except (ValueError, TypeError, json.JSONDecodeError) as error:
        return web.json_response(
            {"ok": False, "error": "invalid_request", "detail": str(error)},
            status=400,
        )
    except Exception as error:
        return web.json_response(
            {"ok": False, "error": "write_failed", "detail": str(error)},
            status=500,
        )


@PromptServer.instance.routes.delete("/mmh3_preset_controller/presets")
async def delete_mmh3_preset(request):
    try:
        body = await request.json()
        name = _validate_preset_name(body.get("name"))

        async with _PRESET_WRITE_LOCK:
            with PRESETS_PATH.open("r", encoding="utf-8") as handle:
                config = json.load(handle)
            presets = config.get("presets")
            if not isinstance(presets, dict):
                raise ValueError('presets.json needs a "presets" object')
            if name not in presets:
                return web.json_response(
                    {
                        "ok": False,
                        "error": "preset_not_found",
                        "detail": f'Preset "{name}" does not exist',
                    },
                    status=404,
                )
            del presets[name]
            _atomic_write_json(PRESETS_PATH, config)

        return web.json_response({"ok": True, "name": name})
    except (ValueError, TypeError, json.JSONDecodeError) as error:
        return web.json_response(
            {"ok": False, "error": "invalid_request", "detail": str(error)},
            status=400,
        )
    except Exception as error:
        return web.json_response(
            {"ok": False, "error": "write_failed", "detail": str(error)},
            status=500,
        )


class MMH3PresetController:
    """The frontend extension turns this placeholder combo into the controller."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "preset": (["No presets saved"], {"default": "No presets saved"}),
                "new_preset_name": (
                    "STRING",
                    {
                        "default": "",
                        "multiline": False,
                        "placeholder": "Name for new preset",
                    },
                ),
            }
        }

    RETURN_TYPES = ()
    FUNCTION = "noop"
    OUTPUT_NODE = False
    CATEGORY = "MiniMax H3"
    DESCRIPTION = (
        "Selects a workflow preset from web/presets.json. The browser extension "
        "applies widget values and node bypass states immediately."
    )

    def noop(self, preset, new_preset_name=""):
        return ()


NODE_CLASS_MAPPINGS = {
    "MMH3PresetController": MMH3PresetController,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "MMH3PresetController": "H3 Preset Controller",
}

WEB_DIRECTORY = "./web"

__all__ = [
    "NODE_CLASS_MAPPINGS",
    "NODE_DISPLAY_NAME_MAPPINGS",
    "WEB_DIRECTORY",
]
