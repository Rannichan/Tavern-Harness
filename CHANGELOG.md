# Changelog

> 本文件由 `scripts/changelog.mjs` 从 `changelog/v*.md` 生成，请勿手动编辑。
> 版本对比链接见文末；源文件位于仓库 `changelog/` 目录。

## [1.1.8] - 2027-01-01

### 中文

#### 修复

- 修复 Android 安装包仅带 v2 签名、在荣耀与 vivo 等设备上安装时提示「该安装包未包含任何证书」而失败的问题；现在同时保留 v1（JAR）签名，小米等已正常安装的设备不受影响

#### 内部

- Android 调试包与正式包的发布校验现在会确认 APK 同时包含有效的 v1、v2 签名，避免以后再次只签 v2

### English

#### Fixed

- Fixed Android APKs being signed with v2 only, which made Honor, vivo, and some other devices reject installation with a "package contains no certificate" error; builds now also keep the v1 (JAR) signature, with no impact on devices such as Xiaomi where the APK already installed

#### Internal

- Debug and release Android build checks now confirm that APKs carry valid v1 and v2 signatures, preventing a v2-only regression

## [1.1.7] - 2026-12-30

### 中文

#### 新增

- 设置 → 关于新增「储存空间」卡片：可查看应用数据与数据库的完整占用明细（原始日志、其他数据库数据、可回收的数据库空间、其他应用文件、更新安装包等），并支持一键回收可回收的数据库空间
- 支持清理原始请求与响应日志以释放空间：清理前会显示受影响的消息数量与预计释放的空间，聊天内容、角色、世界书与其他数据不会受到影响，且操作无法撤销
- 设置中新增聊天气泡正文字号选项（12–20 px，默认 14 px），仅影响气泡正文，界面其余文字保持不变

#### 改进

- 角色工坊各标签页与设置页的卡片统一使用同一套淡入上移动画，优化首次打开工具表时的空白闪烁，并保持拖拽排序时的位置表现正常
- 调整设置中的供应商分组标题与添加按钮布局，界面更紧凑清晰
- 删除会话时，侧边栏对应条目会显示加载指示

#### 修复

- 修复部分 Android 设备（包括系统开启「移除动画」或动画缩放设为 0 的设备）启动加载页的淡出可能被跳过的问题；现在会逐帧完成透明度交叉淡出，并在主界面首次绘制后再移除系统启动页
- 修复 Android 安装包重复打包 Web 资源导致体积增大的问题
- 修复 Android 移动端顶部栏隐藏后状态栏无法保持沉浸式的问题
- 修复储存空间卡片加载时先闪烁占位内容的问题

#### 内部

- 新增 Android 原生储存统计与更新安装包占用上报，桌面端同步展示应用数据占用；数据库支持回收空闲页
- 为储存占用统计、空间回收、原始日志清理、聊天气泡字号、Android Web 资源去重与启动过渡补充回归测试

### English

#### Added

- Added a "Storage space" card under Settings → About: see a full breakdown of app data and database usage (raw logs, other database data, reclaimable database space, other app files, update installer, and more), with one-click reclaiming of free database space
- You can now clear raw request and response logs to free space; before clearing, the app shows how many messages are affected and how much space will be freed, without touching chats, characters, lorebooks, or other data, and the action cannot be undone
- Added a chat bubble text size option in Settings (12–20 px, default 14 px) that only affects bubble body text, leaving the rest of the interface unchanged

#### Changed

- Cards across the Character Workshop tabs and Settings pages now share the same fade-up entrance animation; the blank flash when first opening the Tools tab is gone, and drag-and-drop positioning keeps working correctly
- Refined provider group headers and add buttons in Settings for a more compact, clear layout
- The sidebar now shows a loading indicator on a session row while it is being deleted

#### Fixed

- Fixed the Android startup loading screen fade being skipped on some devices (including those with the system "Remove animations" setting or animation scale set to 0); the opacity crossfade now runs frame by frame, and the native splash screen is dismissed after the main UI paints for the first time
- Fixed duplicate web assets being packaged into the Android APK, which made it larger
- Fixed the Android status bar not staying immersive after the mobile top bar hides
- Fixed the storage usage card flashing placeholder content while loading

#### Internal

- Added native Android storage statistics and update installer usage reporting, with matching app data usage on desktop; databases can now reclaim free pages
- Added regression tests for storage usage, space reclaiming, raw log cleanup, chat bubble font size, Android web asset deduplication, and the startup transition

## [1.1.6] - 2026-12-29

### 中文

#### 新增

- 侧边栏会话列表现在显示相对最后活动时间（刚刚、N 分钟前、N 小时前、N 天前、N 周前、N 个月前），每 30 秒自动刷新，悬停可查看完整时间

#### 改进

- 设置中的模型、语音与生图供应商统一改为分组卡片：分组标题带图标和供应商数量，卡片展示启用开关、可用模型或音色标签以及模型/音色数量，编辑与删除按钮固定在卡片底部
- 统一设置页操作按钮的尺寸与危险操作样式，「关于」卡片中的版本记录、重播欢迎和重置数据按钮移到说明文字下方，布局更整齐
- 供应商卡片只保留模型/音色数量，不再显示重复的启用状态说明和 API Key 配置状态
- 优化会话加载与切换：长会话不再重复携带原始请求/响应日志，数据库查询改用按会话建立的索引

#### 修复

- 修复部分 Android 设备在系统开启「移除动画」（或开发者选项将动画缩放设为 0）时，启动加载页结束后直接跳变到应用主页的问题；现在会保留较短的透明度交叉淡出
- 修复供应商停用后提示文字仍保持高亮的问题

#### 内部

- 为消息、上下文压缩和参与者记录添加按会话查询的索引，JSON 字段查询改用能命中表达式索引的字面量路径，并保持原有记录顺序
- 将消息的原始请求/响应日志迁移到独立的压缩表，启动后在后台分批迁移存量数据；列表接口只下发可枚举字段，日志读取与删除/清空消息的接口保持兼容
- 新增侧边栏相对时间、原始日志迁移和 Android 启动过渡的回归测试

### English

#### Added

- Sessions in the sidebar now show relative last activity time (just now, N mins ago, N hrs ago, N days ago, N wks ago, N mos ago), refreshed every 30 seconds with the full timestamp on hover

#### Changed

- Model, voice, and image providers in Settings now use a unified grouped card layout: group headers include an icon and provider count, cards show the enable switch, model or voice tags, and model/voice counts, with edit and delete actions anchored at the bottom
- Settings now uses consistent action button sizes and danger styling; the Version History, Replay Welcome, and Reset Data buttons in the About cards sit below their descriptions for a cleaner layout
- Provider cards now show only model/voice counts, without duplicate status hints or API key configuration labels
- Improved session loading and switching: long sessions no longer carry raw request/response logs on every load, and database queries use per-session indexes

#### Fixed

- Fixed the Android startup loading screen jumping straight to the home screen on devices where the system "Remove animations" setting (or a developer animation scale of 0) is enabled; it now keeps a shorter opacity crossfade
- Fixed provider hints staying highlighted after a provider is disabled in Settings

#### Internal

- Added per-session indexes for messages, context compressions, and participants; JSON field queries now use literal paths that hit expression indexes while preserving record order
- Moved raw request/response logs for messages into a separate compressed table and migrate existing data in batches in the background after startup; list responses only include enumerable fields, while raw log reads and message delete/clear remain compatible
- Added regression tests for sidebar relative time, legacy raw-log migration, and the Android startup transition

## [1.1.5] - 2026-12-29

### 中文

#### 新增

- `file_read` 工具现在可以直接读取图片：自动识别图片文件并作为图片内容附加到工具结果中，支持视觉输入的模型可以直接查看
- HTML 弹窗（展示视图）支持提交图片：可发送 Blob/File 图片，经宿主校验后保存为消息附件并以原生图片内容发送给模型，群聊中会保留角色发言标记

#### 改进

- 默认配色改为「现代蓝调」，会话气泡正文字体默认改为宋体并排在首位；内置 Noto Serif SC、开元楷体与朱雀仿宋备用字体，Android 与 Web 缺少系统字体时使用，桌面端仍优先使用系统字体
- 会话输入框最多自动增高到 6 行，并恢复毛玻璃悬浮样式；输入时消息位置保持稳定，输入框位于操作行上方，已添加的图片附件更紧凑且可移除，模型选择器弹出时带有动画
- 消息中的图片附件改用圆角方形缩略图展示，不再显示文件名
- Android 端改用原生启动画面，按屏幕密度提供高清 Logo 并支持深色背景，等待内置 Node 服务就绪后直接进入应用，加载图标会淡入界面
- Android 系统栏与手势区域改为边到边显示，兼容旧版 WebView，状态栏图标颜色跟随应用主题；移除旧的启动过渡页面

#### 修复

- 修复命令行 `--host=value` 参数解析错误
- 修复本地服务代理在响应已结束或连接已关闭时仍尝试返回 502 的问题
- 修复应用更新在下载超时或取消时未释放连接、未清理临时文件的问题，Windows 安装程序现在会等待安装完成并清理临时目录
- 修复桌面端打包后窗口图标缺失的问题
- 稳定角色、设置、统计等按需加载页面的挂载过程，并新增加载占位提示

#### 内部

- 工具读取的图片只在当前回合保留（最近 4 张、总计 8MP 上限），回合结束后释放，原始请求日志中的图片数据会被脱敏
- 新增 CLI 参数、代理错误处理、按需加载视图与打包文件清单的回归测试
- CI 启用 ESLint 并要求零警告，更新 DOMPurify 与 KaTeX，移除已废弃的 `@types/katex`

### English

#### Added

- The `file_read` tool can now read images directly: image files are detected automatically and attached to the tool result as image content, so vision-capable models can view them
- HTML popups (display views) can now submit images: Blob/File images are validated by the host, stored as message attachments, and sent to models as native image content, with group speaker labels preserved

#### Changed

- The default palette is now Modern, and the default chat bubble font is Songti (listed first); bundled Noto Serif SC, Kaiyuan Kai SC, and Zhuque Fangsong fallbacks are used on Android and the Web when system fonts are missing, while desktop still prefers system fonts
- The chat composer now grows automatically up to six lines and has its frosted floating style restored; message positions stay stable while typing, the input sits above the action row, added image attachments are more compact and removable, and the model picker popover animates when opened
- Image attachments in messages are shown as rounded square thumbnails without filenames
- Android now uses a native splash screen with high-resolution logos per screen density and a dark background; it waits for the embedded Node service and then loads the app directly, with the loading spinner fading into the UI
- Android system bars and gesture areas now draw edge to edge, including support for older WebViews; status bar icon colors follow the app theme, and the old startup fallback page was removed

#### Fixed

- Fixed `--host=value` argument parsing in the CLI
- Fixed local service proxies trying to send a 502 response after the response had ended or the connection had closed
- Fixed update downloads leaking connections and temporary files on timeout or cancellation; Windows installers are now awaited and the temporary directory is cleaned up
- Fixed the missing desktop window icon in packaged builds
- Stabilized mounting for lazily loaded views such as Characters, Settings, and Stats, and added a loading placeholder

#### Internal

