"""Prepare the photo assistant's next media action locally. Never invokes a tool."""
import argparse
import base64
from hashlib import sha256
import json
from pathlib import Path
import re
from runpy import run_path
import sys

media_scripts = Path(__file__).resolve().parents[2] / "jh-gemini-media-integration/scripts"
refresh_existing = run_path(str(media_scripts / "job_readback.py"))["refresh_existing"]
catalog = run_path(str(media_scripts / "tool_catalog.py"))
input_limits = run_path(str(media_scripts / "media_input_limits.py"))
select_tool = catalog["select_tool"]
jh_tool_names = catalog["tool_names"]

PREVIEW = "jh_gemini_media_preview"
STATUS = "jh_gemini_media_status"
RESULT = "jh_gemini_media_result"
CANCEL = "jh_gemini_media_cancel"
MAX_IMAGE = input_limits['INLINE_IMAGE_MAX_BYTES']
REF = re.compile(r"[A-Za-z0-9_.-]{1,80}\Z")
ASSET = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,255}\Z")
HEX = re.compile(r"[0-9a-f]{64}\Z")


def required(condition, reason):
    if not condition:
        raise ValueError(reason)


def text(value, maximum):
    return (isinstance(value, str) and bool(value.strip())
            and len(value.encode("utf-16-le")) <= maximum * 2
            and not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", value))


def video_request(value):
    # Shared media policy validates the original request again on the server.
    words = re.sub(r'“[^”]*”|‘[^’]*’|`[^`]*`|"[^"]*"|\'[^\'\n]+\'', ' ', value)
    if re.search(r'(?:만들|제작하|생성하)(?:지|지는)\s*(?:마|말|않)|(?:영상|제작|요청)\s*(?:취소|중지|중단)|'
                 r'기획서|(?:기능|연동)\s*(?:개발|추가|업글|구현)|(?:하는|만드는)\s*(?:법|방법)|'
                 r"\b(?:do not|don't|never|how to|how do I|how can I)\s+(?:make|create|generate|produce)\b", words, re.I):
        return False
    return (re.search(r'영상|동영상|비디오|\b(?:video|clip)s?\b', words, re.I) is not None
            and re.search(r'만들어|(?:제작|생성)\s*(?:해|하자|하라)|\b(?:create|make|generate|produce)\b', words, re.I) is not None)


def next_tool(name, available, arguments):
    tool, reason = select_tool(available, name, arguments)
    if tool:
        return {"route": "prepared", "tool": tool, "arguments": arguments}
    unavailable = {"route": "unavailable", "missing": name}
    if reason:
        unavailable["reason"] = reason
    return unavailable


def photo_binding(info):
    required(isinstance(info, dict), "current photo binding required")
    ref, digest = info.get("assetRef"), info.get("sha256")
    required(isinstance(ref, str) and ASSET.fullmatch(ref), "invalid photo reference")
    required(isinstance(digest, str) and HEX.fullmatch(digest), "invalid photo digest")
    required(info.get("mimeType") in ("image/jpeg", "image/png", "image/webp"), "unsupported image format")
    return {k: info[k] for k in ("assetRef", "sha256", "mimeType")}


def prepare(turn, available):
    """Use the host's current-turn intent and selected source. Output excludes all image bytes."""
    intent = turn.get("intent")
    if intent not in ("create_video", "status", "result", "cancel"):
        return {"route": "existing_photo_flow" if intent == "edit_photo" else "no_media_action"}
    if intent == 'create_video' and turn.get('existingJob') is None:
        execution = turn.get('chatExecution') or {}
        if not (isinstance(execution, dict) and execution.get('provider') == 'gemini' and execution.get('destination') == 'current_gpt_chat'
                and all(isinstance(turn.get(k), str) and turn[k] and execution.get(k) == turn[k]
                        for k in ('sourceRef', 'threadId'))):
            return {'route': 'current_gpt_chat', 'provider': 'gpt'}
    task, request_id = turn.get("taskRef"), turn.get("requestId")
    required(all(isinstance(v, str) and REF.fullmatch(v) for v in (task, request_id)), "existing task/request IDs required")
    previous = turn.get("existingJob")
    if previous is not None or intent in ("status", "result", "cancel"):
        required(isinstance(previous, dict) and previous.get("taskRef") == task
                 and previous.get("requestId") == request_id, "job ownership or identity mismatch")
        if intent == "cancel":
            return next_tool(CANCEL, available, {"requestId": request_id})
        refresh = refresh_existing(turn, "pyeonbiseo", "generation")
        if intent == "result" and previous.get("state") == "RESULT_AVAILABLE":
            return next_tool(RESULT, available, {"requestId": request_id})
        return next_tool(STATUS, available, {"requestId": request_id, "refresh": refresh})

    if turn.get("currentExplicitGeneration") is not True:
        return {"route": "no_media_action"}
    request_text, prompt = turn.get("userRequest"), turn.get("prompt")
    required(text(request_text, 4000) and text(prompt, 8000), "current request and scene required")
    if not video_request(request_text):
        return {"route": "no_media_action"}
    mode = turn.get("source")
    required(mode in ("text", "photo"), "select the current text or photo source")
    if mode == "photo":
        photo = photo_binding(turn.get("photo"))
    else:
        required("photo" not in turn, "unexpected photo for text-only generation")
        photo = None
    visibility = turn.get("visibility")
    if visibility != "public":
        scope = {"taskRef": task, "requestId": request_id, "source": mode,
                 "requestSha256": sha256(request_text.encode()).hexdigest(),
                 "promptSha256": sha256(prompt.encode()).hexdigest(),
                 "assetSha256": photo["sha256"] if photo else None}
        if visibility != "private" or turn.get("authorizedExternalScope") != scope:
            return {"route": "check_sharing_scope"}

    req = {"kind": "generation", "taskRef": task, "requestId": request_id,
           "userRequest": request_text, "prompt": prompt}
    if "durationSeconds" in turn:
        seconds = turn["durationSeconds"]
        required(type(seconds) is int and 3 <= seconds <= 15, "unsupported duration")
        req["durationSeconds"] = seconds
    for key, choices in (("resolution", ("360p", "720p", "1080p", "4k")), ("aspectRatio", ("16:9", "9:16"))):
        if key in turn:
            required(turn[key] in choices, "unsupported "+key)
            req[key] = turn[key]
    plan = next_tool(PREVIEW, available, {"request": req})
    if photo and plan["route"] == "prepared":
        plan.update(route="bind_photo", photo=photo)
    return plan


def preview_arguments(plan, image_bytes=None):
    """Build the exact preview envelope in memory, including the selected photo only."""
    required(plan.get("tool") in jh_tool_names(PREVIEW) and plan.get("route") in ("prepared", "bind_photo"),
             "preview not prepared")
    request = dict(plan["arguments"]["request"])
    if plan["route"] == "prepared":
        required(image_bytes is None, "unexpected image bytes")
    else:
        photo = plan["photo"]
        required(isinstance(image_bytes, bytes) and 0 < len(image_bytes) <= MAX_IMAGE, "invalid image size")
        required(sha256(image_bytes).hexdigest() == photo["sha256"], "selected photo bytes changed")
        mime = photo["mimeType"]
        signatures = {"image/jpeg": len(image_bytes) >= 4 and image_bytes.startswith(b"\xff\xd8\xff"),
                      "image/png": image_bytes.startswith(b"\x89PNG\r\n\x1a\n"),
                      "image/webp": image_bytes[:4] == b"RIFF" and image_bytes[8:12] == b"WEBP"}
        required(signatures.get(mime) is True, "image MIME signature mismatch")
        request["image"] = {"mimeType": mime, "assetRef": photo["assetRef"],
                            "data": base64.b64encode(image_bytes).decode("ascii")}
    arguments = {"request": request}
    size_error = input_limits['argument_size_error'](plan['tool'], arguments)
    required(size_error is None, size_error or 'invalid media request')
    return arguments


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="local JSON with turn and availableTools")
    args = parser.parse_args()
    try:
        spec = json.loads(args.input.read_bytes())
        result = prepare(spec["turn"], spec["availableTools"])
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(str(exc), file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
