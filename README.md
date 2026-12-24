# Photo Flow

轻量、纯本地的照片相册与图内文字搜索工具。照片索引、缩略图、OCR 与标签数据全部保存在本机 `data/` 目录，不会上传到任何云端服务，也不需要联网或登录。

## 快速开始

环境要求：Node.js ≥ 22.13（开发与验证环境为 Node 24），支持 Windows / macOS / Linux。

```bash
npm install              # 首次使用（依赖已安装可跳过）
npm start                # 启动服务并自动打开浏览器
npm run start:no-open    # 只启动服务，不自动打开浏览器
```

> 如果在 Windows PowerShell 5.1 中提示 `PSSecurityException` / `UnauthorizedAccess`，说明该终端的执行策略禁止运行未签名的 `npm.ps1`，请改用 `npm.cmd start`（或 `npm.cmd run start:no-open`）、直接用 `node server.js --open`，或者在 PowerShell 7（`pwsh`）中运行 `npm start`。详见下方常见问题。

启动后访问 <http://127.0.0.1:3210>。服务只监听本机 `127.0.0.1`；如果 3210 被占用，会自动顺延尝试后面的端口（3211–3239），并以终端打印的地址为准。也可以用 `node server.js --no-open --port 4000` 或环境变量 `PORT=4000` 指定起始端口。

Photo Flow 自带应用图标、`favicon` 与 Web App Manifest：在 Chrome / Edge 中打开主页后，可通过地址栏右侧的「安装页面为应用」把 Photo Flow 安装为独立桌面应用，窗口与快捷方式都会使用相册图标。

### 开机登录后静默启动（Windows）

如果不想每次手动开一个命令行窗口，可以把 Photo Flow 注册到当前用户的 Windows 登录启动项：

```powershell
node scripts/autostart.mjs install
```

安装后会：