- Images read by tools are kept only for the current turn (latest four images / 8MP total), released afterwards, and redacted from raw request logs
- Added regression tests for CLI arguments, proxy error handling, lazily loaded views, and packaged file lists
- Enabled ESLint in CI with zero warnings enforced, updated DOMPurify and KaTeX, and removed the obsolete `@types/katex`

## [1.1.4] - 2026-12-27

### 中文

#### 新增

- 设置新增「现代蓝调」配色：以中性黑白灰为底，仅用苹果蓝作为强调色，支持浅色与深色模式
- 设置新增「氛围特效」，可独立于主题配色开启全屏飘雪（默认关闭），并遵循系统的减少动态效果设置
- 设置新增会话气泡正文字体，可选黑体（默认）、宋体、楷体或仿宋

#### 改进

- 知识库条目编辑模式把说明与操作按钮移出条目卡片，新增条目会插到最前并保留原有展开状态；滚动条不再压住条目卡片，高级选项切换也不再高亮
- 知识库删除条目的确认弹窗不再重复叠加遮罩，说明文字也更精简

#### 修复

- 应用更新中的下载与安装按钮改用向下箭头的下载图标，不再显示上传图标

#### 内部

- 补充主题配色、氛围特效与会话气泡字体偏好的自动化测试

### English

#### Added

- Added a Modern Blue palette in Settings: a neutral black, white, and gray base with Apple blue as the only accent, in both light and dark modes
- Added an Atmosphere effect setting that enables full-screen snowfall independently of the selected palette (off by default) and respects the system's reduced-motion setting
- Added chat bubble font choices in Settings: Heiti (default), Songti, Kaiti, and Fangsong

#### Changed

- In the knowledge entry editor, the description and action buttons now sit outside the entry cards; new entries are inserted at the top with existing expanded states preserved, the scrollbar no longer overlaps the cards, and the advanced-options toggle no longer highlights
- The knowledge entry delete confirmation no longer adds a second dimming overlay and its description text is more concise

#### Fixed

- The download and install buttons for app updates now use a downward-arrow download icon instead of an upload icon

#### Internal

- Added automated tests for theme palettes, atmosphere effects, and chat bubble font preferences

## [1.1.3] - 2026-12-27

### 中文

#### 改进

- 会话顶部的操作按钮在宽屏下也会按可用空间自动收起，为标题留出更多空间
- 新手引导会先把目标滚动到可视区域再聚焦，在移动端避开顶栏与安全区，并在动画结束后同步刷新高亮
- 角色、世界书、Skill 与工具卡片的底部操作按钮统一为紧凑尺寸，知识库条目的删除按钮也与卡片操作按钮对齐

#### 修复

- 修复带工具调用的消息完成后正文被折叠的问题：正文现在同时保留在独立气泡和执行轨迹中
- 修复消息气泡的操作栏会跟随整轮生成状态显隐的问题，现在仅跟随该条消息自身的生成状态

#### 内部

- 为执行消息的独立气泡分组逻辑补充自动化测试

### English

#### Changed

- Session header actions now collapse automatically on wide screens too when space is tight, leaving more room for the title
- The setup guide now scrolls its target into view before focusing it, avoids the mobile top bar and safe area, and refreshes the highlight after animations finish
- Character, world book, Skill, and tool card footer buttons now share a compact size, and knowledge entry delete buttons align with the other card actions

#### Fixed

- Fixed tool-call message body text being folded away after completion; the text now stays visible in both its own bubble and the execution trace
- Fixed message action rows showing or hiding based on the whole turn's streaming state; each bubble now follows only its own message's streaming state

#### Internal

- Added automated tests for the bubble grouping logic of execution messages

## [1.1.2] - 2026-12-27

### 中文

#### 新增

- 设置新增「关于」标签页，集中展示版本信息、应用更新与重置入口
- 新增应用内更新：桌面版会校验安装包并自动安装重启（macOS 替换失败时恢复旧版本）；Android 下载 APK 后交给系统安装器；npm / 浏览器运行方式会提供可复制的升级命令
- 角色卡和世界书的知识库新增友好的条目编辑模式：可用卡片编辑标题、触发关键词、内容与高级匹配选项，支持新增、删除和逐条启用或停用，也可随时切回专业模式直接编辑 JSON
- 工具系统支持导入 Skill ZIP 压缩包，并保留其中的文本与二进制资源；Android 也可直接选择 ZIP
- 官网首页提供最新桌面版与 Android 安装包的直链，并随正式 Release 自动更新

#### 改进

- 模型调用工具时同步生成的正文会继续显示，随后与工具调用一起归入执行轨迹；思考和工具调用区域的样式也更加统一
- 优化知识库条目编辑模式的渲染性能，切换标签页更加流畅
- 角色、世界书、工具和 Skill 卡片的编辑操作改为图标按钮，布局更紧凑
- 首页与 README 的安装指引改为优先推荐桌面版和 Android 安装包

#### 修复

- 修复设置页在窄屏下出现横向滚动的问题，并隐藏移动端副标题以节省空间

#### 内部

- 移除废弃的 Android 运行时验证项目与过时的源码构建文档
- 为应用更新、知识库条目读写、Skill ZIP 导入、聊天执行轨迹分组及首页下载链接补充自动化测试

### English

#### Added

- Added a dedicated About tab in Settings for version details, app updates, and resetting Tavern data
- Added in-app updates: desktop builds verify the installer and install with a restart (macOS restores the previous version if replacement fails); Android downloads the APK and hands off to the system installer; npm and browser runs show a copyable upgrade command
- Added a friendly entry editor for character and world book knowledge bases: edit titles, trigger keywords, content, and advanced matching options as cards; add, delete, and toggle individual entries; and switch back to Pro mode for raw JSON editing at any time
- The tool system can import Skill ZIP archives while preserving their text and binary resources; Android also supports choosing a ZIP directly
- The homepage now offers direct links to the latest desktop and Android installers and follows the latest stable Release automatically

#### Changed

- Assistant text generated alongside a tool call now remains visible and is then folded into the execution trace with the tool call; thinking and tool call sections also share a more consistent style
- Improved rendering performance in the knowledge entry editor for smoother tab switching
- Character, world book, tool, and Skill cards now use icon-only edit buttons for a more compact layout
- Homepage and README installation guidance now recommends desktop and Android installers first

#### Fixed

- Fixed horizontal scrolling on narrow Settings screens and hid mobile subtitles to save vertical space

#### Internal

- Removed the obsolete Android runtime probe and outdated Android source-build documentation
- Added automated tests for app updates, knowledge entry parsing and editing, Skill ZIP import, chat execution grouping, and homepage download links

## [1.1.1] - 2026-12-26

### 中文

#### 新增

- 新增 Android 应用：可直接在手机上使用酒馆老板、角色、会话、工具和文件工作区，应用数据与模型配置保存在设备本地
- Android 支持系统返回键逐层导航：先关闭弹窗、文件预览、菜单和侧边栏，再退出子页面，最后才退出应用
- Android 切到后台时通过前台服务继续维持本地服务和进行中的任务，回到应用后自动停止该服务

#### 改进

- 沙箱脚本可在 Android 上使用常用系统命令，并继续遵守命令白名单、确认票据和工作区路径限制
- Android 只允许本机回环地址使用明文 HTTP；局域网 HTTP Provider 会通过本地同源代理正常工作
- Android 应用版本现在跟随项目版本号，正式签名包由统一的 GitHub Release 流程发布

#### 修复

- 修复 Android 冷启动时先闪出浏览器连接错误页的问题，改为先显示本地引导页并等待服务就绪
- 修复 Android 强停或崩溃后残留写锁导致需要手动接管的问题；桌面端多浏览器的写锁行为保持不变
- 修复 Android 沙箱脚本无法使用 `command` shell 内建命令的问题

#### 内部

- 本地持久化与沙箱服务新增 in-process 运行模式，桌面端仍默认使用独立子进程
- 将 Android 构建依赖与桌面生产依赖隔离，避免 Android 原生构建产物进入桌面安装包
- 新增 Android 自动构建与签名 release 构建，并将 APK、校验和与桌面安装包统一发布到 draft Release

### English

#### Added

- Added an Android app: the Tavern Keeper, characters, sessions, tools, and file workspaces are available on mobile, with app data and model configuration stored locally on the device
- Android now supports layered system Back navigation: dialogs, file previews, menus, the sidebar, and subviews close before returning to the main screen or exiting the app
- On Android, a foreground service keeps local services and active tasks running while the app is in the background, then stops when the app returns

#### Changed

- Sandbox scripts on Android can use common system commands while keeping command allowlists, approval tickets, and workspace path restrictions
- Android allows cleartext HTTP only for loopback addresses; LAN HTTP providers work through the local same-origin proxy
- The Android app version now follows the project version, and signed builds are published by the unified GitHub Release workflow

#### Fixed

- Fixed the Chromium connection error shown briefly during Android cold start; the local bootstrap screen now waits for the local service
- Fixed a stale write lock requiring manual takeover after an Android force-stop or crash; desktop multi-browser lock behavior is unchanged
- Fixed the `command` shell builtin being unavailable in Android sandbox scripts

#### Internal

- Added an in-process runtime mode to the local persistence and sandbox services while keeping child processes as the desktop default
- Isolated Android build dependencies from desktop production dependencies so Android native build artifacts do not enter desktop packages
- Added Android automatic and signed release builds, and included the APK and checksums alongside desktop installers in the draft Release

## [1.1.0] - 2026-12-20

### 中文

#### 新增

- 支持标准 Agent Skills：自动发现项目级与用户级 `.agents/skills` 目录，可在 Skills 面板本地安装、更新和卸载 Skill；远程 Skill 通过标准 `npx skills` CLI 安装，卸载对应范围时也会调用该 CLI
- 酒馆老板可以通过 `install_skill` / `uninstall_skill` 请求安装或卸载 Skill，执行前会展示具体命令并等待确认；安装后的 Skill 会以只读方式挂载到会话的 `$SKILLS_DIR`
- 消息气泡新增快捷操作：复制、朗读、编辑、重新生成、查看原始日志和分支对话
- 分支对话前会先确认并为新会话命名
- 沙箱脚本支持 `$WORKSPACE`、`$TMPDIR`、`$SKILLS_DIR` 和 `$SKILL_DIR` 路径变量，并支持带状态的 `cd` 命令
- 新增消息中的 Skill 斜杠命令，可直接调用已安装的 Skill
- 首页新增桌面端下载与安装指南
- 移动端导航栏支持自动隐藏

#### 改进

- 原「技能系统」统一更名为「工具系统」，同时保留对旧版 Skill 包和已存引用的兼容
- 优化聊天消息布局、窄屏消息指标、执行轨迹展示以及会话顶栏的响应式交互
- 支持完整的 Skill 包目录与标准元数据，保留二进制资源并准确报告挂载失败
- 改进角色工坊的导入引导与 Skill 工具展示，统一卡片操作对齐和分区控件样式
- 统一导入选择对话框的交互体验
- 提高 Skill 指令长度上限

#### 修复

- 修复输入法组合输入时按 Enter 会误发送消息的问题
- 修复显式引用 Skill 时引用丢失以及未创建任务的问题
- 修复启动时临时工具插件名称未迁移的问题
- 修复移动端会话操作对齐、顶栏过渡、标题截断渐隐以及工坊滚动异常
- 修复 Skill 卡片展示与标准元数据解析问题
- 修复桌面版打包缺少 Skill 服务端模块导致持久化服务启动失败的问题

