#!/usr/bin/env python3
"""Build a partial update from verified private plugin source, without publishing.

The private manifests/SKILL stay outside the public repository. Only version is
changed in either manifest; the full existing hub SKILL remains a byte prefix.
Node's module parser supplies static dependencies. Dynamic imports are handled
conservatively: literals are included, and only reviewed host-owned original
module paths are external. Unsupported imports fail instead of being omitted.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import zipfile


ENTRIES = (
    "host-jh-integration/chatgpt-task-cli.mjs",
    "host-jh-integration/chatgpt-goal-cli.mjs",
    # Authenticated parent callback: deliberately not imported by either CLI.
    "host-jh-integration/library-connector-adapter.mjs",
    "host-jh-integration/ledger-cli.mjs",
    "host-jh-integration/ledger-parent.mjs",
    "host-jh-integration/ledger-chat.mjs",
    "host-jh-integration/ledger-session.mjs",
    "host-jh-integration/ledger-session-cli.mjs",
    "host-jh-integration/ledger-input.mjs",
    "host-jh-integration/assistant-receipts.mjs",
)
PREFIX = PurePosixPath("skills/jh-assistant-hub/scripts/integrated-host")
GUIDE = "skills/jh-assistant-hub/references/integrated-task-host.md"
GUIDE_SOURCE = "host-jh-integration/integrated-task-host.md"
HUB_SKILL = "skills/jh-assistant-hub/SKILL.md"
MANIFESTS = ("plugin.json", ".codex-plugin/plugin.json")
EXTERNAL_DYNAMIC = {
    ENTRIES[0]: {"pathToFileURL(path).href": "verified original Tasks/hub module from host configuration"},
    ENTRIES[1]: {"pathToFileURL(config.taskApiModule).href": "original Tasks module from host configuration"},
}
MARKER = "<!-- JH_INTEGRATED_TASK_HOST_V1 -->"
APPENDIX = ("\n\n" + MARKER + "\n"
    "## 실제 기존 업무 기록·진행 보고 실행\n\n"
    "현재 업무 현황 조회, 실제 개발 진행 기록, 목표 수행의 진행 보고를 연결할 때 "
    "[기존 업무 실행 연결](references/integrated-task-host.md)을 먼저 읽는다. "
    "설치된 실행 파일을 인증된 대화 호스트의 실제 Library 호출에 연결한다.\n\n"
    "조회는 원장을 바꾸지 않고, 진행 기록은 현재 요청 범위의 기존 업무에만 저장·재조회한다. "
    "응답 유실은 원 이벤트부터 확인하고 다시 보내지 않는다. 진행 보고 목표의 완료를 "
    "원개발 업무나 모든 기능의 완료로 표시하지 않는다.\n"
    "<!-- /JH_INTEGRATED_TASK_HOST_V1 -->\n").encode("utf-8")

NODE_STATIC_PARSER = r"""
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { builtinModules } from 'node:module';
import { SourceTextModule } from 'node:vm';
let input = '';
for await (const chunk of process.stdin) input += chunk;
const files = JSON.parse(input);
const modules = {};
for (const file of files) {
  const source = readFileSync(file);
  const parsed = new SourceTextModule(source.toString('utf8'), { identifier: file });
  modules[file] = { dependencies: [...parsed.dependencySpecifiers],
    sha256: createHash('sha256').update(source).digest('hex') };
}
process.stdout.write(JSON.stringify({ modules, builtins: builtinModules }));
"""


class BuildError(RuntimeError):
    pass


def require(condition: bool, code: str) -> None:
    if not condition:
        raise BuildError(code)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def source_file(root: Path, relative: str) -> Path:
    rel = PurePosixPath(relative)
    require(not rel.is_absolute() and ".." not in rel.parts, "SOURCE_PATH_OUTSIDE_ROOT")
    path = root.joinpath(*rel.parts)
    cursor = root
    for part in rel.parts:
        cursor /= part
        require(not cursor.is_symlink(), "SOURCE_SYMLINK_FORBIDDEN:" + relative)
    require(path.is_file(), "SOURCE_FILE_MISSING:" + relative)
    require(path.stat().st_size <= 8 * 1024 * 1024, "SOURCE_FILE_TOO_LARGE:" + relative)
    return path


def parse_static(paths: list[Path]) -> tuple[dict, set[str]]:
    process = subprocess.run(
        ["node", "--experimental-vm-modules", "--input-type=module", "-e", NODE_STATIC_PARSER],
        input=json.dumps([str(path) for path in paths]), text=True, capture_output=True,
        env={**os.environ, "NODE_NO_WARNINGS": "1"}, timeout=30,
    )
    require(process.returncode == 0, "JAVASCRIPT_MODULE_PARSE_FAILED")
    value = json.loads(process.stdout)
    builtins = {name.removeprefix("node:") for name in value["builtins"]}
    return value["modules"], builtins


def skip_gap(source: str, position: int) -> int:
    while position < len(source):
        if source[position].isspace():
            position += 1
        elif source.startswith("/*", position):
            end = source.find("*/", position + 2)
            require(end != -1, "UNTERMINATED_IMPORT_COMMENT")
            position = end + 2
        elif source.startswith("//", position):
            end = source.find("\n", position + 2)
            position = len(source) if end == -1 else end + 1
        else:
            break
    return position


def import_argument(source: str, opening: int) -> str:
    depth, position = 1, opening + 1
    start = position
    while position < len(source):
        char = source[position]
        if char in "'\"`":
            quote = char
            position += 1
            while position < len(source):
                if source[position] == "\\":
                    position += 2
                elif source[position] == quote:
                    position += 1
                    break
                else:
                    position += 1
            else:
                raise BuildError("UNTERMINATED_DYNAMIC_IMPORT")
            continue
        if source.startswith(("/*", "//"), position):
            position = skip_gap(source, position)
            continue
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return source[start:position].strip()
        position += 1
    raise BuildError("UNTERMINATED_DYNAMIC_IMPORT")


def dynamic_dependencies(source: str, relative: str) -> tuple[list[str], list[dict]]:
    # Deliberately conservative, including import-looking text in comments or
    # templates: an unusual expression must be reviewed rather than silently
    # excluded. Static declarations are parsed by Node, not this scanner.
    literal, external = [], []
    require(not re.search(r"\bimport\s*\.\s*meta\s*\.\s*glob\b", source),
            "DYNAMIC_GLOB_NOT_PACKAGED:" + relative)
    require(not re.search(r"\brequire\s*\(", source), "COMMONJS_REQUIRE_NOT_PACKAGED:" + relative)
    for found in re.finditer(r"\bimport\b", source):
        opening = skip_gap(source, found.end())
        if opening >= len(source) or source[opening] != "(":
            continue
        argument = import_argument(source, opening)
        quoted = re.fullmatch(r"(['\"])([^'\"\\\r\n]+)\1", argument)
        if quoted:
            literal.append(quoted.group(2))
            continue
        normalized = re.sub(r"\s+", "", argument)
        purpose = EXTERNAL_DYNAMIC.get(relative, {}).get(normalized)
        require(purpose is not None, "DYNAMIC_IMPORT_NOT_PACKAGED:" + relative)
        external.append({"source": relative, "expression": normalized, "binding": purpose})
    return literal, external


def dependency_closure(repo: Path) -> tuple[dict[str, bytes], list[dict], list[dict], list[str]]:
    pending, captured, edges, external, builtin_used = set(ENTRIES), {}, [], [], set()
    while pending:
        batch = sorted(pending - captured.keys())
        if not batch:
            break
        pending.clear()
        paths = [source_file(repo, relative) for relative in batch]
        parsed, builtins = parse_static(paths)
        for relative, path in zip(batch, paths):
            content = path.read_bytes()
            require(digest(content) == parsed[str(path)]["sha256"], "RUNTIME_SOURCE_CHANGED_DURING_PARSE")
            source = content.decode("utf-8")
            dynamic, external_rows = dynamic_dependencies(source, relative)
            external.extend(external_rows)
            captured[relative] = content
            for specifier in sorted(set(parsed[str(path)]["dependencies"] + dynamic)):
                if specifier.removeprefix("node:") in builtins:
                    builtin_used.add(specifier)
                    continue
                require(specifier.startswith("./") or specifier.startswith("../"),
                        "NON_BUILTIN_PACKAGE_DEPENDENCY:" + relative + ":" + specifier)
                require("?" not in specifier and "#" not in specifier and "\\" not in specifier,
                        "UNSUPPORTED_MODULE_SPECIFIER:" + relative)
                target = Path(os.path.normpath(path.parent / specifier))
                require(target.is_relative_to(repo), "DEPENDENCY_ESCAPES_REPOSITORY:" + relative)
                dependency = target.relative_to(repo).as_posix()
                require(target.suffix in {".mjs", ".js"}, "NON_JS_DEPENDENCY_REQUIRES_REVIEW:" + dependency)
                source_file(repo, dependency)
                require("node_modules" not in target.parts and not dependency.endswith(".test.mjs"),
                        "NON_RUNTIME_DEPENDENCY:" + dependency)
                edges.append({"from": relative, "to": dependency, "specifier": specifier})
                if dependency not in captured:
                    pending.add(dependency)
    return captured, edges, external, sorted(builtin_used)


def semver(value: str) -> tuple[int, int, int]:
    require(isinstance(value, str) and re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", value),
            "STABLE_SEMVER_REQUIRED")
    return tuple(map(int, value.split(".")))


def build(repo: Path, plugin_base: Path, output: Path, new_version: str) -> dict:
    repo, plugin_base, output = repo.resolve(strict=True), plugin_base.resolve(strict=True), output.resolve()
    require(not output.is_relative_to(repo) and not output.is_relative_to(plugin_base),
            "PRIVATE_OUTPUT_MUST_BE_OUTSIDE_SOURCE_REPOSITORIES")
    require(not output.exists() or output.is_dir() and not any(output.iterdir()), "OUTPUT_MUST_BE_NEW_OR_EMPTY")
    runtime, edges, external, builtin_used = dependency_closure(repo)
    base_sources = {relative: source_file(plugin_base, relative).read_bytes() for relative in (*MANIFESTS, HUB_SKILL)}
    manifests = {relative: json.loads(base_sources[relative].decode("utf-8")) for relative in MANIFESTS}
    require(all(isinstance(value, dict) for value in manifests.values()), "PLUGIN_MANIFEST_OBJECT_REQUIRED")
    name, old_version = manifests["plugin.json"].get("name"), manifests["plugin.json"].get("version")
    require(isinstance(name, str) and re.fullmatch(r"[a-z0-9][a-z0-9.-]{0,62}[a-z0-9]", name), "PLUGIN_NAME_INVALID")
    require(semver(new_version) > semver(old_version), "PLUGIN_VERSION_MUST_INCREASE")
    files = {}
    for relative, old in manifests.items():
        require(isinstance(old, dict) and old.get("name") == name and old.get("version") == old_version,
                "PLUGIN_MANIFEST_IDENTITY_OR_VERSION_MISMATCH")
        updated = {**old, "version": new_version}
        require({k: v for k, v in updated.items() if k != "version"} ==
                {k: v for k, v in old.items() if k != "version"}, "PLUGIN_METADATA_CHANGED")
        files[relative] = (json.dumps(updated, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    original_skill = base_sources[HUB_SKILL]
    require(original_skill.startswith(b"---\n") or original_skill.startswith(b"---\r\n"), "HUB_FRONTMATTER_REQUIRED")
    if MARKER.encode() in original_skill:
        require(APPENDIX.strip() in original_skill, "EXISTING_ROUTING_SECTION_REQUIRES_REVIEW")
        files[HUB_SKILL] = original_skill
    else:
        files[HUB_SKILL] = original_skill + APPENDIX
    if b"<!-- JH_LEDGER_HOST_V1 -->" not in files[HUB_SKILL]:
        files[HUB_SKILL] += ("\n<!-- JH_LEDGER_HOST_V1 -->\n식사·커피 정산과 관리비 원장 조회·기록·정정 시 "
            "[실제 원장 연결](references/integrated-task-host.md)을 읽고 원장과 현재 입력 범위를 확인한다. "
            "검증용 파일은 개인 원장으로 사용하지 않는다.\n").encode()
    require(files[HUB_SKILL].startswith(original_skill) and len(files[HUB_SKILL]) <= 1024 * 1024,
            "HUB_SOURCE_PRESERVATION_FAILED")
    guide_path = source_file(repo, GUIDE_SOURCE)
    guide = guide_path.read_bytes()
    files[GUIDE] = guide
    for relative, content in runtime.items():
        files[(PREFIX / relative).as_posix()] = content
    # Reject a mixed build if any source changed while the closure was captured.
    require(all(source_file(repo, path).read_bytes() == data for path, data in runtime.items()),
            "RUNTIME_SOURCE_CHANGED_DURING_BUILD")
    require(guide_path.read_bytes() == guide, "GUIDE_CHANGED_DURING_BUILD")
    require(all(source_file(plugin_base, path).read_bytes() == data for path, data in base_sources.items()),
            "PLUGIN_SOURCE_CHANGED_DURING_BUILD")
    package = output / "package"
    package.mkdir(parents=True)
    for relative, content in sorted(files.items()):
        target = package.joinpath(*PurePosixPath(relative).parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
    archive = output / f"{name}-{new_version}-integrated-host.partial.zip"
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zipped:
        for relative, content in sorted(files.items()):
            entry = zipfile.ZipInfo(relative, date_time=(2026, 1, 1, 0, 0, 0))
            entry.external_attr = 0o100644 << 16
            entry.compress_type = zipfile.ZIP_DEFLATED
            zipped.writestr(entry, content)
    with zipfile.ZipFile(archive) as zipped:
        require(set(zipped.namelist()) == set(files), "ARCHIVE_FILE_SET_MISMATCH")
        require(all(zipped.read(path) == content for path, content in files.items()), "ARCHIVE_CONTENT_MISMATCH")
    require(all(source_file(repo, path).read_bytes() == data for path, data in runtime.items()) and
            guide_path.read_bytes() == guide and
            all(source_file(plugin_base, path).read_bytes() == data for path, data in base_sources.items()),
            "SOURCE_CHANGED_DURING_ARCHIVE_WRITE")
    report = {
        "kind": "JH_INTEGRATED_HOST_PARTIAL_PLUGIN_UPDATE_V1",
        "version_before": old_version, "version_after": new_version,
        "package": str(package), "archive": str(archive), "archive_sha256": digest(archive.read_bytes()),
        "partial_update": True, "delete_paths": [], "published": False,
        "metadata_preserved_except_version": True, "hub_original_bytes_preserved": len(original_skill),
        "hub_original_sha256": digest(original_skill), "runtime_count": len(runtime), "file_count": len(files),
        "entrypoints": [(PREFIX / entry).as_posix() for entry in ENTRIES],
        "runtime_files": [{"source": path, "sha256": digest(content)} for path, content in sorted(runtime.items())],
        "dependency_edges": edges, "host_supplied_imports": external, "node_builtins": builtin_used,
        "new_reference": GUIDE, "files": [{"path": path, "bytes": len(content), "sha256": digest(content)}
                                            for path, content in sorted(files.items())],
    }
    (output / "build-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("--plugin-base", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--version", required=True)
    args = parser.parse_args()
    try:
        report = build(args.repo, args.plugin_base, args.output, args.version)
        print(json.dumps({key: report[key] for key in ("archive", "archive_sha256", "runtime_count", "file_count",
              "metadata_preserved_except_version", "hub_original_bytes_preserved", "published")}, ensure_ascii=False, indent=2))
        return 0
    except (BuildError, OSError, ValueError, subprocess.SubprocessError) as error:
        # Do not dump private manifest or SKILL contents on a build failure.
        print(json.dumps({"ok": False, "code": str(error) if isinstance(error, BuildError)
                          else "PLUGIN_OVERLAY_BUILD_FAILED"}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
