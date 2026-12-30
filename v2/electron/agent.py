"""Short-lived, local Hermes helpers. Read a single request on stdin, return one bounded projection.

The app packages this file as data. Python imports the *installed* Hermes version using its own
dependency loader. No request is evaluated as code, interpolated into a command, or put on argv.
"""
import asyncio
import contextlib
import copy
import hashlib
import inspect
import json
import math
import os
from pathlib import Path
import re
import sys


class Refusal(Exception):
    """Only explicit, public messages may pass through to the application."""


def require(condition, message):
    if not condition:
        raise Refusal(message)


def safe_text(value):
    from agent.redact import redact_sensitive_text
    return redact_sensitive_text(str(value or ""), force=True, redact_url_credentials=True)


def contains_secret(value):
    if isinstance(value, str):
        return ("\x00" in value or "${" in value or safe_text(value) != value
                or bool(re.search(r"(?i)://[^/\s]*@|[?&](?:token|key|signature|code)=", value)))
    if isinstance(value, list):
        return any(contains_secret(item) for item in value)
    return isinstance(value, dict)


def key_parts(path):
    # These OpenTelemetry attributes are literal dotted keys at the last level.
    if path.startswith("monitoring.gateway_health_export.resource_attributes."):
        return path.split(".", 3)
    return path.split(".")


def at(data, path, fallback=None):
    for part in key_parts(path):
        if not isinstance(data, dict) or part not in data:
            return fallback
        data = data[part]
    return data


def assign(data, path, value):
    parts = key_parts(path)
    for part in parts[:-1]:
        data = data.setdefault(part, {})
    data[parts[-1]] = value


def revision():
    from hermes_cli.config import get_config_path
    from hermes_cli.config_backend import config_version_or_none
    path = get_config_path()
    # The short-lived in-process cache key changes when a recent write ages
    # out of Hermes' timestamp window. A review may live across this boundary.
    # Pair the stable backend version with the file digest on every comparison.
    token = hashlib.sha256(repr((str(path), config_version_or_none(path))).encode())
    if path.is_file():
        with path.open("rb") as contents:
            for chunk in iter(lambda: contents.read(65536), b""):
                token.update(chunk)
    return token.hexdigest()


REASONING = ["", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]


def reasoning_levels(config):
    """Every level the main model offers. Persistent exists for few models and only on newer Hermes."""
    model = config.get("model")
    model = model if isinstance(model, dict) else {"default": model}
    saved = at(config, "agent.reasoning_effort") == "persistent"
    offered = False
    with contextlib.suppress(Exception):
        from hermes_cli.reasoning_persistent import persistent_available
        offered = persistent_available(model.get("provider"), model.get("default") or model.get("model"),
                                       model.get("base_url"), model.get("api_mode"))
    return [*REASONING, "persistent"] if saved or offered else REASONING


# Saved as "auto" or a real boolean. The app shows one three-way choice.
AUTO_SWITCHES = {"compression.codex_responses_native"}


def switch_choice(value):
    return {True: "on", False: "off"}[value] if isinstance(value, bool) else value


def switch_value(value):
    return {"on": True, "off": False}.get(value, value)


OPTIONAL_NUMBERS = {
    "agent.max_turns", "agent.budget_warning_ratio", "agent.run_budget_seconds", "max_concurrent_sessions",
    "context_file_max_chars", "compression.threshold_tokens", "compression.codex_responses_compact_threshold",
    "auxiliary.compression.no_progress_timeout", "vision.max_calls_per_image", "delegation.max_iterations",
    "cron.max_parallel_jobs", "kanban.max_in_progress", "kanban.max_in_progress_per_profile",
    "database.wal_autocheckpoint", "database.journal_size_limit",
}
# Structured lists may contain routes, passwords or object-shaped grants. Their own editors
# understand those records. A generic text area must never display or flatten them.
STRUCTURED = {
    "model", "fallback_providers", "delegation.fallback_providers", "gateway.profile_routes",
    "moa.presets.default.reference_models", "plugins.host.launcher", "toolsets",
}
SECRET_LEAF = re.compile(
    r"(?:^|_)(?:access_token|refresh_token|api_key|bearer|cookie|password|password_hash|passphrase|"
    r"private_key|signing_key|client_secret|service_account_token|secret|auth_token|credentials?)$", re.I)


def supported(value):
    return (value is None or isinstance(value, (str, int, bool))
            or isinstance(value, float) and math.isfinite(value))


def config_snapshot():
    from hermes_cli import config as cfg
    from hermes_cli.config_backend import get_config_backend
    from hermes_cli.web_server_config import (
        _schema_with_dynamic_provider_options, _normalize_config_for_web,
    )
    start = revision()
    try:
        raw = cfg.require_readable_config_before_write()
    except Exception:
        raise Refusal("Hermes could not read this configuration. Check it with Hermes Doctor first.")
    from hermes_constants import get_hermes_home
    require(get_hermes_home().resolve() == cfg.get_config_path().parent.resolve(), "Unexpected profile location.")
    effective = _normalize_config_for_web(cfg.load_config())
    defaults = _normalize_config_for_web(cfg.DEFAULT_CONFIG)
    schema = dict(_schema_with_dynamic_provider_options())
    levels = reasoning_levels(raw)
    # A supported CLI setting whose unset value is missing from some schema releases.
    schema.setdefault("agent.reasoning_effort", {
        "description": "Reasoning effort for models that support it. Blank follows the model.",
        "type": "select", "options": levels,
    })
    # Some releases omit these controls from the web schema. Only expose
    # options supported by this installed version's configuration defaults.
    for key, kind in (("sessions.auto_archive", "boolean"), ("sessions.auto_archive_days", "number")):
        if at(defaults, key) is not None:
            schema.setdefault(key, {"type": kind, "description": "Archive inactive unpinned chats after the chosen number of days."})
    for name, kind in (("use_real_profile", "boolean"), ("allow_private_urls", "boolean"),
                       ("auto_local_for_private_urls", "boolean"), ("engine", "string"),
                       ("cdp_url", "string"), ("cloud_provider", "string")):
        key = "browser." + name
        if at(defaults, key) is not None or at(raw, key) is not None:
            schema.setdefault(key, {"type": kind, "description": ""})
    # Singularity moved from core into a provider. A leftover image setting
    # on disk does not establish that this installation can use it.
    if "singularity" in (schema.get("terminal.backend", {}).get("options") or ()):
        schema.setdefault("terminal.singularity_image", {
            "type": "string", "description": "Container image for the Singularity or Apptainer terminal.",
        })
    managed = cfg.is_managed()
    backend = get_config_backend()
    fields = []
    missing = object()
    for key, spec in schema.items():
        if not isinstance(key, str) or key.startswith("_"):
            continue
        raw_key = "model.context_length" if key == "model_context_length" else key
        saved = at(raw, raw_key, missing)
        default = at(defaults, key)
        value = at(effective, key, default)
        kind = spec.get("type", "string")
        if key in AUTO_SWITCHES:
            kind, default, value = "string", switch_choice(default), switch_choice(value)
        if key in OPTIONAL_NUMBERS or key == "model_context_length":
            kind = "number"
        if key == "computer_use.no_overlay":
            kind = "boolean"
        if key == "proxy.upstream_deny_cidrs" or (key == "kanban.dispatch_profiles" and not isinstance(value, str)):
            kind = "list"
        if key == "agent.reasoning_effort":
            kind = "select"
        options = levels if key == "agent.reasoning_effort" else spec.get("options") or []
        # Some schemas advertise these enumerations as free text. Prefer the
        # installed options when available. Do not add unsupported fields.
        if not options and kind in ("string", "select"):
            choices = {
                "agent.image_input_mode": ["auto", "native", "text"],
                "code_execution.mode": ["project", "strict"],
                "compression.codex_responses_native": ["auto", "on", "off"],
                "compression.codex_app_server_auto": ["native", "hermes", "off"],
            }.get(key)
            if choices:
                kind, options = "select", choices
        if kind == "select" and not options:
            kind = "string"
        item = {"key": key, "kind": kind, "description": str(spec.get("description", "")),
                "custom": saved is not missing}
        secret = ((cfg._is_secret_config_key(key) and key != "voice.record_key")
                  or SECRET_LEAF.search(key.rsplit(".", 1)[-1]))
        if key == "browser.cdp_url" and value and (
                not isinstance(value, str) or not re.fullmatch(r"(?:https?|wss?)://[a-zA-Z0-9.\[\]:-]+/?", value)):
            # A debugger path or query can itself grant browser access.
            item["disabled"] = "reference"
        elif secret:
            item["disabled"] = "protected"
        elif key in STRUCTURED:
            item["disabled"] = "special"
            if key == "model" and isinstance(value, str) and not contains_secret(value):
                item["value"] = value
        elif (kind not in ("number", "boolean", "string", "list", "select")
              or any(not supported(v) and not (isinstance(v, list) and all(supported(i) for i in v))
                     for v in (value, default))
              or (kind == "list" and value is not None and not isinstance(value, list))
              or (kind != "list" and isinstance(value, list))):
            item["disabled"] = "unknown"
        elif (contains_secret(value) or contains_secret(default)
              or (saved is not missing and contains_secret(saved))):
            item["disabled"] = "reference"
        else:
            item["value"] = value
            item["original"] = default
            if options:
                item["options"] = [opt for opt in options if isinstance(opt, str) and not contains_secret(opt)]
                if isinstance(default, str) and default not in item["options"]:
                    item["options"].insert(0, default)
                if spec.get("clearable") and "" not in item["options"]:
                    item["options"].insert(0, "")
            if kind == "number":
                item["whole"] = (type(default) is int or key in OPTIONAL_NUMBERS) and key != "agent.budget_warning_ratio"
            if (managed or cfg.get_config_path().is_symlink() or cfg.managed_scope.is_key_managed(raw_key)
                    or backend.locked(cfg.get_config_path().parent, raw_key)):
                item["disabled"] = "managed"
        fields.append(item)
    issues = [{"message": safe_text(i.message)[:500], "severity": str(i.severity), "hint": safe_text(i.hint)[:500]}
              for i in cfg.validate_config_structure(raw)][:75]
    require(start == revision(), "The settings changed while loading. Refresh and try again.")
    browser = {"environment": bool(os.environ.get("BROWSER_CDP_URL")),
               "address": bool(at(effective, "browser.cdp_url")),
               "provider": bool(at(effective, "browser.cloud_provider"))}
    if at(effective, "browser.use_real_profile"):
        with contextlib.suppress(Exception):
            from hermes_cli.browser_connect import real_profile_blocker
            browser["blocker"] = real_profile_blocker()
    return {"revision": start, "fields": fields, "issues": issues, "browser": browser}


def validate(field, value):
    key, kind = field["key"], field["kind"]
    msg = "Invalid value for " + key + "."
    require(not field.get("disabled"), "Use the dedicated Hermes controls for this setting.")
    if value is None and field["original"] is None:
        return
    require(not contains_secret(value), "Manage credentials and environment references in Hermes setup.")
    if kind == "boolean":
        require(type(value) is bool, msg)
    elif kind == "number":
        require(type(value) in (int, float) and math.isfinite(value) and abs(value) <= 9007199254740991, msg)
        require(not field.get("whole") or type(value) is int, msg)
        if key == "sessions.auto_archive_days":
            require(type(value) is int and value >= 1, msg)
        if key == "model_context_length":
            require(type(value) is int and (value == 0 or 64_000 <= value <= 100_000_000),
                    "Use 64K to 100M tokens, or 0 for Automatic.")
        if key in {"compression.threshold", "compression.target_ratio", "agent.budget_warning_ratio"}:
            require(0 < value <= 1, "Enter a ratio greater than zero and no larger than one.")
        if key.startswith("memory.") and key.endswith("_char_limit"):
            require(value > 0, "Memory limits must be positive.")
        if key in OPTIONAL_NUMBERS or key == "model_context_length" or key.endswith(("_port", ".port")):
            require(value >= 0, msg)
        if key.endswith(("_port", ".port")):
            require(value <= 65535, "Ports must be between 0 and 65535.")
    elif kind == "list":
        require(isinstance(value, list) and len(value) <= 5000 and all(
            type(item) in (int, str, bool) for item in value), msg)
        if key == "local_runtime.detect_ports":
            require(all(type(port) is int and 0 < port <= 65535 for port in value), msg)
        if key == "proxy.upstream_deny_cidrs":
            import ipaddress
            try:
                for cidr in value:
                    require(isinstance(cidr, str), msg)
                    ipaddress.ip_network(cidr, strict=False)
            except ValueError:
                raise Refusal("Enter valid network addresses or CIDR ranges.")
        if key == "kanban.dispatch_profiles":
            require(all(isinstance(v, str) and re.fullmatch(r"[a-zA-Z0-9][\w.-]{0,127}", v) for v in value), msg)
    else:
        require(isinstance(value, str) and len(value) <= 131072, msg)
        if kind == "select":
            require(value in field["options"], msg)


def update_config(request):
    from hermes_cli import config as cfg
    data = config_snapshot()
    stale = "Another client changed this Bot. Reload the settings before saving."
    require(request.get("revision") == data["revision"], stale)
    fields = {f["key"]: f for f in data["fields"]}
    changes = request.get("changes")
    require(isinstance(changes, dict) and changes, "There are no pending changes.")
    patch = {}
    raw = cfg.require_writable_config(cfg.get_config_path())
    for key, value in changes.items():
        require(key in fields, "This setting is unavailable in the installed Hermes version.")
        validate(fields[key], value)
        # An explicit zero on a mapping clears the override. The web adapter's
        # sparse deep merge otherwise preserves the prior value on disk.
        if key == "model_context_length" and value == 0 and isinstance(raw.get("model"), dict):
            assign(patch, "model.context_length", 0)
        else:
            assign(patch, key, switch_value(value) if key in AUTO_SWITCHES else value)
    save_patch(raw, patch, data["revision"], "display.language" in changes)
    updated = config_snapshot()
    for row in updated["fields"]:
        if row["key"] in changes and row.get("value") != changes[row["key"]]:
            raise Refusal("Hermes returned a different value for " + row["key"] + ". Reload to check the saved settings.")
    return updated


def save_patch(raw, patch, token, preserve_language=False):
    from hermes_cli import config as cfg
    from hermes_cli.web_models import ConfigUpdate
    from hermes_cli.web_routers.config_env import update_config as write
    before = {i.message for i in cfg.validate_config_structure(raw)}
    issues = cfg.validate_config_structure(cfg._deep_merge(raw, patch))
    for issue in issues:
        if issue.message not in before and str(issue.severity).lower() in {"error", "fatal"}:
            raise Refusal("Hermes rejected the change. " + safe_text(issue.message)[:250])
    require(revision() == token, "Another client changed this Bot. Reload the settings before saving.")
    try:
        response = asyncio.run(write(ConfigUpdate(config=patch), preserve_language=preserve_language))
    except Exception:
        raise Refusal("Hermes declined the save. Check the values and any profile restrictions.")
    require(response.get("ok"), "Hermes did not confirm this change.")