#### 内部

- 采用标准 Agent Skills 工作流，替换旧的基于 Git 的 Skill 生命周期
- 规范工具插件术语，并澄清沙箱 shell 的工作区路径处理
- 添加项目引用信息（Citation）
- 优化桌面版发布流程：可靠清理旧发布资源并排除 blockmap 文件

### English

#### Added

- Added standard Agent Skills support: Skills are discovered automatically from the project-level and user-level `.agents/skills` directories, local Skills can be installed, updated, and removed from the Skills panel, and remote Skills are installed with the standard `npx skills` CLI, which is also used when removing Skills from their matching scope
- The Tavern Keeper can request Skill installation or removal through the `install_skill` / `uninstall_skill` tools; the exact command is shown for confirmation before running, and installed Skills are mounted read-only under the session's `$SKILLS_DIR`
- Added message bubble actions for copying, reading aloud, editing, regenerating, viewing the raw log, and forking the conversation
- Forked conversations now ask for confirmation and let you name the new session
- Sandbox scripts now support `$WORKSPACE`, `$TMPDIR`, `$SKILLS_DIR`, and `$SKILL_DIR` path variables, along with stateful `cd` commands
- Added direct Skill slash commands in chat messages for invoking installed Skills
- Added desktop download links and installation guides to the homepage
- Mobile navigation now hides automatically

#### Changed

- Renamed the former skill system to the tool system while keeping compatibility with legacy Skill packages and stored references
- Refined the responsive chat message layout, compact message metrics on narrow screens, execution trace display, and session header interactions
- Added support for complete Skill packages and standard metadata, preserving binary assets and reporting mount failures accurately
- Improved workshop import guidance and Skill tool display, and unified card action alignment and section control styling
- Standardized the import selection dialogs
- Raised the Skill instruction length limit

#### Fixed

- Fixed Enter during IME composition accidentally sending the chat message
- Fixed lost explicit Skill references and missing task creation when referencing Skills
- Fixed interim tool plugin names not being migrated at startup
- Fixed mobile session action alignment, topbar transitions, truncated title fading, and unwanted workshop scrolling
- Fixed Skill card rendering and standard metadata parsing
- Fixed desktop builds missing Skill server modules and failing to start the persistence service

#### Internal

- Adopted the standard Agent Skills workflow, replacing the legacy Git-based Skill lifecycle
- Standardized tool plugin terminology and clarified sandbox shell workspace path handling
- Added citation metadata
- Improved the desktop release workflow to reliably remove obsolete assets and exclude blockmaps

## [1.0.1] - 2026-12-09

### 中文

#### 新增

- 新增首次运行欢迎引导，并支持通过 GitHub Star 解锁完整功能
- 酒馆说明书会记录章节阅读进度，并用未读圆点提示新内容

#### 改进

- 优化欢迎页过渡动画、GitHub 解锁流程和设置页响应式布局
- 优化 HTML 展示窗口的刷新、标签页与提交反馈体验

#### 修复

- 修复桌面版服务集成、状态持久化、启动闪烁以及局域网访问问题
- 修复 Windows 应用图标配置
- 修复标签栏横向滚动条闪烁问题
- 加固本地 API 请求边界与代理目标校验，同时保留双栈回退和预览兼容性

#### 内部

- 将测试套件统一迁移到 `tests/` 目录
- 将 npm 许可证标识规范为 `AGPL-3.0-only`
- 新增基于 Git tag 的桌面版自动构建流程，为 macOS 和 Windows 的 x64、ARM64 架构生成安装包及校验文件，并创建 GitHub Release 草稿

### English

#### Added

- Added a first-run welcome tour and support for unlocking the full experience with a GitHub Star
- The Tavern Manual now tracks chapter reading progress and marks unread content with notification dots

#### Changed

- Refined the welcome transition, GitHub unlock flow, and responsive Settings layout
- Improved HTML display refresh, tabs, and submission feedback

#### Fixed

- Fixed desktop service integration, state persistence, startup flashing, and LAN access
- Fixed Windows application icon configuration
- Fixed horizontal tab scrollbar flicker
- Hardened local API boundaries and proxy target validation while preserving dual-stack fallback and preview compatibility

#### Internal

- Consolidated test suites under the `tests/` directory
- Standardized the npm license identifier as `AGPL-3.0-only`
- Added tag-based desktop release automation that builds macOS and Windows installers for x64 and ARM64, generates checksums, and creates a draft GitHub Release

## [1.0.0] - 2026-12-01

> ⚠️ 本版本包含需要手动处理的变更，升级前请先备份数据。

### 中文

#### 新增

- 新增 macOS 桌面版：`npm run desktop:dist` 可打包成独立应用，应用内自带本地服务，启动后无需另开终端；图标由项目 Logo 自动生成
- 角色卡、世界书、技能卡都可以一键分享和导入：分享按钮导出 Tavern Harness JSON；导入会自动识别 SillyTavern 的 PNG / JSON 角色卡、World Info 世界书、Tavern Harness JSON 以及 OpenAI 工具定义
- 新增 ComfyUI 生图：支持自建 ComfyUI 和云端 ComfyUI，用 API 格式的工作流 JSON 配置生成参数，并把提示词、尺寸等注入兼容节点
- 新增「角色创建」和「技能系统」两章手册，并补上第四章交互引导
- 支持同时打开多个文件预览窗口，每个窗口记住自己的位置和大小，可拖动、缩放并按标签切换
- 内置角色「酒馆老板」拥有专属头像，侧边栏、对话顶栏与角色列表都能认出它

#### 改进

- 首个正式稳定版 1.0.0：此后新增功能升次版本号，问题修复升修订号；只有当本地数据必须手动迁移、工作区/技能格式或命令行参数不兼容时才升主版本
- 许可变更为 AGPL-3.0 + 商业双许可：个人与开源用途继续免费，闭源集成或闭源托管服务需购买商业授权。v0.1.6–v0.2.5 仍为 MIT，已发布副本不受影响；设置页「关于」新增协议说明与链接
- 内置内容改为在数据层锁定：「酒馆管理手册」完全只读；酒馆老板只有技能可调整，名称、人设、开场白、头像和知识库固定，内置技能始终启用且无法删除
- 技能卡片操作移到正文下方，按钮文案与图标同角色卡、世界书卡一致
- 从侧边栏导入非玩法文件时，会提示应去「角色工坊」的哪个标签页导入，而不是报「不是有效的玩法文件」
- 文件预览改为标签式，去掉多余的标题栏关闭按钮，切换标签时有过渡动画
- 图片与语音服务商每种类型只能添加一个，已添加的类型不再出现在下拉框；服务商卡片的字段标签也统一了
- JavaScript 技能的代码上限从 20,000 字符提高到 100,000 字符
- 生成式技能的展示窗口支持交互提交，提交权限与选项文案统一
- 新手引导必须从入口手动开始，交互时的输入限制与提示保持一致

#### 修复

- 修复开发服务器重启后旧的持久化服务子进程未被回收、累积占满 20 个端口后本地数据加载失败（503）的问题
- 修复弹窗打开时背景的自定义滚动条浮在模糊层之上、看起来没有被遮住的问题
- 修复缩放窗口时文件预览窗口的位置和尺寸被重置的问题
- 修复文件预览窗口在切换、隐藏后丢失窗口状态、层级错乱的问题
- 修复手机端侧边栏动画结束后新手引导高亮位置错位的问题
- 修复角色编辑器中嵌套滚动框导致的滚动条异常

#### 内部

- 新增 Electron 打包流程与 macOS 图标生成脚本
- 补充展示窗口状态、技能归档、SillyTavern 导入、内置内容只读、滚动条分层等测试
- 引入贡献者许可协议（CLA）与商标政策，README、CONTRIBUTING 同步更新

### English

#### Added

- Added a macOS desktop build: `npm run desktop:dist` packages the app with the local service bundled, so it starts without a separate terminal, and the icon is generated from the project logo
- Character cards, world books, and skill cards can now be shared and imported: the share button exports Tavern Harness JSON, and import auto-detects SillyTavern PNG / JSON character cards, World Info, Tavern Harness JSON, and OpenAI tool definitions
- Added ComfyUI image generation for both self-hosted and cloud ComfyUI, configured with an API-format workflow JSON that receives the prompt and size through compatible nodes
- Added "Character Creation" and "Skills" manual chapters, plus a fourth interactive guide chapter
- Multiple file preview windows can now be open at once; each keeps its own position and size, and can be dragged, resized, and switched by tab
- Gave the built-in Tavern Keeper a dedicated avatar so it is recognizable in the sidebar, chat header, and character list

#### Changed

- First stable release, version 1.0.0: features now bump the minor version and fixes bump the patch version; a major bump is reserved for changes that break local data, workspace and skill formats, or CLI flags
- Relicensed under AGPL-3.0 with a separate commercial license: personal and open source use stay free, while closed-source integration or hosting requires a commercial license. v0.1.6-v0.2.5 remain MIT and published copies are unaffected. Settings → About now states the terms and links to them
- Built-in content is locked at the data layer: the Tavern Management Handbook is fully read-only, and the Tavern Keeper allows only its skills to change while its name, persona, greetings, avatar, and knowledge base stay fixed with built-in skills always enabled
- Skill card actions moved below the text, with the same label and gear icon used by character and world book cards
- Importing a non-gameplay file from the sidebar now points to the right Character Workshop tab instead of reporting an invalid gameplay file
- File previews are now tabbed: the redundant header close action is gone and switching tabs animates
- Image and voice provider types can each be added only once and no longer appear in the dropdown after being added; provider card field labels are consistent
- Raised the JavaScript skill code limit from 20,000 to 100,000 characters
- Generated skill display windows support interactive submission, with unified submission options and permission wording
- The opening guide now requires an explicit start, and interactive steps share one set of input restrictions

#### Fixed

- Fixed stale persistence service child processes surviving dev server restarts; once they filled all 20 ports, local data loading failed with 503
- Fixed custom scrollbars floating above the blurred backdrop when a dialog was open
- Fixed file preview windows losing their saved position and size when the viewport was resized
- Fixed file preview windows losing window state and drawing in the wrong layer after switching or hiding
- Fixed the opening guide highlighting the wrong spot after the mobile sidebar animation
- Fixed nested scrollbars in the character editor

#### Internal

- Added the Electron packaging flow and a macOS icon script
- Added tests for display window state, skill archives, SillyTavern imports, read-only built-in content, and scrollbar layering
- Added a Contributor License Agreement and trademark policy, and updated README and CONTRIBUTING

## [0.2.5] - 2026-11-23

### 中文

#### 新增

- 新增交互式新手引导：聚光灯依次指向「设置 → API 配置 → 添加供应商 → 填写名称 / Base URL / API Key → 测试连接 → 保存 → 新建对话 → 选择酒馆老板 → 选择模型 → 发送第一条消息」，并在最后自动填入一句开场提问；支持简体中文、繁体中文和英文，可随时跳过
- 仪表盘新增「酒馆说明书」区域，必须从第一章入口开始新手引导
- 仪表盘顶部新增「打开介绍页」入口

#### 改进