- 在 Windows 启动文件夹 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` 放入 `PhotoFlow.vbs`（如果系统或企业策略限制注册表 `Run` 键，启动文件夹方式仍然可用）；
- 该脚本通过 `WScript.Shell.Run(..., 0, False)` 以无窗口方式运行 `scripts/autostart.mjs start`；
- 登录 Windows 后在后台启动 `server.js --no-open`，**不弹出命令行窗口，也不自动打开浏览器**；之后自行访问 <http://127.0.0.1:3210> 即可；
- 如果已有 Photo Flow 在运行则直接跳过，不会重复启动；
- 服务输出写入 `data/logs/server.log`，启动器日志写入 `data/logs/launcher.log`。

其他命令：

```powershell
node scripts/autostart.mjs status     # 查看是否已加入启动项以及服务是否在运行
node scripts/autostart.mjs start      # 立即以静默方式启动一次（不弹窗）
node scripts/autostart.mjs uninstall  # 移除开机启动项（不会停止正在运行的服务）
```

也可以使用等价的 `npm.cmd run autostart:install` / `autostart:status` / `autostart:uninstall` / `start:silent`。该启动方式在**用户登录 Windows 后**生效，需要当前用户会话；如果移动了项目目录或更换了 Node.js 安装位置，请重新执行一次 `install`。静默启动方式同样支持 `PORT` 与 `PHOTOFLOW_DATA_DIR` 环境变量。

## 功能

### 文件夹与自动索引
- 点击「添加文件夹」，在内置目录浏览器中选择任意本地目录（也可以直接粘贴路径），自动递归索引其中的图片。
- 支持格式：JPG / JPEG / JPE / JFIF、PNG、GIF、WebP、BMP、TIFF / TIF、AVIF、HEIC / HEIF；TIFF / HEIC 会自动生成浏览器可显示的 JPEG 预览。
- 文件夹的新增、删除、修改会被自动监听并重新扫描；也可点击顶部刷新按钮手动「重新扫描全部文件夹」。
- 拍摄时间优先读取 EXIF，缺失时回退到文件修改时间。

### 图库
- **顶部固定搜索框**：同时搜索图内文字（OCR）、文件名和标签名；空格分隔的多个关键词需要同时满足。快捷键 `/` 或 `Ctrl/⌘ + K` 聚焦搜索框。
- **新窗口查看**：点击任意图片卡片会在新窗口 / 新标签页中打开查看器，并继承当前的文件夹、标签、搜索和排序上下文，可继续前后浏览，关闭后回到原来的图库筛选。
- **缩略图快速标签**：鼠标移到缩略图右下角会显示「标签」按钮，点击即可在缩略图上直接为单张图片添加 / 移除已有标签，或输入名称新建标签并添加，无需打开查看器。
- **左侧栏**：文件夹路径树（含各级子目录与数量）+ 标签列表（含「未标记」）+ 「已隐藏」，点击即可筛选。
- **右侧时间线**：按年 / 月汇总，点击快速跳转到对应时间段。
- **排序**：最新优先、最早优先、名称 A→Z、名称 Z→A、最近添加。

### 多选与批量操作
- 鼠标悬停在卡片上后勾选右上角的圆形选择框（已选中的卡片会保持显示），或 `Ctrl/⌘ + 点击` 切换选中、`Shift + 点击` 连续范围选择；`Ctrl/⌘ + A` 全选，`Esc` 取消选择。
- 选中后可批量：添加已有标签、新建标签并添加、移除标签、复制到…、移动到…、隐藏、删除；「隐藏」按钮位于「移动」和「删除」之间。
- 隐藏：只是把照片从「全部图片」、文件夹 / 标签筛选和默认搜索中收起（不改动原文件，重新扫描后仍保留隐藏状态），可在左侧栏「已隐藏」中查看并选中后「取消隐藏」。
- 删除：Windows 下移入系统回收站；其他系统移入 `data/trash/`。
- 复制 / 移动遇到重名文件会自动重命名为 `名称 (1).扩展名`，不会覆盖已有文件。

### 查看器
- 缩放、拖拽平移、旋转、全屏、适应窗口 / 1:1、双击在 2x 与适应窗口间切换。
- 底部胶片条、左右按钮或方向键切换上一张 / 下一张。
- 右侧两个面板：左侧「图片信息」标签页在前并默认显示（尺寸、大小、格式、拍摄时间、所在位置、EXIF 拍摄参数、标签增删），右侧可切换到「文字识别」（OCR 结果、一键复制、重新识别、排队 / 处理中 / 失败状态）；顶部「信息」「文字」按钮与 `I` / `T` 键都可切换。
- 面板底部固定**快速标签**栏：点击标签胶囊即可为当前图片添加 / 移除标签，无需切换面板；「新建」可就地创建标签并立即添加（回车提交，输入同名标签会直接复用已有标签，`Esc` 只收起输入行）。

### OCR（图内文字搜索）
- 使用 Tesseract.js 在本机离线识别，语言为简体中文 + 英文（`chi_sim+eng`），语言包已随项目放在 `tessdata/`，无需联网下载。
- 新索引的图片自动进入后台队列逐张识别，完成后通过 SSE 实时推送到已打开的图库和查看器，无需手动刷新页面；顶部胶囊只在识别进行时显示进度，全部完成后自动收起，完成后仅弹出一次短暂提示。

## 快捷键

| 位置 | 快捷键 | 作用 |
| --- | --- | --- |
| 图库 | `/` 或 `Ctrl/⌘ + K` | 聚焦搜索框 |
| 图库 | `Ctrl/⌘ + A` | 全选当前图库中的图片 |
| 图库 | `Esc` | 关闭卡片标签面板 / 取消选择 / 关闭移动端侧栏 |
| 图库 | `Ctrl/⌘ + 点击`、`Shift + 点击` | 多选 / 范围选择（不打开新窗口） |
| 查看器 | `←` / `→`，`Home` / `End` | 上一张 / 下一张，第一张 / 最后一张 |
| 查看器 | `+` / `-`，鼠标滚轮，双击 | 放大 / 缩小（滚轮以光标位置为中心） |
| 查看器 | `0` / `1` | 适应窗口 / 实际大小（100%） |
| 查看器 | `R` / `Shift + R` | 顺时针 / 逆时针旋转 90° |
| 查看器 | `T` / `I` | 打开或关闭「文字识别」/「图片信息」面板 |
| 查看器 | `F`、`Esc` | 进入 / 退出全屏；非全屏时返回图库 |
| 查看器 | 放大后按住拖拽 | 平移画面 |

## 项目结构

```
photoflow/
├─ server.js            Express 服务入口（静态资源 + JSON API + SSE）
├─ scripts/             启动辅助脚本（Windows 开机静默启动注册 / 启动器）
├─ src/                 后端模块（扫描与监听、SQLite 存储、OCR 队列、缓存、批量操作等）
├─ public/              前端页面与静态资源（原生 ES Modules，无需构建）
├─ tessdata/            OCR 语言包（chi_sim / eng）
└─ data/                运行时数据（首次启动自动创建）
   ├─ photoflow.db      图片、文件夹、标签的 SQLite 数据库
   ├─ thumbs/           缩略图缓存（WebP）
   ├─ converted/        TIFF / HEIC 等格式的预览转换缓存
   ├─ tess-cache/       OCR 运行时缓存
   ├─ logs/             静默启动时的服务日志与启动器日志
   └─ trash/            非 Windows 系统的应用回收站
