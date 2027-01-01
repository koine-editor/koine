#!/usr/bin/env python3
"""Generate latest.json (schema 2) for a Koine GitHub release.

Usage:
  python3 tools/make-update-manifest.py --version 0.2.0 --channel stable \
    --package appimage:x86_64=dist/Koine_0.2.0_amd64.AppImage \
    --package deb:x86_64=dist/koine_0.2.0_amd64.deb \
    --notes-file release-notes.md --output latest.json

Package keys are either KIND (applies to any arch) or KIND:ARCH.
Supported kinds: deb, rpm, appimage, exe, exeinstall, macapp.
"""
import argparse
import hashlib
import json
import pathlib
import sys

KINDS = ("deb", "rpm", "appimage", "exe", "exeinstall", "macapp")


def parse_package(raw: str):
    if "=" not in raw:
        raise SystemExit(f"invalid --package {raw!r}; expected KIND[:ARCH]=PATH")
    key, path = raw.split("=", 1)
    key = key.strip()
    if ":" in key:
        kind, arch = key.split(":", 1)
        key = f"{kind.strip()}-{arch.strip()}"
    else:
        kind = key
    kind = kind.split("-", 1)[0]
    if kind not in KINDS:
        raise SystemExit(f"unknown package kind {kind!r}; expected one of {', '.join(KINDS)}")
    file_path = pathlib.Path(path)
    if not file_path.is_file():
        raise SystemExit(f"package file not found: {file_path}")
    return key, file_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate a Koine update manifest (schema 2)")
    parser.add_argument("--version", required=True, help="release version, e.g. 0.2.0 or 0.2.0-beta")
    parser.add_argument("--channel", choices=("stable", "unstable"), default="stable")
    parser.add_argument("--tag", help="release tag (default: v<version>)")
    parser.add_argument("--repo", default="koine-editor/koine")
    parser.add_argument("--base-url", help="download prefix (default: GitHub release download URL)")
    parser.add_argument("--release-url", help="release page URL")
    parser.add_argument("--notes", default="", help="release notes text")
    parser.add_argument("--notes-file", help="read release notes from a file")
    parser.add_argument(
        "--package",
        action="append",
        default=[],
        metavar="KIND[:ARCH]=PATH",
        help="add a package artifact (repeatable)",
    )
    parser.add_argument("--output", default="latest.json", help="output path")
    args = parser.parse_args()

    tag = args.tag or f"v{args.version}"
    base_url = args.base_url or f"https://github.com/{args.repo}/releases/download/{tag}"
    release_url = args.release_url or f"https://github.com/{args.repo}/releases/tag/{tag}"
    notes = args.notes
    if args.notes_file:
        notes = pathlib.Path(args.notes_file).read_text(encoding="utf-8")

    packages = {}
    for raw in args.package:
        key, file_path = parse_package(raw)
        digest = hashlib.sha256(file_path.read_bytes()).hexdigest()
        packages[key] = {
            "url": f"{base_url.rstrip('/')}/{file_path.name}",
            "sha256": digest,
            "file": file_path.name,
        }
    if not packages:
        raise SystemExit("at least one --package is required")

    manifest = {
        "version": args.version,
        "release_url": release_url,
        "notes": notes,
        "packages": packages,
    }
    envelope = {
        "schema": 2,
        "channels": {
            "stable": manifest if args.channel == "stable" else None,
            "unstable": manifest if args.channel == "unstable" else None,
        },
    }
    output = pathlib.Path(args.output)
    output.write_text(json.dumps(envelope, indent=2, ensure_ascii=True) + "\n", encoding="utf-8")
    print(f"wrote {output} ({len(packages)} package(s), channel {args.channel})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
