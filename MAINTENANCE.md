# GPT-Voyager 维护入口

## 本地数据导入与导出

悬浮球的「导入」「导出」先选择「仅提示词」或「GPT-Voyager 完整备份」。完整导入在选文件后打开确认窗口，通过发起操作的 ChatGPT 标签页核验账号和本地数据。「导出 → 归档（含设置）」保留旧版目录／ZIP 归档，里面还有设置和时间线层级。

扩展设置页底部的「本地备份与导入」打开文件工具。工具自动连接已打开的 ChatGPT 页面，读取该站点所有对话共享的本地扩展数据。GPT‑Voyager 完整 JSON 包含文件夹、收藏、图钉、高亮和提示词。Voyager 互通文件分别从两边的文件夹面板或提示词管理器导入；上游 ChatGPT 星标的定位方式和本地高亮文件格式见 `src/features/localTransfer/voyager.ts`。

完整备份可附带导出时登录账号 ID 的 SHA-256 指纹。两端均有指纹且不相符时拒绝导入；旧备份不携带指纹，界面会提示无法核验。既有存储依然按浏览器配置保存。预览后发生相关数据变化需重新预览。替换前的完整副本保存在扩展自己的 IndexedDB，可在同一工具页下载。悬浮球的「高亮」页在用户打开时读取记录，现有旧记录继续从原键读取。

## Google Drive 云备份机制与架构边界

云备份作为可选手动快照工作台挂载在扩展设置页独立路由 `options/index.html#cloud-sync`（`src/pages/options/CloudSyncWorkbench.tsx`），遵循严格按需加载与零存量迁移原则：

1. **按需加载与零常驻开销**：`Options.tsx` 仅在 hash 为 `#cloud-sync` 时通过 `React.lazy(() => import('./CloudSyncWorkbench'))` 动态加载云模块；扩展设置快照逻辑拆分为独立模块 `src/core/services/CloudSettingsBackupService.ts`。Background Service Worker、Content Script、Popup 及默认 `#local-transfer` 静态依赖闭包均不包含任何云同步或云设置代码，无后台轮询、`alarms` 或自动上传。
2. **可选权限与两步授权控制**：Chrome `manifest.json` 仅将 `identity` 声明在 `optional_permissions` 中，OAuth scope 限定为最小权限 `https://www.googleapis.com/auth/drive.file`（仅能访问扩展自身在用户 Google Drive 创建的 `GPT-Voyager Backups` 目录及文件）。首次连接先在同步点击手势内请求 `identity` 权限，若浏览器消费了用户手势则提示二次点击发起 `chrome.identity.getAuthToken`；无痕窗口直接拦截。界面提供四级独立控制：仅断开当前会话、清除本地缓存令牌、撤销 Google 账号 OAuth 授权、移除扩展可选权限。
3. **单文件信封与双重 SHA-256 校验（`src/pages/options/cloudEnvelope.ts`）**：
   - 格式为 `gpt-voyager.cloud-backup.v1`（`schemaVersion: 1`），内含原样 `gpt-voyager.local-backup.v1` 五类业务数据（`folders`、`favorites`、`textPins`、`highlights`、`prompts`）及并列的扩展设置快照 `gpt-voyager.cloud-settings.v2`。
   - 同时计算规范化业务负载哈希 `contentSha256` 与整文件 UTF-8 字节哈希 `fileSha256`。上传完成后核对 Google Drive 返回的 `sha256Checksum`（缺失时下载原始字节回算）；下载还原前先校验文件哈希、JSON 结构、账号指纹 `accountFingerprint`、`hostOrigin`、`contentSha256` 及 `sectionSummary`（其中收藏摘要按 `(conversationId, turnId)` 对 `shared` 与 `legacy` 并集去重计数，同时向后兼容不含 `uniqueMessages` 的早期快照）。
4. **只追加不可变快照与幂等续传（`src/pages/options/cloudDriveClient.ts`）**：
   - 每次备份一律通过 `POST /upload/drive/v3/files?uploadType=multipart` 新建独立快照文件，绝不 `PATCH` 覆盖或自动删除远端历史快照。
   - 上传前先调用 `files/generateIds` 预分配固定 `driveFileId` 并写入本地 IndexedDB `pending_uploads`；若网络超时导致结果未明，下次备份在同一 `navigator.locks` 跨页互斥锁内先按同一 `driveFileId` 与原始字节复核/重传，防止重复建档或断链。
   - 上传预检阶段拉取同 `(drivePermissionId, accountFingerprint, hostOrigin)` 作用域快照列表，校验 `parentSnapshotId` 是否仍为远端最新分支头并执行 `detectSummaryShrinkage` 缩水/清空/丢备注告警拦截。