- 仪表盘移除「与角色继续对话」列表，顶部操作精简为 GitHub、介绍页和 WIKI，页面更聚焦于角色卡片与新手引导
- WIKI 入口文案缩短为「打开 WIKI」

#### 修复

- 修复窄屏下从侧边栏新建对话成功后，抽屉和遮罩仍盖在主区域上方、挡住后续操作的问题；现在创建成功会自动收起侧边栏，编辑已有会话不触发
- 修复侧边栏、弹窗等滚动容器在收起、隐藏或播放切换动画后残留悬浮滚动条的问题；容器不可见时会立即清理滚动条浮层

#### 内部

- 滚动条模块新增 ResizeObserver、MutationObserver 以及过渡和动画监听，统一回收不可见容器的浮层
- 新手引导通过开始页入口、事件与 `data-opening-target` 标记驱动，不再为新用户自动启动
- 移除仪表盘不再使用的会话预览、相对时间格式化代码及对应 i18n 文案

### English

#### Added

- Added an interactive guide: a spotlight walks through Settings → API Configuration → add a provider → enter name / Base URL / API key → test the connection → save → create a chat → pick the Tavern Keeper → choose a model → send the first message, with a starter question pre-filled at the end. Available in Simplified Chinese, Traditional Chinese, and English, and skippable at any time
- Added a Tavern Manual section on the dashboard; the guide must be started from the Chapter 1 entry
- Added an "Open introduction page" action to the dashboard hero

#### Changed

- Removed the "Continue character conversations" list from the dashboard and trimmed the hero actions to GitHub, the introduction page, and the WIKI, focusing the page on character cards and onboarding
- Shortened the WIKI action label to "Open WIKI"

#### Fixed

- Fixed the sidebar drawer and overlay staying over the main area after creating a chat on narrow screens and blocking the next step; the drawer now closes after a successful create and stays open when editing an existing chat
- Fixed stale floating scrollbars left behind when scroll containers collapse, hide, or run transition animations; overlay thumbs are now removed as soon as the container is not visible

#### Internal

- The scrollbar module now uses ResizeObserver, MutationObserver, and transition/animation listeners to reclaim overlays for hidden containers
- The opening guide is driven by the dashboard entry, events, and `data-opening-target` markers, and no longer starts automatically for new users
- Removed unused dashboard session-preview and relative-time formatting code and their i18n strings

## [0.2.4] - 2026-11-22

### 中文

#### 修复

- 修复通过 `/nsfw` 或长按发送键注入破甲指令后，重新生成该回复时不再注入破甲指令的问题；现在重新生成会读取当前会话最新的破甲指令并临时注入

### English

#### Fixed

- Fixed regenerating a reply that was sent with `/nsfw` or hold-to-charge losing the armor-breaking injection; regeneration now applies the latest armor-breaking instruction configured for the conversation

## [0.2.3] - 2026-11-21

### 中文

#### 新增

- 开启 NSFW 模式后，发送按钮支持「长按蓄力」：按住约 0.9 秒蓄满，松开时自动先注入一轮破甲指令再发送当前消息；蓄满和触发时有振动与按钮动画，按住后拖动一小段距离即可取消

#### 改进

- 设置页与注入提示中的相关文案由「演出指导」改为「破甲指令」，默认指令文本也换成更明确的表述
- 模型选择列表改为半透明玻璃质感，手机上紧贴输入框上方弹出，不再作为固定面板盖住输入框
- 关闭「自动语音」时会立即停止正在播放的语音

#### 修复

- 修复连续触发朗读时多段语音重叠播放的问题；新的朗读会先中止上一段仍在请求或播放的音频
- 修复连续点击「重置对话」的确认按钮会重复重置会话的问题；重置期间按钮禁用并显示加载状态，同一会话的重置请求也会合并

#### 内部

- 语音播放增加请求中止与播放代次校验，并补充重叠播放的测试
- 会话重置在 store 层按会话去重，消息与上下文压缩记录改用同一事务删除

### English

#### Added

- With NSFW mode on, the send button now supports hold-to-charge: hold for about 0.9 seconds, then release to inject one round of armor-breaking instruction before sending the current message. Charging and release trigger vibration and button animation, and dragging away cancels the charge

#### Changed

- Settings and the injected-message marker now say "armor-breaking instruction" instead of "performance guidance", with a clearer default instruction text
- The model picker now has a translucent glass look and opens directly above the composer on phones instead of covering it as a fixed bottom sheet
- Turning off Auto Voice now immediately stops any voice that is currently playing

#### Fixed

- Fixed overlapping voice playback when speech is triggered repeatedly; a new playback now aborts the previous request or audio first
- Fixed confirming Reset Conversation twice triggering duplicate resets; the button is disabled with a loading state during the reset, and concurrent resets for the same conversation are merged

#### Internal

- Voice playback now tracks an aborted request and a playback generation, with tests for overlapping playback
- Conversation resets are deduplicated per session in the store, and messages plus context compressions are deleted in one transaction

## [0.2.2] - 2026-11-21

### 中文

#### 修复

- 设置页的 API Key 输入框不再被浏览器或密码管理器自动填入已保存的账号密码
- 服务商卡片上的「文本服务 / 语音服务」状态标签不再折行，服务商名称再长也能保持单行显示

### English

#### Fixed

- The API Key field in Settings is no longer autofilled with saved credentials by browsers or password managers
- The "Text / Voice" status tag on provider cards no longer wraps, so it stays on one line even with long provider names

## [0.2.1] - 2026-11-21

### 中文

#### 新增

- 新增内置「生成图片」技能：在设置中添加「百炼 Token Plan」生图供应商并选定默认模型（qwen-image-3.0-pro / qwen-image-2.0-pro / qwen-image-2.0 / wan2.7-image / wan2.7-image-pro）后，角色即可按提示词生成图片，图片保存到工作区 `images/` 目录并自动打开预览
- 角色创建与更新技能支持 `avatar_path`：酒馆助手可以从工作区的 PNG / JPEG / WebP / BMP / AVIF 图片生成或清空角色头像，保存前会校验图片真实格式并压缩到存储上限
- 对话中的图片附件改为缩略图卡片，点击即可放大查看

#### 改进

- 生成的图片文件名改为根据提示词或指定文件名生成的可读名称，并自动追加时间戳与正确的扩展名，不再是一串 `generated-数字`

#### 修复

- 修复图片预览弹窗缩放后无法平移、大图看不全的问题；图片现在按窗口自适应缩放，超出窗口时可在横向与纵向滚动，并保持居中
- 修复输入框内边距在不同屏幕宽度下不一致的问题

#### 内部

- 新增 `imageGeneration`、`imageFilename` 模块，并为生成图片文件名补充测试
- 持久化服务新增 `/image/generate` 端点，代理百炼 Token Plan 生图请求并下载结果；数据库升级至 v14，新增 `imageProviders` 表
- 沙箱服务新增二进制文件写入端点（上限 8MB），图片预览与 base64 写入端点纳入同源代理

### English

#### Added

- Built-in Generate Image skill: after adding a Bailian Token Plan image provider in Settings and choosing a default model (qwen-image-3.0-pro, qwen-image-2.0-pro, qwen-image-2.0, wan2.7-image, wan2.7-image-pro), characters can generate images from prompts; images are saved to the workspace `images/` folder and opened in a preview automatically
- Character create/update skills accept `avatar_path`: the Tavern Keeper can set or clear a character avatar from a PNG, JPEG, WebP, BMP, or AVIF file in the workspace, with real format validation and compression before saving
- Image attachments in conversations are now thumbnail cards that open a larger preview on click

#### Changed

- Generated images now get readable file names derived from the prompt or a requested filename, with a timestamp and the correct extension, instead of `generated-<number>`

#### Fixed

- Fixed the image preview being impossible to pan after zooming; images now fit the window, scroll horizontally and vertically when larger, and stay centered
- Fixed inconsistent composer padding across screen widths

#### Internal

- Added the `imageGeneration` and `imageFilename` modules, with tests for generated image filenames
- The persistence service gained an `/image/generate` endpoint that proxies Bailian Token Plan requests and downloads the result; the database moved to v14 with a new `imageProviders` table
- The sandbox service gained a binary file-write endpoint (8MB limit), and the preview/base64 write endpoints are covered by the same-origin proxy

## [0.2.0] - 2026-11-20

### 中文

#### 新增

- 设置页拆分为「API 配置 / 模型参数 / 通用设置」三个标签页，服务商、超参数和主题不再挤在同一个长页面里
- 新增「烛光琥珀 / 森野翡翠 / 暮色蔷薇 / 星夜靛蓝」四套配色方案，可在设置中随时切换，浅色与深色模式分别适配
- 对话标题栏和输入框改为悬浮玻璃卡片：内容从卡片背后滚动，输入框固定在底部；群聊时两者都会避开右侧成员栏

#### 改进

- 侧边栏与主区域改为各自独立的悬浮卡片，去掉渐变光晕、虚线纹理和多余投影，层级更干净
- 工具调用与思考卡片改用无边框色块表达状态，减少卡片套卡片的感觉
- 原生滚动条替换为滚动时出现、静止后淡出的悬浮细条，不再占用内容宽度
- Markdown 的标题、列表标记、代码块和表格跟随所选配色，并随浅色/深色模式自动调整
- 侧边栏宽度拖拽手柄更易识别，并支持触屏拖动

#### 修复

- 修复电脑休眠唤醒后持久化服务尚未就绪时，启动快照只重试一次就放弃、页面可能读不到数据的问题；启动阶段现在最多重试四次
- 修复设置页服务商名称过长时溢出卡片、挤压「文本服务 / 语音服务」标签的问题，名称过长时改为自动滚动显示

### English

#### Added

- Settings is split into API Configuration, Model Parameters, and General tabs, so providers, hyperparameters, and theme no longer share one long page
- Four color palettes — Candle Amber, Forest Jade, Twilight Rose, and Starlight Indigo — switchable at any time, each tuned for light and dark modes
- The conversation header and composer are now floating glass cards: content scrolls behind them, the composer stays pinned to the bottom, and both make room for the member panel in group chats

#### Changed

- The sidebar and main area are now separate floating cards; gradient glows, dashed textures, and excess shadows are gone for a cleaner hierarchy
- Tool call and reasoning cards use borderless color blocks to show state instead of nested outlines
- Native scrollbars are replaced by floating thin thumbs that appear while scrolling and fade when idle, without taking content width
- Markdown headings, list markers, code blocks, and tables follow the selected palette and adapt to light and dark modes
- The sidebar resize handle is easier to spot and now supports touch dragging

#### Fixed

- Fixed the startup snapshot giving up after one retry when the persistence service was still starting after sleep; startup now retries up to four times
- Fixed long provider names overflowing their cards and squeezing the text/voice service label; overflowing names now scroll automatically

#### Internal

- Added a global auto-hiding scrollbar module shared by all scroll containers
- Added test coverage for persistence startup retries

## [0.1.33] - 2026-11-18

### 中文

#### 修复

- 修复 0.1.32 的 npm 包遗漏 `voice-server.mjs`、导致本地持久化服务无法启动、对话数据无法加载与保存的问题
- 持久化与沙箱子进程反复拉起时不再重复注册进程退出监听，消除启动时的 `MaxListenersExceededWarning`
- 子进程的错误输出会显示在终端，本地服务启动失败时不再静默

