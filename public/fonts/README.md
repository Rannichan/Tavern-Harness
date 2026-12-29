# 应用内置字体

会话气泡的宋体、楷体、仿宋在 Android / Web 上缺少系统字体时，会使用这里随应用内置的开源网页字体。桌面端优先使用系统字体，不会下载这些文件。

| 选项 | 内置字体 | 来源包 | 许可证 |
| --- | --- | --- | --- |
| 宋体 | Noto Serif SC（400 / 700） | `@fontsource/noto-serif-sc@6.0.0` | SIL OFL 1.1 |
| 楷体 | Kaiyuan Kai SC（开元楷体，400） | `@free-fonts/kaiyuan-kai-sc@0.0.3` | Arphic Public License |
| 仿宋 | Zhuque Fangsong（朱雀仿宋，400） | `@free-fonts/zhuque-fangsong@1.0.0` | SIL OFL 1.1 |

字体文件按 `unicode-range` 分片，浏览器只请求实际出现的字符所在分片。完整许可证文本位于 `public/fonts/licenses/`。

- Noto Serif SC: https://github.com/notofonts/noto-cjk
- Kaiyuan Kai SC: https://github.com/daizhige-org/kaiyuan-kai
- Zhuque Fangsong: https://github.com/TrionesType/zhuque
