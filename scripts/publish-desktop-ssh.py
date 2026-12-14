#!/usr/bin/env python3
"""Publish signed desktop releases over pinned SSH.

stage uploads immutable version objects; activate atomically changes latest
after public verification. Private keys stay in local files. The server only
needs OpenSSH, SFTP and Python 3.
"""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import uuid
from urllib.parse import urlsplit

from desktop_release_ssh_remote import CHANNEL_FEEDS

PREFIX = "vetra"
IMMUTABLE = "public, max-age=31536000, immutable"
REVALIDATE = "no-store, max-age=0"
MAX_MANIFEST = 2 * 1024 * 1024
MAX_TAURI_FEED = 128 * 1024


class PublishError(Exception):
    pass


def version_tuple(version):
    if not isinstance(version, str) or not re.fullmatch(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", version):
        raise PublishError("Expected a stable vMAJOR.MINOR.PATCH version")
    return tuple(map(int, version[1:].split(".")))


def run(command, **kwargs):
    try:
        return subprocess.run(command, capture_output=True, text=True, timeout=1800, **kwargs)
    except (OSError, subprocess.TimeoutExpired):
        raise PublishError("Required release command unavailable or timed out") from None


def fingerprint(path):
    digest = hashlib.sha256()
    size = 0
    with Path(path).open("rb") as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
            size += len(chunk)
    return size, digest.hexdigest()


class SSH:
    def __init__(self, host, user, port, root, private_key, known_hosts, *, channel):
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]*", host or ""):
            raise PublishError("Invalid SSH host")
        if not re.fullmatch(r"[a-z_][a-z0-9_-]*", user or ""):
            raise PublishError("Invalid SSH user")
        if not 1 <= int(port) <= 65535:
            raise PublishError("Invalid SSH port")
        if (not re.fullmatch(r"/[A-Za-z0-9/_.-]+", root or "")
                or ".." in PurePosixPath(root).parts or str(PurePosixPath(root)) != root or root == "/"):
            raise PublishError("An explicit absolute SSH release directory is required")
        if not Path(private_key).is_file() or not Path(known_hosts).is_file():
            raise PublishError("SSH private key and pinned known_hosts files are required")
        if channel not in CHANNEL_FEEDS:
            raise PublishError("Unknown desktop release channel")
        self.target, self.base_root, self.port = f"{user}@{host}", root, str(port)
        self.channel = channel
        self.root = f"{root}/{channel}"
        self.options = ["-F", os.devnull, "-i", str(Path(private_key).resolve()), "-o", "IdentitiesOnly=yes",
                        "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=20",
                        "-o", "LogLevel=ERROR", "-o", "UserKnownHostsFile=" + str(Path(known_hosts).resolve())]
        self.helper = Path(__file__).with_name("desktop_release_ssh_remote.py").read_text(encoding="utf-8")

    def request(self, command, **values):
        encoded = base64.b64encode(json.dumps({
            "root": self.base_root, "channel": self.channel, "command": command, **values
        }).encode()).decode()
        result = run(["ssh", *self.options, "-p", self.port, self.target, "python3 - " + encoded], input=self.helper)
        if result.returncode:
            raise PublishError("SSH release operation failed; inspect server state before retrying")
        try:
            return json.loads(result.stdout)
        except (ValueError, TypeError):
            raise PublishError("Invalid SSH release response") from None

    def fingerprint(self, key):
        value = self.request("stat", key=key)["object"]
        return (value["size"], value["sha256"]) if value is not None else None

    def get(self, key, destination):
        value = self.request("get", key=key)
        if "content" not in value:
            return None
        content = base64.b64decode(value["content"], validate=True)
        if len(content) > MAX_MANIFEST or hashlib.sha256(content).hexdigest() != value["sha256"]:
            raise PublishError("SSH manifest readback mismatch")
        Path(destination).write_bytes(content)
        return value["sha256"]

    def put(self, key, source, cache_control, etag=None):
        token = uuid.uuid4().hex
        self.request("prepare", token=token)
        size, sha = fingerprint(source)
        try:
            result = run(["scp", *self.options, "-P", self.port, str(Path(source).resolve()),
                          f"{self.target}:{self.root}/.incoming/{token}"])
            if result.returncode:
                raise PublishError("SSH file upload failed; latest was not changed by this upload")
            return self.request("put", key=key, token=token, etag=etag,
                                expected={"size": size, "sha256": sha})["written"]
        finally:
            # Only the uncommitted temporary file is removed, never a published object.
            try:
                self.request("discard", token=token)
            except PublishError:
                print("Temporary upload cleanup failed; inspect the server .incoming directory.", file=sys.stderr)