def memories(request):
    from tools.memory_tool import load_on_disk_store
    from tools.context import host_feature_enabled
    from tools.memory_tool_store import ENTRY_DELIMITER
    from hermes_constants import get_hermes_home
    from hermes_cli.config import require_readable_config_before_write
    require_readable_config_before_write()
    require(host_feature_enabled("builtin_memory"), "Built-in memory is unavailable for this profile.")
    folder = get_hermes_home() / "memories"
    require(not folder.is_symlink() and not any((folder / path).is_symlink() for path in ("MEMORY.md", "USER.md")),
            "Open shared memory from its original Hermes profile.")
    store = load_on_disk_store()
    edit = request.get("edit")
    if edit is not None:
        target, action = edit.get("target"), edit.get("action")
        require(target in ("memory", "user"), "Unknown memory type.")
        require(store.target_enabled(target), "Enable this memory store first.")
        content, old = edit.get("content", "").strip(), edit.get("original")
        if action != "remove":
            require(content and ENTRY_DELIMITER not in content and not contains_secret(content),
                    "Enter a single note without credentials.")
        if action in ("replace", "remove"):
            require(old and old in store._entries_for(target) and safe_text(old) == old,
                    "This note changed or contains hidden text. Refresh the notes before editing.")
        if action == "add":
            result = store.add(target, content)
        elif action == "replace":
            result = store.replace(target, old, content, matched_entry=old)
        elif action == "remove":
            result = store.remove(target, old, matched_entry=old)
        else:
            raise Refusal("Unknown memory action.")
        require(result.get("success"), safe_text(result.get("error") or "Hermes declined this note.")[:420])
        store = load_on_disk_store()
    return {target: {"enabled": store.target_enabled(target), "limit": store._char_limit(target),
                     "used": store._char_count(target), "entries": [safe_text(e) for e in store._entries_for(target)]}
            for target in ("memory", "user")}


CONSOLE_SHORT_PROFILE_FLAG = re.compile(r"^-(?!-)[A-Za-z0-9]*p")
CONSOLE_LONG_PROFILE_FLAG = re.compile(r"^--p(?:r(?:o(?:f(?:i(?:l(?:e)?)?)?)?)?)?(?:=|$)", re.I)
CONSOLE_SHORT_CRED_FLAG = re.compile(r"^-(?!-)[A-Za-z0-9]*(?:e|H)")
CONSOLE_LONG_CRED_FLAG = re.compile(
    r"^--(?:"
    r"api(?:[-_](?:k(?:e(?:y)?)?)?)?"
    r"|k(?:e(?:y)?)?"
    r"|sec(?:r(?:e(?:t)?)?)?"
    r"|to(?:k(?:e(?:n)?)?)?"
    r"|pas(?:s(?:w(?:o(?:r(?:d)?)?)?|p(?:h(?:r(?:a(?:s(?:e)?)?)?)?)?)?)?"
    r"|env(?:[-_](?:f(?:i(?:l(?:e)?)?)?|v(?:a(?:r)?)?)?)?"
    r"|hea(?:d(?:e(?:r)?)?)?"
    r"|bear(?:e(?:r)?)?(?:[-_](?:t(?:o(?:k(?:e(?:n)?)?)?)?)?)?"
    r"|auth(?:o(?:r(?:i(?:z(?:a(?:t(?:i(?:o(?:n)?)?)?)?)?)?)?)?)?"
    r"|cred(?:e(?:n(?:t(?:i(?:a(?:l(?:s)?)?)?)?)?)?)?"
    r"|cook(?:i(?:e(?:s)?)?)?"
    r")(?:=|$)",
    re.I,
)
CONSOLE_CRED_NAME_SUBSTR = re.compile(
    r"(?:secret|token|passw|passphrase|api[-_]?key|private[-_]?key|credential|authorization|bearer|cookie)",
    re.I,
)


def validate_console_tokens(tokens, is_secret_key=None):
    if tokens and tokens[0] == "hermes":
        tokens = tokens[1:]
    # Do not let a command switch out of the profile whose name is on the confirmation.
    for t in tokens:
        if CONSOLE_SHORT_PROFILE_FLAG.match(t) or CONSOLE_LONG_PROFILE_FLAG.match(t):
            raise Refusal("Select the Bot in HQ Bot before running a command.")
        if CONSOLE_SHORT_CRED_FLAG.match(t) or CONSOLE_LONG_CRED_FLAG.match(t):
            raise Refusal("Use interactive setup for credentials.")
        if t.startswith("--") and len(t) > 2:
            flag_name = t[2:].split("=", 1)[0]
            if CONSOLE_CRED_NAME_SUBSTR.search(flag_name):
                raise Refusal("Use interactive setup for credentials.")
    # Inspect `config set` even when options precede `config`, `set`, or the target key.
    config_idx = None
    set_idx = None
    after_sep = False
    for idx, t in enumerate(tokens):
        if not after_sep and t == "--":
            after_sep = True
            continue
        if not after_sep and t.startswith("-"):
            continue
        if config_idx is None:
            if t == "config":
                config_idx = idx
        elif set_idx is None:
            if t == "set":
                set_idx = idx
                break
    if set_idx is not None:
        if is_secret_key is None:
            from hermes_cli import config as cfg
            is_secret_key = cfg._is_secret_config_key
        after_sep = False
        for t in tokens[set_idx + 1:]:
            if not after_sep and t == "--":
                after_sep = True
                continue
            if not after_sep and t.startswith("-"):
                continue
            candidate = t.lower().split("=", 1)[0]
            require(not is_secret_key(candidate) and not SECRET_LEAF.search(candidate.split(".")[-1]),
                    "Set credentials through the matching Hermes wizard.")


@contextlib.contextmanager
def _pinned_console_parser():
    import argparse
    orig_init = argparse.ArgumentParser.__init__

    def strict_init(self, *args, **kwargs):
        kwargs["allow_abbrev"] = False
        return orig_init(self, *args, **kwargs)

    pinned_home = os.environ.get("HERMES_HOME")
    pinned_profile = os.environ.get("HERMES_PROFILE")
    argparse.ArgumentParser.__init__ = strict_init
    try:
        yield
    finally:
        argparse.ArgumentParser.__init__ = orig_init
        if pinned_home is None:
            os.environ.pop("HERMES_HOME", None)
        else:
            os.environ["HERMES_HOME"] = pinned_home
        if pinned_profile is None:
            os.environ.pop("HERMES_PROFILE", None)
        else:
            os.environ["HERMES_PROFILE"] = pinned_profile


def console(request, catalog):
    from hermes_cli.console_engine import HermesConsoleEngine
    from utils.text import strip_ansi
    with _pinned_console_parser():
        engine = HermesConsoleEngine(output_limit=90000)
        if catalog:
            return [{"name": " ".join(k), "usage": c.usage, "summary": c.summary, "mutating": c.mutating}
                    for k, c in sorted(engine.commands.items())]
        line = request["line"].strip()
        require(0 < len(line) <= 8000 and not re.search(r"[\x00-\x1f]", line), "Enter a single Hermes command.")
        require(not contains_secret(line), "Use the dedicated sign-in or provider setup for sensitive values.")
        # Reject credential input before turning text into a command, including secrets
        # without a recognizable token prefix. Use Hermes' interactive prompts instead.
        import shlex
        try:
            tokens = shlex.split(line)
        except ValueError:
            raise Refusal("Check the quotation marks in the command.")
        validate_console_tokens(tokens)
        result = engine.execute(line, confirmed=request.get("confirmed") is True)
    return {"status": result.status, "output": safe_text(strip_ansi(result.output)),
            "confirmation": safe_text(result.confirmation_message)}


def kanban_writable(path):
    return not path.is_symlink() and os.access(path if path.exists() else path.parent, os.W_OK)


@contextlib.contextmanager
def kanban_change():
    # Boards belong to the machine, not to one Bot. Multiple windows and
    # independently launched clients all share this lock. SQLite still
    # arbitrates access with workers and other clients that don't take it.
    if os.name == "nt":
        yield
        return
    import fcntl
    from hermes_cli import kanban_db as db
    fd = os.open(db.kanban_home(), os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def board_instance(db, slug):
    directory = db.kanban_home() if slug == "default" else db.board_dir(slug)
    require(directory.is_dir() and not directory.is_symlink(), "Choose a local board.")
    info = directory.stat()
    # The directory survives renaming a board or replacing board.json. A
    # second board with the same slug cannot inherit an older draft.
    born = getattr(info, "st_birthtime_ns", getattr(info, "st_birthtime", None))
    identity = (slug, str(directory.resolve()), info.st_dev, info.st_ino, born)
    return hashlib.sha256(repr(identity).encode()).hexdigest()


def board_revision(db, slug, path):
    # Include the WAL as changes can be committed there before a checkpoint.
    # An empty WAL is normal on a read-only page and has no committed rows.
    state = [board_instance(db, slug), db.read_board_metadata(slug)]
    for f in (path, Path(str(path) + "-wal")):
        try:
            info = f.stat()
        except FileNotFoundError:
            continue
        if f == path or info.st_size > 32:
            state.append([info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns])
    return hashlib.sha256(json.dumps(state, sort_keys=True).encode()).hexdigest()


class CheckedCardWrite:
    """Recheck after the helper owns SQLite's write lock, before its first edit.

    Hermes helpers own their transactions and some dispatch effects after COMMIT.
    Putting them inside another transaction would break those guarantees.
    """
    def __init__(self, connection, check):
        self.connection = connection
        self.check = check

    def __getattr__(self, key):
        return getattr(self.connection, key)

    def execute(self, sql, *args, **kwargs):
        cursor = self.connection.execute(sql, *args, **kwargs)
        if self.check and sql.strip().upper().startswith("BEGIN"):
            try:
                self.check(self.connection)
                self.check = None
            except Exception:
                self.connection.rollback()
                raise
        return cursor


def card_folder(db, slug, tid):
    base = db.kanban_home() / "kanban" if slug == "default" else db.board_dir(slug)
    folder = base / "attachments" / tid
    require(folder == db.task_attachments_dir(tid, board=slug) and not base.is_symlink() and
            not folder.parent.is_symlink() and not folder.is_symlink() and
            folder.resolve().is_relative_to(db.kanban_home().resolve()),
            "This attachment directory is unavailable.")
    return folder


def blob_stamp(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mode, info.st_mtime_ns, info.st_ctime_ns


def card_file_stamps(db, slug, tid, files):
    # A replaced file must invalidate a pending delete, including a new
    # regular file of exactly the same length. Never stat a foreign path.
    stamps = {}
    if files:
        with contextlib.suppress(Refusal, OSError, RuntimeError):
            folder = card_folder(db, slug, tid).resolve()
            for file in files:
                path = Path(file.stored_path)
                if path.parent == folder and path.name == file.filename and path.name not in ("", ".", ".."):
                    with contextlib.suppress(OSError, ValueError):
                        stamps[file.id] = blob_stamp(path.lstat())
    return stamps


def clear_card_files(db, conn, slug, tid, files, stamps):
    """After deletion, remove only unshared blobs at validated paths."""
    if not files:
        return True
    import stat
    from hermes_cli.kanban_db_connect import write_txn
    folder = card_folder(db, slug, tid)
    if not folder.is_dir():
        return all(Path(file.stored_path).parent == folder.resolve() for file in files)
    complete = True
    fd = None if os.name == "nt" else os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        with write_txn(conn):
            for file in files:
                name = file.filename
                if (not name or name in (".", "..") or Path(name).name != name or
                        Path(file.stored_path) != folder.resolve() / name):
                    complete = False
                    continue
                if conn.execute("SELECT 1 FROM task_attachments WHERE stored_path = ? COLLATE NOCASE LIMIT 1",
                                (file.stored_path,)).fetchone():
                    continue
                try:
                    target = name if fd is not None else folder / name
                    info = os.stat(target, dir_fd=fd, follow_symlinks=False)
                    if (not stat.S_ISREG(info.st_mode) or info.st_size != file.size or
                            stamps.get(file.id) != blob_stamp(info)):
                        complete = False
                        continue
                    os.unlink(target, dir_fd=fd)
                except FileNotFoundError:
                    continue
                except OSError:
                    complete = False
    finally:
        if fd is not None:
            os.close(fd)
    with contextlib.suppress(OSError):
        folder.rmdir()
    return complete


def chat_cards():
    """Read all active boards without opening the editable store or migrating older databases."""
    import sqlite3
    from hermes_cli import kanban_db as db
    cards = []
    for board in db.list_boards(include_archived=False):
        slug = board["slug"]
        path = db.kanban_db_path(board=slug)
        if not path.is_file() or path.is_symlink():
            continue
        with contextlib.closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)) as conn:
            if not any(col[1] == "session_id" for col in conn.execute("pragma table_info(tasks)")):
                continue
            # Only a waiting todo needs its first unfinished parent. Keep the join on this board,
            # even when another board has a task with the same id.
            for tid, sid, title, status, assignee, started, created, parent in conn.execute("""
                SELECT t.id, t.session_id, t.title, t.status, t.assignee,
                       COALESCE(r.started_at, t.started_at), t.created_at,
                       CASE WHEN t.status = 'todo' THEN (
                           SELECT p.title FROM task_links l JOIN tasks p ON p.id = l.parent_id
                           WHERE l.child_id = t.id AND p.status NOT IN ('done','archived') AND p.title != ''
                           ORDER BY l.parent_id LIMIT 1
                       ) END
                FROM tasks t LEFT JOIN task_runs r ON r.id = t.current_run_id AND r.task_id = t.id
                WHERE t.session_id IS NOT NULL AND t.session_id != ''
                  AND (t.status IN ('running','review','ready')
                       OR (t.status IN ('todo','scheduled') AND t.assignee != ''))
                ORDER BY t.id
            """):
                cards.append({"board": slug, "id": tid, "sessionId": sid, "title": safe_text(title)[:512],
                              "status": status, "assignee": assignee, "startedAt": started,
                              "createdAt": created, "waitingOn": safe_text(parent)[:512] if parent else ""})
    return cards


def default_card_bot():
    # Boards are shared, so the primary profile's setting decides, whichever Bot is open. None means it could
    # not be read.
    try:
        import yaml
        home = Path(os.environ["HERMES_HOME"])
        if home.parent.name == "profiles":
            home = home.parent.parent
        file = home / "config.yaml"
        config = yaml.safe_load(file.read_text(encoding="utf-8")) if file.is_file() else {}
        value = ((config or {}).get("kanban") or {}).get("default_assignee")
        return value.strip() if isinstance(value, str) else ""
    except Exception:
        return None


def card_field(row, key):
    # Older boards have no such column.
    return row[key] if key in row.keys() else None


