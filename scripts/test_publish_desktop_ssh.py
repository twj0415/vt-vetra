"""Synthetic storage and local HTTP only; no production release writes."""

import base64
import hashlib
import importlib.util
import json
import os
import re
import shutil
import ssl
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import subprocess
import tempfile
import threading
import unittest
import io
from contextlib import redirect_stderr
from unittest.mock import patch
import urllib.request
from urllib.parse import urlsplit

spec = importlib.util.spec_from_file_location("publish_desktop_ssh", Path(__file__).with_name("publish-desktop-ssh.py"))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class FakeStore:
    def __init__(self):
        self.objects = {}
        self.writes = []
        self.before_put = None

    def get(self, key, destination):
        if key not in self.objects:
            return None
        content = self.objects[key]
        Path(destination).write_bytes(content)
        return hashlib.sha256(content).hexdigest()

    def fingerprint(self, key):
        content = self.objects.get(key)
        return (len(content), hashlib.sha256(content).hexdigest()) if content is not None else None

    def request(self, command, **values):
        if command != "probe":
            raise AssertionError(command)
        return {"version_exists": any(key.startswith("vetra/" + values["version"] + "/") for key in self.objects)}

    def put(self, key, source, cache_control, etag=None):
        if self.before_put:
            self.before_put(key)
        current = self.objects.get(key)
        if etag is None and current is not None:
            return False
        if etag is not None and (current is None or hashlib.sha256(current).hexdigest() != etag):
            return False
        self.objects[key] = Path(source).read_bytes()
        self.writes.append((key, cache_control))
        return True


class SSHAdapterTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.key, self.hosts = self.root / "key", self.root / "known_hosts"
        self.key.write_text("PRIVATE_FIXTURE_DO_NOT_PRINT")
        self.hosts.write_text("pinned host fixture")

    def store(self, **changes):
        args = dict(host="updates.example.invalid", user="vetra-deploy", port=22, root="/srv/vetra-updates",
                    private_key=self.key, known_hosts=self.hosts, channel="tauri")
        return release.SSH(**{**args, **changes})

    def test_invalid_destination_rejected_before_any_command(self):
        for changes in [dict(host="-oProxyCommand=evil"), dict(user="root;command"), dict(port=0),
                        dict(root="/"), dict(root="/srv/../etc"), dict(root="/srv/path with spaces")]:
            with self.subTest(changes=changes), patch.object(release, "run") as runner:
                with self.assertRaises(release.PublishError):
                    self.store(**changes)
                runner.assert_not_called()

    def test_ssh_pins_host_and_does_not_include_key_content(self):
        store = self.store()
        with patch.object(release, "run", return_value=subprocess.CompletedProcess([], 0, '{"object":null}', "")) as runner:
            self.assertIsNone(store.fingerprint("vetra/desktop-update-tauri.json"))
        command = runner.call_args.args[0]
        self.assertIn("StrictHostKeyChecking=yes", command)
        self.assertIn("IdentitiesOnly=yes", command)
        self.assertIn("UserKnownHostsFile=" + str(self.hosts.resolve()), command)
        self.assertNotIn(self.key.read_text(), repr(runner.call_args))
        self.assertNotIn("root@", " ".join(command))

    def test_permission_failure_is_not_absence(self):
        with patch.object(release, "run", return_value=subprocess.CompletedProcess([], 1, "", "private diagnostic")):
            with self.assertRaisesRegex(release.PublishError, "SSH release operation failed"):
                self.store().fingerprint("vetra/desktop-update-tauri.json")

    def test_upload_checks_hash_and_cleans_only_temporary_file(self):
        store = self.store()
        source = self.root / "asset.zip"
        source.write_bytes(b"release fixture")
        with patch.object(store, "request", return_value={"written": True}) as request, patch.object(
                release, "run", return_value=subprocess.CompletedProcess([], 0, "", "")) as runner:
            self.assertTrue(store.put("vetra/v1.5.7/asset.zip", source, release.IMMUTABLE))
        calls = request.call_args_list
        self.assertEqual([call.args[0] for call in calls], ["prepare", "put", "discard"])
        self.assertEqual(calls[1].kwargs["expected"], {"size": source.stat().st_size, "sha256": release.fingerprint(source)[1]})
        self.assertIsNone(calls[1].kwargs["etag"])
        self.assertIn("/.incoming/", runner.call_args.args[0][-1])

    def test_failed_transfer_never_commits(self):
        store = self.store()
        source = self.root / "asset.zip"
        source.write_bytes(b"fixture")
        with patch.object(store, "request") as request, patch.object(
                release, "run", return_value=subprocess.CompletedProcess([], 1, "", "private diagnostic")):
            with self.assertRaisesRegex(release.PublishError, "upload failed"):
                store.put("vetra/v1.5.7/asset.zip", source, release.IMMUTABLE)
        self.assertEqual([call.args[0] for call in request.call_args_list], ["prepare", "discard"])


