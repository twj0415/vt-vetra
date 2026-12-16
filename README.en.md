<p align="center">
  <img src="assets/readme/vt-wordmark.svg" width="960" alt="Vetra">
</p>

<p align="center">
  <strong>A local-first platform for AI-assisted creation</strong><br>
  Develop ideas in chat, connect text, images, and video on an infinite canvas, and save your work locally.
</p>

<p align="center">
  <a href="https://github.com/twj0415/vt-vetra/releases/latest"><strong>Download</strong></a> ·
  <a href="QUICKSTART.en.md">Quick start</a> ·
  <a href="docs/index.md" hreflang="zh">Docs (ZH)</a> ·
  <a href="README.md">简体中文</a>
</p>

<p align="center">
  <strong>Personal use only. No commercial use.</strong> <a href="#license">License</a>
</p>

![The Last Delivery on the canvas, with a script and storyboard linked to three first frames and their video nodes](assets/readme/canvas.jpg)

<p align="center">
  <em>The Last Delivery</em> · Three first frames imported, videos pending · <a href="assets/readme/canvas-prompt-panel.jpg">View the prompt for shot 2</a>
</p>

## Quick start

On Windows x64, you can create a canvas, import media, and save your work without an account or API key.

1. **Open Vetra.** Run the installer or extract the entire portable archive and open `Vetra.exe`. [Download and installation](QUICKSTART.en.md#open-vetra-for-the-first-time)
2. **Save a canvas.** In Projects (`作品`), select Start creating (`开始创作`). Drop in an image, press `Ctrl+S`, and click the save icon in the top bar to check its status.
3. **Generate an image.** Configure an assistant model and an image model, then enter a prompt in Create → Image. [Model setup and first image](QUICKSTART.en.md#generate-your-first-image)

Vetra stores projects and media locally by default. When you use an external model, the provider receives the prompt and reference media in that request and sets its own prices. [Workspace and backups](QUICKSTART.en.md#workspace-and-backups)

## Product overview

| Feature | What you can do |
| --- | --- |
| **Create** | Switch between text, image, and video in one conversation. Attach references and choose a model. |
| **Canvas** | Connect media and text with nodes, edit prompts and settings, and reopen a saved canvas from Projects. |
| **Assistant** | Attach selected nodes or media to give the assistant context for brainstorming and refining prompts. |
| **Tasks** | Track progress, check why a task failed, and inspect request logs. |
| **Assets** | Organize imported and generated media and add saved assets to a canvas. |
| **Extensions** | Create or import reusable skills and connect providers through model channels and protocol plugins. |

<p align="center">
  <a href="assets/readme/create.jpg"><img src="assets/readme/create.jpg" width="49%" alt="Video mode in Create with a reference image and a motion prompt"></a>
  <a href="assets/readme/assets.jpg"><img src="assets/readme/assets.jpg" width="49%" alt="Three reusable first frames in the asset library"></a>
</p>

[Feature list (Chinese)](docs/content/docs/overview/features.mdx) · [Model configuration (Chinese)](docs/content/docs/backend/desktop-account.mdx) · [Plugins (Chinese)](docs/content/docs/plugins/plugin-system.mdx)

## Develop from source

Vetra uses a Tauri desktop shell, a React interface, a local Go service, and a SQLite workspace. Install the Windows toolchain and open CMD at the repository root. Run the first command to check your setup, then the second to launch Vetra.

```cmd
.\desktop\start-dev.cmd -CheckOnly -Verbose
.\desktop\start-dev.cmd
```

[Development setup](QUICKSTART.en.md#develop-locally) · [Isolated workspace (Chinese)](docs/desktop-local-development.md) · [Contributing (Chinese)](CONTRIBUTING.md) · [Open an issue](https://github.com/twj0415/vt-vetra/issues/new/choose) · [Report a vulnerability (Chinese)](SECURITY.md)

## License

**Vetra's own material in this version is for personal use only. Commercial use is prohibited.** You may run, copy, and modify it on your own devices. Resale, redistribution, hosting for others, business use, and paid client work are prohibited. [Full license terms](LICENSE)

Each release carries its own license. Previously MIT-licensed material, including the corresponding code in `v0.1.0` and `v0.1.1`, remains available under MIT. Upstream code, third-party components, and assets are subject to their respective licenses. [Upstream sources](NOTICE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