def card_care(row, starts):
    kind, started = card_field(row, "block_kind"), card_field(row, "started_at")
    started = starts.get(card_field(row, "current_run_id")) or started
    return {**({"blockKind": kind[:40]} if isinstance(kind, str) and kind else {}),
            **({"startedAt": started} if isinstance(started, (int, float)) and started > 0 else {})}


def card_progress(row):
    # How far along a card is. Older boards leave some of it out.
    facts = {}
    for name, key in (("createdAt", "created_at"), ("completedAt", "completed_at"),
                      ("failures", "consecutive_failures"), ("heartbeatAt", "last_heartbeat_at")):
        value = card_field(row, key)
        if type(value) in (int, float) and value > 0:
            facts[name] = value
    error = card_field(row, "last_failure_error")
    # Hermes retries such a card by itself, without counting a failure, and says why only here.
    if card_field(row, "status") == "ready" and isinstance(error, str) and "exited rate-limited" in error:
        facts["limited"] = True
    contract = card_field(row, "completion_contract")
    pull = isinstance(contract, str) and re.fullmatch(
        r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/([1-9][0-9]{0,9})", contract)
    if pull:
        facts["pull"] = {"url": contract, "number": int(pull[1])}
    return facts


def card_facts(row):
    # Its progress, who added it, where it works and which model. Only what the board recorded.
    facts = card_progress(row)
    for name, key, limit in (("createdBy", "created_by", 80), ("model", "model_override", 120),
                             ("effort", "reasoning_effort", 40), ("workspace", "workspace_path", 1000)):
        value = card_field(row, key)
        if isinstance(value, str) and value:
            facts[name] = safe_text(value)[:limit]
    return facts


def run_starts(conn, rows):
    ids = [v for v in (card_field(row, "current_run_id") for row in rows) if v is not None]
    if not ids:
        return {}
    import sqlite3
    with contextlib.suppress(sqlite3.Error):
        return dict(tuple(r) for r in conn.execute(
            f"select id, started_at from task_runs where id in ({','.join('?' * len(ids))})", ids))
    return {}


def card_problems(conn, tid):
    # The dashboard computes these on each read. Never let an older or changed Hermes hide the card itself.
    try:
        from plugins.kanban.dashboard import plugin_api as api
        return clean_problems(api._compute_task_diagnostics(conn, task_ids=[tid]).get(tid) or [])
    except Exception:
        return []


def clean_problems(found):
    out = []
    for item in found[:20]:
        if not isinstance(item, dict):
            continue
        actions = []
        for action in (item.get("actions") or [])[:6]:
            if isinstance(action, dict) and action.get("kind") in ("reclaim", "unblock", "cli_hint"):
                payload = action.get("payload")
                command = safe_text((payload.get("command") if isinstance(payload, dict) else "") or "")[:1000]
                actions.append({"kind": action["kind"], "label": safe_text(action.get("label") or action["kind"])[:120],
                                **({"command": command} if command else {})})
        count = item.get("count")
        out.append({"severity": "error" if item.get("severity") in ("error", "critical") else "warning",
                    "title": safe_text(item.get("title") or "")[:200], "detail": safe_text(item.get("detail") or "")[:4000],
                    "count": count if type(count) is int and count > 0 else 1, "actions": actions})
    return out


REVIEW_BODY = ("Review the finished work from “%s”. Say what you checked. Complete this card when the work is ready, "
               "or block it with what needs to change.")


def holds_for_pull(db):
    import inspect
    return "completion_contract" in inspect.signature(db.create_task).parameters


def projects():
    from hermes_cli import projects_db
    with projects_db.connect_closing() as conn:
        return [{"id": p.id, "name": safe_text(p.name)[:120]} for p in projects_db.list_projects(conn, include_archived=False)[:200]]


def card_choices(db):
    """What a new card can choose. An older Hermes without projects still gets the rest of the form."""
    try:
        found = projects()
    except Exception:
        found = []
    return {"projects": found, "contracts": holds_for_pull(db)}


def build_choices(db, new):
    """Hermes's own names for a build card's project, time limit and pull request, and the Bot that reviews it."""
    project, hours = new.get("project") or None, new.get("hours")
    repository, reviewer = new.get("repository") or None, new.get("reviewer") or None
    require(hours is None or type(hours) is int and 1 <= hours <= 72, "Choose a time limit from 1 to 72 hours.")
    require(reviewer is None or isinstance(reviewer, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}", reviewer),
            "Choose an existing Bot.")
    require(repository is None or isinstance(repository, str)
            and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}", repository),
            "Write the repository as owner/name.")
    require(repository is None or holds_for_pull(db), "Update Hermes to hold a card for its pull request.")
    require(project is None or project in {p["id"] for p in projects()}, "This project is no longer available.")
    return {**({"project_id": project} if project else {}),
            **({"max_runtime_seconds": hours * 3600} if hours else {}),
            **({"completion_contract": repository} if repository else {})}, reviewer


def board(request):
    import sqlite3
    from hermes_cli import kanban_db as db
    require(sum(request.get(k) is not None for k in ("newBoard", "create", "manage")) <= 1,
            "Choose one board operation.")
    new_board = request.get("newBoard")
    if new_board:
        slug, name = new_board["slug"], new_board["name"].strip()
        require(re.fullmatch("[a-z][a-z0-9_-]{0,47}", slug) and 0 < len(name) <= 90,
                "Start the board ID with a lowercase letter. Use letters, digits, dashes and underscores.")
        require(slug != "default" and slug not in {row["slug"] for row in db.list_boards(include_archived=True)},
                "Choose an unused board ID.")
        db.create_board(slug, name=name)
        request = {"board": slug}
    boards = [{"slug": row["slug"], "name": row["name"]} for row in db.list_boards(include_archived=False)]
    choice = request.get("board") or db.get_current_board() or "default"
    if choice not in {b["slug"] for b in boards}:
        require(not (request.get("create") or request.get("manage")), "The selected board is no longer available.")
        choice = "default"
    path = db.kanban_db_path(board=choice)
    require(not path.is_symlink(), "Choose a local board.")
    writable = kanban_writable(path)
    instance = board_instance(db, choice)
    token = board_revision(db, choice, path)
    saved = None
    manage = request.get("manage")
    if manage:
        require(writable and choice == request.get("board") and manage.get("revision") == token,
                "This board changed or is read only. Refresh before editing.")
        action = manage["action"]
        if action == "rename":
            name = manage["name"].strip()
            require(0 < len(name) <= 90 and not contains_secret(name), "Enter a board name.")
            db.write_board_metadata(choice, name=name)
        else:
            require(action in ("archive", "remove") and choice != "default" and manage.get("confirm") == choice,
                    "Type the board ID. The default board cannot be removed.")
            root = db.board_dir(choice)
            require(root.is_dir() and not root.is_symlink() and root.resolve().parent == db.boards_root().resolve(),
                    "Choose a local board.")
            if path.is_file():
                require(path.resolve().parent == root.resolve(), "Choose this board’s own database.")
                with contextlib.closing(sqlite3.connect(path.resolve().as_uri()+"?mode=rw", uri=True)) as conn:
                    conn.execute("BEGIN IMMEDIATE")
                    require(board_revision(db, choice, path) == token,
                            "This board changed. Refresh before removing it.")
                    require(not conn.execute("select 1 from tasks where status='running' or claim_lock is not null limit 1").fetchone(),
                            "Wait for this board’s workers to finish.")
                    db.remove_board(choice, archive=action=="archive")
            else:
                require(board_revision(db, choice, path) == token, "This board changed. Refresh before removing it.")
                db.remove_board(choice, archive=action=="archive")
            choice = "default"
        return board({"board":choice})
    items = []
    offset = request.get("offset", 0)
    require(type(offset) is int and 0 <= offset <= 10000000, "Start at the first page.")
    more = False
    if request.get("create") is not None:
        new = request["create"]
        title, body, uid = new["title"].strip(), new["body"].strip(), new["id"]
        require(new.get("instance", instance if choice == "default" else None) == instance,
                "This board was replaced. Review the new board before creating a task.")
        require(request.get("board") == choice and 0 < len(title) <= 240 and len(body) <= 32000
                and re.fullmatch(r"[a-f0-9-]{36}", uid), "Check the task and its board.")
        require(writable and not contains_secret([title, body]), "Choose a writable board and omit credentials.")
        lane, priority = new.get("lane", "blocked"), new.get("priority", 0)
        skills, parents = new.get("skills", []), new.get("parents", [])
        require(lane in ("triage", "blocked", "ready") and type(priority) is int and abs(priority) < 100000,
                "Check the starting stage and priority.")
        require(isinstance(skills, list) and len(skills) <= 24 and all(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}", k) for k in skills),
                "Use skill names separated by commas.")
        require(isinstance(parents, list) and len(parents) <= 40 and all(re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", t) for t in parents),
                "Check the selected dependencies.")
        build, reviewer = build_choices(db, new)
        db.init_db(board=choice)
        from hermes_cli.kanban_db_connect import connect_closing, write_txn
        assignee, goal = new.get("assignee") or None, new.get("goalMode") is True
        digest = hashlib.sha256(json.dumps([instance, title, body, lane, priority, skills, parents, assignee, goal,
                                            *([build, reviewer] if build or reviewer else [])],
                                           separators=(",", ":")).encode()).hexdigest()
        prefix = "hq-bot:" + uid
        key = prefix + ":" + digest
        with connect_closing(board=choice) as conn, write_txn(conn):
            require(board_instance(db, choice) == instance, "This board was replaced. Refresh it.")
            prior = conn.execute("SELECT id, idempotency_key FROM tasks WHERE idempotency_key=? OR idempotency_key GLOB ?",
                                 (prefix, prefix + ":*")).fetchall()
            if prior:
                require(len(prior) == 1 and prior[0][1] == key,
                        "This request already saved a different card. Refresh before creating another.")
                tid = prior[0][0]
            else:
                tid = db.create_task(conn, title=title, body=body, idempotency_key=key,
                                     created_by="user", initial_status="blocked" if lane=="blocked" else "running",
                                     triage=lane=="triage", priority=priority, assignee=assignee,
                                     skills=skills or None, parents=parents, goal_mode=goal, board=choice, **build)
                if reviewer:
                    # Same transaction: a build card never appears without the review it was given.
                    build.pop("completion_contract", None)
                    db.create_task(conn, title=("Review: " + title)[:240], body=REVIEW_BODY % title,
                                   idempotency_key="hq-bot-review:" + uid + ":" + digest, created_by="user",
                                   priority=priority, assignee=reviewer, parents=[tid], board=choice, **build)
            saved = {"id": tid, "status": db.get_task(conn, tid).status, "replayed": bool(prior)}
    # Bind the result to the state before the read. Otherwise a concurrent
    # commit between SELECT and return could authorize a change we never saw.
    token = board_revision(db, choice, path)
    if path.is_file():
        # Listing an uninitialized board must not create, migrate or repair a database.
        with contextlib.closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=4)) as conn:
            conn.row_factory = sqlite3.Row
            # Fetch one bounded page. The stable tie-breaker keeps equal-priority cards together.
            predicate = "status='archived'" if request.get("archived") else "status!='archived'"
            rows = conn.execute(f"select * from tasks where {predicate} order by priority desc,created_at asc,id limit 501 offset ?", (offset,)).fetchall()
            more = len(rows) > 500
            starts = run_starts(conn, rows[:500])
            for row in rows[:500]:
                task = db.Task.from_row(row)
                items.append({"id": task.id, "title": safe_text(task.title)[:512], "assignee": task.assignee,
                              "priority": task.priority, "status": task.status,
                              "body": safe_text(task.body)[:2200], "result": safe_text(task.result)[:1000],
                              **card_care(row, starts), **card_progress(row)})
    fallback = default_card_bot()
    return {**({"fallback": fallback} if fallback is not None else {}),
            **(card_choices(db) if request.get("choices") else {}),
            "board": choice, "instance": instance, "boards": boards, "tasks": items, "writable": writable,
            "revision": token, "saved": saved, "more": more}