class PublicHTTP:
    def __init__(self, opener=urllib.request.urlopen):
        self.opener = opener

    def check(self, url, expected_size, expected_hash, *, version):
        version_tuple(version)
        digest = hashlib.sha256()
        size = 0
        try:
            request = urllib.request.Request(url, headers={
                "Accept-Encoding": "identity", "Cache-Control": "no-cache",
                "User-Agent": f"Vetra-Desktop-Updater/{version}",
            })
            with self.opener(request, timeout=60) as response:
                if response.status != 200:
                    raise PublishError("Public object did not return HTTP 200")
                while chunk := response.read(1024 * 1024):
                    size += len(chunk)
                    if size > expected_size:
                        raise PublishError("Public object size mismatch")
                    digest.update(chunk)
        except (OSError, ValueError):
            raise PublishError("Public object readback failed") from None
        if size != expected_size or digest.hexdigest() != expected_hash:
            raise PublishError("Public object size/hash mismatch")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Publication:

    def __init__(self, store, public, verifier, public_base):
        self.store, self.public, self.verifier = store, public, verifier
        self.public_base = public_base.rstrip("/")

    @property
    def latest_key(self):
        return f"{PREFIX}/{self.feed_name}"

    def version_feed_key(self, version):
        return f"{PREFIX}/{version}/{self.feed_name}"

    def immutable_put(self, key, source):
        expected = fingerprint(source)
        if self.store.fingerprint(key) is None:
            if not self.store.put(key, source, IMMUTABLE):
                raise PublishError(f"Immutable object upload did not complete: {key}")
        if self.store.fingerprint(key) != expected:
            raise PublishError(f"Immutable version object already differs: {key}")

    def preflight(self, version):
        version_tuple(version)
        if self.store.request("probe", version=version)["version_exists"]:
            raise PublishError("Server version directory already exists; choose a new version or recover activation")
        with tempfile.TemporaryDirectory(prefix="vetra-ssh-preflight-") as directory:
            previous = Path(directory) / "previous.json"
            if self.store.get(self.latest_key, previous) is not None:
                old = self.load_previous(previous)
                if version_tuple(version) <= version_tuple(old["version"]):
                    raise PublishError("Version must be greater than the signed server version")
                self.public.check(f"{self.public_base}/{self.feed_name}", *fingerprint(previous), version=old["version"])
        return version

    def public_check(self, payload, manifest):
        for asset in payload["platforms"].values():
            self.public.check(asset["url"], asset["size"], asset["sha256"], version=payload["version"])
        size, sha = fingerprint(manifest)
        self.public.check(f"{self.public_base}/{payload['version']}/{self.feed_name}", size, sha, version=payload["version"])

    def activate_payload(self, payload, manifest):
        version_key = self.version_feed_key(payload["version"])
        if self.store.fingerprint(version_key) != fingerprint(manifest):
            raise PublishError("Signed version manifest has not been staged or differs")
        self.public_check(payload, manifest)
        with tempfile.TemporaryDirectory(prefix="vetra-ssh-latest-") as directory:
            previous = Path(directory) / "previous.json"
            etag = self.store.get(self.latest_key, previous)
            if etag is not None:
                old = self.load_previous(previous)
                if version_tuple(old["version"]) > version_tuple(payload["version"]):
                    raise PublishError("Refusing to downgrade latest")
                if version_tuple(old["version"]) == version_tuple(payload["version"]):
                    if fingerprint(previous) != fingerprint(manifest):
                        raise PublishError("Same latest version has different signed content")
                    self.public.check(f"{self.public_base}/{self.feed_name}", *fingerprint(manifest), version=payload["version"])
                    return payload["version"]
                backup = f"{PREFIX}/latest-backups/{old['version']}-{fingerprint(previous)[1]}.json"
                self.immutable_put(backup, previous)
            if not self.store.put(self.latest_key, manifest, REVALIDATE, etag=etag):
                raise PublishError("Latest changed concurrently; verify and rerun activation")
            # Check both authoritative storage and the public feed after the atomic PUT.
            current = Path(directory) / "current.json"
            if self.store.get(self.latest_key, current) is None or fingerprint(current) != fingerprint(manifest):
                raise PublishError("Latest storage readback mismatch")
            self.public.check(f"{self.public_base}/{self.feed_name}", *fingerprint(manifest), version=payload["version"])
        return payload["version"]


