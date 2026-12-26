<p align="center">
  <a href="https://rannichan.github.io/Tavern-Harness/">
    <img alt="Tavern Harness logo" src="https://raw.githubusercontent.com/Rannichan/Tavern-Harness/main/public/tavern-harness-logo.png" width="128">
  </a>
</p>
<p align="center">
  <a href="https://github.com/Rannichan/Tavern-Harness"><img alt="GitHub 仓库" src="https://img.shields.io/badge/github-repository-181717?style=flat-square&logo=github&logoColor=white" /></a>
  <a href="https://discord.gg/kPSWGeaHx"><img alt="Discord" src="https://img.shields.io/badge/discord-community-5865F2?style=flat-square&logo=discord&logoColor=white" /></a>
  <a href="https://rannichan.github.io/Tavern-Harness/wiki.html"><img alt="Wiki" src="https://img.shields.io/badge/wiki-documentation-2563EB?style=flat-square" /></a>
  <a href="https://www.npmjs.com/package/tavern-harness"><img alt="npm" src="https://img.shields.io/npm/v/tavern-harness?style=flat-square" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

# Tavern Harness · 面向角色扮演的智能体框架

<a id="demo"></a>
## 1 · 玩法演示

[![玩法演示](docs/assets/demo-link-zh.png)](https://rannichan.github.io/Tavern-Harness/index.html#demo)

<a id="run"></a>
## 2 · 如何运行

### 方式一：直接下载安装包（推荐）

不想安装 Node.js？可以直接下载最新安装包：

- [下载最新桌面版或 Android 安装包](https://rannichan.github.io/Tavern-Harness/index.html#start)
- [查看全部 GitHub Releases](https://github.com/Rannichan/Tavern-Harness/releases)

### 方式二：一键启动

无需克隆仓库或全局安装：

```bash
npx tavern-harness
```

首次运行会下载包、启动可从局域网访问的服务，并自动打开浏览器。可选参数：

```bash
npx tavern-harness --no-open
npx tavern-harness --port 5273
npx tavern-harness --host 127.0.0.1  # 仅允许本机访问
npx tavern-harness --workspace /absolute/path/to/workspace
```

### Skills

远程 Skill 使用业界通用的 Agent Skills CLI 安装：

```bash
npx skills add <owner/repo> --skill <skill-name> --agent universal -y
# 全局安装请加 -g
```

Tavern Harness 会自动发现标准 `.agents/skills/` 目录（项目级 `./.agents/skills` 和用户级 `~/.agents/skills`）中的 Skill，不再提供独立的 Skill 安装命令或自建下载协议。通过 skills CLI 安装的 Skill 可以直接在 Skills 面板中卸载（对应范围会执行 `npx skills remove`）。从本地文件夹安装 Skill 时，请在 Web UI 的 Skills 面板中选择「安装 Skill」。

酒馆老板也可以通过 `install_skill` 工具发起安装，该工具固定使用 `-g` 安装到用户级目录（`~/.agents/skills`）；还可以通过 `uninstall_skill` 工具卸载已安装的 Skill。Tavern Harness 会先显示将要执行的 `npx skills add` 命令或待卸载的 Skill，并等待你确认；安装完成后，Skill 包会以只读方式挂载到当前会话的 `$SKILLS_DIR` 下，卸载则会删除安装文件以及当前会话工作区中的挂载副本。开启 YOLO 模式后，这些确认会自动批准。沙箱 shell 的 HOME 与工作区是隔离的，因此直接在沙箱中运行 skills CLI 会被拒绝。

### 方式三：全局安装（推荐长期使用）

安装一次后，可从任意目录启动 Tavern Harness：

```bash
npm install -g tavern-harness
tavern-harness
```

更新：

```bash
npm update -g tavern-harness
```

卸载：

```bash
npm uninstall -g tavern-harness
```

### 方式四：从源码安装

```bash
git clone https://github.com/Rannichan/Tavern-Harness.git
cd Tavern-Harness
npm install
npm run dev      # 开发服务器默认端口 5173，被占用时自动顺延
```

### 首次启动配置模型服务

启动后到「**设置 → 模型服务 Provider**」：

1. **添加 Provider**：名称 + Base URL + API Key —— 支持任意 OpenAI 兼容 `chat/completions` 接口（OpenAI / DeepSeek / Qwen / SiliconFlow / Ollama / LM Studio / 自建 vLLM 均可）
2. **测试连接**：自动拉取模型列表。若目标服务未开 CORS 头，会自动经内置同源代理转发（仅限内网 / 局域网地址），成功后 Base URL 自动改写为代理形式保存
3. **选模型**：聊天页顶部点击模型名即可，回到对话开聊！

### 导入游戏并开始

下载以下游戏文件，点击左上角的「导入」按钮，然后导入刚刚下载的文件，即可创建一整套游戏环境（包括角色、世界书、工具等），直接体验：

[小咕嘎-gameplay.json](./docs/assets/gameplay/小咕嘎-gameplay.json)

### 数据存储

酒馆数据保存在主机本地；访问同一 Tavern Harness 实例的浏览器可共享这些数据。界面语言和主题仍随各自浏览器保存。

<a id="features"></a>
## 3 · 产品特色

### 🍺 酒馆老板随时为您服务

无论是构建角色卡这种小事儿，还是设计跑团玩法这种累活儿，再或者你只是不知道从何入手，都可以来找酒馆老板！

我们为酒馆进行了全方位的 AI 装修，让游戏的创建和体验都更加简单。

### 🛠️ 工具系统

所有的角色不再是只能对话的角色，而是**具备工具拓展的智能体**：为每一个角色装备需要的工具，实现更高级的玩法。

酒馆已经提供了一些必要的工具（例如掷骰子和默认提供的、可编辑的**记忆**工具）。记忆工具会把重要的偏好、世界设定、剧情进展和约定保存到本地长期记忆中；同时你也可以拜托酒馆老板，**创建任意你想要的工具**~

### 💬 多角色群聊

每个房间支持添加**至多 6 个角色**，并提供类似于回合制游戏的行动顺序表，轻松管理多人对话。

支持 **@ 角色** 和**跳过**，模拟真实的多人对话场景——无论是从上帝视角观测角色们的行为，还是亲自代入角色参与其中，总能找到你的玩法。

### 🔥 蓄力破甲（NSFW 模式）

在设置中开启 **NSFW 模式**后，发送按钮支持**长按蓄力**，蓄满力之后发送的消息自带破甲效果。

### 🎁 和朋友分享你的游戏

兼容 **Tavern 生态**，一键导入 PNG 角色卡。

同时支持**游戏一键打包分享**：对方直接导入即可游玩，无需手动创建角色、工具、配置对话。

### 🍃 完全本地 / 高缓存命中率 / 简洁干净

目前支持 **OpenAI 格式的 API 接口**：你可以使用你的 token plan，也可以自己本地部署模型，一切数据都保存在本地。

Tavern Harness 针对提高缓存命中率进行了优化，显著降低了 Token 成本。

并且 Tavern Harness 不依赖任何外部 harness，UI 也经过了精细打磨，提供简洁干净的体验。

<a id="feedback"></a>
## 4 · 交流反馈

- 🐛 发现 Bug / 提需求 → [GitHub Issues](https://github.com/Rannichan/Tavern-Harness/issues)，欢迎附上导出的游戏 JSON 或浏览器控制台日志（务必注意脱敏 API Key 哦）
- 🟣 用法讨论 / 玩法灵感 / 分享你的角色卡与工具 / 围观开发进展 → 加入 [Discord 社区](https://discord.gg/kPSWGeaHx)
- 🤝 欢迎提交 Pull Request：我最喜欢写bug了
- 📣 想第一时间收到更新，点个 Star / Watch 就好

> 酒馆24小时营业，老板随时为您服务！

## 5 · 版本记录

每一次 npm 发布都会记录在 [`changelog/`](changelog/) 目录中：一个版本一个文件，并与 git tag 一一对应。

- 查看完整记录：[CHANGELOG.md](https://github.com/Rannichan/Tavern-Harness/blob/main/CHANGELOG.md)
- 应用内查看：**设置 → 关于 → 查看版本记录**
- 维护者：发布步骤见 [CONTRIBUTING](CONTRIBUTING.md#releases-and-changelog)。

## 开源协议

Tavern Harness 仅采用 [GNU AGPL-3.0-only](LICENSE) 授权。你可以自由使用、修改、分发，也可以部署为网络服务，但须遵守 AGPL-3.0 的源代码公开义务。

v0.1.6 至 v0.2.5 曾采用 MIT License；这些历史版本的已发布副本仍适用 MIT License。

"Tavern Harness" 名称与 Logo 属于商标，详见 [TRADEMARK.md](TRADEMARK.md)。

## 引用

如果 Tavern Harness 对你的研究或项目有所帮助，请按以下格式引用：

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