def task_detail(request, op):
    import base64
    import mimetypes
    import sqlite3
    from hermes_cli import kanban_db as db
    from hermes_cli.kanban_db_connect import connect_closing
    slug, tid = request["board"], request["id"]
    require(re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", tid), "Select a card on this board.")
    require(slug in {b["slug"] for b in db.list_boards(include_archived=False)}, "Choose an active board.")
    path = db.kanban_db_path(board=slug)
    require(path.is_file() and not path.is_symlink(), "Choose a local board.")
    writable = kanban_writable(path)
    change = request.get("change")
    max_file = 25*1024*1024
    # Attachment paths come exclusively from the selected board and card.
    # Reject redirects and any stored path outside its per-card directory.
    def attachment_dir():
        return card_folder(db, slug, tid)
    archive_lanes = ("done", "blocked", "scheduled", "review", "ready", "triage", "todo")
    refused_move = ("Hermes does not allow that move from the card’s current stage. "
                    "Check what it depends on, or move it to Ready first.")

    def steady(row):
        # A running card's claim and heartbeat move on every minute, also while a change is being written.
        row = copy.copy(row)
        for field in ("last_heartbeat_at", "claim_expires"):
            if hasattr(row, field):
                object.__setattr__(row, field, None)
        return row

    def prior_lane(conn, task):
        if task.status != "archived":
            return None
        # Only restore a lane with a known origin. Older Hermes versions
        # recorded completion but no archive origin, so accept an immediately
        # preceding completion as proof as well.
        rows = conn.execute("SELECT kind, payload FROM task_events WHERE task_id=? ORDER BY id DESC LIMIT 2",
                            (tid,)).fetchall()
        if len(rows) != 2 or rows[0][0] != "archived":
            return None
        if rows[1][0] == "completed" and task.completed_at is not None:
            return "done"
        if rows[1][0] == "archive_requested":
            with contextlib.suppress(TypeError, ValueError, AttributeError):
                lane = json.loads(rows[1][1]).get("from")
                if lane in archive_lanes:
                    return lane
        return None

    def read(conn):
        task = db.get_task(conn, tid)
        require(task, "This task is no longer on the board.")
        comments = db.list_comments(conn, tid)
        runs = db.list_runs(conn, tid)
        files = db.list_attachments(conn, tid) if hasattr(db, "list_attachments") else []
        parents, children = db.parent_ids(conn, tid), db.child_ids(conn, tid)
        # Include the event sequence. Re-archiving an unchanged card must
        # invalidate the first Undo even if both writes occur in one second.
        # A working Bot's sign of life is not a change to the card.
        last = conn.execute("SELECT MAX(id) FROM task_events WHERE task_id=? AND kind != 'heartbeat'", (tid,)).fetchone()[0]
        stamps = card_file_stamps(db, slug, tid, files)
        version = hashlib.sha256(repr((board_instance(db, slug), steady(task), comments, [steady(run) for run in runs], files,
                                       parents, children, last, stamps)).encode()).hexdigest()
        return task, comments, runs, version, files, parents, children, stamps

    if change is not None:
        require(writable and op=="agentTask", "This board is read only.")
        action = change["action"]
        with connect_closing(board=slug) as raw:
            task, _, _, token, files, _, _, stamps = read(raw)
            require(change.get("revision") == token, "The task changed. Refresh before editing it.")

            def validate_locked(connection):
                require(token == read(connection)[3], "The task changed. Refresh before editing it.")
                if action == "delete" and task.status == "archived" and files:
                    connection.execute("DELETE FROM task_attachments WHERE task_id=?", (tid,))
                if action == "archive" or action == "delete" and task.status != "archived":
                    # Record the source stage atomically with Hermes' own
                    # archived event. Do not wrap its post-commit effects.
                    db._append_event(connection, tid, "archive_requested", {"from": task.status})
                if action == "restore":
                    require(prior_lane(connection, task) == change["lane"], "Review the archived task again.")
                    if change["lane"] != "done":
                        # The dashboard re-gates descendants when a parent
                        # reopens. An Undo must never terminate a live worker.
                        running = connection.execute("""
                            WITH RECURSIVE linked(id) AS (
                                SELECT child_id FROM task_links WHERE parent_id=?
                                UNION SELECT l.child_id FROM task_links l JOIN linked d ON d.id=l.parent_id
                            )
                            SELECT 1 FROM tasks JOIN linked USING(id)
                            WHERE status='running' OR claim_lock IS NOT NULL LIMIT 1
                        """, (tid,)).fetchone()
                        require(not running, "Wait for dependent workers to finish before restoring this task.")

            conn = CheckedCardWrite(raw, validate_locked)
            require((task.status=="archived" and action in ("delete", "restore")) or
                    (task.status!="archived" and (action in ("comment", "reclaim", "attach") or
                    (task.status=="running" and action in ("assign", "move", "block", "complete", "delete")) or
                    (task.status!="running" and not task.claim_lock))),
                    "This task is running or archived. Refresh after the worker finishes.")
            if action in ("comment", "block", "complete", "reclaim", "requeue"):
                text = change["text"].strip()
                require(0 < len(text) <= 16000 and not contains_secret(text),
                        "Enter a short note without credentials.")
            if action == "comment":
                ok = db.add_comment(conn, tid, "user", text)
            elif action == "reclaim":
                require(task.status=="running", "Choose a running task.")
                ok = db.reclaim_task(conn, tid, reason=text)
            elif action == "attach":
                name = change["name"]
                require(0 < len(name) <= 200 and "/" not in name and chr(92) not in name, "Select a file.")
                content = base64.b64decode(change["data"], validate=True)
                require(0 < len(content) <= max_file, "Choose a file up to 25 MB.")
                folder = attachment_dir()
                require(not folder.exists() or not any(p.is_symlink() for p in folder.iterdir()),
                        "Choose a local attachment directory.")
                ok = db.store_attachment_bytes(conn, tid, name, content, uploaded_by="user", board=slug,
                                               content_type=mimetypes.guess_type(name)[0] or "application/octet-stream")
            elif action in ("move", "requeue"):
                lane = "ready" if action=="requeue" else change.get("lane")
                require(lane in ("ready","triage","todo","review") and lane != task.status,
                        "Choose a different stage.")
                require(lane!="ready" or not db.unsatisfied_parents(conn,tid),
                        "Finish linked dependencies before moving this card to Ready.")
                require(task.status!="review" or lane!="todo", "Return a review to Ready first.")
                require(task.status!="running" or lane!="review", "Choose a different stage.")
                # Match the installed dashboard’s transitions, including re-gating
                # dependent work on reopening and restoring a review’s implementer.
                from plugins.kanban.dashboard import plugin_api as api
                if action == "requeue":
                    db.add_comment(conn, tid, "user", text)
                if lane=="review":
                    ok = db.request_review(conn, tid, summary="Review requested by user")
                else:
                    ok = api._drag_to(conn, tid, lane)
                if not ok and action == "requeue":
                    raise Refusal("Comment saved. Refresh this card before trying to requeue it.")
                require(ok, refused_move)
            elif action == "delete":
                if task.status != "archived":
                    # Only an explicit choice for this stage deletes an active card. Hermes
                    # removes archived cards alone, so it is archived first.
                    require(change.get("from") == task.status and task.status in (*archive_lanes, "running"),
                            "Archive this card before deleting it.")
                    if task.status == "running":
                        # Stop its worker first. Older Hermes versions leave it running after an archive.
                        db.reclaim_task(conn, tid, reason="Deleted by the user")
                    require(db.archive_task(conn, tid), "Hermes did not accept the task change. Refresh the task.")

                    def drop_files(connection):
                        current = db.get_task(connection, tid)
                        require(current and current.status == "archived" and not current.claim_lock,
                                "The task changed. Refresh before editing it.")
                        if files:
                            connection.execute("DELETE FROM task_attachments WHERE task_id=?", (tid,))
                    conn = CheckedCardWrite(raw, drop_files)
                require(db.delete_archived_task(conn, tid),
                        "Archive this card before deleting it." if task.status == "archived" else
                        "The card is in the archive, but Hermes could not delete it. Try again there.")
                try:
                    clean = clear_card_files(db, raw, slug, tid, files, stamps)
                except (OSError, sqlite3.Error, ValueError, NotImplementedError, AttributeError, Refusal, RuntimeError):
                    clean = False
                return {"id":tid, "status":"deleted", "filesLeft":not clean}
            elif action == "edit":
                title, body, priority = change["title"].strip(), change["body"].strip(), change["priority"]
                require(0 < len(title) <= 240 and len(body) <= 32000 and type(priority) is int
                        and -100000 < priority < 100000, "Check the task title, description and priority.")
                require(not any(contains_secret(v) for v in (task.title, task.body, title, body)),
                        "Edit sensitive task text in its original client.")
                ok = db.edit_task(conn, tid, title=title, body=body, priority=priority, board=slug)
            elif action == "assign":
                if task.status == "running":
                    # As on the iPhone, the running worker gives the card up first.
                    ok = db.reassign_task(conn, tid, change["assignee"] or None, reclaim_first=True)
                else:
                    ok = db.assign_task(conn, tid, change["assignee"] or None)
            elif action == "block":
                require(task.status != "blocked", "Choose a different stage.")
                ok = db.block_task(conn, tid, reason=text, kind="needs_input")
                require(ok, refused_move)
            elif action == "unblock":
                require(task.status in ("blocked", "scheduled"), "Choose a blocked task.")
                ok = db.unblock_task(conn, tid)
            elif action == "complete":
                require(task.status != "done", "Choose an unfinished task.")
                # Finishing a running card yourself is a deliberate override of its worker, as on the dashboard.
                force = task.status == "running" and "force" in inspect.signature(db.complete_task).parameters
                ok = db.complete_task(conn, tid, result=text, **({"force": True} if force else {}))
                require(ok, refused_move)
            elif action == "archive":
                require(task.status in archive_lanes and
                        (task.status == "done" or change.get("from") == task.status),
                        "Review this task and its dependencies before archiving it.")
                ok = db.archive_task(conn, tid)
            elif action == "restore":
                lane = change.get("lane")
                require(task.status == "archived" and not task.claim_lock and lane in archive_lanes and
                        prior_lane(raw, task) == lane, "Review the archived task and its original stage.")
                require(lane not in ("ready", "review") or not db.unsatisfied_parents(conn, tid),
                        "Finish linked dependencies before restoring this task.")
                # Use the same transition as the installed dashboard. A fresh
                # completion would replace the result and create a fake run.
                from plugins.kanban.dashboard import plugin_api as api
                ok = api._set_status_direct(conn, tid, lane)
            else:
                raise Refusal("Unknown task action.")
            require(ok, "Hermes did not accept the task change. Refresh the task.")
    with contextlib.closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=4)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("BEGIN")
        task, comments, runs, token, files, parents, children, stamps = read(conn)
        if op == "agentCardEvidence":
            file = next((f for f in files if f.id==request["file"]),None)
            require(file and file.filename==Path(file.filename).name and 0 <= file.size <= max_file,
                    "Choose an attachment up to 25 MB on this card.")
            source = Path(file.stored_path)
            missing = "This attachment is not available in the selected card’s folder."
            require(file.id in stamps and source == attachment_dir().resolve()/file.filename and
                    source.is_file() and not source.is_symlink() and source.stat().st_size == file.size, missing)
            fd = os.open(source, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0))
            with os.fdopen(fd, "rb") as stream:
                require(blob_stamp(os.fstat(fd)) == stamps[file.id], missing)
                data = stream.read(max_file+1)
                require(len(data) == file.size and blob_stamp(os.fstat(fd)) == stamps[file.id], missing)
            return {"name":file.filename,"data":base64.b64encode(data).decode("ascii")}
        if op == "agentCardEstimate":
            conn.rollback()
            require(token==request.get("revision"), "This card changed. Refresh before estimating.")
            require(not contains_secret([task.title, task.body]), "Omit credentials before estimating.")
            from plugins.kanban.dashboard import plugin_api as api
            result = api._run_estimate(task.title, task.body, task_id=tid)
            require(result.get("ok"),"Hermes could not estimate this card. Check the auxiliary model configuration.")
            return {"tokens":result["est_tokens"], "complexity":result.get("complexity") or "",
                    "model":safe_text(result.get("model"))[:120],"rationale":safe_text(result.get("rationale"))[:1200]}
        def links(ids):
            return [{"id":linked.id,"title":safe_text(linked.title)[:512],"status":linked.status,
                     "priority":linked.priority} for ident in ids if (linked:=db.get_task(conn,ident))]
        def describe(event):
            payload = event.payload if isinstance(event.payload,dict) else {}
            return safe_text(" · ".join(str(payload[k]) for k in ("author","by","assignee","reason","to","summary","filename")
                                        if isinstance(payload.get(k),str)))[:320]
        log_file = db.worker_log_path(tid,board=slug)
        log = db.read_worker_log(tid,board=slug,tail_bytes=20000) if log_file.is_file() and not log_file.is_symlink() else ""
        events = db.list_events(conn,tid)
        title, body = safe_text(task.title), safe_text(task.body)
        row = conn.execute("select * from tasks where id=?", (tid,)).fetchone()
        fallback = default_card_bot()
        return {**card_care(row, run_starts(conn, [row])),
                "problems": card_problems(conn, tid),
                "lastError": safe_text(card_field(row, "last_failure_error") or "")[:4000],
                **({"fallback": fallback} if fallback is not None else {}),
                "id": tid, "title": title[:512], "body": body[:32000], "result": safe_text(task.result)[:12000],
                "priority": task.priority, "assignee": task.assignee, "status": task.status,
                "editable": len(body) <= 32000 and len(title) <= 240 and not task.claim_lock
                and not contains_secret(task.title) and not contains_secret(task.body),
                "revision": token, "writable": writable, "log": safe_text(log),
                **card_facts(row),
                "restoreLane": prior_lane(conn, task),
                "skills": task.skills or [], "goalMode": bool(task.goal_mode),
                "parents": links(parents), "children": links(children),
                "events":[{"id":e.id, "kind":e.kind,"at":e.created_at,"detail":describe(e)} for e in events[-100:]],
                "files":[{"id":f.id,"name":safe_text(f.filename),"size":f.size,"at":f.created_at} for f in files],
                "comments": [{"id": r.id, "author": safe_text(r.author), "body": safe_text(r.body)[:12000],
                              "at": r.created_at} for r in comments[-90:]],
                "runs": [{"id": r.id, "profile": r.profile, "status": r.status, "at": r.started_at,
                          "summary": safe_text(r.summary or r.error)[:2800]} for r in runs[-50:]]}


def environment_version():
    from hermes_cli.config import get_env_path
    path = get_env_path()
    version = [revision()]
    if path.is_file():
        stat = path.stat()
        version.extend([stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns])
    return hashlib.sha256(repr(version).encode()).hexdigest()


def env_locked(key):
    from hermes_cli import config as cfg
    try:
        cfg.validate_env_var_name_for_write(key)
        return bool(cfg.env_write_refusal(key, "save"))
    except ValueError:
        return True


def check_variable(key, value=None):
    require(isinstance(key, str) and re.fullmatch("[A-Za-z_][A-Za-z0-9_]{0,159}", key)
            and not env_locked(key), "That variable is reserved or managed by Hermes.")
    if value is not None:
        from hermes_cli.web_routers.config_env import is_redacted_credential_preview
        require(isinstance(value, str) and value.strip() and len(value) <= 64000
                and not re.search(r"[\x00\r\n]", value) and not is_redacted_credential_preview(value),
                "Enter a single value. Masked previews cannot be saved.")


SEQUENCES = {"gateway.profile_routes", "fallback_providers", "delegation.fallback_providers",
             "moa.presets.default.reference_models"}
ROUTE_COLUMNS = {"name", "platform", "profile", "guild_id", "chat_id", "thread_id", "user_id",
                 "bot_profile", "enabled"}
MODEL_COLUMNS = {"provider", "model"}
SHARED_CONTAINER = "terminal.docker_shared_container_key"
LAUNCHER = "plugins.host.launcher"


def sequence_data(key, raw):
    from hermes_cli import config as cfg
    original = at(raw, key, at(cfg.DEFAULT_CONFIG, key))
    entries = [] if original is None else original
    require(isinstance(entries, list), "Use Hermes setup for this custom configuration.")
    return entries, original is None


def sequence_items(key, entries):
    # References to original entries are positional and bound to the revision.
    # Credentials, custom endpoints and provider-specific options stay in Python.
    columns = ROUTE_COLUMNS if key == "gateway.profile_routes" else MODEL_COLUMNS
    rows = []
    for item in entries:
        values = {}
        if isinstance(item, dict):
            for k in columns:
                v = item.get(k)
                if type(v) in (int, str, bool) and not contains_secret(v) and len(str(v)) <= 512:
                    values[k] = v if type(v) is bool else str(v)
        rows.append({"values": values, "extended": not isinstance(item, dict) or item != values})
    return rows


