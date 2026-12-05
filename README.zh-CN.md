# ChatGPT Voyager

**简体中文** · [English](README.md)

> **征集 Chat 与 Cowork 合并灰测版的整页 DOM。** 我的账号还没收到新界面，暂时无法自己复现插件在灰测版里的问题。如果你已经收到更新，发现某个功能失效，欢迎[新建 issue](https://github.com/TanChuping/chatgpt-voyager/issues/new)，写下失效的功能和复现步骤，附上检查过的脱敏 TXT 文件。等我的账号收到更新，我会自己调试修复。

<details>
<summary>用 Agent 导出整页 DOM · 展开复制提示词</summary>

```text
请用 Computer Use 或 Browser Use 在没有私人内容的测试聊天里复现故障。
把当时渲染的整页 DOM 导出为静态 TXT，包括侧栏、正文、输入框和打开的菜单。
尽量保留全部节点、层级、布局和样式。移除脚本、凭据和隐藏数据，匿名化账号、聊天文字、链接和标识。
仅保存到本地，交给我检查后自行上传。
```

</details>

Voyager 帮你整理 ChatGPT 对话，在长回答里找回读到的位置，把值得留的原句和笔记存下来。这是一款基于 [Gemini Voyager](https://github.com/Nagi-ovo/gemini-voyager) 开发的免费 Chrome 和 Edge 扩展。

[Chrome 应用商店](https://chromewebstore.google.com/detail/gpt-voyager/ofhnmgjaffpdldimjdenjoneocicolfi) · [最新安装包](https://github.com/TanChuping/chatgpt-voyager/releases/latest) · [问题反馈](https://github.com/TanChuping/chatgpt-voyager/issues)

## 1.9.10 累计功能更新

- **给原句做笔记。** 选中文字就能标色、写备注。点「高亮 → ›」按对话查看和编辑笔记，也能多选复制或删除。原聊天删掉后，摘录和笔记仍可管理。
- **让笔记跟着对话分叉。** 在新分支发出第一条消息，分叉点及以前的高亮和笔记会一起带过去，两边可以独立编辑。自动继承可在设置中关闭，已有分支可以手动补带匹配的笔记。
- **备份和换设备。** 文件夹、收藏、图钉、高亮和提示词可以一起导出到本地，导入前先看差异，再按类别合并或替换。也可以主动连接 Google Drive 保存快照，在另一台设备上恢复数据和设置。
- **按习惯调整界面。** 对话和输入框的宽度可以分别设置。悬停额度圆环可查看 Codex / Work 剩余额度，界面和公告支持七种语言。

早期版本加入了文件夹、时间线、图钉、收藏、选段导出和回复完成通知。逐版记录见 [GitHub Releases](https://github.com/TanChuping/chatgpt-voyager/releases)。

## 功能演示

| 用文件夹整理对话 | 沿时间线跳转 |
| :---: | :---: |
| ![用文件夹整理对话](docs/media/demo-folders.gif) | ![沿时间线跳转](docs/media/demo-timeline.gif) |
| **高亮原句并写笔记** | **找回收藏的消息** |
| ![高亮原句并写笔记](docs/media/demo-highlights.gif) | ![找回收藏的消息](docs/media/demo-favorites.gif) |
| **选取消息导出** | **复制公式源码** |
| ![选取消息导出](docs/media/demo-export.gif) | ![复制公式源码](docs/media/demo-formula.gif) |

## 常用功能

| 想做什么 | 怎么用 |
| --- | --- |
| 整理对话 | 在侧栏建嵌套文件夹，拖入聊天，按名称搜索、排序，也能单独导出文件夹。 |
| 找回原句 | 悬停时间线预览每轮对话，用图钉标记长回答里的具体位置，或把消息加入收藏，跨对话找回。 |
| 复用提示词 | 从悬浮球打开提示词管理器，按标签整理和搜索，点一下复制或插入输入框。 |
| 调整阅读和输入 | 保存草稿、引用回复，按需启用 Vim 键位或 Ctrl+Enter 发送，调整文字间距、折叠长代码块。 |
| 留下聊天记录 | 整段或选取部分消息，导出为 Markdown、JSON 或 HTML。临时聊天可整理成接续提示词，检查后在普通对话里继续。 |
| 跟进回答 | 切到其他标签页后仍可接收回复完成通知。阅读时可复制 LaTeX 公式源码、查看 Mermaid 图表。 |

## 安装

直接从 [Chrome 应用商店](https://chromewebstore.google.com/detail/gpt-voyager/ofhnmgjaffpdldimjdenjoneocicolfi)安装。手动安装时，下载并解压[最新 ZIP](https://github.com/TanChuping/chatgpt-voyager/releases/latest)，打开 `chrome://extensions` 或 `edge://extensions`，启用「开发者模式」，点「加载已解压的扩展程序」，选中解压后的目录，再刷新 ChatGPT。

### 从源码构建

使用 npm 和 Node.js 20.19+（20.x）或 22.12+。

```bash
npm install
npm run build:chrome
```

按上面的步骤加载 `dist_chrome`。用 `npm run typecheck` 和 `npm test` 检查改动，各平台打包方式见[构建指南](scripts/BUILDING.md)。

## 隐私

文件夹和笔记保存在浏览器中。Google Drive 备份默认关闭，需要自行连接账号。扩展会读取公开的公告和赞助内容。向公开 issue 上传 DOM 前，请先检查文件中的个人信息。

## 许可与致谢

本项目按 [GPL-3.0](LICENSE) 分发。感谢 [Gemini Voyager](https://github.com/Nagi-ovo/gemini-voyager) 原作者和贡献者，对话导出参考了 [ChatGPT Exporter](https://github.com/pionxzh/chatgpt-exporter)。详见[项目声明](NOTICE.md)和[第三方声明](THIRD_PARTY_NOTICES.md)。

## 支持作者

Voyager 免费使用。如果想赞助作者买键盘，可以通过 [Ko-fi](https://ko-fi.com/nekonekomeowmeow)，也可以用微信（左）或支付宝（右）扫码。

<p align="center">
  <img src="https://raw.githubusercontent.com/TanChuping/chatgpt-voyager-support/refs/heads/main/support-assets/wechat-qr.png" alt="WeChat QR" width="220" />
  &nbsp;&nbsp;&nbsp;
  <img src="https://raw.githubusercontent.com/TanChuping/chatgpt-voyager-support/refs/heads/main/support-assets/alipay-qr.jpg?v=20261205" alt="Alipay QR" width="220" />
</p>