remote_spec = importlib.util.spec_from_file_location("release_ssh_remote", Path(__file__).with_name("desktop_release_ssh_remote.py"))
remote = importlib.util.module_from_spec(remote_spec)
remote_spec.loader.exec_module(remote)


class TauriPublicationTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.store = FakeStore()
        self.channel = "tauri-acceptance"
        self.feed = release.CHANNEL_FEEDS[self.channel]
        self.base = f"https://updates.example.invalid/{self.channel}"
        self.public_key = "UHVibGljS2V5"
        self.signature = "U2lnbmF0dXJl"
        self.version = "v1.7.37"
        self.name = f"vetra-{self.version}-windows-amd64-tauri-setup.exe"
        self.payload, self.manifest = self.write_candidate(b"MZtest-installer")
        self.public = self.make_public_readback()
        self.publisher = self.make_publisher(self.public)

    def make_publisher(self, public, verifier="verify-update"):
        return release.TauriPublisher(self.store, public, verifier, self.base, self.channel, self.public_key)

    def write_candidate(self, installer, asset=None):
        if installer is not None:
            (self.root / self.name).write_bytes(installer)
            size, digest = release.fingerprint(self.root / self.name)
            asset = {"size": size, "sha256": digest, "signature": self.signature}
        payload = {"version": self.version[1:], "notes": "fixture", "platforms": {"windows-x86_64": {
            **asset, "url": f"{self.base}/{self.version}/{self.name}",
        }}}
        manifest = self.root / self.feed
        manifest.write_text(json.dumps(payload), encoding="utf-8")
        components = self.root / "payload" / "vetra-components.json"
        components.parent.mkdir(exist_ok=True)
        components.write_text(json.dumps({"format": 1, "platform": "windows-amd64", "version": self.version,
                                         "buildId": "a" * 64, "update": {
                                             "endpoint": f"{self.base}/{self.feed}", "publicKey": self.public_key,
                                         }}), encoding="utf-8")
        return payload, manifest

    def make_public_readback(self):
        store = self.store
        channel = self.channel

        class Public:
            def check(self, url, size, digest, *, version):
                path = urlsplit(url).path.removeprefix(f"/{channel}/")
                data = store.objects.get(f"vetra/{path}")
                if data is None or (len(data), hashlib.sha256(data).hexdigest()) != (size, digest):
                    raise release.PublishError("HTTPS readback mismatch")

        return Public()

    def emulate_verifier(self, command, *, env):
        if env["VETRA_TAURI_UPDATE_PUBLIC_KEY"] != self.public_key or Path(command[2]).read_text() != self.signature:
            return subprocess.CompletedProcess(command, 1, "", "")
        size, digest = release.fingerprint(Path(command[1]))
        return subprocess.CompletedProcess(command, 0, json.dumps({
            "size": size, "sha256": digest, "signature": self.signature,
        }), "")

    def test_valid_candidate_stages_and_activates_only_its_channel(self):
        self.store.objects["vetra/desktop-update-tauri.json"] = b"production sentinel"
        with patch.object(release, "run", side_effect=self.emulate_verifier):
            self.assertEqual(self.publisher.stage(self.manifest, self.root), self.version)
            self.assertNotIn(self.publisher.latest_key, self.store.objects)
            self.assertEqual(self.publisher.activate(self.manifest, self.root), self.version)
            self.assertEqual(self.publisher.activate(self.manifest, self.root), self.version)
        self.assertEqual(self.store.objects["vetra/desktop-update-tauri.json"], b"production sentinel")
        self.assertEqual(self.store.objects[self.publisher.latest_key], self.manifest.read_bytes())

    def test_publisher_rejects_changed_bytes_and_channel_mismatch(self):
        with patch.object(release, "run", side_effect=self.emulate_verifier):
            (self.root / self.name).write_bytes(b"MZfake-installer")
            with self.assertRaisesRegex(release.PublishError, "differs from the feed"):
                self.publisher.stage(self.manifest, self.root)
            production = release.TauriPublisher(self.store, self.public, "verify-update", self.base, "tauri", self.public_key)
            with self.assertRaisesRegex(release.PublishError, "does not target this channel"):
                production.stage(self.manifest, self.root)
        self.assertEqual(self.store.writes, [])

    def test_public_readback_failure_keeps_latest_untouched(self):
        with patch.object(release, "run", side_effect=self.emulate_verifier):
            self.publisher.stage(self.manifest, self.root)
            self.store.objects[f"vetra/{self.version}/{self.name}"] = b"wrong HTTPS bytes"
            with self.assertRaisesRegex(release.PublishError, "HTTPS readback mismatch"):
                self.publisher.activate(self.manifest, self.root)
        self.assertNotIn(self.publisher.latest_key, self.store.objects)

    def test_mirror_publishes_downloads_without_activating_the_feed(self):
        portable = self.root / f"vetra-{self.version}-windows-amd64-portable.zip"
        portable.write_bytes(b"portable fixture")
        for file in (self.root / self.name, portable):
            digest = release.fingerprint(file)[1]
            file.with_suffix(file.suffix + ".sha256").write_text(f"{digest}  {file.name}\n", encoding="utf-8")
        archive = self.root / "vetra-windows-media-source.zip"
        archive.write_bytes(b"corresponding source fixture")
        media = self.root / "payload/media-runtime/manifest.json"
        media.parent.mkdir()
        media.write_text(json.dumps({"sourceArchive": archive.name,
                                     "sourceArchiveSha256": release.fingerprint(archive)[1]}), encoding="utf-8")
        self.assertEqual(self.publisher.mirror(self.version, self.root, archive), self.version)
        self.assertIn(f"vetra/{self.version}/{portable.name}", self.store.objects)
        self.assertIn(f"vetra/{self.version}/{archive.name}", self.store.objects)
        self.assertNotIn(self.publisher.latest_key, self.store.objects)

        portable.write_bytes(b"changed bytes")
        with self.assertRaisesRegex(release.PublishError, "Mirror checksum mismatch"):
            self.publisher.mirror(self.version, self.root, archive)

    @unittest.skipUnless(all(os.getenv(name) for name in (
        "VETRA_TEST_TAURI_RELEASE", "VETRA_TEST_TAURI_VERIFIER", "VETRA_TEST_OPENSSL",
    )), "requires an existing signed candidate, Rust verifier and OpenSSL")
    def test_signed_installer_round_trip_over_tls(self):
        source_dir = Path(os.environ["VETRA_TEST_TAURI_RELEASE"])
        candidate = json.loads((source_dir / self.feed).read_text(encoding="utf-8"))
        build = json.loads((source_dir / "payload" / "vetra-components.json").read_text(encoding="utf-8"))
        self.public_key = build["update"]["publicKey"]
        self.version = build["version"]
        self.name = f"vetra-{self.version}-windows-amd64-tauri-setup.exe"
        shutil.copyfile(source_dir / self.name, self.root / self.name)
        cert = self.root / "cert.pem"
        key = self.root / "tls-key.pem"
        subprocess.run([os.environ["VETRA_TEST_OPENSSL"], "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                        "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
                        "-keyout", str(key), "-out", str(cert)], check=True, capture_output=True, timeout=45)
        store = self.store
        prefix = f"/{self.channel}/"

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == "/redirect":
                    self.send_response(302)
                    self.send_header("Location", prefix + "missing")
                    self.end_headers()
                    return
                data = store.objects.get("vetra/" + self.path.removeprefix(prefix))
                if not self.path.startswith(prefix) or data is None:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(server.server_close)
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        origin = f"https://localhost:{server.server_port}"
        self.base = origin + prefix.rstrip("/")
        _, manifest = self.write_candidate(None, candidate["platforms"]["windows-x86_64"])
        trusted = ssl.create_default_context(cafile=str(cert))
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), release.NoRedirect(),
                                            urllib.request.HTTPSHandler(context=trusted))
        public = release.PublicHTTP(opener.open)
        publisher = self.make_publisher(public, os.environ["VETRA_TEST_TAURI_VERIFIER"])
        self.assertEqual(publisher.stage(manifest, self.root), self.version)
        self.assertEqual(publisher.activate(manifest, self.root), self.version)
        self.assertEqual(self.store.objects[publisher.latest_key], manifest.read_bytes())
        with self.assertRaises(urllib.error.HTTPError) as redirect:
            opener.open(origin + "/redirect")
        self.assertEqual(redirect.exception.code, 302)
        redirect.exception.close()

    def test_remote_namespaces_isolate_feed_and_version(self):
        directory = self.root / "server"
        directory.mkdir()
        (directory / self.channel / self.version).mkdir(parents=True)
        (directory / "tauri").mkdir()
        (directory / self.channel / self.feed).write_bytes(b"fixture")
        request = {"root": str(directory), "command": "probe", "version": self.version}
        self.assertFalse(remote.execute({**request, "channel": "tauri"})["version_exists"])
        self.assertTrue(remote.execute({**request, "channel": self.channel})["version_exists"])
        with self.assertRaisesRegex(ValueError, "latest feed"):
            remote.execute({"root": str(directory), "channel": self.channel, "command": "get", "key": "vetra/desktop-update-tauri.json"})


