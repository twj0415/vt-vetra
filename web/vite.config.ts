import { dirname, extname, join, resolve } from "node:path";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, normalizePath, type Plugin } from "vite";

import { resolveHeavyMediaEnabled } from "./media-build-mode";

const webDir = dirname(fileURLToPath(import.meta.url));
const versionFile = normalizePath(resolve(webDir, "../VERSION"));
const versionOverride = process.env.CANVAS_BUILD_VERSION?.trim();
const appVersion = versionOverride || readFileSync(versionFile, "utf8").trim();
const heavyMediaEnabled = resolveHeavyMediaEnabled(process.env.VETRA_FULL_MEDIA_RESOURCES);

function pdfPreviewAssets(): Plugin {
    const pdfDist = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
    const prefix = "/pdf-preview/";
    const assets = new Map([[`${prefix}pdf.worker.js`, join(pdfDist, "build/pdf.worker.min.mjs")]]);
    for (const directory of ["cmaps", "iccs", "standard_fonts", "wasm"]) {
        for (const file of readdirSync(join(pdfDist, directory))) {
            assets.set(`${prefix}${directory}/${file}`, join(pdfDist, directory, file));
        }
    }
    return {
        name: "vetra-pdf-preview-assets",
        configureServer(server) {
            server.middlewares.use((request, response, next) => {
                const url = request.url?.split("?", 1)[0] ?? "";
                const file = assets.get(url);
                if (!file) return next();
                const extension = extname(url);
                const type = extension === ".js" ? "text/javascript" : extension === ".wasm" ? "application/wasm" : "application/octet-stream";
                response.setHeader("Content-Type", type);
                response.end(readFileSync(file));
            });
        },
        generateBundle() {
            for (const [url, file] of assets) this.emitFile({ type: "asset", fileName: url.slice(1), source: readFileSync(file) });
        },
    };
}

function excalidrawFontBindings(): Plugin {
    const invoker = /function (\w+)\(\s*(\w+),\s*(\w+),\s*(\w+),\s*(\w+),\s*(\w+)\s*\)\s*\{\s*(?:let|const) \w+\s*=\s*\3\.length;[\s\S]*?argTypes array size mismatch![\s\S]*?\w+\(Function,\s*\w+\)\.apply\(null,\s*\w+\)[\s\S]*?\}\s*(?=function )/;
    const createInvoker = `function $1(humanName, argTypes, classType, cppInvoker, target) {
        if (argTypes.length < 2) throw new TypeError("Invalid Excalidraw font binding");
        const [returnType, thisType, ...parameterTypes] = argTypes;
        const isClassMethod = thisType !== null && classType !== null;
        const wiredTypes = isClassMethod ? [thisType, ...parameterTypes] : parameterTypes;
        const needsDestructorStack = argTypes.slice(1).some(type => type !== null && type.destructorFunction === undefined);
        return Object.defineProperty(function (...args) {
            if (args.length !== parameterTypes.length) throw new TypeError(humanName + " expected " + parameterTypes.length + " arguments");
            const values = isClassMethod ? [this, ...args] : args;
            const destructors = needsDestructorStack ? [] : null;
            const wired = wiredTypes.map((type, index) => type.toWireType(destructors, values[index]));
            const result = cppInvoker(target, ...wired);
            if (destructors) {
                while (destructors.length) {
                    const value = destructors.pop();
                    destructors.pop()(value);
                }
            } else {
                wiredTypes.forEach((type, index) => type.destructorFunction?.(wired[index]));
            }
            if (returnType.name !== "void") return returnType.fromWireType(result);
        }, "name", { value: humanName, configurable: true });
    }`;
    return {
        name: "vetra-excalidraw-font-bindings",
        enforce: "pre",
        config: () => ({ optimizeDeps: { exclude: ["@excalidraw/excalidraw"] } }),
        transform(source, id) {
            if (!/\/node_modules\/@excalidraw\/excalidraw\/dist\/(?:dev\/chunk-OKSO7T74|prod\/chunk-EIO257PC)\.js$/.test(normalizePath(id))) return;
            // The bundled Emscripten glue uses string compilation for its JS wrappers.
            const namedFunction = /new Function\(\s*"body",\s*`return function \$\{(\w+)\}\(\) \{[\s\S]*?return body\.apply\(this, arguments\);\s*\};\s*`\s*\)\(\s*(\w+)\s*\)/;
            const dynCall = /new Function\(\s*"dynCall",\s*"rawFunction",\s*\w+\s*\)\(\s*(\w+)\s*,\s*(\w+)\s*\)/;
            if (!namedFunction.test(source) || !dynCall.test(source) || !invoker.test(source)) this.error("Excalidraw font bindings changed. Recheck CSP compatibility.");
            return source.replace(namedFunction, 'Object.defineProperty(function (...args) { return $2.apply(this, args); }, "name", { value: $1, configurable: true })')
                .replace(dynCall, "((...args) => $1($2, ...args))")
                .replace(invoker, createInvoker);
        },
    };
}