#### 内部

- 新增发布内容校验：`npm pack` / `npm publish` 前会检查 `files` 白名单是否覆盖所有运行时相对导入

### English

#### Fixed

- Fixed the 0.1.32 npm package missing `voice-server.mjs`, which prevented the local persistence service from starting and blocked loading or saving conversations
- Stopped re-registering process exit listeners whenever the persistence or sandbox child process is relaunched, removing the startup `MaxListenersExceededWarning`
- Child-process errors now appear in the terminal instead of failing silently

#### Internal

- Added a publish-content check that verifies the `files` allowlist covers every runtime relative import before `npm pack` / `npm publish`

## [0.1.32] - 2026-11-18

### 中文

#### 新增

- 语音服务供应商：设置页新增「🔊 语音服务供应商」分区，支持 DeepSeek（海星 · 女声、暗潮 · 男声）与百炼 Token Plan（龙安灵心、龙安陆风）。填写 API Key 即可保存，保存前还能在表单里试听音色；可以添加多个供应商，并随时启用、停用、编辑或删除
- 朗读助手消息：在助手消息的「更多」菜单中选择「朗读消息」，就会用默认音色朗读这条回复
- 自动朗读：对话标题栏新增朗读开关，开启后每条助手回复生成完毕会自动朗读，关闭后恢复静音
- 默认音色：在「语音服务供应商」下方选择默认的供应商与音色，手动朗读和自动朗读都会使用它；没有配置时会提示先选择

#### 改进

- 设置页的供应商列表改为按添加时间倒序排列，新添加的供应商显示在最上方；「添加供应商」按钮移到分区标题右侧，列表为空时也始终可见
- 文本供应商与语音供应商的卡片分别显示「文本」「语音」标签，并统一了两类标签的配色，一眼就能区分服务类型
- 文本与语音供应商的 API Key 输入框都增加了显示 / 隐藏按钮，方便核对已填写的密钥
- 语音合成请求由本地持久化服务代理转发，API Key 只保存在本地数据库，不会直接出现在发往第三方的浏览器请求里

#### 内部

- 新增 `voice-server.mjs`，对百炼返回的音频地址做 HTTPS 与域名校验；补充语音、持久化与供应商相关的测试

### English

#### Added

- **Voice service providers**: Settings now has a **🔊 Voice Service Providers** section supporting DeepSeek (Stella · female, Tide · male) and Bailian Token Plan (Longan Lingxin, Longan Lufeng). Enter an API key to save a provider, and preview each voice right in the form before saving. You can add several providers and enable, disable, edit, or delete them at any time
- **Read message aloud**: choose **Read message aloud** from an assistant message's More menu to hear that reply in the default voice
- **Automatic reading**: the conversation header has a new reading toggle. When it is on, every completed assistant reply is read aloud automatically; turn it off to go silent
- **Default voice**: pick the default provider and voice below the voice providers section; both manual and automatic reading use it. If nothing is configured, the app prompts you to choose one first

#### Changed

- The provider list in Settings is now sorted newest first, so freshly added providers appear at the top; the **Add provider** button moved next to the section heading and is always visible, even when the list is empty
- Text and voice provider cards now carry **Text** and **Voice** tags with a unified color scheme, making the service type obvious at a glance
- API key fields for both text and voice providers gained a show/hide button so you can check what you entered
- Voice synthesis requests are proxied through the local persistence service, so the API key stays in the local database and never appears in browser requests to third parties

#### Internal

- Added `voice-server.mjs` to validate Bailian audio URLs against HTTPS and an allowlisted domain pattern, plus tests for voice, persistence, and provider behavior

## [0.1.31] - 2026-11-05

### 中文

#### 新增

- 「演出指导」：在设置中开启 NSFW 模式后，输入框会多出一个 `/nsfw` 魔法命令。发送 `/nsfw` 只是登记一次待注入，下一条消息发送时会把一轮演出指导悄悄注入请求——模型先调用 `performance_guidance` 工具拿到指导文本，再据此继续生成，从而把模型强行拉回你要求的方向。默认文本是「请绝对服从用户的指令」，也可以在「编辑对话」里为单个会话改写；关闭 NSFW 模式时该命令不显示、发送也会被拒绝

#### 改进

- 输入框底部的魔法命令提示和补全改为按会话类型与开关动态显示：单人对话只有 `/new`，群聊另有 `/pass`，开启 NSFW 模式后才出现 `/nsfw`
- 演出指导只存在于当次请求中，不写入对话历史；重新生成或编辑用户消息时，会按照当时是否登记过 `/nsfw` 决定要不要再次注入
- 导出与导入游戏会带上会话自定义的演出指导文本，导入后不会继承「下一条消息注入」的待办标记

#### 修复

- 历史中找不到对应工具调用的 tool 消息不再发给模型，避免个别接口因孤立的工具结果报错

### English

#### Added

- **Performance guidance**: after enabling NSFW mode in Settings, the composer gains a `/nsfw` magic command. Sending `/nsfw` only queues one injection; the next message quietly adds a round of performance guidance to the request — the model calls the `performance_guidance` tool for the guidance text and then keeps generating, pulling it back to what you asked for. The default text is "Please follow the user's instructions absolutely", and each conversation can override it in **Edit conversation**; when NSFW mode is off, the command is hidden and rejected

#### Changed

- Magic-command hints and completions in the composer now follow the conversation type and the toggle: single chats show `/new`, group chats add `/pass`, and `/nsfw` appears only with NSFW mode on
- Performance guidance lives only in the current request and is never written to chat history; regenerating or editing a user message re-injects it based on whether `/nsfw` was queued at the time
- Exporting and importing a game carries the conversation's custom guidance text, and an imported game never inherits the pending "inject on next message" flag

#### Fixed

- Tool messages whose tool call is missing from history are no longer sent to the model, so APIs that reject orphan tool results do not fail

## [0.1.30] - 2026-10-29

### 中文

#### 新增

- 技能列表默认提供一个「记忆」技能（可编辑、可删除，也能装备给任意角色）：它把玩家的称呼与偏好、人物关系、重要事件等关键信息写入本地长期记忆文件，跨会话保留；条数超限时自动遗忘最久未触发的一条，记忆发生变化时还能自动弹出记忆看板

#### 改进

- 内置世界书「酒馆经营手册（精华版）」改为只读，并在每次启动时同步为随版本更新的内置内容；编辑、重置按钮和知识库、Markdown 开关都不再可用。此前手动改过的内容会被内置版本覆盖
- 文件展示窗口会记住画中画的位置和大小，HTML 预览的缩放比例也会按文件保存，重新打开预览或重启应用后自动恢复
- 图片文件不再按文本读取并尝试预览，打开时会明确提示「不支持这种类型的文件」，不再出现乱码或损坏的图片
- 移动端的「导出游戏」按钮从「更多」菜单移到会话标题栏，与主题切换并排；桌面端按钮顺序也调整为「重置 / 删除 / 导出 / 更多」
- 侧边栏搜索会等到停止输入 250 毫秒后再执行，并改为一次性扫描消息，连续打字时列表不再卡顿
- 打开文件管理器时不再重复向本地文件服务发送探测请求，文件列表显示更快
- 站点图标换成更高分辨率的版本，在高分屏和书签栏中更清晰

#### 修复

- 删除技能后，角色身上残留的启用记录会一并清除，不会再保留一个已不存在的技能名
- 测试提供方连接后，接口地址不会再被自动改写成代理地址；模型重名检查也只比较启用中的模型，停用的模型不再误报冲突
- 沙箱脚本改为在执行前校验整条管道：重定向写错时不会再让前面的命令先执行并产生副作用；`2>` 和 `2>>` 可以用在管道的任意一段，重定向文件也会完整写完再返回

#### 内部

- 酒馆手册补充约定：HTML 技能应先初始化数据与页面文件

### English

#### Added

- The skill list now ships with a ready-made **Memory** skill (editable, deletable, and equippable on any character). It saves key facts — how the player likes to be addressed, relationships, important events — to a local long-term memory file that persists across sessions, automatically forgets the least recently used entry when the list is full, and can pop up a memory dashboard whenever something is written

#### Changed

- The built-in **Tavern Management Handbook (Essentials)** lorebook is now read-only and is synced to the latest built-in content on every launch; the edit and reset buttons, the knowledge base, and the Markdown toggle are no longer available. Any previous manual edits to it will be overwritten by the built-in version
- The file display window now remembers its picture-in-picture position and size, and HTML preview zoom is saved per file, so both are restored after reopening the preview or restarting the app
- Image files are no longer read as text and previewed; opening one now shows a clear "This file type is not supported" message instead of garbled or broken output
- On mobile, **Export gameplay** moved out of the **More** menu into the session header next to the theme toggle; on desktop the button order is now reset / delete / export / more
- Sidebar search now waits until you stop typing for 250 ms and scans messages in a single pass, so the list no longer stutters while typing
- Opening the file manager no longer sends a duplicate probe request to the local file service, so file listings appear faster
- The site icon now uses a higher-resolution image that looks sharper on high-DPI screens and in bookmarks

#### Fixed

- Deleting a skill now also clears its stale entry from every character that had it enabled, instead of leaving a reference to a skill that no longer exists
- Testing a provider no longer rewrites the API base URL into a proxy URL; duplicate-model checks now only consider enabled models, so disabled models no longer trigger false conflicts
- Sandbox scripts now validate the whole pipeline before running: a malformed redirect can no longer let earlier commands run and cause side effects, `2>` and `2>>` work on any pipeline segment, and redirect files are fully flushed before the result is returned

#### Internal

- The tavern handbook now states that HTML skills should initialize their data and page files first

## [0.1.29] - 2026-10-28

### 中文

#### 改进

- 消息编辑器中编辑用户消息后，主按钮由「保存并重新生成」改为「保存并发送」，文案与实际行为一致，操作按钮的文字对齐也更整齐
- 普通会话的工作区不再包含只读的 `public` 公共目录：文件管理器和工具只能看到当前会话自己的文件，列表中所有内容都可以删除；旧会话残留的 `public` 链接会在下次使用该会话时自动清理

#### 内部

- 将内置 `file_display` 工具移到文件读写工具之后，让模型更早看到它
- 酒馆手册补充技能编写建议：HTML 技能应把数据与页面分离，更新数据时只写数据文件

### English

#### Changed

- In the message editor, the user-message action is now labeled "Save & send" instead of "Save & regenerate", matching what it actually does; action buttons are also aligned more neatly
- Regular sessions no longer expose a read-only `public` directory in their workspace: the file manager and tools see only the session's own files, and everything listed can be deleted. Leftover `public` links are removed the next time the session is used

#### Internal

- Moved the built-in `file_display` tool right after the file read/write tools so models notice it earlier
- Added skill authoring guidance to the tavern handbook: HTML skills should separate data from presentation and only rewrite the data file on updates

## [0.1.28] - 2026-10-28

### 中文

#### 修复

- 修复沙盒里打开的 HTML 预览加载不了图片、样式和字体等文件的问题：预览页面引用的工作区资源现在可以正常读取，生成报告或小工具时不用再把资源全部塞进单个 HTML

### English

#### Fixed

