# Chrome / Edge 与多平台构建

这些命令从项目根目录运行。依赖仍使用项目原有 Vite 和 JSZip，不新增依赖。本轮实际安装的 Vite 7.3.2 要求 Node `^20.19.0 || >=22.12.0`；本轮检查使用 Node 24.22.3。构建脚本使用 Node 标准 API，`build:edge` 和 `build:all` 内部不再要求 Bun 或系统 `zip`。惯用 `bun run` 的维护者仍可以用它调用同名 package scripts。

## 常用命令

```sh
# 单独构建 Chrome（保持原入口）
npm run build:chrome

# Chrome 商店构建：忽略 .env.local 和进程中的测试 OAuth Client ID
npm run build:chrome:store

# 同一条命令先重新构建、再校验并生成 Chrome 商店 ZIP
npm run release:chrome

# 单独构建 Edge：自动先编译 Chrome，无需提前手动构建
npm run build:edge

# 一次生成全部四个平台：Chrome、Edge、Firefox、Safari
npm run build:all

# 只生成当前可验证的 Chrome、Edge、Firefox 三个目标
npm run build:all -- --platforms chrome,edge,firefox

# 已明确刚构建好 Chrome 时，仅派生 Edge
npm run build:edge -- --from-chrome

# Vite 的常规构建参数保持分开传递，例如 mode
npm run build:all -- --platforms chrome,edge --mode production

# 构建/打包回归，无浏览器或外部服务
node --test scripts/build-pipeline.check.mjs

# Chrome 商店 OAuth Client ID / 权限防污染门禁测试
node --test scripts/chrome-store.check.mjs
```

`build:all` 原来只包含 Chrome、Firefox、Safari；现在默认包含 Edge。新命令先编译 Chrome 一次并派生 Edge，再分别编译 Firefox 和 Safari。四平台共调用三次 Vite。若继续在它之后执行默认 `build:edge`，该独立命令会按其原有“重新构建”语义再次编译 Chrome；不需要这样重复执行。

只选择 `edge` 目标时仍会编译其依赖 Chrome。`--platforms` 支持逗号分隔目标、去除重复项；未知或空目标报错。`--mode` 等普通 Vite 选项以参数数组传递，支持包含空格的项目目录和参数值。`--config`、`--outDir`、`--watch` 会破坏固定平台目录或永不结束，因此统一入口拒绝它们；需要这些特殊模式时直接使用原来的单平台 Vite 命令。

## Chrome 商店 OAuth 兜底

本地调试继续使用 `npm run build:chrome`，允许项目根目录 `.env.local`（已被 Git 忽略）中的 `GPT_VOYAGER_GOOGLE_OAUTH_CLIENT_ID` 注入未打包扩展对应的测试 Client ID 到 `dist_chrome/manifest.json`；商店包请务必运行 `npm run release:chrome`（内部调用 `scripts/build-chrome-store.cjs --pack`）。

隔离与门禁机制如下：

1. **构建期环境剥离（`scripts/build-chrome-store.cjs` + `vite.config.chrome.ts`）**：显式注入 `GPT_VOYAGER_CHROME_STORE_BUILD=1`，强制生产模式、关闭开发清单，并在子进程环境中清空 `GPT_VOYAGER_GOOGLE_OAUTH_CLIENT_ID`，确保任何 `.env.local`、`.env.production.local` 或当前终端环境变量中的测试 Client ID 都无法混入商店构建，固定使用源码 `manifest.json` 中的正式商店 Client ID。不能用 `vite build --mode production` 代替此入口，因为 Vite 默认仍会读取 `.env.local`。
2. **打包期 ZIP 字节回读门禁（`scripts/pack-chrome.cjs`）**：生成临时 ZIP 后，打包器直接从最终 ZIP 字节流回读 `manifest.json` 并逐项断言：不含固定开发 `"key"`、`oauth2.client_id` 精确等于正式商店 Client ID、`oauth2.scopes` 仅含唯一 `https://www.googleapis.com/auth/drive.file`、`identity` 仅位于 `optional_permissions` 且未混入必选 `permissions`。任一断言不通过立即删除临时包并以非零状态退出，绝不覆盖 `store_packages/` 下的发布包。
3. **本机开发态恢复**：在同一工作目录执行完 `npm run release:chrome` 后，`dist_chrome/` 内是正式商店构建；若随后仍需在本机未打包 Chrome 扩展中调试 Google Drive OAuth，重新执行一次 `npm run build:chrome` 即可将 `.env.local` 测试 Client ID 写回 `dist_chrome/manifest.json`。可用 `node --test scripts/chrome-store.check.mjs` 独立验证上述 9 项正负例门禁。

