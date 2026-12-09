"""Select an action from one current JH connection's tool inventory, without calling it."""
from pathlib import Path
from runpy import run_path

argument_size_error = run_path(str(Path(__file__).with_name('media_input_limits.py')))['argument_size_error']

HOST_PREFIX = "mcp__codex_apps__developer_mode_mcp_"
MEDIA_PREFIX = "jh_gemini_media_"
STATUS = MEDIA_PREFIX + "status"


def tool_names(name):
    return name, HOST_PREFIX + name


def accepts_status_value(field, value):
    declared = field.get("type") if isinstance(field, dict) else None
    types = declared if isinstance(declared, list) else [declared]
    if isinstance(value, bool):
        return "boolean" in types
    return isinstance(value, str) and "string" in types


def select_tool(catalog, name, arguments):
    """Support MCP tools/list results and the older list of host-visible names."""
    entries = catalog.get("tools") if isinstance(catalog, dict) else catalog
    if not isinstance(entries, (list, tuple)):
        raise ValueError("availableTools must be one connection's tool list")
    names = set()
    schemas = {}
    for entry in entries:
        if isinstance(entry, str):
            names.add(entry)
        elif isinstance(entry, dict) and isinstance(entry.get("name"), str):
            schemas.setdefault(entry["name"], []).append(entry.get("inputSchema"))
        else:
            raise ValueError("expected tool names or MCP tool descriptors")
    reason = None
    for candidate in tool_names(name):
        if candidate in schemas:
            contracts = schemas[candidate]
            if len(contracts) != 1:
                reason = "ambiguous_tool_schema"
                continue
            schema = contracts[0]
            if not isinstance(schema, dict) or schema.get("type") != "object" or not isinstance(schema.get("properties"), dict):
                reason = "tool_schema_unavailable"
                continue
            fields, required = schema["properties"], schema.get("required", [])
            if not isinstance(required, list) or not all(isinstance(key, str) for key in required):
                reason = "tool_schema_unavailable"
                continue
            if not arguments.keys() <= fields.keys() or not set(required) <= arguments.keys():
                reason = ("station_settings_only" if name == STATUS and not fields
                          else "tool_arguments_unavailable")
                continue
            if name == STATUS and not all(accepts_status_value(fields[key], value)
                                          for key, value in arguments.items()):
                reason = "tool_arguments_unavailable"
                continue
            size_error = argument_size_error(candidate, arguments)
            if size_error:
                reason = size_error
                continue
            return candidate, None
        if candidate not in names:
            continue
        # Both MCP resources call their status tool by the same name. Even a host
        # prefix alone cannot identify its input schema. Look within this namespace.
        if name == STATUS and arguments:
            prefix = candidate[:-len(name)]
            media_siblings = {prefix + MEDIA_PREFIX + op for op in ("preview", "result", "cancel", "submit")}
            if not media_siblings.intersection(names | schemas.keys()):
                reason = "job_status_schema_needed"
                continue
        size_error = argument_size_error(candidate, arguments)
        if size_error:
            reason = size_error
            continue
        return candidate, None
    return None, reason