5. **本地多版本恢复环与设置独立恢复（`src/pages/options/cloudRecoveryStore.ts`）**：
   - 独立 IndexedDB 库 `gpt-voyager-cloud-sync-v1` 按本地作用域维护 `recovery_ring`（保留最近 5 份已完成快照；凡处于 `in-progress` 或还原中断/回滚失败的记录自动标记 `needsVerification: true` 永久钉住，绝不自动淘汰，除非用户显式确认或下载）。
   - 云还原无论 `merge` 或 `replace` 均强制先写入恢复环并校验多标签页文件夹就绪态；扩展设置还原默认不勾选，勾选时通过 `CloudSettingsBackupService` 预检 Chrome Sync 单键 `8,192B`、总配额 `102,400B` 与 `512` 键上限（跳过体积过大的本地自定义字体二进制），写入失败按原值尽力回滚。
6. **存量用户数据零迁移红线**：严禁因云备份改动任何既有本地存储位置、键名或值形状（包括宿主 `localStorage` 与扩展 `chrome.storage.local` 的 `gvFolderData` 单双端归属、`gvBackup_gpt-folders_*` 三层备份、`gptTimelineStarredMessages` 与宿主 `gptTimelineStars:<id>`、裸数组或封套图钉、v1 像素与 v2 百分比时间线位置、Prompt 四键原存储源、旧像素宽度/小数字号、`gvSyncMode`、扁平 v1 时间戳及 `gvDraft_*` 草稿额外字段）。

## 换神秘小按钮的内容

双击本地的 `manage-support-goal.cmd`，或在项目根目录运行 `npm run panel`。编辑器会读取线上版本。将“预览语言”切到要检查的语言，编辑 JSON 即可看见效果。点“载入独游示例”可以从游戏卡片开始；把示例地址换成自己的商店页。下载草稿只保存到本机，点击“发布到 GitHub”才会更新线上内容。发布使用已登录的 GitHub CLI 和读取时的文件版本；遇到版本冲突，先下载草稿，再重新读取线上配置合并。

每行可以写成数组，单块占整行，两到三个块等宽并排。需要主次布局时，用 `{"weights":[2,1],"columns":[[标题块,正文块],[图片块]]}` 这样的行对象。每列的块自上而下排列，可设 1 至 6 的相对列宽。移动行、列或块即可调整顺序。支持最多 12 行。编辑器、悬浮球和设置共用渲染器。

```json
{
  "v": 1, "enabled": true, "icon": "🎮",
  "label": { "zh": "我的游戏", "en": "My game" },
  "align": "start", "gap": "normal",
  "rows": [
    [{ "type": "heading", "text": { "zh": "游戏名称", "en": "Game title" } }],
    [{ "type": "image", "text": "封面", "url": "https://example.com/cover.png" }],
    [{ "type": "text", "text": { "zh": "一句话介绍玩法。", "en": "Describe the game." } }],
    [{ "type": "link", "text": "Steam", "url": "https://store.steampowered.com/" }]
  ]
}
```

- `text`、`label` 接受通用字符串或语言表。正式内容补全 `zh/en/ja/fr/de/es/ru`；缺译时依次取英语、中文或首个可用译文。图片的 `text` 是替代文字。
- `align` 可选 `start/center/end`，`gap` 可选 `compact/normal/wide`。进度条使用 `{"type":"progress","value":30.13,"max":200,"unit":"CNY"}`。图片与链接使用完整 HTTPS 地址；外部图片也可指定 support 仓内公开素材的 raw 地址。
- 暂停展示用 `{"v":1,"enabled":false,"rows":[]}`。换回赞助卡可在 GitHub 文件历史中恢复旧内容。添加新组件类型或交互需更新扩展。
- 卡片的 `colors` 接受 `accent`、`background`、`text` 三个六位十六进制颜色。只设置 `accent` 时，背景和文字沿用当前界面主题。链接按钮和切换项可各自设置 `color`，按钮文字根据底色选择深浅。图片 `fit:"cover"` 用于封面，`fit:"square"` 适合有留白的方形二维码，`caption` 用于次要说明。
- 用 `tabs` 增减或重排切换按钮。每组支持 1 至 8 项，`side:true` 将按钮置于左侧，否则置于上方。每一项的 `blocks` 是包内支持的文字、图片、链接或进度条；每一个 `link` 就是一个可独立增删的 HTTPS 按钮。例如：