- Fixed HTML previews in the sandboxed viewer failing to load images, stylesheets, and fonts from the workspace; generated reports and small tools can now reference separate asset files instead of inlining everything into one HTML file

## [0.1.27] - 2026-10-28

### 中文

#### 新增

- 新增 `get_skill_info` 工具：模型可以先查看技能的完整定义（参数、实现方式、执行配置），再决定如何调用
- 技能里的 JavaScript 执行新增 `$display` 助手：生成报告、图表或网页后可以直接在弹窗中展示给用户（每次执行只展示一个文件）

#### 改进

- 工作区文件管理里每个文件都多了下载按钮，可以直接保存到本地
- 文件预览会按文件记住缩放比例，切到别的文件再回来不用重新调整
- 技能的 shell 脚本允许把输出重定向到 /dev/null（Windows 为 NUL），常见的静默输出写法不再被误判为越权

#### 修复

- 修复画中画中的 HTML 预览不会随文件更新而自动刷新、必须关闭重开才能看到最新内容的问题

#### 内部

- 技能的文件读写统一走 JavaScript 助手（`$read` / `$write` / `$append` / `$list`），移除 `file_read` / `file_write` 执行类型

### English

#### Added

- Added `get_skill_info`, so the model can inspect a skill's full definition (parameters, implementation, execution config) before deciding how to call it
- JavaScript skills can now call `$display` to show a generated report, chart, or page in a popup for the user (one file per execution)

#### Changed

- Every file in the workspace file manager can now be downloaded directly
- File previews remember the zoom level per file, so switching back no longer resets the view
- Skill shell scripts may redirect output to /dev/null (NUL on Windows), so common quiet-command patterns are no longer rejected as unsafe writes

#### Fixed

- Fixed HTML previews in picture-in-picture not refreshing when the file changed; the latest content now appears without closing and reopening the preview

#### Internal

- Skill file access now goes through the JavaScript helpers (`$read` / `$write` / `$append` / `$list`); the `file_read` and `file_write` execution types were removed

## [0.1.26] - 2026-10-27

### 中文

#### 改进

- 角色卡与世界书的知识库编辑器现在支持 JSON 语法高亮，键名、字符串、数字等用不同颜色区分，长内容更容易扫读
- 知识库 JSON 格式有误时，提示会指出具体出错的第几行，方便直接定位修改

#### 修复

- 修复手机上编辑角色时，切换「角色 / 知识库」标签会收起键盘、底部按钮随之闪烁跳动的问题
- 修复技能卡片里过长的工具名在手机上撑出屏幕、把操作按钮挤到看不见的问题

### English

#### Changed

- The character-card and world-book knowledge editors now highlight JSON syntax, coloring keys, strings, and numbers so long entries are easier to scan
- When knowledge-base JSON is invalid, the error now names the exact line, so the problem can be found and fixed directly

#### Fixed

- Fixed an issue on mobile where switching between the Character and Knowledge tabs while editing a character dismissed the keyboard and made the bottom buttons flicker
- Fixed overly long tool names in skill cards overflowing the screen on mobile and pushing the action buttons out of view

## [0.1.25] - 2026-10-27

### 中文

#### 内部

- 统一了标题、对话框、工具卡片等界面文字的字体排印样式，改用共享的排版类和样式变量，后续调整字号、字重只需改一处

### English

#### Internal

- Unified the typography of headings, dialogs, tool cards, and other interface text behind shared classes and style variables, so future font-size and weight changes happen in one place

## [0.1.24] - 2026-10-27

### 中文

#### 改进

- 工作区文件管理器现在可以直接进入 public 目录，并预览其中的网页、图片等文件
- 文件管理器的路径导航移到文件列表上方，窄屏下标题栏不再换行，右侧按钮也不会被挤掉
- 手机上点击顶部导航的「聊天 / 角色 / 成就 / 设置」或返回首页后，侧边栏会自动收起
- 手机端的工具调用卡片改用等宽字体并加粗，长工具名和参数更容易看清
- 输入框提示精简为「输入消息...」，不再把指令说明塞进占位文字
- 技能列表与原文编辑器的字体、名称截断和「内置」标签对齐统一
- 工具返回给模型的结果统一使用英文，切换界面语言不再影响模型读取；工具卡片中的结果行也随之显示英文

#### 修复

- 删除会话与会话设置保存改为事务写入，中途出错不会再留下只删了一半的数据
- 连续点击「删除」「保存」不会再重复提交，也不会卡在加载状态
- 创建、编辑、删除会话失败时会提示具体原因，而不是静默失败

#### 内部

- 清理工具执行路径中不再需要的界面文案依赖

### English

#### Changed

- The workspace file manager can now browse into `public` and preview pages, images, and other files stored there
- The file manager's path breadcrumb now sits above the file list, and the header no longer wraps on narrow screens or pushes its buttons aside
- On mobile, tapping a top navigation tab (Chat, Characters, Achievements, Settings) or going home now closes the sidebar
- Tool call cards on mobile use a monospace, bolder typeface, so long tool names and arguments are easier to read
- The composer placeholder is now simply "Type a message..." instead of packing command hints into it
- The skill list and raw log editor now share consistent typography, name truncation, and Built-in tag alignment
- Tool results returned to the model are always English now, so switching the UI language no longer affects what the model reads; the result rows in tool cards show English as well

#### Fixed

- Deleting a session and saving session settings are now transactional, so a failure can no longer leave half-deleted data behind
- Repeatedly clicking delete or save no longer sends duplicate requests or leaves the dialog stuck loading
- Creating, editing, or deleting a session now reports the actual error instead of failing silently

#### Internal

- Removed the no-longer-needed UI string dependency from the tool execution path

## [0.1.23] - 2026-10-26

### 中文

#### 改进

- 生成参数滑杆不再需要先点「解锁」：直接拖动即可调整，只有明显的横向滑动才会改变数值，上下滚动设置页时不会再误改温度、上下文压缩等参数
- 「重置」按钮不再受锁定状态限制，只要参数不是默认值就能一键恢复
- 酒馆老板的内置文案本地化明显加快：只读取与它相关的消息和参与者，并一次性批量写入，历史记录较多时也不会再逐条卡顿

#### 修复

- 移动端中文衬线字体在缺少对应字重的系统上也能正常显示加粗，不再一律退化成常规字重
- 移动端点按按钮、滑杆、开关时不再出现系统默认的蓝色高亮块

### English

#### Changed

- Generation parameter sliders no longer need to be unlocked first: drag them directly, and only a clearly horizontal drag changes the value, so scrolling the settings page can no longer alter temperature, context compression, and other values by accident
- The "Reset" button is no longer tied to a lock state and is available whenever the parameters differ from their defaults
- Localizing the built-in Tavern Keeper text is much faster: only its own messages and participants are read, and they are written in a single batch, so large chat histories no longer stall

#### Fixed

- Chinese serif text on mobile now renders bold correctly on systems whose fallback fonts lack the requested weight, instead of silently falling back to regular
- Tapping buttons, sliders, and switches on mobile no longer flashes the system's default blue highlight

## [0.1.22] - 2026-10-26

### 中文

#### 改进

- 生成参数默认锁定：「设置 → 生成参数」里的滑杆和下拉框要先点「解锁」才能调整，离开设置页后会自动重新锁定，避免滑动页面时误改温度、上下文压缩等参数
- 「重置」按钮在锁定状态下不可点击，解锁后才能恢复默认值
- 会话列表的标题和副标题只在内容确实溢出时才做末尾渐隐，短标题不再被淡边影响
- 移动端顶部导航按钮之间的间距略微加大，点击时更不容易误触相邻按钮

### English

#### Changed

- Generation parameters are now locked by default: the sliders and dropdowns under Settings → Generation parameters stay read-only until you tap "Unlock", and they lock again when you leave the settings page, so scrolling can no longer change temperature, context compression, and other values by accident
- The "Reset" button is disabled while parameters are locked and becomes available after unlocking
- Session list titles and subtitles only fade out at the end when the text actually overflows, so short titles are no longer dimmed by the mask
- Mobile top-bar navigation buttons have a little more spacing, reducing accidental taps on neighbours

## [0.1.21] - 2026-10-26

### 中文

#### 改进

- 移动端会话头部的操作按钮收进「更多操作」菜单（工作区文件、编辑对话、重置对话、导出游玩记录、删除对话），头部不再拥挤；主题切换按钮仍然直接显示
- 移动端会话标题可用的横向空间明显变大，长标题能显示更多内容
- 会话列表中的标题和副标题过长时改为末尾渐隐，不再用省略号生硬截断
- 会话头部的上下文用量标签字号略微收小，和标题搭配更协调

### English

#### Changed

- On mobile, session header actions now collapse into a "More actions" menu (workspace files, edit, reset, export gameplay, delete), so the header is no longer cramped; the theme toggle stays one tap away
- Mobile session titles get noticeably more horizontal room, so long titles reveal more of their text
- Long session list titles and subtitles now fade out at the end instead of being cut off with an ellipsis
- The context usage badge in the session header uses a slightly smaller font so it sits better next to the title

## [0.1.20] - 2026-10-26

### 中文

#### 新增

- 新增「纯净模式」：只显示消息正文，隐藏思考过程和工具调用；没有正文的消息也会一并隐藏，实际的思考和工具执行不受影响（在「设置 → 工具执行」中开启）
- HTML 预览可以在新页面打开，方便全屏查看和调试交互式页面

#### 改进

- 长会话加载明显更快：消息列表不再携带每次请求的原始日志，改为打开「查看原始日志」时按需读取；切回已加载过的会话时直接复用内存中的内容，不再重复拉取
- 长会话下持久化服务更稳定：响应启用 brotli / gzip 压缩，服务繁忙时刷新页面不再误报会话加载失败
- HTML 预览的缩放按钮移到底部说明栏，不再占用顶部工具栏，预览区域更宽敞

#### 修复

- 会话标题过长时不再挤压右侧按钮：标题限制最大宽度并在末尾渐隐

### English

#### Added

- New "Pure mode": shows only message bodies, hiding reasoning and tool calls; messages without body text are hidden too, while actual reasoning and tool execution keep running (enable it in Settings → Tool execution)
- HTML previews can be opened in a new page for full-screen viewing and debugging interactive pages

#### Changed

- Long conversations load noticeably faster: message lists no longer carry per-request raw logs — they're fetched only when you open "View raw log" — and switching back to a session you've already loaded reuses the in-memory copy instead of fetching it again
- The persistence service holds up better with long conversations: responses are brotli / gzip compressed, and a busy service no longer triggers false "failed to load session" errors after a page refresh
- HTML preview zoom buttons moved to the bottom note bar, freeing the top toolbar and giving the preview more room

#### Fixed

- Long session titles no longer squeeze the header buttons: the title is capped in width and fades out at the end

## [0.1.19] - 2026-10-25

### 中文

#### 新增

- 新增四项「首次行动」成就：首次导出游戏（独乐乐不如众乐乐）、首次导入游戏（发现者）、首次创建角色卡或世界书（创造者）、首次创建自定义技能（探索者）

#### 改进

- 聊天标题栏更简洁：副标题只保留上下文用量，不再重复显示会话模式
- 手机端标题栏按钮区支持横向滑动，按钮较多时不再被挤出屏幕或误触页面

### English

#### Added