def unique_object(pairs):
    values = {}
    for key, value in pairs:
        if key in values:
            raise PublishError("Duplicate field in Tauri release JSON")
        values[key] = value
    return values


class TauriPublisher(Publication):
    def __init__(self, store, public, verifier, public_base, channel, public_key):
        super().__init__(store, public, verifier, public_base)
        if not re.fullmatch(r"[A-Za-z0-9+/=]{1,4096}", public_key):
            raise PublishError("Configure the Tauri channel public key before publication")
        self.feed_name = CHANNEL_FEEDS[channel]
        self.public_key = public_key

    def load_previous(self, manifest):
        return self.load(manifest)

    def load(self, manifest):
        with manifest.open("rb") as source:
            data = source.read(MAX_TAURI_FEED + 1)
        if len(data) > MAX_TAURI_FEED:
            raise PublishError("Tauri feed is too large")
        payload = json.loads(data, object_pairs_hook=unique_object)
        version = payload["version"]
        if not isinstance(version, str):
            raise PublishError("Invalid Tauri release version")
        version = f"v{version}"
        version_tuple(version)
        platforms = payload["platforms"]
        if set(platforms) != {"windows-x86_64"} or not isinstance(payload.get("notes", ""), str):
            raise PublishError("Invalid Tauri desktop feed")
        asset = platforms["windows-x86_64"]
        name = f"vetra-{version}-windows-amd64-tauri-setup.exe"
        if (asset["url"] != f"{self.public_base}/{version}/{name}"
                or type(asset["size"]) is not int or not 2 <= asset["size"] <= 2 << 30
                or not re.fullmatch(r"[a-f0-9]{64}", asset["sha256"])
                or not re.fullmatch(r"[A-Za-z0-9+/=]{1,4096}", asset["signature"])):
            raise PublishError("Invalid Tauri installer metadata")
        return {"version": version, "platforms": platforms, "filename": name}

    def verify_installer(self, payload, installer, assets_dir, scratch):
        component = assets_dir / "payload" / "vetra-components.json"
        settings = json.loads(component.read_bytes(), object_pairs_hook=unique_object)
        if (settings["format"] != 1 or settings["platform"] != "windows-amd64"
                or settings["version"] != payload["version"]
                or not re.fullmatch(r"[a-f0-9]{64}", settings["buildId"])
                or settings["update"]["endpoint"] != f"{self.public_base}/{self.feed_name}"):
            raise PublishError("Tauri candidate does not target this channel and version")
        public_key = settings["update"]["publicKey"]
        if public_key != self.public_key:
            raise PublishError("Tauri candidate public key does not match the configured channel key")
        asset = payload["platforms"]["windows-x86_64"]
        signature = scratch / "asset.sig"
        signature.write_text(asset["signature"], encoding="ascii")
        result = run([str(self.verifier), str(installer), str(signature)],
                     env={**os.environ, "VETRA_TAURI_UPDATE_PUBLIC_KEY": self.public_key})
        if result.returncode:
            raise PublishError("Tauri installer failed signature verification")
        verified = json.loads(result.stdout)
        if any(verified[key] != asset[key] for key in ("size", "sha256", "signature")):
            raise PublishError("Tauri installer differs from the feed")

    def stage(self, manifest, assets_dir):
        payload = self.load(manifest)
        with tempfile.TemporaryDirectory(prefix="vetra-tauri-stage-") as directory:
            scratch = Path(directory)
            # Verify the local snapshot that will actually be uploaded.
            name = payload["filename"]
            installer = scratch / name
            source = assets_dir / name
            if source.stat().st_size != payload["platforms"]["windows-x86_64"]["size"]:
                raise PublishError("Tauri installer size differs from the feed")
            shutil.copyfile(source, installer)
            self.verify_installer(payload, installer, assets_dir, scratch)
            self.immutable_put(f"{PREFIX}/{payload['version']}/{name}", installer)
            self.immutable_put(self.version_feed_key(payload["version"]), manifest)
            self.public_check(payload, manifest)
        return payload["version"]

    def mirror(self, version, assets_dir, source_archive=None):
        version_tuple(version)
        names = (
            f"vetra-{version}-windows-amd64-tauri-setup.exe",
            f"vetra-{version}-windows-amd64-portable.zip",
        )
        files = []
        for name in names:
            artifact = assets_dir / name
            checksum = assets_dir / f"{name}.sha256"
            if checksum.read_text(encoding="utf-8").strip() != f"{fingerprint(artifact)[1]}  {name}":
                raise PublishError(f"Mirror checksum mismatch for {name}")
            files.extend((artifact, checksum))
        if source_archive is not None:
            media = json.loads((assets_dir / "payload/media-runtime/manifest.json").read_text(encoding="utf-8-sig"))
            if (source_archive.name != "vetra-windows-media-source.zip"
                    or media["sourceArchive"] != source_archive.name
                    or fingerprint(source_archive)[1] != media["sourceArchiveSha256"]):
                raise PublishError("Corresponding-source archive differs from the media runtime manifest")
            files.append(source_archive)
        for path in files:
            self.immutable_put(f"{PREFIX}/{version}/{path.name}", path)
            self.public.check(f"{self.public_base}/{version}/{path.name}", *fingerprint(path), version=version)
        return version

    def activate(self, manifest, installer_dir=None):
        payload = self.load(manifest)
        if installer_dir is None:
            raise PublishError("Tauri activation requires the verified candidate directory")
        with tempfile.TemporaryDirectory(prefix="vetra-tauri-activate-") as directory:
            self.verify_installer(payload, installer_dir / payload["filename"], installer_dir, Path(directory))
        return self.activate_payload(payload, manifest)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["preflight", "stage", "activate", "mirror"])
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--version")
    parser.add_argument("--assets-dir", type=Path)
    parser.add_argument("--source-archive", type=Path)
    parser.add_argument("--channel", choices=CHANNEL_FEEDS, required=True)
    parser.add_argument("--verifier", type=Path, required=True, help="Tauri vetra-verify-update binary")
    parser.add_argument("--public-base", required=True, help="Public HTTPS base served from the SSH release directory")
    args = parser.parse_args()
    try:
        parsed = urlsplit(args.public_base)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username is not None or parsed.password is not None or parsed.query or parsed.fragment:
            raise PublishError("Release public base must be a plain HTTPS URL")
        if not parsed.path.rstrip("/").endswith(f"/{args.channel}"):
            raise PublishError("Tauri requires its own HTTPS channel directory and always includes the installer")
        store = SSH(os.getenv("VETRA_SSH_HOST"), os.getenv("VETRA_SSH_USER"), os.getenv("VETRA_SSH_PORT", "22"),
                    os.getenv("VETRA_RELEASE_DIR"), os.getenv("VETRA_SSH_KEY_FILE", ""),
                    os.getenv("VETRA_SSH_KNOWN_HOSTS_FILE", ""), channel=args.channel)
        public = PublicHTTP(urllib.request.build_opener(NoRedirect()).open)
        publisher = TauriPublisher(store, public, args.verifier.resolve(), args.public_base, args.channel,
                                   os.getenv("VETRA_TAURI_UPDATE_PUBLIC_KEY", "").strip())
        if args.command == "preflight":
            print(f"preflight verified: {publisher.preflight(args.version)}")
            return 0
        if args.command == "mirror":
            if not args.version or args.assets_dir is None:
                raise PublishError("mirror requires --version and --assets-dir")
            print(f"mirror verified: {publisher.mirror(args.version, args.assets_dir, args.source_archive)}")
            return 0
        if args.manifest is None:
            raise PublishError("stage and activate require --manifest")
        # Snapshot the verified envelope so a changed local file cannot be activated.
        with tempfile.TemporaryDirectory(prefix="vetra-ssh-manifest-") as directory:
            manifest = Path(directory) / publisher.feed_name
            if args.manifest.stat().st_size > MAX_MANIFEST:
                raise PublishError("Manifest is too large")
            manifest.write_bytes(args.manifest.read_bytes())
            assets_dir = args.assets_dir or args.manifest.parent
            version = (publisher.stage(manifest, assets_dir) if args.command == "stage" else
                       publisher.activate(manifest, assets_dir))
        print(f"{args.command} verified: {version}")
    except PublishError as error:
        print(f"Desktop SSH publication failed: {error}", file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError, TypeError):
        # Never include subprocess stderr, request headers or credential-bearing URLs.
        print("Desktop SSH publication failed; latest was not verified. Inspect release inputs and server state before retrying.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
