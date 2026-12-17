# 扩展权限说明（Up Speed Dial）

本扩展只申请实现快速拨号、壁纸、缩略图与可选 Google Drive 备份所必需的权限。

| 权限 | 用途 |
|---|---|
| `bookmarks` | 读取/创建/编辑书签和文件夹，作为快速拨号的数据来源 |
| `contextMenus` | 右键菜单：打开、编辑、删除、更新缩略图、批量打开文件夹等 |
| `offscreen` | 创建 Offscreen Document，解析页面 HTML / 在后台处理截图与缩略图 |
| `storage` | 保存设置、缩略图缓存、壁纸、备份元数据等本地数据 |
| `unlimitedStorage` | 允许缓存较多缩略图和壁纸，避免默认存储配额不足 |
| `tabs` | 在新标签页或当前标签页打开拨号/搜索链接，并在生成截图/缩略图时读取标签页信息 |
| `alarms` | 定时自动更换壁纸、定时自动备份 |
| `identity` | 可选的 Google Drive OAuth 授权（只在用户主动连接时使用） |
| `downloads` | 用户主动导出/下载备份文件时保存到本地 |
| `<all_urls>` host 权限 | 读取用户书签对应网页的 HTML/图片以生成缩略图和截图，以及访问壁纸/Google Drive API |
| `oauth2` (drive.file) | 仅访问用户 Google Drive 中由本扩展创建的备份文件 |
| `chrome_url_overrides.newtab` | 用 Up Speed Dial 替换浏览器新标签页 |

说明：

- 扩展不会将数据发送到开发者服务器；
- 扩展不加载或执行远程 JavaScript 代码（Manifest V3 要求），所有代码随扩展包分发；
- Google Drive 权限仅用于用户主动启用的备份功能，可随时在扩展中断开连接。
- 当前包使用部分 Chromium 专用 API（`offscreen`、`identity.getAuthToken`）；Firefox 需要单独适配版本，暂不是可直接加载的兼容包。