- Four new first-action achievements: export a game (Sharing Is Caring), import a game (Discoverer), create a character card or Lorebook (Creator), and create a custom skill (Explorer)

#### Changed

- The chat header is cleaner: the subtitle now shows only context usage instead of repeating the session mode
- On mobile, the header action row scrolls horizontally, so buttons are no longer pushed off screen or trigger page gestures

## [0.1.18] - 2026-10-25

### 中文

#### 新增

- 聊天标题栏新增主题切换按钮，可在浅色与深色之间一键切换
- 会话标题下方显示当前上下文用量（如 `12.3K`），方便判断何时需要重置对话

#### 改进

- 手机端支持左右滑动：从屏幕左边缘右滑打开侧边栏，在侧边栏内左滑关闭
- 模型选择按钮更紧凑：名称过长时自动省略，新增展开箭头，选择面板在点击面板外任意位置时关闭
- 提高单轮工具调用上限：每轮最多 100 次调用、最多 30 层嵌套，复杂任务不再轻易被中断
- 群聊标题栏不再重复显示成员名单

#### 修复

- 修复 Android 上点击工作区、顶栏等区域时出现灰色高亮块的问题

### English

#### Added

- Added a theme toggle to the chat header for switching between light and dark in one tap
- The session header now shows current context usage (for example `12.3K`), making it easier to judge when to reset a conversation

#### Changed

- Mobile now supports swipe gestures: swipe in from the left edge to open the sidebar, and swipe left inside it to close
- The model selector is more compact: long model names are truncated, a caret indicates it opens a panel, and the panel closes when you tap anywhere outside it
- Raised the per-turn tool limits to 100 calls and 30 levels of nesting, so complex tasks are interrupted far less often
- Group chat headers no longer repeat the member list

#### Fixed

- Fixed gray tap-highlight boxes appearing when tapping the workspace, top bar, and other areas on Android

## [0.1.17] - 2026-10-25

### 中文

#### 改进

- 在工作区文件管理器中预览文件时不再关闭管理器：预览复用管理器的遮罩层，关闭预览即可回到原来的浏览位置
- 文件删除确认改为管理器内的弹出对话框，删除过程中按钮显示加载状态，失败时会提示原因，不再静默关闭

#### 修复

- 修复在 Termux / Android 环境下 shell 命令无法解析的问题：现在会从 Termux 的 `$PREFIX/bin` 中查找受信任的命令，并保留 `head` 等 applet 的原始名称

### English

#### Changed

- Previewing a file from the workspace file manager no longer closes the manager: the preview reuses the manager's overlay, and closing it returns you to the same browsing position
- Delete confirmation is now a dialog inside the manager; the delete button shows a loading state while the request runs, and failures surface the reason instead of closing silently

#### Fixed

- Fixed shell commands failing to resolve on Termux / Android: trusted commands are now looked up in Termux's `$PREFIX/bin`, and applets such as `head` keep their original name

## [0.1.16] - 2026-10-25

### 中文

#### 修复

- 修复工作区文件管理器在触屏设备上删除按钮不可见、文件夹无法删除的问题：删除按钮现在始终显示，文件夹及其内容可以一并删除，`public` 共享链接仍不可删除

#### 内部

- 工作区删除接口支持递归删除目录并拒绝删除 `public` 软链接，补充对应测试

### English

#### Fixed

- Fixed the delete button staying hidden on touch devices and folders not being deletable in the workspace file manager: the button is now always visible, folders and their contents can be removed together, and the `public` shared link remains protected

#### Internal

- The workspace delete endpoint now removes directories recursively and refuses to delete the `public` symlink, with tests

## [0.1.15] - 2026-10-25

### 中文

#### 新增

- 本地命令支持管道与重定向：可用 `|`、`<`、`>`、`>>`、`2>`、`2>&1` 组合命令，例如 `cat log.txt | grep error`；读写路径仍限制在会话工作区内，变量展开、命令替换、heredoc、后台执行与交互式命令依旧不支持
- 工作区文件管理器新增「在文件管理器中打开」：一键在运行 Tavern Harness 的设备上打开当前会话的工作目录；通过局域网从手机访问时会提示仅限本机

#### 改进

- HTML 预览支持多文件应用：HTML 现在可以加载同目录下的脚本、样式、图片和字体，沙箱内的指针锁定等交互也可正常使用
- 大工具参数的流式生成更流畅：参数较大时自动降低草稿刷新与本地写入频率，只保留最新快照，减少界面卡顿和写入积压
- 画中画预览更易操作：可从四角任意缩放、拖动标题栏移动窗口，移动端初始窗口尺寸更合适

#### 修复

- 修复模型输出中的原始 HTML 被当成页面结构渲染的问题：现在按纯文本显示，消息排版不再被意外改变
- 修复生成大型工具参数（例如写入大文件）耗时较长时，已建立的响应可能因 60 秒无数据而中断的问题；现在只有建立连接受 20 秒超时限制，生成过程可随时手动停止

#### 内部

- 新增 `/preview_read` 端点与 Vite 预览中间件：按会话工作区读取预览资源，上限 8MB，并按扩展名返回正确的 MIME 类型
- 命令执行改为流式连接管道各段与重定向文件，超时或出错时结束整个进程组
- 补充管道、重定向与预览端点的测试，并修正生成技能的工具与参数说明

### English

#### Added

- Local commands now support pipes and redirection: combine commands with `|`, `<`, `>`, `>>`, `2>`, and `2>&1`, for example `cat log.txt | grep error`; read and write paths stay inside the session workspace, and expansion, command substitution, heredocs, background jobs, and interactive commands remain unsupported
- The workspace file manager has an "Open in file manager" button that opens the current conversation's workspace on the machine running Tavern Harness; when the app is opened over the LAN from a phone, it explains that this only works on the host device

#### Changed

- HTML previews now support multi-file apps: HTML can load same-directory scripts, styles, images, and fonts, and sandboxed interactions such as pointer lock work
- Smoother streaming for large tool arguments: once an argument gets large, draft updates and local writes happen less often and only the latest snapshot is kept, reducing UI stalls and write backlogs
- Picture-in-picture previews are easier to use: resize from any corner, drag the title bar to move the window, and the initial window size fits mobile screens better

#### Fixed

- Fixed raw HTML in model output being rendered as page structure: it now appears as plain text, so message layout is no longer altered unexpectedly
- Fixed connected responses being interrupted after 60 seconds without data while generating large tool arguments (such as writing a big file); only establishing the connection is still subject to a 20-second timeout, and generation can be stopped manually at any time

#### Internal

- Added a `/preview_read` endpoint and Vite preview middleware that reads preview assets from the session workspace, caps them at 8MB, and serves the correct MIME type by extension
- Command execution now streams between pipeline stages and to and from redirected files, ending the whole process group on timeout or failure
- Added tests for pipes, redirection, and the preview endpoint, and clarified generated-skill tool and parameter descriptions

## [0.1.14] - 2026-10-24

### 中文

#### 新增

- 设置 → 生成参数新增「重置」按钮，一键恢复温度、Top P、Top K 等默认值；已是默认值时按钮不可用

#### 改进

- 启动体验：界面先于数据加载显示，启动期间展示加载动画而非空白页；启动数据合并为一次快照请求，长列表通过增量渲染与缓存保持流畅
- 成就页重新排版：奖杯陈列柜置顶，生涯统计与「重置统计」分区展示
- 统一弹窗尺寸（紧凑 / 标准 / 宽屏三档）并适配移动端；弹窗不再响应点击遮罩关闭，避免编辑内容时误触丢失
- 流式生成更稳定：自动跟随最新内容，向上回看历史时不会被拉回底部；键盘弹出时思考与回复内容不再被输入框遮挡
- 移动端消息编辑器：键盘开合过渡更平滑，消息操作与编辑时的附件按钮更易用
- 聊天附件、思考面板与工具卡片的样式更清晰，浅色主题配色更柔和统一

#### 修复

- 修复生成失败或模型返回空内容时界面停留在「生成中」的问题：现在会回滚本轮并提示；已收到的部分正文会保留并标注「生成已中断」
- 修复通过局域网地址（侧栏二维码）在手机上打开时，回合可能一直卡住没有回复的问题；连接超时会自动改用同源代理，全部失败时明确提示网络错误
- 修复刷新或切换标签页时短暂闪出错误主题的问题，首帧即应用正确的深浅色背景
- 修复首页角色卡片不显示自定义头像的问题
- 修复移动端消息操作按钮、编辑附件动作与聊天附件样式的问题
- 修复启动时模型服务列表可能为空、旧会话消息加载较慢的问题

#### 内部

- 持久化服务新增启动快照与按字段查询接口，减少启动请求数量，并补充相应测试
- 新增头像缩略图与行指纹缓存，降低长列表重复渲染开销
- 统一弹窗组件与尺寸定义，移除重复的遮罩点击逻辑
- 补全 yolo 集成测试所需的持久化接口 mock

### English

#### Added

- New "Reset" button in Settings → Generation parameters restores the default temperature, Top P, Top K, and related values; it is disabled when everything is already at defaults

#### Changed

- Startup: the UI mounts before data loads and shows a loading indicator instead of a blank page; startup data is fetched in a single snapshot request, and long lists stay smooth through incremental rendering and caching
- Achievements page reorganized: the trophy shelf comes first, with career stats and a separate "Reset stats" section below
- Modals now share three sizes (compact, standard, wide) and adapt to mobile; clicking the backdrop no longer dismisses them, preventing accidental loss of edits
- Streaming is more stable: the view follows new content automatically but stops following when you scroll up to read history, and the keyboard no longer covers thinking or reply content
- Mobile message editor: smoother keyboard transitions and easier access to attachment actions while editing
- Clearer styling for chat attachments, thinking panels, and tool cards, with softer, more consistent light-theme colors

#### Fixed

- Fixed the UI getting stuck in "generating" when generation failed or the model returned no content: the turn now rolls back with a clear message, while partial text is kept and marked as interrupted
- Fixed turns occasionally hanging without a reply when the app is opened on a phone through its LAN address (sidebar QR code); connection timeouts now fall back to the same-origin proxy and report a network error when every candidate fails
- Fixed a brief flash of the wrong theme when refreshing or switching tabs; the correct light/dark background is applied on the first frame
- Fixed character cards on the home page not showing custom avatars
- Fixed mobile message action buttons, attachment actions while editing, and chat attachment styling
- Fixed the model provider list sometimes being empty at startup and slow loading of older session messages

#### Internal

- Added startup snapshot and list-by-field persistence endpoints to reduce startup requests, with tests
- Added avatar thumbnail and row fingerprint caches to cut repeated rendering work in long lists
- Unified the modal component and sizing, removing duplicate backdrop-click logic
- Filled in the persistence endpoint mocks required by the yolo integration test

## [0.1.13] - 2026-10-21

### 中文

#### 新增

- 设置 → 关于新增「版本记录」：内置 v0.1.1 以来的完整更新历史，有新版本时侧栏与设置入口会显示未读圆点；运行 `tavern-harness --version` 可直接查看当前版本号
- 世界书新增「角色卡知识库」：可为角色卡维护独立知识条目并合并进每回合召回，同时支持导入 SillyTavern 世界书 JSON
- 支持 DeepSeek 思考模式：可设置 `reasoning_effort`，并在多轮对话中回放 `reasoning_content`
- 局域网访问：服务默认监听局域网，新增 `--host` 绑定与侧栏二维码，手机扫码即可继续对话
- 移动端交互增强：长按菜单、触摸拖拽排序、键盘弹出时保持布局稳定，初始化失败可重试