若需更换正式 OAuth Client ID，先审查并修改源码 `manifest.json`，同时对齐 `src/pages/options/cloudDriveClient.ts` 与 `scripts/pack-chrome.cjs` 中的正式 ID 常量，再重新构建、打包和真机验收；不要通过 `.env.local` 更换商店策略。

## 产物位置和兼容性

| 目标 | 解压目录 | 打包结果 |
| --- | --- | --- |
| Chrome | `dist_chrome/` | 仍可用 `node scripts/pack-chrome.cjs` 生成 `store_packages/chatgpt-voyager-<版本>-chrome.zip` |
| Edge | **`dist_edge/`** | 保留旧文件名：项目根目录 `voyager-edge-v<版本>.zip` |
| Firefox | `dist_firefox/` | 仍可用 `node scripts/pack-firefox.cjs` 生成原位置 XPI |
| Safari | `dist_safari/` | 既有 macOS 转换、签名流程不变；见原 `build-safari.sh` |

Edge 是同一次 Chrome 编译的完整副本，只在 Edge 副本的 manifest 中删除可选 `key` 字段。Chrome 目录不会被 Edge 打包器改写。Edge ZIP 根目录仍是 `manifest.json`，包含相同七语词典、脚本、图片和其他产物，压缩包内使用正斜杠路径。`pack-source.cjs` 排除 Edge 发布 ZIP、暂存目录和恢复备份，防止二进制包再次进入源码审核包。

扩展运行时、文件夹/收藏/提示词/语言存储、旧键兼容读取及原 UI 入口均不属于本次构建重构，没有迁移步骤。

原先在 Edge 中使用 `dist_chrome/` 加载未打包扩展的开发者，可以继续保留原安装项和同一加载目录；默认 `build:edge` 仍会更新该 Chrome 兼容目录。新增 `dist_edge/` 是独立的 Edge 打包目录，不要求老用户删除原安装项或改用另一个未打包安装项。商店用户沿用原扩展条目升级。

## 明确复用与失败恢复

`--from-chrome` 会检查 manifest 可解析、MV3、版本与 `package.json` 相同，且 manifest 引用的具体本地资源存在。资源通配符本身不是文件，允许没有匹配项。目录中的符号链接被拒绝。检查失败不会改写 Chrome，也不会用半套产物覆盖已有 Edge 目录或 ZIP。

同版本号不能证明源码没有改变；这个选项只表示维护者明确选择复用当前 `dist_chrome`。源码有变化时运行默认 `build:edge` 或 `build:all`。默认入口不会因旧目录存在而自行跳过编译。

打包先在 `.edge-build-*` 暂存目录完成复制和 ZIP，再替换 `dist_edge` 与最终 ZIP。普通 I/O 错误会恢复旧目录和旧 ZIP；重新运行同一命令即可重试。两次文件系统替换不是断电级的跨文件事务。如果进程被强杀或断电而遗留 `dist_edge.previous-*`、`voyager-edge-v<版本>.zip.previous-*`，保留它们直到核对当前目录与包；需要恢复时以同一轮备份替换对应产物，再重新运行构建。不要把 `.edge-build-*` 暂存内容当作正式发布包。

任一目标失败时命令返回非零状态。先前已经成功的 Chrome/Edge 产物可能存在，这不表示其后的所有平台成功。

## 本单 Safari 验证边界

给定 GPT 目标提交缺少 Safari 配置引用的 `icon-32-template.png`，主线另记录了原 target 的构建限制。本次后端补丁不添加上游图标、不改变 Safari target，也不把条件诊断产物当作已发布的自有 Safari 图标或完整主发布包。可先用明确目标列表构建和审查 Chrome/Edge/Firefox；完整 Safari 验收按本单本机回复处理。

路径含空格和参数数组已在 Linux 的独立 Node 子进程 fixture 中实测；Windows 上的原生文件锁、杀毒软件占用与商店提交仍需在对应环境核实。这个边界不影响保留旧独立 Edge 命令及新输出目录的测试结论。
