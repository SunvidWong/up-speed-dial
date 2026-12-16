# Google 备份改造方案（对齐 FVD Speed Dial 的备份/同步体验）

> 目标：把当前的「单文件快照 + 手动恢复」改造成 FVD 风格的「自动备份 + 时间线恢复 + 多设备合并同步」，
> 同时修复现有实现里的结构性 bug（恢复丢层级、重复、版本被冲刷、同步只拉不推等）。

---

## 一、FVD Speed Dial / EverSync 的备份与同步功能（调研结论）

FVD Speed Dial 的云备份/同步由同一家 Apptitude LLC 的 **EverHelper / EverSync** 提供：

1. **账号制云同步**：登录 EverHelper 账号后，在 FVD 的同步界面选择三种模式之一：
   - **合并本地与服务器数据（推荐）**：比较服务器与本地，有变化就同步，本地拨号不会被直接覆盖；
   - **下载服务器备份**：服务器 → 本地（新设备/重装时用）；
   - **上传本地拨号到服务器**：本地 → 服务器。
   - 可另外勾选是否同步缩略图。
2. **自动备份（Auto Backups）时间线**：系统自动创建备份，可按**备份日期**选择并恢复；
   - 官方说明：免费账号可查看过去 **2 周**的备份，付费账号可查看过去 **6 个月**；
   - 恢复入口在网页端 `everhelper.me/client`，选日期点 Restore；
   - 目前恢复功能有被放进 Pro 订阅的情况（商店评论大量抱怨）。
3. **手动本地备份 / 导入导出**：
   - 设置里可以 **手动新建备份**（Auto Backups 页面）；
   - **Import/Export** 可把备份保存为本地文本文件，也能从文件恢复；
   - FVD 的本地备份文件为 `speeddial.sd`（实际是 zip，内含 `data.json` 及资源文件）。
4. **回收站 / 归档 / 版本恢复**：删除的拨号进 Trash 可恢复；可以恢复之前的拨号状态，避免误覆盖。
5. **备份覆盖面**：拨号、分组与布局、缩略图/预览图、设置（背景图、访问密码、字体/列布局/设计等）；跨设备、跨 Chrome/Firefox/Edge/Opera。