function pruneOptionalMediaPlugin(): Plugin {
    let dist: string;
    return {
        name: "vetra-prune-optional-media",
        apply: "build",
        configResolved(config) {
            dist = resolve(config.root, config.build.outDir);
        },
        closeBundle() {
            if (heavyMediaEnabled) return;
            for (const directory of ["mediapipe", "lighting-presets", "three"]) {
                rmSync(resolve(dist, directory), { recursive: true, force: true });
            }
            rmSync(resolve(dist, "canvas/models/blaze-face-full-range-sparse.tflite"), { force: true });
            const staticDir = resolve(dist, "static");
            if (!existsSync(staticDir)) return;
            for (const file of readdirSync(staticDir)) {
                if (file.startsWith("ffmpeg-core-")) rmSync(resolve(staticDir, file), { force: true });
            }
        },
    };
}

export default defineConfig({
    plugins: [
        react(),
        pdfPreviewAssets(),
        excalidrawFontBindings(),
        pruneOptionalMediaPlugin(),
        {
            name: "vetra-watch-version",
            apply: "serve",
            configResolved(config) {
                if (!versionOverride) config.configFileDependencies.push(versionFile);
            },
        },
    ],
    define: {
        __APP_VERSION__: JSON.stringify(appVersion),
        __VETRA_HEAVY_MEDIA_ENABLED__: JSON.stringify(heavyMediaEnabled),
        "import.meta.env.VITE_APP_VERSION": JSON.stringify(appVersion),
    },
    resolve: {
        alias: {
            "@": resolve(webDir, "src"),
        },
    },
    build: {
        license: { fileName: "BUNDLED-JS-LICENSES.md" },
        // Keep the SPA route `/assets` distinct from Vite's emitted static files.
        // Otherwise vite preview treats `/assets` as the physical asset directory
        // and a direct refresh of the asset library can return 404.
        assetsDir: "static",
        rolldownOptions: {
            output: {
                strictExecutionOrder: true,
                codeSplitting: {
                    // Keep route-level lazy imports isolated. Recursively merging dependencies
                    // pulls unrelated pages into the initial modulepreload graph.
                    includeDependenciesRecursively: false,
                    minSize: 40 * 1024,
                    groups: [
                        {
                            // Shared interop helpers must not be emitted into a route entry:
                            // AntD would import that entry back and execute its bootstrap early.
                            name: "vendor-babel-runtime",
                            minSize: 0,
                            test: /node_modules[\\/]@babel[\\/]runtime[\\/]/,
                            priority: 40,
                        },
                        {
                            name: "vendor-react",
                            test: /node_modules[\\/](?:react(?:-dom|-router|-router-dom)?|scheduler|zustand|use-sync-external-store|@tanstack[\\/](?:query-core|react-query))[\\/]/,
                            priority: 30,
                        },
                        {
                            name: "vendor-icons",
                            test: /node_modules[\\/](?:lucide-react|@ant-design[\\/]icons)[\\/]/,
                            priority: 20,
                            entriesAware: true,
                            entriesAwareMergeThreshold: 48 * 1024,
                        },
                        {
                            name: "vendor-antd",
                            test: /node_modules[\\/](?:antd|@ant-design|@rc-component|rc-[^\\/]+|dayjs)[\\/]/,
                            priority: 10,
                            entriesAware: true,
                            entriesAwareMergeThreshold: 80 * 1024,
                        },
                    ],
                },
            },
        },
    },
});
