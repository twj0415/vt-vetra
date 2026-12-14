# Vetra quick start

[简体中文](QUICKSTART.md) · English · [Project home](README.en.md)

## Open Vetra for the first time

Follow the local development steps to run Vetra from source on Windows x64. The website demo lets you try basic chat and canvas editing and resets on refresh. [Develop locally](#develop-locally) · [Demo instructions (Chinese)](website/README.md#运行)

## Save your first canvas

You can complete these steps without an account or API key. The Chinese labels match the desktop interface.

1. In the sidebar, select Projects (`作品`) and click Start creating (`开始创作`) to open a new canvas.
2. Drag an image from File Explorer onto the canvas. [Example reference image](website/public/demo-assets/wheat-field-with-cypresses.jpg)
3. Once the image loads, press `Ctrl+S` and check for Saved locally (`已保存在本地`) at the top. If the save is incomplete, follow the prompt before closing.
4. Quit and reopen Vetra. Open the canvas again from Projects and check that the image is still there.

## Generate your first image

Your provider receives the prompt and any reference media in the request. Check its pricing and usage limits before submitting.

1. In Settings → Model configuration (`设置 → 模型配置`), add a channel with its base URL and API key. Add a text model and an image model, select a protocol for each, then click Save channel (`保存渠道`). If your provider supports the compatible APIs, choose `OpenAI Chat Completions` for text and `OpenAI Images` for images. [Model configuration (Chinese)](docs/content/docs/backend/desktop-account.mdx)
2. In Settings → Basic settings → Default models (`设置 → 基础设置 → 默认模型`), choose an available text model as the Assistant model (`助手模型`). If you leave it unset, Vetra prepares generation requests with the Default text model (`默认文本模型`).
3. In Create → Image (`创作 → 图片`), select your image model and enter a prompt such as “A landscape poster in deep green and wheat yellow.” Set the output count to one and click Generate image (`生成图片`). If the assistant asks for details, answer to continue.
4. Check progress in Tasks (`任务`) and view the result in Create. If generation fails, select View details (`查看详情`) on the result card to open the task log. If a submission is awaiting confirmation, check the original task before retrying.

## Workspace and backups

Find your workspace in Settings → Storage (`设置 → 存储设置`). Save your work and quit Vetra before copying the entire workspace. To keep WebView drafts, also back up the WebView data directory. [Data locations and backups (Chinese)](docs/desktop-install.md#数据保留)

## Develop locally

Install Bun and the other Windows desktop development tools before running from source. Run the commands below in CMD. [Set up the development environment (Chinese)](docs/desktop-local-development.md#准备开发环境)

**1. Install Bun first**

If Bun is missing, run this command in CMD.

```cmd
winget install --id Oven-sh.Bun --exact --source winget --scope user
```

If WinGet is unavailable, follow Bun's official installation guide. [Bun installation guide](https://bun.com/docs/installation)

**2. Close and reopen your terminal**

After installing or updating the tools, close the current CMD window and open a new one. Run `bun --version` to confirm Bun is installed.

**3. Start from the repository root**

In CMD, change to the repository root and run the following command.

```cmd
.\desktop\start-dev.cmd -CheckOnly -Verbose
.\desktop\start-dev.cmd
```

The first command checks the development tools. The second builds Vetra, prepares the official protocol plugins, and opens the desktop window. Add `-WithMedia` to the second command when you need FFmpeg and FFprobe. [Windows development setup (Chinese)](docs/desktop-local-development.md#准备开发环境)

[Toolchain and local validation (Chinese)](docs/desktop-local-development.md) · [Build and release (Chinese)](docs/desktop-release.md)
