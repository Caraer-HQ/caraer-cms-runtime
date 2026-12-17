#!/usr/bin/env python3
"""Build a staged npm module package in the isolated module build job."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

MAX_PACKAGE_BYTES = 48 * 1024 * 1024
MAX_FILES = 4000
TOOLCHAIN = Path(__file__).resolve().parent


def unpack(archive, directory):
    paths = set()
    size = 0
    with tarfile.open(archive, "r|gz") as source:
        for index, member in enumerate(source):
            path = PurePosixPath(member.name)
            if (index >= MAX_FILES or path.is_absolute() or ".." in path.parts
                    or not path.parts or path.parts[0] != "package"
                    or "\\" in member.name or member.name in paths):
                raise ValueError(f"Invalid staged package member: {member.name}")
            paths.add(member.name)
            target = directory.joinpath(*path.parts[1:])
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            size += member.size
            if not member.isfile() or size > MAX_PACKAGE_BYTES:
                raise ValueError("Invalid staged package file or package exceeds its build limit.")
            target.parent.mkdir(parents=True, exist_ok=True)
            with source.extractfile(member) as content, target.open("xb") as destination:
                shutil.copyfileobj(content, destination)


def run(command, cwd, environment):
    outcome = subprocess.run(
        command, cwd=cwd, env=environment, capture_output=True, text=True, timeout=100, check=False,
    )
    if outcome.returncode:
        raise ValueError((outcome.stderr or outcome.stdout or "Module build failed.")[-5000:])
    return outcome.stdout


def compile_release(archive, output):
    with tempfile.TemporaryDirectory(prefix="caraer-react-") as work:
        root = Path(work) / "package"
        root.mkdir()
        unpack(archive, root)
        env = {
            "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
            "HOME": work,
            "NODE_ENV": "production",
            "npm_config_ignore_scripts": "true",
        }
        metadata = json.loads((root / "package.json").read_text())
        # Pure website updates should never require browser dependencies or a rebuild.
        modules = metadata.get("caraer", {}).get("modules", [])
        if modules and all(row.get("kind") not in ("preview","dashboard") for row in modules):
            output.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(archive, output / "package.tgz")
            write_receipt(archive, output, {})
            return
        dependencies = metadata.get("dependencies", {})
        if dependencies and os.environ.get("CARAER_CMS_REACT_OFFLINE") == "1":
            raise ValueError("This offline pilot builder accepts packages without npm dependencies.")
        dependency_manifest = root / "modules" / "_build" / "package.json"
        dependency_lock = root / "modules" / "_build" / "pnpm-lock.yaml"
        if dependencies:
            if not dependency_manifest.is_file() or not dependency_lock.is_file():
                raise ValueError("Browser dependencies require a committed pnpm-lock.yaml.")
            project = json.loads(dependency_manifest.read_text())
            if any(not isinstance(spec, str) or not re.fullmatch(r"[a-zA-Z0-9.^~*|<>= +\-]+", spec)
                   for section in ("dependencies", "devDependencies", "optionalDependencies")
                   for spec in project.get(section, {}).values()):
                raise ValueError("Module build dependencies must resolve from an approved registry.")
            lock = dependency_lock.read_text()
            # Match protocols, not pnpm's excludeLinksFromLockfile setting.
            if re.search(r"(?:tarball|repo|repository)\s*:|(?:git\+|(?<![a-zA-Z])file:|link:|workspace:|https?://)", lock):
                raise ValueError("Module lockfiles must use registry packages and integrity hashes.")
            if any(project.get("dependencies", {}).get(name) != version for name, version in dependencies.items()):
                raise ValueError("Module dependencies do not match the app lockfile importer.")
            deps = Path(work)
            (deps / "package.json").write_text(json.dumps(project))
            (deps / "pnpm-lock.yaml").write_text(lock)
            run(["pnpm", "install", "--frozen-lockfile", "--ignore-scripts",
                 "--registry=https://registry.npmjs.org"], deps, env)
            run(["pnpm", "audit", "--prod", "--audit-level=high",
                 "--registry=https://registry.npmjs.org"], deps, env)
        artifacts = json.loads(run(["node", str(TOOLCHAIN / "package-react.mjs"), str(root)], root, env))
        output.mkdir(parents=True, exist_ok=True)
        for name, artifact in artifacts.items():
            for asset in [artifact["entry"], *artifact["styles"]]:
                destination = output / name / asset["path"]
                destination.parent.mkdir(exist_ok=True)
                shutil.copyfile(root / "modules" / name / asset["path"], destination)
        npm_receipt = json.loads(run(["npm", "pack", "--ignore-scripts", "--json",
                                     "--pack-destination", str(output)], root, env))
        (output / npm_receipt[0]["filename"]).rename(output / "package.tgz")
        write_receipt(archive, output, artifacts)


def write_receipt(archive, output, artifacts):
    (output / "react-artifacts.json").write_text(json.dumps({
        "sourceSha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
        "builder": "caraer-react-build/1",
        "artifacts": artifacts,
    }, separators=(",", ":"), sort_keys=True))


if __name__ == "__main__":
    try:
        if len(sys.argv) != 3:
            raise ValueError("Usage: compile-release.py <input.tgz> <output-directory>")
        compile_release(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
    except (OSError, ValueError, tarfile.TarError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
