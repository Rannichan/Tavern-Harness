<p align="center">
  <a href="https://rannichan.github.io/Tavern-Harness/">
    <img alt="Tavern Harness logo" src="https://raw.githubusercontent.com/Rannichan/Tavern-Harness/main/public/tavern-harness-logo.png" width="128">
  </a>
</p>
<p align="center">
  <a href="https://github.com/Rannichan/Tavern-Harness"><img alt="GitHub Repository" src="https://img.shields.io/badge/github-repository-181717?style=flat-square&logo=github&logoColor=white" /></a>
  <a href="https://discord.gg/kPSWGeaHx"><img alt="Discord" src="https://img.shields.io/badge/discord-community-5865F2?style=flat-square&logo=discord&logoColor=white" /></a>
  <a href="https://rannichan.github.io/Tavern-Harness/wiki.html"><img alt="Wiki" src="https://img.shields.io/badge/wiki-documentation-2563EB?style=flat-square" /></a>
  <a href="https://www.npmjs.com/package/tavern-harness"><img alt="npm" src="https://img.shields.io/npm/v/tavern-harness?style=flat-square" /></a>
</p>

<p align="center">
  <strong>English</strong> | <a href="README.zh.md">简体中文</a>
</p>

# Tavern Harness · Harness for Role-Play

<a id="demo"></a>
## 1 · Gameplay Demos