> 参考：
> - [Extpose: EverSync - Sync bookmarks, backup favorites](https://extpose.com/ext/iohcojnlgnfbmjfjfkbhahhmppcggdog)
> - [FVD Speed Dial and Bookmark Backups: Auto and Manual Backup Instructions](https://meteormobile.atlassian.net/wiki/spaces/EverSync/pages/327974937/FVD+Speed+Dial+and+Bookmark+Backups+Auto+and+Manual+Backup+Instructions)
> - [How to synchronize dials in Firefox](https://meteormobile.atlassian.net/wiki/spaces/FSD/pages/260997171/How+to+synchronize+dials+in+Firefox)
> - [How to make backup in FVD Speed Dial for Google Chrome (FuseBase)](https://app.thefusebase.com/share/3886862/dkaxk26sgp601n9gwdom/GrATwOfB4HwhlHY4)
>
> 说明：FVD 的备份走的是**它自己的云端账号**（且恢复开始收费）；我们是**用户自己的 Google Drive**（免费、无第三方服务器、无订阅），功能和体验对齐，但数据主权完全不同。

---

## 二、我们当前 Google 备份的实现与问题

现有代码（`src/background.js` 的 SYNC/BACKUP 模块）：
`buildBackupSnapshot()` 生成 `{yasd:{bookmarks, folders, settings, wallpaperSrc, dials}}` →（可选 PBKDF2+AES-GCM 加密）→
上传 Google Drive（`Speed Dial Backups/yasd-backup-<时间>.json`）→ 恢复时 `applySnapshotToBookmarks()` 合并导入。
另有本地 `localBackupHistory`（最多 5 份）和 `autoBackup` + `autoSync` 两个开关。

### 必须修的问题

1. **恢复会破坏结构、产生重复**
   - `applySnapshotToBookmarks` 创建文件夹时 **parentId 一律用 speedDial 根**，忽略 `parentFolderid` → 嵌套文件夹全部被拍平；
   - 恢复时**不查已存在的同名文件夹**，每恢复一次就多一套重复文件夹；
   - 书签去重只查**根目录直属**子节点，子文件夹里的重复书签仍会重复插入；
   - 书签/文件夹的 `index` 没有用来恢复顺序。
2. **同步只是「拉最新备份」，不是真正的合并同步**
   - `autoSync` 只做「下载最新 Drive 文件 → 合并式恢复」，不比较本地/远端各自改了什么，也没有「合并 / 下载覆盖 / 上传覆盖」三模式；
   - **只拉不推**：本地改动要等 autoBackup 触发才会到云端，两个开关互不联动，语义不清；
   - 恢复会直接覆盖本地 `settings`，冲突时无提示、无撤销。
3. **版本留存策略会把历史冲掉**
   - 书签变更 30s 去抖就触发一次全量备份；autoBackup 开启后连续修改会迅速写满 keep 数（默认 5）并**把较老的有用版本删掉**；
   - 没有按内容哈希去重、没有按天保留（FVD 是按日期时间线）。
4. **备份内容不完整 / 不跟新功能对齐**
   - 没备份 wallpaper 历史/收藏/来源密钥、wallpaperRotate、syncSettings 等，恢复后配置不一致；
   - 每个 URL 只存当前选中的 1 张缩略图，候选图丢失；
   - `wallpaperSrc` 可能是 1920×1080 的 data URI，加上所有拨号缩略图 base64 放进**单个 JSON 全量上传** → 文件可能数 MB～十几 MB，每次全量传。
5. **加密口令管理**
   - `backupPassword` 以明文存在 `chrome.storage.local` 的 `syncSettings` 里；`setAutoBackup` 虽然从 `chrome.storage.sync` 镜像里剔除了它，但本地仍明文可读；
   - 加密备份与本地「Import」流程不统一，导入加密 envelope 会失败。
6. **多设备 OAuth**
   - 未打包扩展没有 manifest `key`，扩展 ID 依赖安装路径；换设备/换路径后 ID 变了，已绑定的 OAuth Client ID 就失效（`oauth2.client_id` 是按扩展 ID 的 Item ID 绑定的）；
   - Access token 失效（401）时没有「清除缓存 token → 重试一次」的自动恢复；
   - 只认 `drive.file` 作用域下自己创建的文件，Google 账户面板里看不到也好理解，但 UI 没有说明/入口。
7. **命名/品牌残留**
   - Drive 文件夹名 `Speed Dial Backups`、文件名前缀 `yasd-backup-`、下载文件名 `yasd-export-` 还是旧名。

---

## 三、改造方案（v2）

### 0. 总体原则

- **同步通道唯一：只用 Google 的服务。** OAuth 用 `chrome.identity`（Google 账号授权），备份/同步数据只存在**用户自己的 Google Drive**（Drive API v3，`drive.file` 作用域）。不接入 EverHelper/EverSync 或任何第三方同步服务；我们也不自建中转服务器、webhook、WebSocket 或账号系统。多设备靠 Chrome `chrome.alarms` 轮询 Google Drive 上的版本文件实现。
- **去掉 `chrome.storage.sync` 设置镜像**：现有实现把部分设置同步到 `chrome.storage.sync`（Chrome 自带同步），会形成第二套同步源，且在非 Chrome 浏览器上不是 Google 服务。按本约束统一删除，所有需要跨设备的设置都放进 Drive 快照，只有一条同步通道。
- **本地优先**：浏览器书签（Speed Dial 文件夹）始终是真源；Drive 只是备份/同步副本。
- FVD 仅作为**交互与功能参考**（自动备份、时间线恢复、三模式同步），不复用它的云端。
- 任何破坏性操作（覆盖恢复）前，**自动先做一条 safety snapshot**，可回滚。
- （范围说明）壁纸图源 Picsum / Unsplash / Pexels 不是同步服务，不在本约束内；若需要连它们也只用 Google/本地，可另议（Google 没有公开的开源壁纸 API，届时保留自定义壁纸即可）。

### 1. 数据格式与结构（先修正确性）
- Snapshot 升级为 `formatVersion: 4`，**用真正的书签树结构**保存（而不是扁平的 folders/bookmarks）：
  ```json
  {
    "app": "up-speed-dial",
    "formatVersion": 4,
    "createdAt": "ISO",
    "deviceId": "uuid", "deviceName": "macOS / Chrome",
    "counts": { "dial": 120, "folder": 6, "thumb": 120 },
    "tree": { "children": [ { "title": "Dev", "children": [...] }, { "url": "...", "title": "..." } ] },
    "settings": { ... },
    "thumbnails": { "https://a.com": { "thumbnail": "data:...", "bgColor": "..." } },
    "wallpapers": { "history": [...], "favorites": [...] },
    "payloadHash": "sha256:...",
    "prev": "上一版 fileId/hash"
  }
  ```
- 仍兼容读取 v3（现有 `yasd` 扁平格式）和旧 export 文件：读入时归一化成 v4 树。
- 恢复/合并共用同一个「树导入引擎」，不再有第二套逻辑。

### 2. 恢复语义（修复 bug，对齐 FVD 两种恢复直觉）
在 UI 里提供两个明确选项：
- **覆盖式恢复（默认）**：
  - 把备份树写到一个**新文件夹** `Speed Dial (restored 2026-12-16 15:30)`，把它设为新的 Speed Dial 根（保留旧目录作兜底，或用户确认后移入浏览器回收站）；
  - 不再往现有文件夹里硬塞，因此**不会重复/拍平**；恢复后再 `chrome.bookmarks.update/move` 保持 `index` 顺序。
- **合并式恢复**：
  - 以 URL 去重（全树范围）；子文件夹按**路径**匹配（同名同层才复用），书签补进对应路径；不删除本地已有书签；
  - 冲突（同 URL 不同标题/缩略图）保留本地，记录到恢复报告。
- 恢复前自动写 `pre-restore` 本地快照；UI 提供「撤销本次恢复」。
- 恢复完成后统一刷新：书签树、缩略图、settings、壁纸。

### 3. 同步模式（FVD 三模式）
设置页改成显式的同步策略，而不是两个语义模糊的开关：

| 模式 | 行为 | 何时用 |
|---|---|---|
| **智能合并（默认）** | 3-way：以「上次同步的快照」为 base，比较本地与云端的增/删/改（全部来自 Drive 版本文件），自动合并不冲突项；冲突项弹窗让用户选（保留本地 / 使用云端 / 两者都留） | 日常多设备 |
| **下载并恢复（云端 → 本地）** | 用选中的历史版本**覆盖式恢复**本地（前自动 safety snapshot） | 新设备/重装/改坏了 |
| **上传到云端（本地 → 云端）** | 以本地为准创建新版本，不改本地 | 本地是权威版本时 |

- 自动同步：`autoSync` 改为「智能合并」，只在**检测到本地或远端有变化**时跑，并做去抖 + 最小间隔，避免拉锯。
- 云端调用节流：用 `chrome.alarms`（最小 1 分钟）+ 版本号/hash 判断是否变化，避免频繁 Drive API list 消耗配额；离线时静默等待下次轮询。
- 手动：`Sync Now` 按当前模式执行，显示「上传/下载/新增/删除/冲突」的摘要。
- 备份与同步解耦但联动：开启自动备份时，本地变更上传新版本；开启自动同步时，远端新版本会被拉取合并。

### 4. 版本与留存（不再冲掉历史）
- **内容哈希去重**：本地快照与上一次完全相同则不新建版本。
- **时间线**：Drive 文件 `upsd-backup-YYYYMMDD-HHmmss.json`，列表显示时间、设备、大小、书签数；支持预览 + 恢复 + 下载 + 删除。
- **留存策略**：默认保留最近 **30 个版本**；并保留**每天 1 个日备**（可配置 7/14/30 天）；超出才删最旧的。修改密集时按「最短间隔（如 10 分钟）」节流，不再每 30s 产生一个版本。
- 本地快照：保留最近 10 个 + 每天 1 个，加密时同样按 envelope 存。
- 每份备份写 `prev` 指向上一版，恢复时可回溯版本链。
- 新增「回收站/归档」可作为 P2（删除的拨导由本地 pre-restore/历史版本兜底；是否做条目级 Trash 由后续决定）。

### 5. 备份内容与体积
- 随 v4 一起备份：
  - 书签树、settings、缩略图（当前选中 + 候选缩略图，或至少选中图）；
  - 壁纸：`wallpaperSource`、关键词、favorites/history 的**小尺寸/引用**（**默认不再备份整张 1080p data URI**，只存来源元数据 + 最近一张压缩版；避免单文件过大）；
  - 新功能设置：`wallpaperRotate`、`encryptBackups/keepBackups` 等 syncSettings 的策略字段（不含口令）。
- 体积优化（P2）：缩略图**内容哈希去重 + 单独对象文件**（只传变化），或 gzip/CompressionStream 压缩；先测一个 200 拨号的快照大小再定。
- 备份文件名、Drive 文件夹改为新品牌：`Up Speed Dial Backups` / `upsd-backup-...`；旧 `yasd-backup-*` 文件自动识别、可迁移。

### 6. 安全（加密与认证）
- 口令不进入 `chrome.storage.sync`（已做）；进一步从 `syncSettings` 挪出，改存 `chrome.storage.session`（浏览器重启后要重新输入）或「记住在本机」的 opt-in 开关；
- Envelope 带 KDF 参数（iterations/salt）+ 版本，兼容未来算法升级；
- 本地「导入」支持加密 envelope：没有口令时提示输入；
- OAuth：401 时 `removeCachedAuthToken` 后重试一次；离线退避（全部直连 Google API，不经过任何第三方）；
- **多设备前提**：给 manifest 加 `key`（固定扩展 ID），重新绑定一个 OAuth Client ID（Item ID = 新扩展 ID），这样任何机器加载同一份 src 得到同一个扩展 ID，Drive 授权才通用；或将来上架商店时绑定商店 ID。
- UI 给出「打开我的 Google Drive 备份文件夹」的说明/入口，以及授权失败的可读原因。

### 7. UI 改动（设置 → Backup & Sync）
- 状态卡片：Google 账号状态、上次备份/上次同步时间、未上传变更数；
- 模式选择（智能合并 / 下载恢复 / 上传覆盖）+ `Sync Now`；
- 自动备份（开关 + 间隔/智能模式 + 保留天数）；
- **备份时间线列表**（云端 + 本地分 tab）：时间 · 设备 · 大小 · 书签数，右侧「恢复 / 下载 / 删除」；
- 恢复确认弹窗（显示计数 + 「将新建文件夹并设为拨号根，旧数据保留」+ 可选撤销）；
- 加密开关/口令输入；本地导入兼容加密文件；
- 模式选择的冲突弹窗；
- 「Google Drive 备份文件夹」说明：数据只在你自己 Google 账号的 Drive 里，没有其他服务器参与。

### 8. 迁移与兼容
- 首次运行 v2：自动读取旧 `yasd-backup-*`（旧文件夹）+ 本地 `localBackupHistory`，在时间线里显示并支持恢复（转换成 v4 内存模型）；不删除旧文件。
- v3 导出文件仍可导入。
- 所有旧设置 key 保留，新增 `syncVersion: 2`。

---

## 四、实施顺序（建议）

**P0（先修 bug，低风险）**
1. 恢复引擎：按树结构恢复（修复嵌套文件夹拍平、parent 映射、index 顺序、全树去重、同名文件夹复用/新建）。
2. 恢复前自动 safety snapshot + 撤销；恢复后统一刷新。
3. 版本策略：内容哈希去重、节流（10 分钟）、保留 30 版本 + 每日 1 份；Drive 文件与文件夹改名（兼容旧名读取）。
4. 401 token 刷新重试；把 `backupPassword` 从 `storage.sync` 镜像彻底隔离（已在本地之外再确认）。

**P1（FVD 风格体验）**
5. 三模式同步 + 3-way 智能合并 + 冲突弹窗 + Sync Now 摘要。
6. 云端/本地备份时间线（列表、预览、恢复、下载、删除）。
7. 备份内容补齐（壁纸元数据/收藏、缩略图候选、新设置项）。
8. 加密 UX（口令会话保管/可选记住；导入加密文件）。

**P2（体积与生态）**
9. 缩略图增量/对象化存储 + 压缩；备份体积基准测试（200/1000 拨号）。
10. manifest `key` 固定扩展 ID + 重新绑定 OAuth；多设备联调。
11. 可选：条目级回收站/归档、定时每日备份、备份加密恢复密钥。

---

## 五、需要你确认的 3 个决策

1. **覆盖式恢复默认放哪儿**：恢复到一个新文件夹并设为 Speed Dial 根、旧数据保留（推荐，可撤销）；还是直接替换现有 Speed Dial 文件夹？
2. **智能合并的冲突策略**：冲突时弹窗让用户选（本地/云端/都留，推荐）；还是简单的「较新的一方获胜」？
3. **加密口令**：每次重启浏览器后要求重新输入（更安全，推荐）；还是「记住在本机」直到手动清除？

确认后我可以按 P0 → P1 逐步实现并补测试。


---

## 六、实现记录（v2 已落地）

### 同步按钮（简单使用方式）
- **新标签页右上角**：新增云同步图标按钮（`#syncBtn`），点一下即执行「智能合并同步」；未连接 Google 时会自动弹出授权，然后再同步。
  - 图标状态：旋转 = 同步中；绿色 = 成功；红色 = 失败。
- **设置 → Google Drive 同步**：
  - 账号状态 + 连接/断开；
  - **大按钮「立即同步」**（默认智能合并：本地/云端双向合并）；
  - 「自动同步」开关（15 分钟周期 + 书签变更去抖）；
  - 一行状态：上次同步时间 / 同步中 / 已同步 / 冲突数 / 错误；
  - 「备份版本…」→ 时间线列表（时间、设备、拨号/文件夹数、大小、是否加密），每项支持恢复 / 下载 / 删除，底部支持「撤销上次恢复」；
  - 高级折叠区：加密备份开关、备份口令、保留份数（10/30/60）。

### 后端实现
- 快照格式 v4（树结构 + settings + thumbnails + prefs + device），兼容读取旧 `yasd` v3 备份；
- 3-way 合并（base = 上次同步内容），冲突保留本地并计数；设置按整块 3-way 合并；缩略图按 URL 3-way 合并；
- 恢复版本：写入新的 `Speed Dial (restored 时间)` 文件夹并设为根，旧文件夹保留；恢复前保存 `preRestoreBackup`，可撤销；
- 恢复/合并写回书签后使用就地协调（reconcile），保留嵌套层级、按 URL 去重、按路径复用文件夹、恢复顺序；
- Drive API：`drive.file` 作用域；新文件夹 `Up Speed Dial Backups`，文件 `up-speed-dial-backup-*.json`；兼容列出旧 `yasd-backup-*`；
- 401 自动清缓存 token 重试；上传 multipart 单独重试；
- 版本策略：内容哈希去重（无变化不产生新版本）；保留最近 N 份（默认 30）+ 30 天内每日 1 份；删除旧版；
- **已移除 `chrome.storage.sync` 镜像**（settings / syncSettings / showReleaseNotes 全部改为 local），同步通道只剩 Google Drive；
- 恢复后若有云端连接，下一次同步会用 `forceUpload` 把恢复后的本地状态上传为最新版本；
- 自动同步：`chrome.alarms` 15 分钟周期 + 启动后 1 分钟 + 书签变更 30s 去抖。

### 测试
- `node --test` 覆盖：备份加密往返、legacy v3→v4 转换、3-way 合并（增/删/改/冲突）、书签树 reconcile（嵌套、URL 去重、文件夹复用、顺序）；
- 同步状态/菜单全部补入 en / zh_CN 及其余 14 种语言 key（共 182 个 key 对齐）。
