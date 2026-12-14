import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");

describe("desktop release build contract", () => {
    test("uses the Tauri Windows release and signature entrypoints", () => {
        const script = readFileSync(resolve(root, "scripts/build-vetra-tauri-windows.ps1"), "utf8");
        expect(script).toContain("./cmd/desktop-sidecar");
        expect(script).toContain("windows-release");
        expect(script).toContain("write-vetra-tauri-release-inventory.ps1");
        const signing = readFileSync(resolve(root, "scripts/prepare-vetra-tauri-update.ps1"), "utf8");
        expect(signing).toContain("vetra-verify-update");
        expect(signing).toContain("desktop-update-tauri.json");
        expect(existsSync(resolve(root, "backend/cmd/desktop/main.go"))).toBe(false);
    });

    test("runs web tests with isolated mocks", () => {
        const packageJson = JSON.parse(readFileSync(resolve(root, "web/package.json"), "utf8")) as {
            scripts?: Record<string, string>;
        };

        expect(packageJson.scripts?.test).toContain("scripts/run-test-suite.mjs");
        const testRunner = readFileSync(resolve(root, "web/scripts/run-test-suite.mjs"), "utf8");
        expect(testRunner).toContain('source.includes("globalThis")');
        expect(testRunner).toContain("for (const file of isolated) run([file])");
    });

    test("locks the release version and injects Go build metadata", () => {
        const script = readFileSync(resolve(root, "scripts/build-vetra-tauri-windows.ps1"), "utf8");
        const version = readFileSync(resolve(root, "VERSION"), "utf8").trim();

        expect(version).toMatch(/^v\d+\.\d+\.\d+/);
        expect(script).toContain("ReadAllText((Join-Path $repo 'VERSION'))");
        expect(script).toContain("$env:CANVAS_BUILD_VERSION = $Version");
        expect(script).toContain("buildinfo.Version=$Version");
        expect(script).toContain("buildinfo.Commit=$commit");
        expect(script).toContain("buildinfo.BuildTime=$buildTime");
        expect(script).toContain("-trimpath");
        expect(script).toContain("'plugin-packages'");
        expect(script).toContain("resolve-official-plugin-archives.ps1");
    });

    test("publishes installer and portable desktop assets to GitHub releases", () => {
        const publisher = readFileSync(resolve(root, "scripts/publish-vetra-github-release.ps1"), "utf8");

        expect(publisher).toContain("windows-amd64-portable.zip");
        expect(publisher).toContain("gh release create $version @assets");
        expect(publisher).toContain("--verify-tag");
    });

    test("builds and verifies the portable archive from the release payload", () => {
        const script = readFileSync(resolve(root, "scripts/build-vetra-tauri-windows.ps1"), "utf8");

        expect(script).toContain("windows-amd64-portable.zip");
        expect(script).toContain("$archive.Entries");
        expect(script).toContain("$component.sha256");
        expect(script).toContain('"$asset.sha256"');
    });

    test("keeps every source file required by the local release gate", () => {
        const gate = readFileSync(resolve(root, "scripts/build-vetra-tauri-windows.ps1"), "utf8");
        const exporter = readFileSync(resolve(root, "scripts/public-release-export.sh"), "utf8");

        expect(gate).toContain("release-ui");
        expect(existsSync(resolve(root, "web/scripts/local-workspace-network-check.mjs"))).toBe(true);
        expect(exporter).toContain("--include='web/scripts/local-workspace-network-check.mjs'");
    });
});