```json
{"type":"tabs","side":false,"items":[
  {"label":"玩法","color":"#5940A5","blocks":[{"type":"text","text":"在这里介绍玩法。"}]},
  {"label":"商店","color":"#165EAE","blocks":[{"type":"link","text":"查看游戏","url":"https://store.steampowered.com/"}]}
]}
```

- 桌面编辑器预览复用本地源码。扩展只把 JSON 解析成上述显示组件；事件、切换和链接逻辑随扩展打包。游戏推广应标明来自 GPT-Voyager 作者，在商店说明中披露用途。参见 [Manifest V3 远程逻辑要求](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements)和[广告政策](https://developer.chrome.com/docs/webstore/program-policies/ads)。
- 新版读取 `mystery-panel/panel.json`。面板打开时读取；5 分钟内复用已有公开缓存，保持打开时每 5 分钟刷新。离线或错误的远端配置沿用最近一次有效版本。首次打开前入口使用扩展自带的默认标签。

## 公告和旧版兼容

公开内容位于 [chatgpt-voyager-support](https://github.com/TanChuping/chatgpt-voyager-support)。只改神秘按钮用上面的编辑器。

| 文件 | 读取方 | 发布约定 |
|---|---|---|
| `mystery-panel/panel.json` | 新版神秘按钮和设置弹层 | 编辑器只写这一份卡片 |
| `i18n/announcements.json` | 七语公告详情及气泡 | 七语共用一个公告 ID，内容在 `current.locales` |
| 根 `announcements.json` | 已安装的旧版公告客户端 | 保留 v1 字符串格式；仅发布新版内容时单改独立目录 |
| 根 `support-goal.json` 及 `support-assets/` | 已安装的旧赞助客户端；新卡片可引用相同图片 | 保留文件和图片地址，旧版继续按自己的布局显示 |

新公告默认跟随扩展语言，详情内切换只影响本次阅读。维护者明确需要两代同步更新时，再用本地 `manage-announcement.cmd` 的双格式发布功能。仅修正文案时沿用公告 ID，避免重复提醒。

## 本地验证与升级

扩展有变化时交付前同步当前 Chrome 测试安装。构建到临时目录、校验成功后替换原 `dist_chrome`，重载已启用的解压扩展，读回运行版本与对应资源。提醒用户刷新既有 ChatGPT 标签页。无需卸载、重装或清空浏览数据。

复现和复验共用同一个已授权的 Chrome 客户端连接。构建期间保留连接，后续检查继续使用原来的标签页句柄，可避免 Chrome 为每次重新连接单独弹出“允许”。见[本机验收约定](AGENTS.md)。

## Chrome 商店的多语言

浏览器按自身界面语言读取 `_locales/{en,zh_CN,ja,fr,de,es,ru}/messages.json` 中的名称、短描述；扩展内部的手动选项独立保存。打包命令 `node scripts/pack-chrome.cjs` 会核对 ZIP 的 manifest、版本及各语言元数据。应用词典位于另一目录 `locales/`；以后新增语言时同时维护两者。

对已有商店项目，上传高于线上版本的 ZIP，进入 **Store listing**，从语言下拉逐个选择对应语言，粘贴[各语言长介绍](STORE_LISTING.md)。名称和短描述来自包内；长介绍及可选的本地化图片由维护者在后台维护。提交审核并发布后，打开公开商品页切换语言复核。[商店本地化指南](https://developer.chrome.com/docs/webstore/cws-dashboard-listing#localize-your-listing) · [更新已有项目](https://developer.chrome.com/docs/webstore/update)

## 升级验证

从当前 checkout 按锁文件安装依赖，运行 `npm run typecheck`、`npm test` 和受影响平台构建。Chrome 开发版固定从原来的 `dist_chrome` 加载；替换文件后在扩展页重载，再刷新 ChatGPT 标签。商店更新保留既有商品与扩展 ID。构建与打包见[构建命令](scripts/BUILDING.md)。

用有历史数据的隔离配置，从原安装路径升级。验证 `gvFolderData`（文件夹和内容）、`gptTimelineStarredMessages`（收藏）、`gvPromptItems`（提示词）和已有语言偏好；同时从对应界面重新打开数据。神秘卡片只缓存公开展示数据到 `storage.local.gvMysteryCardCacheV1`，公告使用自己的缓存。更换展示内容无需迁移、清空或重写个人数据。

浏览器实测从悬浮球打开面板和设置，切换语言、打开公告和神秘按钮；同时覆盖空白页与有历史消息的对话。测试时记录扩展 ID、版本、产物哈希与页面入口。Firefox 审核构建见[审核说明](REVIEWERS.md)；许可及上游归属见 [NOTICE](NOTICE.md)。
