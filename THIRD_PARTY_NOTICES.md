# Third-party notices

This file records direct dependencies and selected bundled assets. Website
and desktop frontend builds generate `BUNDLED-JS-LICENSES.md` from the JavaScript
packages included in each build. The Windows package also includes
`vetra-dependencies.json` for the Rust, Go, Node, assistant, and media runtimes.

The [Vetra Personal Use License](LICENSE) covers Vetra's original material
as specified there. Prior MIT grants remain in effect. Each component below
remains subject to its own license. See [NOTICE](NOTICE) for upstream sources.

## Frontend runtime dependencies

Versions are locked by `web/bun.lock`.

| License | Direct packages |
| --- | --- |
| GPL-2.0-or-later | `@ffmpeg/core` |
| Apache-2.0 | `@mediapipe/tasks-vision`, `class-variance-authority`, `localforage`, `react-aria-components`, `streamdown` |
| BSD-2-Clause | `mammoth` |
| ISC | `idb`, `lucide-react` |
| OFL-1.1 | `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono` |
| MIT | `@ant-design/icons`, `@ant-design/x`, `@excalidraw/excalidraw`, `@ffmpeg/ffmpeg`, `@ffmpeg/util`, `@lobehub/icons`, `@react-three/drei`, `@react-three/fiber`, `@tanstack/react-query`, `@tanstack/react-virtual`, `@tiptap/core`, `@tiptap/extension-character-count`, `@tiptap/extension-color`, `@tiptap/extension-highlight`, `@tiptap/extension-placeholder`, `@tiptap/extension-text-align`, `@tiptap/extension-text-style`, `@tiptap/extensions`, `@tiptap/pm`, `@tiptap/react`, `@tiptap/starter-kit`, `@vidstack/react`, `antd`, `axios`, `clsx`, `copy-to-clipboard`, `dayjs`, `fflate`, `file-saver`, `json-canonicalize`, `leafer-ui`, `motion`, `nanoid`, `react`, `react-dom`, `react-markdown`, `react-router`, `recharts`, `remark-gfm`, `shadcn`, `tailwind-merge`, `tailwindcss`, `three`, `three-stdlib`, `tw-animate-css`, `zustand` |

Development-only packages are not shipped in the application. Their declared
licenses are MIT or Apache-2.0 and can be inspected after `bun install`.

### FFmpeg.wasm

`@ffmpeg/core` 0.12.10 declares `GPL-2.0-or-later`. Its package metadata points
to the [FFmpeg.wasm project](https://github.com/ffmpegwasm/ffmpeg.wasm). The
[v12.15 source tree](https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v12.15)
contains the `@ffmpeg/core` 0.12.10 package definition, Dockerfile and build
scripts for the shipped WASM core. Builds that bundle this core must preserve the GPL notice and satisfy
the GPL source-distribution requirements.
The Windows payload includes the GPL v2 text at
`third-party-licenses/FFmpeg-WASM-GPL-2.0.txt`.
The GPL governs the FFmpeg.wasm core. The desktop release guide lists the
notices and corresponding source that accompany a binary release.

## Image layer PSD export

`web/src/lib/image-layers/encode.ts` follows the isolated RGBA layer export and
bottom-to-top alpha-compositing workflow in Qwen-Image-Layered, pinned to commit
`54c4fe47e76d745775e03fc66ee38457280ed9ea`:

- <https://github.com/QwenLM/Qwen-Image-Layered/blob/54c4fe47e76d745775e03fc66ee38457280ed9ea/src/app.py>
- <https://github.com/QwenLM/Qwen-Image-Layered/blob/54c4fe47e76d745775e03fc66ee38457280ed9ea/src/tool/combine_layers.py>

The upstream project is licensed under Apache-2.0. The implementation here is
independently written TypeScript: it does not bundle upstream model weights,
Python code, Gradio, torch or Diffusers. It omits upstream resizing, uses an
explicit bottom-to-top document contract, and writes PSD with the MIT-licensed
`ag-psd` 31.0.3 dependency instead of psd-tools.

`ag-psd`: Copyright (c) 2016 Agamnentzar. Its MIT license and copyright notice
remain in the installed package and must be retained when distributing bundled
code. Source: <https://github.com/Agamnentzar/ag-psd>. The exact distribution and
transitive dependencies are recorded in `web/bun.lock`.

```text
The MIT License (MIT)
Copyright (c) 2016 Agamnentzar

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Go runtime dependencies

Versions are locked by `backend/go.sum`.

| License | Direct modules |
| --- | --- |
| Apache-2.0 | `github.com/volcengine/volc-sdk-golang` |
| BSD-3-Clause | `golang.org/x/net`, `golang.org/x/sync`, `golang.org/x/sys` |
| MIT | `github.com/gin-gonic/gin`, `github.com/google/uuid`, `gorm.io/driver/sqlite`, `gorm.io/gorm` |

The SQLite driver includes the SQLite library, which is in the public domain,
and cgo bindings distributed under their package license.

## Bundled runtime files

| Repository paths | Origin and terms |
| --- | --- |
| `web/public/mediapipe/wasm/*`, `web/public/canvas/models/blaze-face-full-range-sparse.tflite` | MediaPipe Tasks Vision distribution, Apache-2.0 |
| `web/public/three/basis/*` | Basis Universal transcoder distributed with three.js; Apache-2.0 |
| `web/public/canvas/models/facecap.glb` | three.js example face-cap model; distributed with the MIT-licensed three.js examples |

Development can use the Gyan FFmpeg 8.0.1 Essentials build under
GPL-3.0-or-later. The upstream `LICENSE` and `README.txt` are included in
`media-runtime/`. The manifest records the archive and binary digests and
points to [the FFmpeg source revision](https://github.com/FFmpeg/FFmpeg/commit/894da5ca7d).
The corresponding source for the shipped build also covers linked libraries
and the build instructions required by its license.

The public Windows desktop artifacts use the Vetra build of FFmpeg 8.0.1
with x264 and x265 under GPL-3.0-or-later. The release includes the matching
source archives and build script in `vetra-windows-media-source.zip`. The
runtime manifest identifies the archive by SHA-256.

## Images and demonstration media

Vetra maintains the README wordmark and the logos, folder covers, lighting
thumbnails, and short-drama style thumbnails in `web/public`. See [LICENSE](LICENSE)
for the terms covering Vetra's own assets, including prior MIT grants.

The website demo and quick start guides use Vincent van Gogh's *Wheat
Field with Cypresses*, object 436535 in The Met's Open Access collection, under
CC0. The website includes the accompanying credits at `demo-assets/CREDITS.md`
and the GitHub and New API icon notice at `assets/brand-icons-LICENSE.txt`.

[Artwork record](https://www.metmuseum.org/art/collection/search/436535) · [Open Access policy](https://www.metmuseum.org/policies/image-resources)

## Protocol packages and trademarks

Directories under `plugin-packages/` are vetra protocol descriptions and
adapters. Generated `.vetra-plugin` archives are build artifacts and are not
committed to the public source snapshot. Provider names identify compatible
APIs only. For example, the `openai-images` adapter declares image generation
and reference-image editing. The provider supplies model access, credentials,
usage limits, and pricing. See the protocol manifest for the exact request
and response fields.