[![Gameplay demos](docs/assets/demo-link-en.png)](https://rannichan.github.io/Tavern-Harness/index.html#demo)

<a id="run"></a>
## 2 · Getting Started

### Option 1: Download the Installer (Recommended)

If you prefer not to install Node.js, download the latest installer directly:

- [Download the latest desktop or Android installer](https://rannichan.github.io/Tavern-Harness/index.html#start)
- [View all GitHub Releases](https://github.com/Rannichan/Tavern-Harness/releases)

### Option 2: One-Command Start

No repository clone or global installation is required:

```bash
npx tavern-harness
```

The first run downloads the package, starts a service accessible on your LAN, and opens your browser automatically. Optional arguments:

```bash
npx tavern-harness --no-open
npx tavern-harness --port 5273
npx tavern-harness --host 127.0.0.1  # Restrict access to this computer
npx tavern-harness --workspace /absolute/path/to/workspace
```

### Skills

Install remote Skills with the standard Agent Skills CLI:

```bash
npx skills add <owner/repo> --skill <skill-name> --agent universal -y
# Add -g for a user-wide installation
```

Tavern Harness discovers Skills automatically from the standard `.agents/skills/` directories (`./.agents/skills` for the current project and `~/.agents/skills` for the current user). It does not ship a separate Skill install command or its own download protocol. Skills installed with the skills CLI can be removed directly from the Skills panel, which runs `npx skills remove` for the matching scope. To install a Skill from a local folder, open the Skills panel in the web UI and choose **Install Skill**.

The Tavern Keeper can also request a user-wide installation through the `install_skill` tool, which always runs the skills CLI with `-g` (`~/.agents/skills`), or removal of an installed Skill through `uninstall_skill`. Tavern Harness shows the exact `npx skills add` command or the Skill to be removed and waits for your confirmation before running it. After installation, the Skill package is mounted read-only under the session's `$SKILLS_DIR`; uninstalling removes the installed files and any mounted copy in the session workspace. In YOLO mode, these confirmations are auto-approved. Running the skills CLI inside the sandbox shell is rejected because its HOME and workspace are isolated from the real Skill directories.

### Option 3: Global Installation (Recommended for Regular Use)

Install once, then start Tavern Harness from any directory:

```bash
npm install -g tavern-harness
tavern-harness
```

To update it:

```bash
npm update -g tavern-harness
```

To uninstall it:

```bash
npm uninstall -g tavern-harness
```

### Option 4: Build from Source

```bash
git clone https://github.com/Rannichan/Tavern-Harness.git
cd Tavern-Harness
npm install
npm run dev      # Defaults to port 5173 and automatically tries the next port if occupied
```

### Configure a Model Provider on First Launch

After starting the app, open **Settings → Model Service Provider**:

1. **Add a provider**: enter a name, Base URL, and API Key. Any OpenAI-compatible `chat/completions` API is supported, including OpenAI, DeepSeek, Qwen, SiliconFlow, Ollama, LM Studio, and self-hosted vLLM.
2. **Test the connection**: the app fetches the model list automatically. If the target service does not expose CORS headers, requests are forwarded through the built-in same-origin proxy for private-network or LAN addresses. On success, the Base URL is rewritten to its proxy form and saved.
3. **Select a model**: click the model name at the top of the chat page, then return to the conversation and start chatting.

### Import a Gameplay and Start Playing

Download the gameplay file below. Click **Import** in the upper-left corner, then import the file you downloaded to create a complete game environment—including characters, lorebooks, tools, and more—and start playing right away:

[th-demo-affinity-gameplay-en.json](./docs/assets/gameplay/th-demo-affinity-gameplay-en.json)

### Data Storage

Tavern data is stored locally on the host and shared by browsers that open the same Tavern Harness instance. Language and theme remain browser-specific.

<a id="features"></a>
## 3 · Features

### 🍺 The Tavern Keeper Is Always Ready to Help

Whether you are creating a character card, designing a tabletop RPG scenario, or simply unsure where to begin, ask the Tavern Keeper.

The tavern is designed around AI assistance to make creating and playing games easier.

### 🛠️ Tools and Tool Plugins

Characters are more than chat partners: they are **agents with extensible tools**. Equip each character with the abilities needed for richer gameplay.

The tavern includes essential tools such as dice rolling and a default, editable **Memory** tool. Memory lets characters keep important preferences, world details, plot progress, and agreements in a local long-term-memory store. You can also ask the Tavern Keeper to **create any tool you need**.

### 💬 Multi-Character Group Chats

Each room supports up to **six characters** and provides a turn-order board for managing group conversations.

Use **@mentions** and **skip** to create natural multi-character scenes—whether observing from above or role-playing as part of the group.

### 🔥 Charged Armor-Breaking (NSFW Mode)

With **NSFW mode** enabled in Settings, the send button supports **hold-to-charge**: once fully charged, the message you send carries the armor-breaking effect.

### 🎁 Share Your Game with Friends

Compatible with the **Tavern ecosystem**, including one-click PNG character-card imports.

You can also export and share an entire game: recipients can import it and play immediately without manually creating characters, tools, or conversation settings.

### 🍃 Fully Local / High Cache Hit Rates / Clean

The app supports **OpenAI-format APIs**. Use a hosted API plan or run a model locally; your data remains on your device.

Tavern Harness is optimized to improve cache hit rates, significantly reducing token costs.

Tavern Harness has no external harness dependency, and its UI is designed for a clean, focused experience.

<a id="feedback"></a>
## 4 · Community and Feedback

- 🐛 Found a bug or have a feature request? Open a [GitHub Issue](https://github.com/Rannichan/Tavern-Harness/issues). You are welcome to attach exported game JSON or browser-console logs, but always remove API keys first.
- 🟣 For usage discussions, gameplay ideas, character and tool sharing, or development updates, join the [Discord community](https://discord.gg/kPSWGeaHx).
- 🤝 Pull requests are welcome.
- 📣 Star or watch the repository to receive updates.

> The tavern is open 24 hours a day, and the Keeper is always here to help.

## 5 · Changelog

Every npm release is recorded in [`changelog/`](changelog/): one file per version, matched one-to-one with a git tag.

- Read the full history: [CHANGELOG.md](https://github.com/Rannichan/Tavern-Harness/blob/main/CHANGELOG.md)
- In the app: **Settings → About → View version history**
- Maintainers: follow the release steps in [CONTRIBUTING](CONTRIBUTING.md#releases-and-changelog).

## License

Tavern Harness is licensed under [GNU AGPL-3.0-only](LICENSE). You may use, modify, and distribute it, including offering it as a network service, as long as you comply with the AGPL-3.0 source-disclosure requirements.

Versions v0.1.6 through v0.2.5 were released under the MIT License. Copies of those historical releases remain available under MIT.

"Tavern Harness" and its logo are trademarks of the project owner; see [TRADEMARK.md](TRADEMARK.md).

## Citation

If you use Tavern Harness in your research or project, please cite it as:

```bibtex
@misc{tavern-harness2026,
  title        = {Tavern Harness: Harness for Role-Play},
  author       = {Rannichan},
  year         = {2026},
  publisher    = {GitHub},
  howpublished = {\url{https://github.com/Rannichan/Tavern-Harness}},
  url          = {https://github.com/Rannichan/Tavern-Harness}
}
```