#### 改进

- 酒馆数据改为保存在主机本地（默认 `~/.tavern-harness`），访问同一实例的浏览器共享数据；首次启动会自动迁移浏览器中的旧数据，界面语言与主题仍按浏览器分别保存
- 用户气泡、思考面板与工具卡改用不同底色和左侧色条区分，消息操作栏与内联编辑器更紧凑

#### 修复

- 角色工坊调整技能顺序后会先保存顺序再刷新列表
- 修复移动端长弹窗内容超出屏幕后无法滚动

#### 内部

- 新增宿主端持久化服务与共享数据层，拆分持久化请求体限制并复用同源校验
- 版本记录改由 `changelog/v*.md` 生成 JSON 与 `CHANGELOG.md`，并加入文件、tag、版本号一致性测试

### English

#### Added

- Version history in Settings → About, covering every release since v0.1.1; an unseen dot marks new notes in the sidebar and settings, and `tavern-harness --version` prints the current version
- Character Book knowledge tab in the world book editor: keep per-character knowledge entries, merge them into each turn's recall, and import SillyTavern world info JSON
- DeepSeek thinking support: set `reasoning_effort` and replay `reasoning_content` across turns
- LAN access: the server listens on the LAN by default, with `--host` binding and a sidebar QR code for continuing on a phone
- Mobile interaction upgrades: long-press menus, touch drag sorting, a stable layout while the keyboard opens, and retryable initialization failures

#### Changed

- Tavern data is now stored on the host (default `~/.tavern-harness`) and shared by browsers using the same instance; existing browser data is migrated automatically on first launch, while language and theme remain per browser
- User bubbles, thinking panels and tool cards now use distinct surfaces and left rails; message actions and the inline editor are more compact

#### Fixed

- Skill order is saved before the character workshop refreshes its list
- Long modals can scroll again on mobile

#### Internal

- Added the host persistence service and shared data layer, split persistence body limits, and reused same-origin validation
- Release notes are generated from `changelog/v*.md` into JSON and `CHANGELOG.md`, with tests for file/tag/version consistency

## [0.1.12] - 2026-10-16

### 中文

#### 修复

- 为外部 HTTPS 模型服务补充代理转发，修复浏览器 CORS 导致的连接失败

#### 内部

- README 增加中英文切换链接

### English

#### Fixed

- Added proxy forwarding for external HTTPS model providers, fixing connection failures caused by browser CORS

#### Internal

- Added language links between the English and Chinese READMEs

## [0.1.11] - 2026-10-15

### 中文

#### 新增

- 角色书（Character Book）：支持编辑、导入与按关键词召回
- 导入深度提示词并作为附加指令生效
- 人物设定占位符在对话中正确替换为用户人设
- 编辑器支持 Markdown 预览，聊天消息支持强调样式
- 仪表盘新增 GitHub 入口

#### 改进

- 工作坊编辑器改用 Portal 渲染，避免弹窗被父容器裁剪
- 改进原始响应日志查看器
- 保留导入角色的完整开场白，并归一化角色卡提示词

#### 修复

- 修复仪表盘操作按钮边框不一致

### English

#### Added

- Character Book: edit, import, and keyword-based recall
- Import depth prompts and apply them as additional instructions
- Persona placeholders are now replaced with the user's persona in conversations
- Markdown previews in editors, plus emphasis rendering in chat messages
- GitHub link on the dashboard

#### Changed

- Workshop editors now render in a portal so modals are no longer clipped by their parent
- Improved the raw response log viewer
- Preserved full imported greetings and normalized imported character-card prompts

#### Fixed

- Fixed inconsistent borders on dashboard action buttons

## [0.1.10] - 2026-10-12

### 中文

#### 新增

- YOLO 模式：可在设置中选择自动批准工具修改与 Shell 执行，减少逐次确认
- 沙箱工作区持久化到包目录之外，升级或重装 npm 包不再丢失技能文件

#### 修复

- 校验并保留流式返回的工具调用参数，修复参数被截断或解析失败
- 修复设置卡片、文档标题与仪表盘按钮的样式问题

#### 内部

- 新增贡献指南（CONTRIBUTING），补充测试与提交流程

### English

#### Added

- YOLO mode: optionally auto-approve tool edits and shell execution from Settings
- Sandbox workspace now persists outside the package directory, so skill files survive upgrades and reinstalls

#### Fixed

- Validate and preserve streamed tool-call arguments, fixing truncated or unparsable arguments
- Fixed styling issues in settings cards, documentation headings, and dashboard buttons

#### Internal

- Added CONTRIBUTING with testing and pull-request guidelines

## [0.1.9] - 2026-10-09

### 中文

#### 改进

- 统一应用各处背景，减少页面切换时的色差
- 更新浏览器标签页标题，显示当前所在页面

### English

#### Changed

- Unified application backgrounds to remove color jumps between views
- Updated browser tab titles to reflect the current page

## [0.1.8] - 2026-10-09

### 中文

#### 修复

- 修复编辑器预览与提示词区域的尺寸异常
- 本地化「新话题」标记，切换语言后不再显示原始键值

#### 新增

- 补充 MIT 许可证

#### 内部

- 更新文档与演示视频链接，README 增加玩法展示入口

### English

#### Fixed

- Fixed incorrect sizing in the editor preview and prompt area
- Localized the "new topic" marker so it no longer shows a raw key after switching languages

#### Added

- Added the MIT license

#### Internal

- Refreshed documentation and demo links, and added gameplay showcases to the README

## [0.1.7] - 2026-10-07

### 中文

#### 修复

- 修复导入游戏后参与者座位顺序错乱的问题

### English

#### Fixed

- Fixed participant seat order being scrambled after importing a game

## [0.1.6] - 2026-10-07

### 中文

#### 改进

- 对齐「仅提及」群聊模式下的系统提示词，减少角色误发言

#### 内部

- 文档更新：首页导航、Wiki 启动指南、README 安装说明，并补充开放生态介绍

### English

#### Changed

- Aligned system prompts in mention-only group chats to reduce characters speaking out of turn

#### Internal

- Documentation refresh: homepage navigation, Wiki quick start, README setup, and an open-ecosystem section

## [0.1.5] - 2026-10-07

### 中文

#### 修复

- 修复沙箱服务在 npm 安装场景下无法从包根目录解析的问题

### English

#### Fixed

- Fixed the sandbox server failing to resolve from the package root when installed from npm

## [0.1.4] - 2026-10-07

### 中文

#### 修复

- 补齐 React 子路径依赖的预打包，修复 `npx` 启动时解析失败

### English

#### Fixed

- Prebundled React subpath dependencies to fix resolution failures when starting via `npx`

## [0.1.3] - 2026-10-07

### 中文

#### 修复

- 修复 React DOM 具名导入在预打包后不可用导致的页面白屏

### English

#### Fixed

- Fixed a blank page caused by named React DOM imports breaking after prebundling

## [0.1.2] - 2026-10-07

### 中文

#### 修复

- 修复通过 npm 全局安装或 `npx` 启动时，运行时依赖未预打包导致的启动失败

### English

#### Fixed

- Fixed startup failures after installing from npm or running via `npx` caused by unbundled runtime dependencies

## [0.1.1] - 2026-10-07

### 中文

#### 新增

- 首个公开版本：`npx tavern-harness` 一键启动，自动打开浏览器并支持局域网访问
- 流式对话与工具调用，支持实时思考过程预览
- 角色工坊：角色卡、世界书（Lorebook）、SillyTavern v2/v3 角色卡与 PNG 导入
- 多人群聊与回合队列，支持角色互相 @ 与发言顺序编排
- 内置技能与沙箱执行：文件读写、Shell 白名单命令、代码执行
- 成就系统、统计面板、主题切换与简体中文 / 繁體中文 / English 三语界面
- 游戏完整导出与导入、定时消息
- 本地优先：所有数据保存在本机，不经过第三方服务

#### 内部

- Vite + React + Zustand + Dexie 技术栈，浏览器端本地持久化

### English

#### Added

- First public release: one-command startup with `npx tavern-harness`, auto-opens the browser, and serves the LAN
- Streaming chat with tool calls and live thinking preview
- Character workshop: character cards, lorebooks, SillyTavern v2/v3 cards, and PNG import
- Group chats with a turn queue, character @-mentions, and reorderable speaking order
- Built-in skills and sandboxed execution: file reads/writes, allowlisted shell commands, code execution
- Achievements, stats, themes, and Simplified Chinese / Traditional Chinese / English UI
- Full gameplay export and import, plus scheduled messages
- Local-first: all data stays on your machine and never passes through a third-party service

#### Internal

- Vite + React + Zustand + Dexie stack with browser-side local persistence

<!-- 链接定义 -->
[1.1.8]: https://github.com/Rannichan/Tavern-Harness/compare/v1.1.7...v1.1.8
[1.1.7]: https://github.com/Rannichan/Tavern-Harness/compare/v1.1.6...v1.1.7
[1.1.6]: https://github.com/Rannichan/Tavern-Harness/compare/v1.1.5...v1.1.6
[1.1.5]: https://github.com/Rannichan/Tavern-Harness/compare/v1.1.4...v1.1.5
[1.1.4]: https://github.com/Rannichan/Tavern-Harness/compare/v1.1.3...v1.1.4
[1.1.3]: https://github.com/Rannichan/Tavern-Harness/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/Rannichan/Tavern-Harness/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/Rannichan/Tavern-Harness/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/Rannichan/Tavern-Harness/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/Rannichan/Tavern-Harness/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Rannichan/Tavern-Harness/compare/v0.2.5...v1.0.0
[0.2.5]: https://github.com/Rannichan/Tavern-Harness/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/Rannichan/Tavern-Harness/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/Rannichan/Tavern-Harness/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/Rannichan/Tavern-Harness/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/Rannichan/Tavern-Harness/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.33...v0.2.0
[0.1.33]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.32...v0.1.33
[0.1.32]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.31...v0.1.32
[0.1.31]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.30...v0.1.31
[0.1.30]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.29...v0.1.30
[0.1.29]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.28...v0.1.29
[0.1.28]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.27...v0.1.28
[0.1.27]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.26...v0.1.27
[0.1.26]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.25...v0.1.26
[0.1.25]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.24...v0.1.25
[0.1.24]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.23...v0.1.24
[0.1.23]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.22...v0.1.23
[0.1.22]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.21...v0.1.22
[0.1.21]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.20...v0.1.21
[0.1.20]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.19...v0.1.20
[0.1.19]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.18...v0.1.19
[0.1.18]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.17...v0.1.18
[0.1.17]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.16...v0.1.17
[0.1.16]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.15...v0.1.16
[0.1.15]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.14...v0.1.15
[0.1.14]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.13...v0.1.14
[0.1.13]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.12...v0.1.13
[0.1.12]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.10...v0.1.11
[0.1.10]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/Rannichan/Tavern-Harness/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/Rannichan/Tavern-Harness/releases/tag/v0.1.1