def sequence_edit(key, original, edit):
    require(edit["action"] == "list", "Review the list before saving.")
    rows = edit["entries"]
    require(isinstance(rows, list) and len(rows) <= 500, "Check the list length.")
    if edit.get("inherit"):
        require(key == "delegation.fallback_providers" and not rows, "Choose a valid fallback policy.")
        return None
    if key == "moa.presets.default.reference_models":
        require(rows, "Choose at least one reference model.")
    new, used = [], set()
    for row in rows:
        if type(row) is int:
            require(0 <= row < len(original) and row not in used, "Reload the original list and try again.")
            new.append(original[row])
            used.add(row)
            continue
        require(isinstance(row, dict), "Unexpected entry format.")
        for k, value in row.items():
            if k == "enabled":
                require(type(value) is bool, "Choose a valid route status.")
                continue
            require(isinstance(value, str) and value == value.strip() and 0 < len(value) <= 512
                    and not contains_secret(value) and not re.search(r"[\x00-\x1f]", value),
                    "Check the entry. Do not put credentials in this form.")
        if key == "gateway.profile_routes":
            from gateway.profile_routing import parse_profile_routes
            require(set(row) <= ROUTE_COLUMNS and re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,75}", row.get("platform", ""))
                    and len(parse_profile_routes([row])) == 1,
                    "Choose a messaging platform and a valid destination profile.")
        else:
            require(set(row) == MODEL_COLUMNS and re.fullmatch(r"[\w][\w.:-]{0,150}", row["provider"])
                    and "://" not in row["model"] and not row["model"].startswith("-"),
                    "Choose a provider ID and a model ID. For a custom URL, use model setup.")
        new.append(row)
    if key in {"fallback_providers", "delegation.fallback_providers"} and new:
        from hermes_cli.fallback_config import get_fallback_chain
        require(len(get_fallback_chain({"fallback_providers": new})) == len(new),
                "Hermes could not use every route. Check the providers, models and duplicate entries.")
    return new


def advanced(request):
    from hermes_cli import config as cfg
    from hermes_cli.config_backend import get_config_backend
    from hermes_cli.config_secret_refs import config_path_api_key_env, config_set_secret_value, refs_supported
    from hermes_cli.web_server_config import _schema_with_dynamic_provider_options
    key = request["key"]
    is_key = bool(re.fullmatch(r"(?:auxiliary\.[a-z0-9_]+|delegation)\.api_key", key))
    require((key in SEQUENCES or key in (LAUNCHER, SHARED_CONTAINER) or is_key)
            and key in _schema_with_dynamic_provider_options(), "Choose a supported advanced setting.")
    token = environment_version()
    config_token = revision()
    path = cfg.get_config_path()
    raw = cfg.require_readable_config_before_write()
    managed = bool(cfg.is_managed() or cfg.managed_scope.is_key_managed(key)
                   or get_config_backend().locked(path.parent, key) or path.is_symlink())
    result = {"present": bool(at(raw, key)), "revision": token}
    if is_key:
        env_name = config_path_api_key_env(key.split("."), raw)
        require(env_name and refs_supported(), "This installation does not support local key references.")
        shared = cfg.get_env_path().is_symlink()
        result.update(variable=env_name, shared=shared)
        managed = managed or shared or env_locked(env_name)
    if key in SEQUENCES:
        entries, inherited = sequence_data(key, raw)
        result.update(entries=sequence_items(key, entries), inherited=inherited)
        if key == "fallback_providers" and raw.get("fallback_model"):
            result["legacy"] = True
            managed = True
    result["managed"] = managed
    stale = "This profile changed. Reload before saving."
    require(token == environment_version(), stale)
    edit = request.get("edit")
    if edit is None:
        return result
    require(not managed and edit.get("confirm") == key, "Review this setting in its original profile.")
    require(edit.get("revision") == token, stale)
    raw = cfg.require_writable_config(path)
    if key in SEQUENCES:
        value = sequence_edit(key, entries, edit)
    elif edit.get("action") == "reset":
        value = [] if key == LAUNCHER else ""
    else:
        value = edit.get("value")
        require(edit.get("action") == "replace" and isinstance(value, str) and 0 < len(value) <= 64000,
                "Enter a new value.")
        if is_key:
            value = value.strip()
            require(value and "${" not in value, "Enter the new key, without an environment reference.")
            check_variable(env_name, value)
            require(token == environment_version(), stale)
            try:
                value = config_set_secret_value(key, value, raw)
            except (Exception, SystemExit):
                raise Refusal("Hermes declined this key. Check the profile and provider restrictions.")
            require(value == "${" + env_name + "}" and cfg.load_env().get(env_name) == edit["value"].strip(),
                    "Hermes could not verify the key. Check Keys & environment before trying again.")
        elif key == SHARED_CONTAINER:
            require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,126}", value),
                    "Use letters, digits, dots, underscores and dashes, starting with a letter or digit.")
        elif key == LAUNCHER:
            try:
                value = json.loads(value)
            except ValueError:
                raise Refusal("Use a JSON list of launcher arguments.")
            require(isinstance(value, list) and 0 < len(value) <= 128 and all(
                isinstance(v, str) and v and not re.search(r"[\x00\r\n]", v)
                and not contains_secret(v) for v in value) and not value[0].startswith("-"),
                "Enter the launcher and arguments as a JSON list of strings without secrets.")
    patch = {}
    assign(patch, key, value)
    save_patch(raw, patch, config_token)
    saved = cfg.require_readable_config_before_write()
    require(at(saved, key, at(cfg.DEFAULT_CONFIG, key)) == value,
            "Hermes returned a different value. Reload and check this setting.")
    return advanced({"key": key})


def environment(request):
    from hermes_cli import config as cfg
    from hermes_cli.web_routers.config_env import _get_env_vars_sync, _channel_managed_env_keys
    from hermes_cli.credential_lifecycle import save_provider_env_credential, remove_provider_env_credential
    rev = environment_version()
    rows = _get_env_vars_sync()
    edit = request.get("edit")
    shared = cfg.get_env_path().is_symlink()
    if edit is not None:
        key = edit["key"]
        require(not shared, "Open the original profile to edit its shared environment.")
        require(edit.get("revision") == rev == environment_version(),
                "The profile changed. Refresh before editing this key.")
        require(key not in _channel_managed_env_keys() and not rows.get(key, {}).get("channel_managed"),
                "Open Channels to edit this setting.")
        cfg.require_readable_config_before_write()
        check_variable(key)
        if edit.get("action") == "save":
            value = edit["value"]
            check_variable(key, value)
            save_provider_env_credential(key, value.strip())
            require(cfg.load_env().get(key) == value.strip(),
                    "Hermes could not verify the saved key. Refresh before trying again.")
        elif edit.get("action") == "remove":
            require(edit.get("confirm") == key and rows.get(key, {}).get("is_set"), "Confirm which key to remove.")
            result = remove_provider_env_credential(key)
            require(result.get("found") and not cfg.load_env().get(key), "Hermes could not verify key removal.")
        else:
            raise Refusal("Unsupported key change.")
        return environment({})
    fields = []
    for key, row in rows.items():
        if not re.fullmatch("[A-Za-z_][A-Za-z0-9_]{0,159}", key):
            continue
        fields.append({"key": key, "label": safe_text(row.get("provider_label"))[:100],
                       "category": str(row.get("category") or "other")[:45],
                       "description": safe_text(row.get("description"))[:500],
                       "present": bool(row.get("is_set")), "password": bool(row.get("is_password")),
                       "advanced": bool(row.get("advanced")), "channel": bool(row.get("channel_managed")),
                       "managed": shared or env_locked(key)})
        provider = str(row.get("provider") or "")
        if re.fullmatch("(?i)[a-z0-9][a-z0-9._:-]{0,99}", provider):
            fields[-1]["provider"] = provider
        page = str(row.get("url") or "").strip()
        if re.fullmatch(r"https://[^\s@\\]{1,2000}", page):
            fields[-1]["url"] = page
    # No values, length, suffix, preview or environment resolution ever leave this helper.
    return {"fields": fields, "revision": rev, "shared": shared}


def web_page(value):
    from urllib.parse import urlsplit
    text = str(value or "").strip()
    try:
        url = urlsplit(text)
    except ValueError:
        return None
    return text if url.scheme in ("https", "http") and url.hostname and not (url.username or url.password) and len(text) <= 2048 else None


def channels(request):
    from hermes_cli import config as cfg
    from hermes_cli.web_routers.messaging import get_messaging_platforms, update_messaging_platform
    from hermes_cli.web_models import MessagingPlatformUpdate
    rev = environment_version()
    data = asyncio.run(get_messaging_platforms())
    require(Path(data["env_path"]).resolve() == cfg.get_env_path().resolve(), "Unexpected channel profile.")
    items = []
    for row in data["platforms"]:
        fields = [{"key": f["key"], "label": safe_text(f["prompt"])[:180], "present": bool(f["is_set"]),
                   "description": safe_text(f.get("description") or f.get("help"))[:600],
                   "password": bool(f["is_password"]), "required": bool(f["required"]),
                   "advanced": bool(f["advanced"]), "locked": env_locked(f["key"])} for f in row["env_vars"]]
        items.append({"id": row["id"], "name": safe_text(row["name"]), "state": str(row.get("state") or "unknown"),
                      "description": safe_text(row["description"])[:380], "enabled": bool(row["enabled"]),
                      "configured": bool(row["configured"]), "shared": bool(row.get("relay_exclusive")),
                      "managed": cfg.is_managed() or cfg.get_env_path().is_symlink(), "fields": fields,
                      "guide": web_page(row.get("docs_url"))})
    edit = request.get("edit")
    if edit is not None:
        platform = next((p for p in items if p["id"] == edit["id"]), None)
        require(platform and not platform["shared"] and not platform["managed"],
                "This platform is managed outside this Bot.")
        require(edit.get("confirm") == platform["id"], "Confirm the channel before applying changes.")
        changes, remove, enabled = edit.get("changes", {}), edit.get("remove", []), edit.get("enabled")
        require((enabled is None or type(enabled) is bool) and isinstance(changes, dict)
                and isinstance(remove, list) and (changes or remove or enabled is not None),
                "Choose a channel change.")
        available = {f["key"] for f in platform["fields"] if not f["locked"]}
        require(set(changes).isdisjoint(remove) and set(changes).union(remove) <= available,
                "Check the selected channel fields.")
        for key, value in changes.items():
            check_variable(key, value)
        if enabled:
            require(all((f["present"] and f["key"] not in remove) or f["key"] in changes
                        for f in platform["fields"] if f["required"]), "Complete the required fields before enabling.")
        require(edit.get("revision") == rev == environment_version(), "The profile changed. Refresh Channels first.")
        cfg.require_readable_config_before_write()
        body = MessagingPlatformUpdate(enabled=enabled, env=changes, clear_env=remove)
        try:
            result = asyncio.run(update_messaging_platform(platform["id"], body))
        except Exception:
            raise Refusal("Hermes could not apply the channel settings. Refresh and check credentials, formats and access.")
        require(result.get("ok"), "Hermes could not verify this channel change.")
        updated = channels({})
        live = result.get("live") or {}
        updated["applied"] = bool(live.get("applied", result.get("hot_served")))
        if live.get("applied") is False:
            updated["restartDetail"] = safe_text(live.get("detail")).strip()[:300]
        updated["needsCredentials"] = str(live.get("state", "")).strip().lower() == "not_configured"
        return updated
    optional = [{"name": row["name"], "title": safe_text(row.get("title")),
                 "summary": safe_text(row.get("summary"))[:400], "blocked": bool(row.get("blocked")),
                 "reason": safe_text(row.get("blocked_reason"))[:500], "command": " ".join(safe_text(row.get("install_command")).split()) if len(str(row.get("install_command") or "")) <= 500 else ""}
                for row in data.get("available", [])]
    return {"items": items, "revision": rev, "optional": optional}


def test_delivery(request):
    catalog = channels({})
    platform, recipient = request.get("platform"), request.get("recipient")
    selected = next((p for p in catalog["items"] if p["id"] == platform), None)
    require(selected and selected["configured"] and selected["enabled"]
            and not (selected["shared"] or selected["managed"])
            and platform not in ("webhook", "api_server", "cli", "local")
            and re.fullmatch(r"[a-z0-9_-]{1,80}", platform)
            and isinstance(recipient, str) and re.fullmatch(r"[-+A-Za-z0-9_@.!:#]{1,160}", recipient)
            and not contains_secret(recipient), "Choose an enabled channel and enter the exact recipient ID.")
    stale = "This channel changed. Refresh Channels and review the test again."
    require(request.get("revision") == catalog["revision"] == environment_version(), stale)
    message = "HQ Bot delivery test. No reply needed."
    try:
        from hermes_cli.send_cmd import _load_hermes_env
        from gateway.outbound.send import _resolve_tool_target, send_message_tool
        _load_hermes_env()
        target = platform + ":" + recipient
        resolved, chat, thread, error = _resolve_tool_target(target)
    except Exception:
        raise Refusal("This Hermes installation could not prepare a channel test.")
    require(not error and resolved == platform and str(chat or "") == recipient and thread is None,
            "Enter the exact chat or recipient ID. Aliases and threads are not supported for tests.")
    if not request.get("ticket"):
        return {"message": message}
    require(environment_version() == catalog["revision"], stale)
    uncertain = "Delivery was not confirmed. Check the destination before trying again."
    try:
        result = json.loads(send_message_tool({"action": "send", "target": target, "message": message}))
        require(isinstance(result, dict) and result.get("success") is True and not result.get("skipped")
                and not result.get("error"), uncertain)
    except Exception:
        raise Refusal(uncertain)
    return {"message": "Channel accepted the test message. Check the destination for delivery."}


def analytics(request):
    from hermes_cli.web_routers.analytics import _get_usage_analytics, _session_db_path_for_profile
    from datetime import date, timedelta
    days = request.get("days", 7)
    require(days in (7, 30, 90, 365), "Choose a reporting period.")
    # Hermes reads its persistence backend in read-only mode. An unused profile
    # has no history yet and opening this page must not initialize it.
    path = _session_db_path_for_profile(None)
    from hermes_cli.config_backend import supports_file_tooling
    raw = {} if supports_file_tooling() and path is not None and not Path(path).exists() else _get_usage_analytics(days)

    def number(value):
        return value if type(value) in (float, int) and math.isfinite(value) else 0

    def metrics(row, prefix=""):
        return {name: number(row.get(prefix + (short if prefix else key))) for name, key, short in (
            ("sessions", "sessions", "sessions"), ("calls", "api_calls", "api_calls"),
            ("input", "input_tokens", "input"), ("output", "output_tokens", "output"),
            ("cached", "cache_read_tokens", "cache_read"), ("reasoning", "reasoning_tokens", "reasoning"),
            ("estimate", "estimated_cost", "estimated_cost"), ("actual", "actual_cost", "actual_cost"),
        )}

    last = date.today()
    dates = {row["day"]: row for row in raw.get("daily", [])}
    daily = []
    for offset in range(days, -1, -1):
        label = str(last - timedelta(days=offset))
        daily.append(dict(day=label, **metrics(dates.get(label, {}))))

    def counts(rows, name, key):
        return [{"name": safe_text(row.get(name, ""))[:180], "count": number(row.get(key))} for row in rows[:500]]

    return {
        "days": days, "total": metrics(raw.get("totals", {}), "total_"), "daily": daily,
        "models": [dict(name=safe_text(r.get("model"))[:180], **metrics(r)) for r in raw.get("by_model", [])[:500]],
        "tasks": [dict(name=safe_text(r.get("task"))[:180], **metrics(r)) for r in raw.get("by_task", [])[:500]],
        "tools": counts(raw.get("tools", []), "tool", "count"),
        "skills": counts(raw.get("skills", {}).get("top_skills", []), "skill", "total_count"),
    }


