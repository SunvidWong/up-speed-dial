# Up Speed Dial

<p>
  <a href="https://github.com/SunvidWong/up-speed-dial/raw/master/up-speed-dial.zip"><img src="assets/badges/install.svg" alt="Download Up Speed Dial — Chrome / Edge / Brave"></a>
  <a href="https://github.com/SunvidWong/up-speed-dial"><img src="assets/badges/github.svg" alt="GitHub"></a>
</p>

一个独立的新标签页 / 快速拨号浏览器扩展（Manifest V3），基于 [Yet Another Speed Dial](https://github.com/conceptualspace/yet-another-speed-dial)（MIT）发展而来，现以独立插件「Up Speed Dial」维护。

## 功能

- **macOS 主题**：毛玻璃（backdrop-filter）、圆角、磁贴弹簧动效、胶囊文件夹标签
- **快速拨号**：书签文件夹即拨号，拖拽排序、搜索、文件夹预览、时钟
- **页面截图缩略图（FVD 风格）**：编辑/新建拨号时可自动截取页面作为图标，失败回退 Open Graph；右键页面可「Refresh as Screenshot」
- **缩略图**：自动抓取 Open Graph / 截图，支持自定义图片、Image URL
- **开源壁纸自动换**：Picsum（免 key）、Unsplash、Pexels；每小时/每天/每次新标签页轮换；壁纸历史与收藏；淡入淡出切换
- **一键同步到 Google Drive**：设置 → Google Drive 同步 →「立即同步」。只用 Google 服务（`chrome.identity` + 你自己的 Google Drive `drive.file`），走 3-way 智能合并：本地/云端的新增、修改、删除自动合并，冲突默认保留本地
- **自动同步**：开启后定时（15 分钟）合并，书签改动也会触发一次去抖同步
- **备份版本时间线**：Drive 里按时间保留最近 30 份（另加每日 1 份保留 30 天），可预览/恢复/下载/删除；恢复会新建 Up Speed Dial 文件夹并保留旧数据，可撤销上次恢复
- **端到端加密备份**：PBKDF2 + AES-GCM（WebCrypto），可选开启；口令仅存本机
- **隐私与无追踪**：无广告、无统计；书签是唯一真源

<a id="install"></a>

## 安装（Chrome / Edge / Brave）

1. 点击顶部「Download · Chrome / Edge / Brave」徽章下载 `up-speed-dial.zip`（仅下载到本地，不会上架应用商店）。
2. 解压 zip 到一个文件夹。
3. 打开 `chrome://extensions`，开启「开发者模式」。
4. 点「加载已解压的扩展程序」，选择解压后的文件夹。
5. 新标签页即被替换。

### 数据存在哪里？

本仓库只包含扩展代码、语言包和通用默认值，**不包含任何个人快速拨号、书签、设置、壁纸收藏或备份文件**。快速拨号的内容实际保存在浏览器书签的 `Up Speed Dial` 文件夹中。**每次新安装都会新建一个空的 `Up Speed Dial` 文件夹，不会自动接管已有的书签文件夹**（需要旧数据可在 设置 → 数据与关于 → Speed Dial Folder 中手动选择）：

- 如果多台电脑登录了同一个 Chrome / Edge 账号并开启了**书签同步**，这些拨号会随浏览器同步到另一台电脑，看起来像“从仓库带过来的”；
- 如果在设置里连接了 **Google Drive 同步**，备份文件存放在你本人的 Google Drive 中，不会上传到 GitHub；
- 想让某台电脑从空白状态开始：在 `chrome://bookmarks` 删除/改名 `Up Speed Dial` 文件夹，或在 设置 → 数据与关于 → Speed Dial Folder 选择一个空文件夹；同时可在 Google Drive 同步弹窗中断开连接、在「数据与关于 → 重置设置」恢复默认设置。

> 本扩展与商店版「Yet Another Speed Dial」是**两个不同的扩展**，可以同时安装（不同扩展 ID）。两者都声明了 New Tab 覆盖，Chrome 只会让其中一个接管新标签页；若想使用本扩展，请在 `chrome://extensions` 中把商店版停用即可（无需卸载）。本扩展不依赖商店版。

### Google Drive 备份

Google OAuth Client ID 是**维护者一次性配置**的，不是每个下载用户都要配置。`src/manifest.json` 已通过固定 `key` 锁定扩展 ID 为 `cohcimpfeiccdnedmcldencchakindhl`：

- 维护者已在 Google Cloud 创建对应的「Chrome 扩展」类型 OAuth Client（Item ID = 上述固定扩展 ID）并填入 `oauth2.client_id`；OAuth 同意屏幕已发布为「正式/In production」；
- 任何用户下载安装同一个包、点击「连接…」，用**自己的 Google 账号**登录授权即可把备份同步到**自己的 Google Drive**，不需要创建 OAuth Client，也不需要加入测试用户，数据不经过维护者服务器；
- 如果要换用另一个 Google Cloud 项目，按 [docs/GOOGLE_OAUTH_SETUP.md](docs/GOOGLE_OAUTH_SETUP.md) 重新创建 Client；未连接时本地备份和导出仍可使用。

> **多设备同步规则**：凡是用同一个 Google 账号登录本扩展的设备，都读写同一个 Google Drive 备份文件夹，并双向同步同一份数据。扩展 ID 与 OAuth 配置由维护者固定，用户不需要关心 OAuth Client 或设备路径；换设备后只需登录同一个 Google 账号。
>
> - 每台设备可以在「Google Drive 同步 → 高级」里设置「此设备名称」（例如 `Mac mini`、`MacBook Air M4`）；上传的备份文件名和历史记录都会带上传设备名；
> - 本地为空时，「立即同步」只会下载云端**最新**一份备份；想恢复其他时间点，请在「历史备份」里手动选择并恢复；
> - A 设备下载了 B 设备的备份后新增/修改拨号，再同步时会生成一份新的、标记为 A 设备上传的备份；B 设备的旧备份仍保留在历史里（超过保留数量才按设置清理）。

### Firefox

当前发行包**不支持直接安装到 Firefox**。本包使用 Chromium 专用能力（`chrome.offscreen`、`chrome.identity.getAuthToken`、`background.service_worker` 等），需要单独制作 Firefox 适配版本后才能使用。`manifest.json` 中保留的 `browser_specific_settings.gecko.id` 仅供后续适配参考。

## Chrome Web Store 发布包

Chrome Web Store 不接受 manifest 中的 `key` 字段，商店条目会分配自己的扩展 ID。因此仓库提供两个打包命令：

- 本地解压安装：`npm run package`，生成 `up-speed-dial.zip`（保留固定扩展 ID 与本地 OAuth Client）；
- 商店提交：`npm run package:store`，生成 `up-speed-dial-store.zip`（移除 `key`，并使用 Chrome Web Store 条目对应的 OAuth Client，扩展 ID 为 `ambjciaiebdjogdmgeelejomeeicghpk`）。

## 更新本地安装

未上架 Chrome Web Store 的解压扩展不会被 Chrome 自动更新。安装后可通过下面两种方式直接更新到仓库最新版本，不需要重新下载 zip、重新加载扩展：

### 方法一：git pull（推荐）

如果第二台电脑上是用 `git clone` 得到的源码：

```bash
cd /path/to/up-speed-dial
git pull --ff-only origin master
```

然后打开 `chrome://extensions`，点击 Up Speed Dial 卡片上的刷新按钮（↻）一次即可。

### 方法二：更新脚本

如果当初是解压 zip 后「加载已解压的扩展程序」的方式安装：

```bash
bash tools/update-local.sh /path/to/extension-folder
```

脚本会自动下载最新 `up-speed-dial.zip`，替换该扩展文件夹，并把旧版本备份为 `*.backup-时间`；完成后在 `chrome://extensions` 点一次刷新按钮即可。

> 如果希望完全零点击自动更新，唯一官方方式是通过 Chrome Web Store 发布（可以是 unlisted/仅链接可见），Chrome 会替你推送新版本；本地未打包/解压扩展没有可被 Chrome 信任的远程更新源。

## 开发

```bash
node --test                                   # 单元测试（backup-crypto）
node tools/check_manifest_oauth.mjs           # 检查 OAuth client_id 是否已配置
node tools/backfill-locales.mjs               # 补齐 16 种语言缺失的 i18n key
npm install && npm run lint                   # ESLint（flat config）
```

目录结构：

- `src/background.js` — MV3 module service worker：书签监听、缩略图调度、备份/同步、壁纸
- `src/offscreen.js` — offscreen document：解析页面抓缩略图
- `src/js/index.js` — 新标签页 UI
- `src/shared/backup-crypto.mjs` — 备份加密（PBKDF2 + AES-GCM）
- `src/_locales/*` — 16 种语言
- `tools/`、`test/` — 脚本与单测
- `docs/` — 分析、方案、OAuth 配置、codex 任务书

## 隐私与许可

- 隐私政策：[PRIVACY.md](PRIVACY.md)
- 权限说明：[docs/PERMISSIONS.md](docs/PERMISSIONS.md)
- 第三方组件许可：[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)
- 许可证：MIT（见 `LICENSE`）。原项目 Yet Another Speed Dial 版权归 conceptualspace 所有，本项目基于 MIT 许可继续维护并保留原始版权声明。

> 当前版本不发布到 Chrome Web Store；安装包通过上方徽章直接从仓库下载。