@unittest.skipUnless(os.name == "posix", "Linux server file operations")
class RemoteFileTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.base = Path(self.directory.name)
        self.root = self.base / "tauri"
        self.root.mkdir()

    def call(self, command, **values):
        return remote.execute({"root": str(self.base), "channel": "tauri", "command": command, **values})

    def upload(self, content):
        import uuid
        token = uuid.uuid4().hex
        self.call("prepare", token=token)
        (self.root / ".incoming" / token).write_bytes(content)
        return {"token": token, "expected": {"size": len(content), "sha256": hashlib.sha256(content).hexdigest()}}

    def test_immutable_create_sets_nginx_readable_permissions_and_cannot_replace(self):
        key = "vetra/v1.5.7/asset.zip"
        previous_umask = os.umask(0o077)
        try:
            self.assertTrue(self.call("put", key=key, **self.upload(b"release"))["written"])
        finally:
            os.umask(previous_umask)
        self.assertEqual((self.root / "v1.5.7").stat().st_mode & 0o777, 0o755)
        self.assertEqual((self.root / "v1.5.7/asset.zip").stat().st_mode & 0o777, 0o644)
        self.assertFalse(self.call("put", key=key, **self.upload(b"changed"))["written"])
        self.assertEqual((self.root / "v1.5.7/asset.zip").read_bytes(), b"release")

    def test_interrupted_or_corrupt_upload_leaves_latest_untouched(self):
        self.call("put", key="vetra/desktop-update-tauri.json", **self.upload(b"old"))
        upload = self.upload(b"partial")
        upload["expected"]["size"] += 10
        with self.assertRaisesRegex(ValueError, "size/hash"):
            self.call("put", key="vetra/desktop-update-tauri.json", etag=hashlib.sha256(b"old").hexdigest(), **upload)
        self.assertEqual((self.root / "desktop-update-tauri.json").read_bytes(), b"old")

    def test_latest_requires_matching_previous_hash_and_is_atomic(self):
        self.call("put", key="vetra/desktop-update-tauri.json", **self.upload(b"old"))
        old = hashlib.sha256(b"old").hexdigest()
        self.assertTrue(self.call("put", key="vetra/desktop-update-tauri.json", etag=old, **self.upload(b"new"))["written"])
        self.assertFalse(self.call("put", key="vetra/desktop-update-tauri.json", etag=old, **self.upload(b"stale writer"))["written"])
        self.assertEqual((self.root / "desktop-update-tauri.json").read_bytes(), b"new")

    def test_simultaneous_latest_writers_cannot_both_win(self):
        from concurrent.futures import ThreadPoolExecutor
        self.call("put", key="vetra/desktop-update-tauri.json", **self.upload(b"old"))
        previous = hashlib.sha256(b"old").hexdigest()
        uploads = [self.upload(b"first"), self.upload(b"second")]
        ready = threading.Barrier(2)

        def activate(upload):
            ready.wait(timeout=5)
            return self.call("put", key="vetra/desktop-update-tauri.json", etag=previous, **upload)["written"]

        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertEqual(sorted(executor.map(activate, uploads)), [False, True])
        self.assertIn((self.root / "desktop-update-tauri.json").read_bytes(), (b"first", b"second"))

    def test_version_cannot_be_conditionally_replaced(self):
        key = "vetra/v1.5.7/asset.zip"
        self.call("put", key=key, **self.upload(b"old"))
        with self.assertRaisesRegex(ValueError, "cannot be replaced"):
            self.call("put", key=key, etag=hashlib.sha256(b"old").hexdigest(), **self.upload(b"new"))

    def test_symlinks_and_path_traversal_never_escape_release_directory(self):
        for key in ("vetra/../outside", "/vetra/feed.json", "vetra/v1.5.7/../../outside"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.call("stat", key=key)
        outside = self.root / "outside"
        outside.mkdir()
        (self.root / "v1.5.7").symlink_to(outside, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "symlinks"):
            self.call("put", key="vetra/v1.5.7/asset.zip", **self.upload(b"data"))
        self.assertEqual(list(outside.iterdir()), [])

    def test_missing_is_distinct_from_invalid_object_and_readback_is_hashed(self):
        self.assertEqual(self.call("get", key="vetra/desktop-update-tauri.json"), {"object": None})
        self.call("put", key="vetra/desktop-update-tauri.json", **self.upload(b"signed fixture"))
        value = self.call("get", key="vetra/desktop-update-tauri.json")
        self.assertEqual(base64.b64decode(value["content"]), b"signed fixture")
        self.assertEqual(value["sha256"], hashlib.sha256(b"signed fixture").hexdigest())
        (self.root / "v1.5.7").mkdir()
        (self.root / "v1.5.7/asset.zip").mkdir()
        with self.assertRaisesRegex(ValueError, "regular"):
            self.call("stat", key="vetra/v1.5.7/asset.zip")


if __name__ == "__main__":
    unittest.main()