def logs(request):
    from hermes_cli.logs import LOG_FILES
    from hermes_cli.web_routers.status import get_logs
    from hermes_constants import get_hermes_home
    from hermes_logging import COMPONENT_PREFIXES
    file = request.get("file", "agent")
    level = request.get("level", "ALL")
    component = request.get("component", "all")
    limit = request.get("limit", 100)
    require(file in LOG_FILES and level in ("ALL", "DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL")
            and (component == "all" or component in COMPONENT_PREFIXES) and limit in (50, 100, 250, 500),
            "Choose a supported log, filter and line count.")
    folder = get_hermes_home() / "logs"
    path = folder / LOG_FILES[file]
    require(not folder.is_symlink() and not path.is_symlink() and (not path.exists() or path.is_file()),
            "This log is shared or unavailable. View it from the original profile.")
    data = asyncio.run(get_logs(file=file, level=level, component=component, lines=limit))
    return {"files": list(LOG_FILES), "components": sorted(COMPONENT_PREFIXES),
            "lines": [safe_text(line[:2300]).rstrip("\r\n") for line in data["lines"][-limit:]]}


def pairing(request):
    from gateway.pairing import _default_pairing_dir
    from hermes_cli.web_routers.ops import list_pairing, approve_pairing, revoke_pairing
    from hermes_cli.web_models import PairingApprove, PairingRevoke
    from hermes_cli.config import get_env_path, is_managed
    from hermes_constants import get_hermes_home
    folder = _default_pairing_dir()
    require(folder.resolve().is_relative_to(get_hermes_home().resolve()) and not folder.is_symlink()
            and not any(path.is_symlink() for path in folder.glob("*.json")), "Use the owner of this pairing store.")
    data = asyncio.run(list_pairing())
    rows = []
    for group in ("pending", "approved"):
        for item in data[group]:
            platform, uid = item.get("platform"), str(item.get("user_id", ""))
            if not (platform and uid and re.fullmatch(r"[a-z0-9_-]+", platform)):
                continue
            visible_id = safe_text(uid)
            if visible_id != uid or len(uid) > 180 or not uid.isprintable():
                continue
            token = hashlib.sha256(repr((str(folder), platform, uid, group, item.get("request_id"), item.get("approved_at"),
                                         item.get("user_name"))).encode()).hexdigest()
            rows.append(({"id": token, "platform": platform, "name": safe_text(item.get("user_name"))[:180],
                          "user": safe_text(uid)[:180], "pending": group == "pending",
                          "actionable": group == "approved" or bool(item.get("request_id")),
                          "age": item.get("age_minutes"), "at": item.get("approved_at")}, item))
    locked = is_managed() or get_env_path().is_symlink()
    edit = request.get("edit")
    if edit:
        require(not locked, "Change access from the original, unmanaged profile.")
        match = next((pair for pair in rows if pair[0]["id"] == edit.get("id")), None)
        require(match and match[0]["actionable"] and edit.get("confirm") == match[0]["user"],
                "The pairing request changed. Refresh and review the user again.")
        row, item = match
        if edit.get("action") == "approve" and row["pending"]:
            result = asyncio.run(approve_pairing(PairingApprove(platform=row["platform"], request_id=item["request_id"])))
        elif edit.get("action") == "revoke" and not row["pending"]:
            result = asyncio.run(revoke_pairing(PairingRevoke(platform=row["platform"], user_id=str(item["user_id"]))))
        else:
            raise Refusal("Choose a current request or an approved user.")
        require(result.get("ok"), "Hermes did not confirm the pairing change.")
        updated = pairing({})
        approved = any(not p["pending"] and p["user"] == row["user"] and p["platform"] == row["platform"]
                       for p in updated["items"])
        require(approved == row["pending"] and not any(p["id"] == row["id"] for p in updated["items"]),
                "Could not verify the pairing change. Refresh the account list before trying again.")
        return updated
    return {"items": [row for row, _ in rows], "locked": locked}


