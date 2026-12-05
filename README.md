# ChatGPT Voyager

[简体中文](README.zh-CN.md) · **English**

> **Using the merged Chat and Cowork interface?** My account hasn’t received it yet. If a Voyager feature stops working, a sanitized snapshot of the **full page DOM** would help me see what changed. [Open an issue](https://github.com/TanChuping/chatgpt-voyager/issues/new) with the affected feature, steps to reproduce and the reviewed TXT file. I’ll test the new interface myself and work on fixes once I have access.

<details>
<summary>Capture the page with an agent · expand to copy the prompt</summary>

```text
Use Computer Use or Browser Use to reproduce the issue in a test chat with no private content.
Export the entire rendered page DOM as a static TXT file, including the sidebar, messages, composer and open menus.
Preserve the nodes, hierarchy, layout and styles. Remove scripts, credentials and hidden data.
Anonymize account details, chat text, links and IDs. Save locally so I can review the file and upload it myself.
```

</details>

Voyager helps you organize ChatGPT conversations, find your place in a long answer and keep notes across chats. It’s a free Chrome and Edge extension based on [Gemini Voyager](https://github.com/Nagi-ovo/gemini-voyager).

[Chrome Web Store](https://chromewebstore.google.com/detail/gpt-voyager/ofhnmgjaffpdldimjdenjoneocicolfi) · [Latest release](https://github.com/TanChuping/chatgpt-voyager/releases/latest) · [Report an issue](https://github.com/TanChuping/chatgpt-voyager/issues)

## What’s new through 1.9.10

- **Highlight a passage and keep a note.** Choose a color and write a note on the selected text. Open **Highlights → ›** to browse notes by chat, edit them, or select several to copy or delete. Notes stay available after the source chat is deleted.
- **Carry notes into a branch.** When you send the first message in a new branch, highlights and notes through the branch point come with it. Each copy can be edited independently. Turn off inheritance in settings, or manually copy matching notes into an older branch.
- **Back up your workspace.** Export folders, favorites, pins, highlights and prompts to a local file. Preview changes before merging or replacing selected categories. Optional Google Drive snapshots let you restore data and settings on another device.
- **Personalize the interface.** Set separate widths for the conversation and composer, hover over the quota ring to see remaining Codex / Work usage, and read the interface and announcements in seven languages.

Earlier releases introduced folders, timeline navigation, pins, favorites, selective export and reply notifications. [Browse all releases](https://github.com/TanChuping/chatgpt-voyager/releases) for individual versions.

## See it in action

| Organize chats in folders | Jump to a turn on the timeline |
| :---: | :---: |
| ![Organize chats in folders](docs/media/demo-folders.gif) | ![Jump to a turn on the timeline](docs/media/demo-timeline.gif) |
| **Highlight a passage and add a note** | **Find a saved message** |
| ![Highlight a passage and add a note](docs/media/demo-highlights.gif) | ![Find a saved message](docs/media/demo-favorites.gif) |
| **Export selected messages** | **Copy a formula as LaTeX** |
| ![Export selected messages](docs/media/demo-export.gif) | ![Copy a formula as LaTeX](docs/media/demo-formula.gif) |

## Everyday tools

| Task | How it works |
| --- | --- |
| Organize chats | Nest folders in the sidebar, drag chats into them, search, sort and export your folder list. |
| Revisit a passage | Preview turns on the timeline, pin a spot in a long reply, or star a message to find it from another chat. |
| Reuse a prompt | Open the floating Prompt Manager to tag, search, copy or insert saved prompts. |
| Write and read comfortably | Save drafts, quote a reply, enable Vim keys or Ctrl+Enter, adjust text spacing, and collapse long code blocks. |
| Keep a conversation | Export the whole chat or selected messages as Markdown, JSON or HTML. Continue a temporary chat in a regular chat with a transcript you can review before sending. |
| Follow a reply | Get a notification when a reply finishes while you’re in another tab. Copy LaTeX source and view Mermaid diagrams in the answer. |

## Install

Install from the [Chrome Web Store](https://chromewebstore.google.com/detail/gpt-voyager/ofhnmgjaffpdldimjdenjoneocicolfi). To load a [release ZIP](https://github.com/TanChuping/chatgpt-voyager/releases/latest) manually, extract it, open `chrome://extensions` or `edge://extensions`, enable **Developer mode**, choose **Load unpacked** and select the extracted folder. Refresh ChatGPT.

### Build from source

Use npm with Node.js 20.19+ (20.x) or 22.12+.

```bash
npm install
npm run build:chrome
```

Load `dist_chrome` as an unpacked extension. Run `npm run typecheck` and `npm test` to check changes. See the [build guide](scripts/BUILDING.md) for platform-specific packages.

## Privacy

Folders and notes are stored in your browser. Google Drive backup is off by default and requires you to connect your account. The extension fetches public announcements and support content. Review any exported DOM before sharing it in a public issue.

## License and credits

Distributed under [GPL-3.0](LICENSE). Thanks to the [Gemini Voyager](https://github.com/Nagi-ovo/gemini-voyager) author and contributors for the original extension. The conversation exporter draws on [ChatGPT Exporter](https://github.com/pionxzh/chatgpt-exporter). See [NOTICE](NOTICE.md) and [third-party notices](THIRD_PARTY_NOTICES.md).

## Support the author

Voyager is free. If you’d like to contribute to the author’s keyboard fund, use [Ko-fi](https://ko-fi.com/nekonekomeowmeow), WeChat (left) or Alipay (right).

<p align="center">
  <img src="https://raw.githubusercontent.com/TanChuping/chatgpt-voyager-support/refs/heads/main/support-assets/wechat-qr.png" alt="WeChat QR" width="220" />
  &nbsp;&nbsp;&nbsp;
  <img src="https://raw.githubusercontent.com/TanChuping/chatgpt-voyager-support/refs/heads/main/support-assets/alipay-qr.jpg?v=20261205" alt="Alipay QR" width="220" />
</p>