```

- Photo Flow 只记录已添加文件夹的路径并读取其中的图片，不会改动原始照片（批量删除、移动仅在你主动操作时执行）。
- 想让数据目录放到其他磁盘或位置，可在启动前设置环境变量 `PHOTOFLOW_DATA_DIR`（例如 `set PHOTOFLOW_DATA_DIR=D:\PhotoFlowData` 后再 `npm.cmd start`），数据库、缩略图与缓存都会保存在该目录。
- 想完全重置图库：停止服务后删除 `data/` 目录再启动即可，原始照片不受影响。

## 常见问题

- **刚添加的图片搜不到图内文字？** OCR 在后台逐张排队识别，顶部胶囊会显示识别进度，查看器面板可查看每张图片的结果；识别完成后搜索结果会自动更新。
- **在 Windows PowerShell 中 `npm start` 报 `PSSecurityException` / `UnauthorizedAccess`？** 这不是项目或 npm 脚本的问题：PowerShell 把 `npm` 解析成了 `C:\Program Files\nodejs\npm.ps1`，而未签名的 `.ps1` 脚本被当前执行策略拦截。解决办法（任选其一）：
  1. 改用 `npm.cmd start`（`cmd.exe` 或 PowerShell 都可以直接执行，推荐）；
  2. 直接运行 `node server.js --open`（不打开浏览器则用 `node server.js`）；
  3. 使用 PowerShell 7：`pwsh` 中执行 `npm start`；
  4. 若希望 Windows PowerShell 5.1 也能直接 `npm start`，把用户级策略改为 `RemoteSigned`：`Set-ItemProperty -Path 'HKCU:\Software\Policies\Microsoft\Windows\PowerShell' -Name ExecutionPolicy -Value RemoteSigned`（该值若由公司 IT 策略管理可能被重置；修改前请确认符合本机安全要求）。
- **3210 端口被占用？** 服务会自动顺延到下一个可用端口（3211–3239），请以终端输出的地址为准；也可以用 `--port` 或环境变量 `PORT` 指定起始端口。
- **TIFF / HEIC 预览失败？** 查看器会通过 `/api/images/:id/display` 自动转换为 JPEG 预览，不会改动原始文件；加载失败时仍可在错误页下载原图。
- **需要 `.bat` 启动脚本吗？** 不需要，直接运行 `npm start` 或 `npm run start:no-open` 即可。
