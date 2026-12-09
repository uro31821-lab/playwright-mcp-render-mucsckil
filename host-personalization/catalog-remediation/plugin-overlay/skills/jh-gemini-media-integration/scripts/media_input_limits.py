"""Size checks for the existing JH MCP receiver. No network or file writes."""
import base64
import binascii
import json

MCP_BODY_MAX_JS_CHARS = 2 * 1024 * 1024
INLINE_IMAGE_MAX_BYTES = 1024 * 1024
INLINE_IMAGE_MAX_BASE64_CHARS = ((INLINE_IMAGE_MAX_BYTES + 2) // 3) * 4
# A planner does not own the host's JSON-RPC id, metadata or final serialization.
# Keep room for those fields; the exact final body must be checked by its owner.
PLANNER_ENVELOPE_RESERVE_JS_CHARS = 64 * 1024
HOST_PREFIX = 'mcp__codex_apps__developer_mode_mcp_'
MEDIA_NAMES = {'jh_gemini_media_' + action for action in ('preview', 'submit', 'status', 'cancel', 'result')}


def body_metrics(serialized_body):
    """Measure an exact complete wire string, not an argument estimate."""
    if not isinstance(serialized_body, str):
        raise ValueError('serialized_mcp_body_required')
    js_chars = len(serialized_body.encode('utf-16-le', errors='surrogatepass')) // 2
    utf8_body = serialized_body.encode('utf-16-le', errors='surrogatepass').decode('utf-16-le', errors='replace').encode('utf-8')
    return {'fits': js_chars <= MCP_BODY_MAX_JS_CHARS, 'jsStringLength': js_chars,
            'utf8Bytes': len(utf8_body),
            'maxJsStringLength': MCP_BODY_MAX_JS_CHARS}


def assert_serialized_body(serialized_body):
    metrics = body_metrics(serialized_body)
    if not metrics['fits']:
        raise ValueError('gemini_mcp_body_too_large')
    return metrics


def serialize_tool_call(tool_name, arguments, rpc_id, *, metadata=None):
    """Build and check the exact JSON-RPC string when the sender owns it.

    Built-in ChatGPT tool calls remain built-in calls: do not POST this string to
    a guessed endpoint. Host-added fields or different escaping need a new check.
    The function does not invoke, authorize, log or retain a request.
    """
    canonical = tool_name.removeprefix(HOST_PREFIX) if isinstance(tool_name, str) else None
    if canonical not in MEDIA_NAMES or not isinstance(arguments, dict):
        raise ValueError('invalid_media_tool_call')
    if not isinstance(rpc_id, (str, int)) or isinstance(rpc_id, bool):
        raise ValueError('invalid_mcp_request_id')
    params = {'name': canonical, 'arguments': arguments}
    if metadata is not None:
        if not isinstance(metadata, dict):
            raise ValueError('invalid_mcp_request_metadata')
        params['_meta'] = metadata
    try:
        serialized = json.dumps({'jsonrpc': '2.0', 'id': rpc_id, 'method': 'tools/call',
                                 'params': params}, ensure_ascii=False, allow_nan=False,
                                separators=(',', ':'))
    except (ValueError, TypeError, RecursionError):
        raise ValueError('invalid_media_tool_call') from None
    # JSON.stringify escapes lone UTF-16 surrogates. Keep the wire string valid
    # UTF-8 as well; this escaping changes its measured length and is done first.
    serialized = serialized.encode('utf-8', errors='backslashreplace').decode('utf-8')
    assert_serialized_body(serialized)
    return serialized


def argument_size_error(tool_name, arguments):
    """Conservative local preflight; it cannot attest a host-owned final body."""
    canonical = tool_name.removeprefix(HOST_PREFIX) if isinstance(tool_name, str) else None
    if canonical not in MEDIA_NAMES:
        return None
    if canonical.endswith(('_preview', '_submit')) and isinstance(arguments, dict):
        request = arguments.get('request')
        image = request.get('image') if isinstance(request, dict) else None
        if isinstance(image, dict):
            data = image.get('data')
            if isinstance(data, str) and len(data) > INLINE_IMAGE_MAX_BASE64_CHARS:
                return 'image_inline_limit_exceeded'
            try:
                decoded = base64.b64decode(data, validate=True)
                if not decoded or base64.b64encode(decoded).decode('ascii') != data:
                    return 'invalid_image_base64'
            except (ValueError, TypeError, binascii.Error):
                return 'invalid_image_base64'
            if len(decoded) > INLINE_IMAGE_MAX_BYTES:
                return 'image_inline_limit_exceeded'
    try:
        candidate = serialize_tool_call(tool_name, arguments, 0)
    except ValueError as error:
        return str(error)
    if body_metrics(candidate)['jsStringLength'] > MCP_BODY_MAX_JS_CHARS - PLANNER_ENVELOPE_RESERVE_JS_CHARS:
        return 'gemini_mcp_body_too_large'
    return None