def webhooks(request):
    import time
    from hermes_cli import config as cfg, webhook as wh
    from hermes_cli.web_routers.ops import list_webhooks
    path = wh._subscriptions_path()
    require(not path.is_symlink(), "Open these webhooks from their original profile.")
    if path.is_file():
        try:
            require(isinstance(json.loads(path.read_text(encoding="utf-8-sig")), dict), "Check the webhook configuration.")
        except (OSError, ValueError):
            raise Refusal("Hermes could not read this webhook store. No edits were applied.")
    rows = wh._load_subscriptions()
    require(all(isinstance(item, dict) for item in rows.values()), "Check the webhook configuration.")
    version = hashlib.sha256(repr((environment_version(), rows)).encode()).hexdigest()
    locked = cfg.is_managed() or cfg.managed_scope.is_key_managed("platforms.webhook")
    edit = request.get("edit")
    if edit:
        stale = "A webhook or profile setting changed. Refresh before editing it."
        require(not locked and edit.get("revision") == version, stale)
        name, action = edit["name"], edit["action"]
        restart = False
        require(re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,99}", name) and edit.get("confirm") == name,
                "Review the webhook name before continuing.")
        if action == "receiver":
            require(name == "webhooks" and not wh._is_webhook_enabled(), stale)
            require(all(not row.get("enabled", True) or row.get("secret") for row in rows.values()),
                    "Review unsigned webhooks before enabling the receiver.")
            catalog = channels({})
            platform = next((p for p in catalog["items"] if p["id"] == "webhook"), None)
            require(platform and any(f["key"] == "WEBHOOK_ENABLED" for f in platform["fields"]), stale)
            require(version == hashlib.sha256(repr((environment_version(), wh._load_subscriptions())).encode()).hexdigest(), stale)
            saved = channels({"edit": {"id": "webhook", "confirm": "webhook", "revision": catalog["revision"],
                                       "enabled": True, "changes": {"WEBHOOK_ENABLED": "true"}, "remove": []}})
            restart = not saved.get("applied")
            require(wh._is_webhook_enabled(), "Check the webhook receiver and restart status before trying again.")
        elif action == "create":
            require(wh._is_webhook_enabled(), "Enable the webhook platform in Channels first.")
            require(name not in rows, "Choose an unused webhook name.")
            secret = edit["secret"].strip()
            prompt, events, signature = edit["prompt"].strip(), edit["events"], edit["signature"]
            require(0 < len(secret) <= 4096 and not re.search(r"[\x00-\x1f]", secret), "Enter a webhook signing secret.")
            require(signature in ("generic", "github", "gitlab", "linear")
                    and len(prompt) <= 16000 and not contains_secret(prompt)
                    and isinstance(events, list) and len(events) < 200
                    and all(isinstance(e, str) and e and len(e) <= 160 and not contains_secret(e) for e in events),
                    "Check the signature format, prompt, and event names.")
            target = edit.get("deliver", "log")
            destination = edit.get("destination", "")
            skills = edit.get("skills", [])
            direct = edit.get("direct", False)
            description = edit.get("description", "").strip()
            require(len(description) <= 300 and not contains_secret(description), "Check the webhook description.")
            require(target in ("log", "telegram", "discord", "slack", "email", "github_comment", "signal",
                               "sms", "whatsapp", "matrix", "mattermost", "bluebubbles", "qqbot")
                    and (target == "log" or getattr(wh, "_is_known_delivery_target", lambda _: False)(target)),
                    "Choose a delivery platform supported by this Hermes version.")
            require(type(direct) is bool and (not direct or (target != "log" and not skills and prompt)),
                    "Enter a message template and a destination for direct delivery. Disable skills first.")
            require(isinstance(destination, str) and not contains_secret(destination)
                    and len(destination) <= 160, "Enter the exact webhook destination.")
            extra = {}
            if target == "github_comment":
                project = re.fullmatch(r"([A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100})#([1-9][0-9]{0,9})", destination)
                require(project and project[1].split("/")[1] not in (".", ".."), "Enter owner/repo#number for GitHub.")
                extra = {"repo": project[1], "pr_number": project[2]}
            elif target == "log":
                require(not destination, "Log delivery has no destination.")
            else:
                pattern = (r"[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,63}" if target == "email"
                           else r"[-+A-Za-z0-9_@.!:#]{1,160}")
                require(re.fullmatch(pattern, destination), "Enter the exact chat, channel ID or email address.")
                extra = {"chat_id": destination}
            require(isinstance(skills, list) and len(skills) <= 20 and all(
                isinstance(skill, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}", skill)
                and not contains_secret(skill) for skill in skills), "Check the skill names.")
            # A new route starts disabled. Enabling it is a separate review, and
            # creating a webhook here never starts a listener or delivers a message.
            route = {"enabled": False, "secret": secret, "signature": signature, "events": events,
                     "prompt": prompt, "deliver": target, "skills": skills, "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
            if extra:
                route["deliver_extra"] = extra
            if description:
                route["description"] = description
            if direct:
                route["deliver_only"] = True
            wh._replace_subscription(name, route, wh._MISSING_SUBSCRIPTION)
        elif action in ("enable", "disable", "remove"):
            require(name in rows, stale)
            def mutate(latest):
                require(latest.get(name) == rows[name], stale)
                if action == "remove":
                    del latest[name]
                else:
                    latest[name]["enabled"] = action == "enable"
            wh._mutate_subscriptions(mutate)
        else:
            raise Refusal("Unsupported webhook action.")
        return {**webhooks({}), "restart": restart}
    catalog = asyncio.run(list_webhooks())
    items = []
    for row in catalog.get("subscriptions", []):
        name = row["name"]
        stored = rows.get(name, {})
        extra = stored.get("deliver_extra")
        skills = stored.get("skills")
        extra = extra if isinstance(extra, dict) else {}
        destination = extra.get("chat_id")
        if stored.get("deliver") == "github_comment" and extra.get("repo"):
            destination = str(extra["repo"]) + "#" + str(extra.get("pr_number", ""))
        items.append({"destination": safe_text(destination)[:160], "direct": bool(stored.get("deliver_only")),
                      "skills": [safe_text(skill)[:100] for skill in skills[:20] if isinstance(skill, str)] if isinstance(skills, list) else [],
                      "name": safe_text(name)[:100], "url": safe_text(wh._route_url(name, rows.get(name, {})))[:500],
                      "description": safe_text(row.get("description"))[:300],
                      "signed": bool(row.get("secret_set")), "signature": safe_text(row.get("signature"))[:32],
                      "enabled": bool(row.get("enabled")), "deliver": safe_text(row.get("deliver"))[:80],
                      "events": [safe_text(e)[:160] for e in row["events"][:200]]})
    return {"enabled": bool(catalog["enabled"]), "locked": bool(locked), "revision": version, "items": items}


# The installed Store retains unknown fields in its source JSON when another
# client rolls a task. Keep one confirmed occurrence there, in the same write
# as the schedule. A bare offset cannot identify a time zone on another host.
RECURRENCE = "hq_recurrence"
REPEAT_DUE = "repeats: due "


def recurrence_clock(due, zone):
    from datetime import datetime
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
    if not (isinstance(due, str) and "T" in due and isinstance(zone, str) and 0 < len(zone) <= 100
            and zone not in ("localtime", "posixrules")):
        return None
    try:
        moment = datetime.fromisoformat(due)
        local = ZoneInfo(zone)
        if moment.tzinfo and moment.astimezone(local).replace(tzinfo=None) == moment.replace(tzinfo=None):
            return moment, local
    except (ValueError, ZoneInfoNotFoundError, OverflowError, OSError):
        pass
    return None


def local_recurrence(previous, following, zone):
    """Correct only an unchanged wall time and offset on a later calendar date."""
    from datetime import datetime
    clock = recurrence_clock(previous, zone)
    if not clock or not isinstance(following, str):
        return following
    old, local = clock
    try:
        new = datetime.fromisoformat(following)
        if (new.time() != old.time() or new.date() <= old.date() or new.utcoffset() != old.utcoffset()
                or new.astimezone(local).replace(tzinfo=None) == new.replace(tzinfo=None)):
            return following
        # Either valid occurrence of a repeated hour passed the check above.
        # For a skipped hour use the pre-jump offset. Keep the nominal clock
        # in the ISO value so the following day returns to the usual time.
        return new.replace(tzinfo=local, fold=0).isoformat()
    except (ValueError, OverflowError):
        return following


def recurrence_anchor(due, repeat, zone, rev):
    if repeat and type(rev) is int and rev > 0 and recurrence_clock(due, zone):
        return {"due": due, "repeat": repeat, "zone": zone, "rev": rev}


def repeat_entries(task):
    """Only generated lines paired with a completion by the same author at the same instant."""
    log = task.get("log")
    if not isinstance(log, list):
        return []
    # The Store appends the generated line after all notes, even if a
    # note in the same write happens to contain identical text.
    lines, entries = {}, []
    for entry in reversed(log):
        if not isinstance(entry, dict):
            continue
        at, by, text = entry.get("at"), entry.get("by"), entry.get("text")
        if not all(isinstance(value, str) and value for value in (at, by, text)):
            continue
        if text.startswith(REPEAT_DUE):
            lines.setdefault((at, by), entry)
        elif text == "Done" and (at, by) in lines:
            entries.append(lines.pop((at, by)))
    return entries[::-1]


def intended_day(task, addon):
    """The day a monthly or yearly task goes back to after a short month. Add-ons before 0.9.115 have no such rule."""
    import inspect
    try:
        if "day" not in inspect.signature(addon.roll_forward).parameters:
            return {}
        return {"day": task.get("repeat_day") or int(task["due"][8:10])}
    except (ValueError, TypeError, KeyError):
        return {}


def recorded_roll(task, anchor, addon):
    """A later explicit edit can leave the original source and activity log intact."""
    forward = getattr(addon, "roll_forward", None)
    entries = repeat_entries(task)
    due = task.get("due")
    if (not callable(forward) or task.get("status") == "done" or not entries
            or entries[-1]["text"] != REPEAT_DUE + str(due)):
        return False
    day = intended_day(task, addon)
    # A reschedule followed by another completion must not revive the old
    # zone. Check the add-on's own calendar steps, including short months.
    try:
        first = forward(anchor["due"], anchor["repeat"], **day)
        for entry in reversed(entries[:-1]):
            if due == first:
                return True
            previous = entry["text"][len(REPEAT_DUE):]
            if forward(previous, anchor["repeat"], **day) != due:
                return False
            due = previous
        if due == first:
            return True
        # A full activity window can hide either rolls or an explicit move.
        # Accept the missing prefix only if the revisions fit an unbroken
        # series exactly. Never repair a schedule from the most recent line alone.
        if len(task["log"]) != getattr(addon, "LOG_CAP", None) or len(entries) < 2:
            return False
        # A Bot's note is a revision too. Count the observed writes since
        # the first intact completion, grouping lines from the same write.
        visible = task["log"][task["log"].index(entries[0]):]
        writes = {(e.get("at"), e.get("by")) for e in visible if isinstance(e, dict)}
        missing = task["rev"] - anchor["rev"] - max(len(writes), len(entries))
        # A corrupt revision must not force an unbounded replay on every reminder scan.
        if not 0 <= missing <= 10000:
            return False
        for _ in range(missing):
            if first >= due:
                return False
            first = forward(first, anchor["repeat"], **day)
        return due == first
    except (ValueError, TypeError, OverflowError):
        return False


def saved_recurrence(task, addon):
    source = task.get("source")
    stored = source.get(RECURRENCE) if isinstance(source, dict) else None
    if (not isinstance(stored, dict) or task.get("who") not in ("me", "together")
            or task.get("repeat") != stored.get("repeat")):
        return None
    anchor = recurrence_anchor(stored.get("due"), task.get("repeat"), stored.get("zone"), stored.get("rev"))
    if not anchor or type(task.get("rev")) is not int or anchor["rev"] > task["rev"]:
        return None
    if task.get("due") == anchor["due"] or recorded_roll(task, anchor, addon):
        return anchor


def apply_recurrence(task, anchor):
    """Correct the occurrence and its generated line in the detached row."""
    due = task.get("due")
    if anchor and due != anchor["due"]:
        fixed = local_recurrence(anchor["due"], due, anchor["zone"])
        if fixed != due:
            task["due"] = fixed
            entries = repeat_entries(task)
            if entries and entries[-1]["text"] == REPEAT_DUE + due:
                entries[-1]["text"] = REPEAT_DUE + fixed
    return task


def shared_tasks(request, home, op):
    """Use the same Store and revision checks as the local HQ add-on's task routes."""
    import importlib.util
    name = "hermes-hq-push"
    module = home / "plugins" / name / "tasks.py"
    require(request["profile"] == "default" and module.is_file() and module.resolve() == module,
            "Tasks needs the Hermes HQ push add-on in the primary Hermes installation.")
    spec = importlib.util.spec_from_file_location("hermes_hq_tasks", module)
    tasks = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = tasks
    spec.loader.exec_module(tasks)
    require(hasattr(tasks, "Store") and hasattr(tasks.Store, "update_route"),
            "Update the Hermes HQ push add-on to use Tasks.")

    def displayed_task(task):
        return apply_recurrence(task, saved_recurrence(task, tasks))

    # A short-lived desktop read must not claim the gateway's background title queue.
    class DesktopStore(tasks.Store):
        document_guard = None
        check_settings = False

        def _merge(self, task, patch, *args, **kwargs):
            # Only materialize a legacy rollover inside the Store's existing
            # revision-checked schedule write. A supplied due always wins.
            completing = patch.get("status") == "done"
            if not (completing or "due" in patch or "repeat" in patch or patch.get("who") == "bot"):
                return super()._merge(task, patch, *args, **kwargs)
            saved = None if "due" in patch else saved_recurrence(task, tasks)
            if saved:
                apply_recurrence(task, saved)
            updated = super()._merge(task, patch, *args, **kwargs)
            repeat = updated.get("repeat") if updated.get("who") in ("me", "together") else None
            zone = saved["zone"] if saved else request.get("timezone")
            rev = task["rev"] if completing else updated["rev"]
            anchor = recurrence_anchor(patch.get("due", task.get("due")), repeat, zone, rev)
            if not anchor and saved and repeat == saved["repeat"]:
                anchor = saved  # the current occurrence can be in a spring gap
            if anchor and completing and updated.get("status") == "open":
                apply_recurrence(updated, anchor)
                anchor = recurrence_anchor(updated.get("due"), repeat, zone, updated["rev"]) or anchor
            source = updated.get("source")
            if isinstance(source, dict):
                updated["source"] = dict(source)
                if anchor:
                    updated["source"][RECURRENCE] = anchor
                else:
                    updated["source"].pop(RECURRENCE, None)
            return updated

        def _write_db(self):
            db = super()._write_db()
            if self.check_settings:
                try:
                    # Verify the switch inside the same transaction as the write.
                    # An offer's kind comes from storage, never from a stale card.
                    require(db.in_transaction, "Update the HQ push add-on before editing tasks.")
                    row = db.execute("select value from meta where key='settings'").fetchone()
                    settings = json.loads(row[0]) if row else {}
                    require(settings.get("enabled") is not False, "Turn on Tasks in Hermes HQ before editing.")
                    if op == "taskChatLink" and personal:
                        # The list may have changed while the empty chat was being created.
                        section = task.get("section")
                        sections = self._read_sections(db) if section else []
                        watcher = next((s.get("bot") for s in sections if s["id"] == section), None)
                        require(watcher == request.get("watcher"),
                                "The Bot watching this list changed. Refresh Tasks and review it again.")
                    if settings.get("goals") is False:
                        goal = kind in ("goal", "goalAnswer")
                        if kind == "offer":
                            offer = next((item for item in self._read_offers(db) if item.get("id") == change["id"]), None)
                            goal = not offer or offer.get("kind", "list") != "list"
                        require(not goal, "Enable Goals in Task settings first.")
                    if kind == "idea":
                        require(settings.get("ideas", False), "Enable Suggestions in Task settings first.")
                except Exception:
                    db.close()
                    raise
            # attach/detach have no rev parameter. Check the exact row under
            # the add-on's BEGIN IMMEDIATE, before its first write or unlink.
            if self.document_guard:
                try:
                    task_id, rev = self.document_guard
                    row = db.execute("select rev,status from tasks where id=?", (task_id,)).fetchone()
                    require(db.in_transaction and row and row[0] == rev and row[1] != "done",
                            "This task changed in HQ. Refresh and review it first.")
                except Exception:
                    db.close()
                    raise
            return db

        def _schedule_title_work(self):
            pass

    override = os.getenv("HERMES_HQ_PUSH_DATA_DIR", os.getenv("DISPATCH_PUSH_DATA_DIR"))
    folder = Path(override) if override else home / "plugin-data" / name
    require(folder.is_absolute(), "Check the Hermes HQ data directory.")
    if op == "taskReminders":
        # Passive checks must never create or migrate a database. Only project
        # the fields needed for scheduling, honoring notification privacy.
        import sqlite3
        file = folder / "tasks.db"
        if not file.is_file():
            return []
        with contextlib.closing(sqlite3.connect(file.as_uri()+"?mode=ro", uri=True)) as db:
            row = db.execute("select value from meta where key='settings'").fetchone()
            if row and json.loads(row[0]).get("enabled") is False:
                return []
            db.row_factory = sqlite3.Row
            rows = db.execute("select id,case when ? then title else '' end as title,due,alert,who,status,repeat,rev,"
                              " case when repeat is not null then source end as source,"
                              " case when repeat is not null and instr(source, ?) then log end as log"
                              " from tasks where due is not null and who!='bot' and status!='done' order by due asc",
                              (request["previews"], RECURRENCE))
            reminders = []
            for row in rows:
                task = dict(row)
                if task["log"]:
                    with contextlib.suppress(ValueError, TypeError):
                        task["source"] = json.loads(task["source"])
                        task["log"] = json.loads(task["log"])
                        displayed_task(task)
                reminders.append({key: task[key] for key in ("id", "title", "due", "alert")})
            return reminders
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    store = DesktopStore(folder / "tasks.db")
    def supported(part):
        path = module.with_name(part + ".py")
        return path.is_file() and path.resolve() == path

    def companion(part):
        require(supported(part), "Update the HQ push add-on to use this feature.")
        key = "hermes_hq_" + part
        if key not in sys.modules:
            addon = importlib.util.spec_from_file_location(key, module.with_name(part + ".py"))
            loaded = importlib.util.module_from_spec(addon)
            sys.modules[key] = loaded
            addon.loader.exec_module(loaded)
        return sys.modules[key]

    teams = all(supported(key) for key in ("goals", "ideas", "task_page"))

    # Jobs are a secondary effect of a committed change. If a Bot was
    # removed or scheduling is unavailable, never suggest retrying a write.
    warnings = []
    def reschedule(work):
        try:
            work()
        except Exception:
            warnings.append("Changes saved. Check the affected Bot’s schedule in Jobs.")

    def snapshot(warning=None):
        warning = warning or next(iter(warnings), None)
        result = store.list_response(None)
        for task in result["tasks"]:
            displayed_task(task)
        out = {key: result[key] for key in ("rev", "tasks", "sections", "fields", "files", "settings", "goals", "offers")
               if key in result}
        out["goal_bots"] = teams and result.get("goal_bots") is True
        out["custom_repeat"] = result.get("custom_repeat") is True
        out["repeats"] = list(getattr(tasks, "REPEATS", ()))
        if "ideas" in result and supported("ideas"):
            out["suggestions"] = []
            if result.get("ideas"):
                try:
                    out["suggestions"] = companion("ideas").page(store, include_sources=False)["ideas"]
                except Exception:
                    warning = "Couldn’t load suggestions. Refresh Tasks to try again."
        if warning:
            out["warning"] = warning
        return out

    if op == "tasks":
        return snapshot()
    if op == "taskPage":
        if request["id"].startswith("goal:"):
            require(hasattr(store, "goals_on") and store.goals_on(), "Enable Goals in Task settings first.")
            goal = store.get_goal(request["id"][5:])
            require(goal, "This goal is no longer available.")
            page = dict(store.get_page(request["id"]) or {})
            stands = goal.get("stands") or {}
            page.setdefault("summary", stands.get("text") if isinstance(stands, dict) else stands)
            if isinstance(stands, dict):
                page.setdefault("next", stands.get("next"))
            blocks = list(page.get("blocks") or [])
            for key, label in (("worked", "What worked"), ("didnt", "What didn’t work")):
                if page.get(key):
                    blocks.append({"title": label, "text": str(page[key])})
            page["blocks"] = blocks
            return page
        task = store.get(request["id"])
        require(task is not None, "This task is no longer available.")
        page = store.get_page(request["id"])
        # The designed page every HQ app shows. An older add-on, or one without
        # its template, still has the page's words.
        try:
            drawn = companion("task_page").render(task, page, request.get("names") or {})
            if isinstance(drawn, str) and len(drawn.encode("utf-8")) <= 2 * 1024 * 1024:
                return {**(page or {}), "remotePage": drawn}
        except Exception:
            pass
        return page

    def job_home(bot):
        # Cron edits must stay in this HQ installation, including in portable
        # installations and tests with an isolated HERMES_HOME.
        require(isinstance(bot, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}", bot),
                "Choose an available Bot.")
        path = home if bot == "default" else home / "profiles" / bot
        require(path.is_dir() and path.resolve() == path, "Choose an available Bot.")
        return path

    def reconcile(owners):
        for bot in set(owners) - {None, ""}:
            reschedule(lambda: tasks.reconcile_prep_job(store, bot, job_home(bot)))

    def current(db, ref):
        row = db.execute(f"select {','.join(tasks.COLUMNS)} from tasks where id=?", (ref["id"],)).fetchone()
        require(row, "This task is no longer available. Refresh Tasks.")
        task = tasks._row_to_task(row)
        require(task["rev"] == ref["rev"], "A task changed in HQ. Refresh Tasks and review the selection.")
        return task

    def batch(change):
        # Keep all items and the original list revision together. A concurrent
        # edit to any selected row cancels the whole batch, including deletes.
        affected, removed = set(), []
        kind = change["kind"]
        with contextlib.closing(store._write_db()) as db, db:
            for item in change.get("items") or [change["task"]]:
                task = current(db, item)
                if kind == "delete":
                    db.execute("delete from tasks where id=?", (task["id"],))
                    db.execute("delete from task_pages where id=?", (task["id"],))
                    removed.append(task["id"])
                else:
                    if kind == "promote":
                        steps = task.get("steps", [])
                        step = next((s for s in steps if s["id"] == change["step"]), None)
                        require(step and not step["done"], "Select an open step.")
                        fields = {"title": step["title"], "section": task.get("section"), "_section_by_id": True,
                                  "goal": task.get("goal"), "milestone": task.get("milestone")}
                        if step["who"] == "bot":
                            require(task.get("bot"), "Choose a Bot before promoting its step.")
                            fields.update(who="bot", bot=task["bot"])
                        store.create(fields, created_by="you", source={"kind": "app"}, db=db)
                        patch = {"steps": [s for s in steps if s is not step]}
                    elif kind == "prepare":
                        require(task.get("bot") and task["who"] != "me" and task["status"] != "done",
                                "Choose an open task with a Bot.")
                        job_home(task["bot"])
                        patch = {"prep": change["enabled"]}
                    else:
                        patch = item["fields"]
                        if "section" in patch:
                            patch["section"] = store._section_id(db, patch["section"], by_id=True)
                    if any(k in patch for k in tasks.EDIT_KEYS):
                        patch["_edited"] = True
                    store._write(db, store._merge(task, patch, by="you"))
                if task["prep"] or task.get("watch") or kind == "prepare":
                    affected.add(task.get("bot"))
            store._bump_rev(db)
        # Secondary cleanup must never present a committed mutation as retryable.
        for task_id in removed:
            with contextlib.suppress(Exception):
                folder = store.files_dir / task_id
                if (re.fullmatch(r"[a-zA-Z0-9_-]+", task_id) and not folder.is_symlink()
                        and not store.files_dir.is_symlink()):
                    store._drop_files(task_id)
        reconcile(affected)

    def goal_change(change):
        require(hasattr(store, "goals_on") and store.goals_on(), "Enable Goals in Task settings first.")
        fields = change["fields"]
        ref = change.get("task")
        old = (store.get_goal(ref["id"]) if ref else {}) or {}
        if not teams:
            require(not fields.get("lead") and not old.get("lead"), "Update HQ to edit this goal’s team.")
            for key in ("lead", "helpers", "review", "adds", "known_to_all"):
                fields.pop(key, None)
        if fields.get("lead"):
            job_home(fields["lead"])
        if ref:
            store.update_goal(ref["id"], ref["rev"], fields)
        else:
            store.create_goal(fields)
        if teams and any(k in fields and fields[k] != old.get(k) for k in ("status", "lead", "review")):
            for bot in {old.get("lead"), fields.get("lead")} - {None, ""}:
                reschedule(lambda: companion("goals").reconcile_checkin_job(store, bot, job_home(bot)))

    def goal_delete(change):
        # Its tasks stay on the list, with no goal. One already deleted elsewhere is gone all the same.
        require(hasattr(store, "delete_goal"), "Update the HQ Tasks add-on to delete goals.")
        old = store.get_goal(change["id"])
        if not old:
            return
        store.delete_goal(change["id"])
        if teams and old.get("lead"):
            reschedule(lambda: companion("goals").reconcile_checkin_job(store, old["lead"], job_home(old["lead"])))

    def preferences(change):
        previous, patch = store.get_settings(), change["fields"]
        require(all(previous.get(k) == change["before"].get(k) for k in patch),
                "Settings changed in HQ. Refresh and review them before saving.")
        if any(k.startswith("ideas") for k in patch):
            require(supported("ideas"), "Update HQ to use suggestions.")
        saved = store.put_settings(patch)
        if {"enabled", "prep_every_hours", "prep_per_day"} & patch.keys():
            reschedule(lambda: reconcile(store.bots_with_tasks()))
        if teams and {"enabled", "goals"} & patch.keys():
            reschedule(lambda: companion("goals").reconcile_all(store, home_for=job_home))
        if supported("ideas") and any(k == "enabled" or k.startswith("ideas") for k in patch):
            def update_ideas():
                ideas = companion("ideas")
                ideas.reconcile_all(store, before_bots=ideas.active_bots(previous), home_for=job_home)
            reschedule(update_ideas)
        return saved

    change = request.get("change", {})
    kind = change.get("kind")
    if op == "taskChange" and kind == "preferences":
        preferences(change)
        return snapshot()
    require(store.get_settings().get("enabled") is not False, "Turn on Tasks in Hermes HQ before editing.")
    store.check_settings = True
    if op == "taskDocument":
        import base64
        task_id, rev, action = request["id"], request["rev"], request["action"]
        current = store.get(task_id)
        require(current and current["rev"] == rev and (action == "preview" or current["status"] != "done"),
                "This task changed in HQ. Refresh and review it first.")
        require(hasattr(store, "attach") and hasattr(store, "detach"), "Update the HQ Tasks add-on for attachments.")
        parent = store.files_dir / task_id
        require(re.fullmatch(r"[a-zA-Z0-9_-]+", task_id) and parent.resolve() == parent,
                "The task folder changed. Check the original attachment.")
        store.document_guard = (task_id, rev)
        if action in ("preview", "detach"):
            matches = [entry for entry in current.get("made", []) if entry["id"] == request["item"]]
            require(len(matches) == 1, "The attachment changed. Refresh Tasks.")
            entry = matches[0]
            path = Path(entry["ref"])
            stored = entry["kind"] == "file" and entry.get("by") == "you"
            if stored:
                require(path.parent == parent and path.resolve() == path, "The task copy moved. Check its location.")
            if action == "preview":
                require(entry["kind"] == "file", "Select a file on this task.")
                return {"path": str(path), "root": str(parent) if stored else None}
            store.detach(task_id, entry["id"])
        elif action == "link":
            store.attach(task_id, kind="link", url=request["url"], title=request["title"])
        elif action == "file":
            require(not parent.exists() or not any(p.is_symlink() for p in parent.iterdir()),
                    "Check the original task folder before adding files.")
            store.attach(task_id, kind="file", name=request["name"], data=base64.b64decode(request["data"], validate=True))
        else:
            raise Refusal("Choose a task attachment.")
        store.document_guard = None
        return {"list": snapshot()}
    if op == "taskImport":
        # Native TaskSource uses the EventKit identifier to make a second
        # import safe, including a retry after losing the first response.
        repeats = list(getattr(tasks, "REPEATS", ()))
        rows = request.get("rows")
        def imported(items):
            return {r["reminder_id"] for r in items if isinstance(r, dict)
                    and r.get("kind") == "reminders" and isinstance(r.get("reminder_id"), str)}
        if rows is None:
            known = imported(row.get("source") for row in store.list_all())
            return {"known": sorted(known), "repeats": repeats, "added": 0}
        require(isinstance(rows, list) and 1 <= len(rows) <= 50, "Review the selected reminders again.")
        added = 0
        with contextlib.closing(store._write_db()) as db, db:
            settings = db.execute("select value from meta where key='settings'").fetchone()
            require(not settings or json.loads(settings[0]).get("enabled") is not False, "Turn on Tasks before importing.")
            known = imported(json.loads(r[0] or "{}") for r in db.execute("select source from tasks"))
            for row in rows:
                key = row.get("id")
                fields = row.get("fields", {})
                require(isinstance(key, str) and 1 <= len(key) <= 200 and fields.get("title")
                        and (not fields.get("repeat") or fields["repeat"] in repeats), "Review these reminders again.")
                if key in known:
                    continue
                clean = {k: fields[k] for k in ("title", "notes", "due", "repeat") if k in fields}
                source = {"kind": "reminders", "reminder_id": key}
                # A timed repeat keeps the calendar it was made in, as any task added here does.
                anchor = recurrence_anchor(clean.get("due"), clean.get("repeat"), request.get("timezone"), 1)
                if anchor:
                    source[RECURRENCE] = anchor
                store.create({**clean, "who": "me", "prep": False}, created_by="you", source=source, db=db)
                known.add(key)
                added += 1
            if added:
                store._bump_rev(db)
        return {"known": [], "repeats": repeats, "added": added}
    if kind == "sectionOrder":
        require(hasattr(store, "_save_sections"), "Update the Hermes HQ push add-on to manage lists.")
        with contextlib.closing(store._write_db()) as db, db:
            sections = {s["id"]: s for s in store._read_sections(db)}
            require(store.rev() == change["rev"] and len(sections) == len(change["ids"]) and
                    set(sections) == set(change["ids"]), "Tasks changed in HQ. Refresh before changing a list.")
            store._save_sections(db, [sections[key] for key in change["ids"]])
            store._bump_rev(db)
        return snapshot()

    if op == "taskListCreate" or kind == "section":
        # The add-on's public put_sections replaces all lists. Merge inside
        # one write transaction so other clients' edits cannot disappear.
        require(hasattr(store, "_save_sections") and hasattr(tasks, "_clean_section"),
                "Update the Hermes HQ push add-on to manage lists.")
        creating = op == "taskListCreate"
        with contextlib.closing(store._write_db()) as db, db:
            require(store.rev() == (request if creating else change)["rev"],
                    "Tasks changed in HQ. Refresh before changing a list.")
            sections = store._read_sections(db)
            section = {"name": request["name"]} if creating else change["section"]
            old = next((s for s in sections if s["id"] == section.get("id")), None)
            require(creating or old, "This list no longer exists.")
            if change.get("remove"):
                sections.remove(old)
                db.execute("update tasks set section=null, rev=rev+1 where section=?", (old["id"],))
            else:
                entry = tasks._clean_section(section) if creating else tasks._clean_section(section, old)
                require(entry and not any(s != old and s["name"].casefold() == entry["name"].casefold()
                                          for s in sections), "Choose a different list name.")
                if creating:
                    require(len(sections) < tasks.SECTIONS_CAP, "The HQ list limit has been reached.")
                    sections.append(entry)
                else:
                    sections[sections.index(old)] = entry
            store._save_sections(db, sections)
            store._bump_rev(db)
        if creating:
            return {"id": entry["id"], "name": entry["name"]}
        return snapshot()

    try:
        if op == "taskChange":
            if kind in ("batch", "delete", "promote", "prepare"):
                batch(change)
            elif kind in ("goal", "goalAnswer"):
                goal_change(change)
            elif kind == "deleteGoal":
                goal_delete(change)
            elif kind == "idea":
                ideas = companion("ideas")
                item = ideas.get(store, change["id"])
                require(store.get_settings().get("ideas") and item and item["state"] == "new",
                        "This suggestion changed in HQ. Refresh before trying again.")
                if change["action"] == "dismiss":
                    ideas.dismiss(store, item["id"])
                else:
                    start = change["action"] == "start"
                    if start:
                        job_home(item.get("bot"))
                    added = ideas.add(store, item["id"], start)
                    task = added["task"]
                    if added["already"]:
                        return snapshot("This task was already open. No duplicate was added.")
                    if start and task.get("prep") and task.get("bot"):
                        started = tasks.start_prep_now(store, task, task["bot"], job_home(task["bot"]))
                        if not str(started).startswith("started:"):
                            return snapshot("The task was saved. Check its Bot’s progress before starting it again.")
            elif kind == "offer":
                import inspect
                goals = companion("goals") if teams else None
                respond = goals.answer_offer if teams else store.answer_offer
                params = inspect.signature(respond).parameters
                options = {}
                for key, aliases in (("list", ("make_list", "list", "with_list", "create_list")),
                                     ("plan", ("plan",)), ("in_goal", ("in_goal",))):
                    if key in change:
                        name = next((k for k in aliases if k in params), None)
                        require(name, "Update HQ to use this proposal option.")
                        options[name] = change[key]
                if teams:
                    answer = respond(store, change["id"], change["action"], **options)
                    reschedule(lambda: goals.settle(store, answer, home_for=job_home))
                else:
                    respond(change["id"], change["action"], **options)
            else:
                raise Refusal("Unsupported task operation.")
            return snapshot()
        if op == "taskChatLink":
            task_id, bot, sid = request["id"], request["bot"], request["session_id"]
            job_home(bot)
            task = store.get(task_id)
            personal = bool(task and task.get("who") in ("me", None))
            if personal:
                watcher = request.get("watcher")
                choices = (watcher,) if watcher else ((task.get("source") or {}).get("profile"), task.get("created_by"), "default")
                require(bot in choices and bot != "you", "Review the Bot that captured this task.")
            require(task and task["rev"] == request["rev"] and (personal or task.get("bot") == bot) and
                    task["status"] != "done" and
                    (not task.get("chat") if personal else (task.get("chat") or {}).get("profile") != bot),
                    "The task or chat changed in HQ. Refresh and review it first.")
            require(isinstance(sid, str) and 0 < len(sid) <= 200 and not re.search(r"[\s\x00-\x1f]", sid),
                    "Choose a valid task chat.")
            linked = store.update_route(task_id, request["rev"],
                                        {"chat": {"profile": bot, "session_id": sid}}, by="you")
            return displayed_task(linked)
        fields = request["fields"]
        if fields.get("repeat"):
            require(fields["repeat"] in getattr(tasks, "REPEATS", ()) or
                    (re.fullmatch(r"(every|after):[1-9][0-9]{0,2}:(day|week|month|year)s?", fields["repeat"])
                     and store.list_response(None).get("custom_repeat") is True),
                    "Update HQ to use this repeat interval.")
        if op == "taskCreate":
            if fields.get("who", "me") == "me" and fields.get("steps"):
                fields["steps"] = [dict(step, who="me") for step in fields["steps"]]
            source = {"kind": "app"}
            anchor = recurrence_anchor(fields.get("due"), fields.get("repeat"), request.get("timezone"), 1)
            if anchor and fields.get("who") != "bot":
                source[RECURRENCE] = anchor
            return store.create({**fields, "_section_by_id": True}, created_by="you", source=source)
        before = store.get(request["id"]) or {}
        if fields.pop("keep", None):
            # The same write the add-on's route makes for a revision with no fields: only the time moves.
            return displayed_task(store.update_route(request["id"], request["rev"], {}, by="you"))
        if fields.get("keep_open"):
            offer = before.get("offer") or {}
            require(offer.get("kind") == "done" and not offer.get("kept") and before.get("status") != "done",
                    "The request to close this task changed. Review it in Tasks.")
        # A task chat belongs to one helper. Reassignment cannot carry
        # private drafts and answers into a different Bot's task page.
        who = fields.get("who", before.get("who"))
        bot = fields.get("bot", before.get("bot"))
        if who == "me" and {"who", "steps"} & fields.keys():
            if before.get("bot") or "bot" in fields:
                fields["bot"] = None
            if before.get("prep"):
                fields["prep"] = False
            steps = fields.get("steps", before.get("steps") or [])
            if any(step.get("who") != "me" for step in steps):
                fields["steps"] = [dict(step, who="me") for step in steps]
        if before.get("chat") and (who != before.get("who") and "me" in (who, before.get("who")) or
                                   bot != before.get("bot")):
            fields["chat"] = {}
        updated = store.update_route(request["id"], request["rev"], fields, by="you")
    except tasks.TaskError as error:
        if error.status_code == 409:
            raise Refusal("This task or goal changed in HQ. Refresh and review it before saving.")
        if error.status_code == 404:
            raise Refusal("This task or goal is no longer available. Refresh the list.")
        raise Refusal("Check the fields and selected list, then try again.")
    if (before.get("watch") or before.get("prep")) and {"due", "status", "who", "bot", "prep"} & fields.keys():
        with contextlib.suppress(Exception):
            reconcile({before.get("bot"), updated.get("bot")})
    return displayed_task(updated)


def run(request, root, home, op):
    sys.path.insert(0, str(root))
    # Messaging adapters import the CLI bootstrap transitively. Load the
    # existing installation once before changing profile scope. A settings
    # read must never build dependencies in a profile's data directory.
    os.environ["HERMES_DISABLE_LAZY_INSTALLS"] = "1"
    import hermes_bootstrap  # noqa: F401
    os.environ["HERMES_HOME"] = str(home)
    from hermes_constants import get_hermes_home
    require(home.is_dir() and get_hermes_home().resolve() == home, "The selected Bot is no longer available.")
    if op in ("tasks", "taskCreate", "taskUpdate", "taskListCreate", "taskChange", "taskPage", "taskReminders", "taskImport", "taskDocument", "taskChatLink"):
        return shared_tasks(request, home, op)
    if op == "agentUsage":
        return analytics(request)
    if op == "agentLogs":
        return logs(request)
    if op == "agentPairing":
        return pairing(request)
    if op == "agentWebhooks":
        return webhooks(request)
    if op == "agentAdvanced":
        return advanced(request)
    if op == "agentKeys":
        return environment(request)
    if op == "agentDelivery":
        return test_delivery(request)
    if op == "agentChannels":
        return channels(request)
    if op == "agentConfig":
        return config_snapshot()
    if op == "agentUpdate":
        return update_config(request)
    if op == "agentMemory":
        return memories(request)
    if op in ("agentCommands", "agentRun"):
        return console(request, op == "agentCommands")
    if op == "agentChatCards":
        return chat_cards()
    if op in ("agentTask","agentCardEstimate","agentCardEvidence","agentBoard"):
        writing = any(request.get(k) is not None for k in ("newBoard", "create", "manage", "change"))
        with kanban_change() if writing else contextlib.nullcontext():
            return board(request) if op == "agentBoard" else task_detail(request, op)
    raise Refusal("Unknown Hermes feature.")


def main():
    try:
        root, home, op = sys.argv[1:]
        request = json.load(sys.stdin)
        with contextlib.redirect_stdout(sys.stderr):
            value = run(request, Path(root), Path(home), op)
        print(json.dumps({"ok": True, "value": value}, allow_nan=False))
    except Refusal as exc:
        print(json.dumps({"ok": False, "reason": str(exc)}))
    except (Exception, SystemExit):
        # Tracebacks and library exceptions can contain URLs, command output and values.
        print(json.dumps({"ok": False, "reason": "The installed Hermes version could not complete this operation."}))


if __name__ == "__main__":
    main()
