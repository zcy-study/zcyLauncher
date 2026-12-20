# AGENTS.md · 给 AI 助手的操作指南

这个文件是写给 AI 编码助手（Claude Code / Cursor / Copilot / WorkBuddy / ChatGPT 等）看的。
当用户说「帮我把这个仓库跑起来」「帮我把这个游戏加进 zcyGal 启动器」「帮我换一下封面」
「帮我批量导入这几个 galgame」时，先读完本文再动手。

> 面向人类的说明书在同目录的 `使用说明.txt`。

---

## 0. 先记住三件事

1. **数据文件**：`data/library.json`（UTF-8、无 BOM 的 JSON，2 空格缩进）
2. **封面目录**：`data/covers/`，文件名必须是 `<游戏id>.<扩展名>`
3. **改数据前必须让用户退出启动器**（托盘图标右键 → 退出）。
   主进程内存里常驻一份 store，**没有热重载**：运行中改磁盘不会被读取，
   而且它下次存盘（每次操作、每 500ms 防抖）会把你的改动整个覆盖掉，表现就是「改了没反应」。

> 第一次接触这个仓库？先看第 1 节把它跑起来（1.7 写了跑通后该跟用户说什么）；
> 要导入/修改游戏数据跳到第 3 节起。

---

## 1. 先把项目跑起来（clone 之后的第一件事）

**仓库里没有 exe**：`runtime/`（Electron 二进制，357MB）被 `.gitignore` 排除了，仓库里只有源码。
没有运行时，`app/` 里那些 JS 一行都跑不起来。

> **缺什么就自己补上，不要先问用户「要不要我帮你装」。**
> 准备运行时、把 `zcyGal.exe` 造出来，是让项目能跑的必要步骤——直接做完，
> 做完把结果（版本号、大小、校验值）告诉用户即可。只有真的下不动、需要用户提供离线包时，
> 才回头找他。

### 1.1 先判断当前状态

```bash
ls runtime/zcyGal.exe      # 有 → 跳到 1.5 验证能否启动
ls app/node_modules        # 有 → 1.3 的 npm start 可用
```

没有运行时 → **自己执行 1.2**，别把这一步抛回给用户。

**不要直接跑 `runtime\zcyGal.exe`**：Electron 只在自己的 `resources\` 里找应用，
找不到就加载自带的欢迎页，不会去认同级的 `app/`。必须把 app 目录作为参数传进去。

### 1.2 自己创建运行时（AI 直接执行）

一条命令，跑完 `runtime/zcyGal.exe` 就出现了：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/setup-runtime.ps1
```

这个脚本会自动：

1. 下载 `electron-v45.2.1-win32-x64.zip`（约 158MB，先 npmmirror 镜像，失败回退 GitHub）
2. 解压到 `runtime\`，把 `electron.exe` **改名成 `zcyGal.exe`**
3. 如果 `app/node_modules/electron` 存在但里面没 dist，把它的 `dist` 做成指向 `runtime/`
   的 junction 并写好 `path.txt`，让 `npm start` 也能复用同一份运行时

特征与注意事项：

- **幂等**：已有 `runtime\zcyGal.exe` 就直接退出，可以放心重复跑
- **离线**：`ZCYGAL_ELECTRON_ZIP=<zip 路径>` 可指向本地 zip，不联网也能准备
- **必须 UTF-8 with BOM**：Windows PowerShell 5.1 对无 BOM 的 UTF-8 会按 GBK 解码，
  中文直接语法报错（`字符串缺少终止符`）。改脚本之前先确认 BOM 还在
- 跑完用 1.4.1 的三条（版本 / 体积 / 哈希）自证结果

**部署完的交付清单（五步，都要做）**

1. **准备运行时**：缺就自己跑 `setup-runtime.ps1`（见 1.2）
2. **装 npm 依赖**：`cd app && npm install`（装 `uiohook-napi`，鼠标侧键截图要用；
   装了 electron 的话脚本会把它的 `dist` 指到 `runtime/`，不重复下 158MB）
3. **报位置**：明确告诉用户 exe 在哪 —— `<仓库>\runtime\zcyGal.exe`，不是仓库根目录
4. **报校验**：版本（`runtime/version`）、体积、品牌信息（若跑过 1.4.2）
5. **说明启动方式 + 问快捷方式**：双击 `启动.bat`；**别让他去点 exe**；问一句要不要桌面快捷方式

照着说就行：

> 运行时好了，位置在 `<仓库>\runtime\zcyGal.exe`（Electron 45.2.1，238MB）。
> 依赖也装好了：鼠标侧键截图可用。
> 以后启动请**双击仓库根目录的 `启动.bat`**。
> `runtime\zcyGal.exe` 不用点——它只是 Electron 内核，不带参数跑会蹦出 Electron 的欢迎页，
> 看着像另一个软件，其实不是坏了。
>
> 要不要我给它在桌面建个快捷方式？桌面上会出现带图标的「zcyGal 启动器」，双击直接进库。

用户说「要」→ 跑：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\brand-exe.ps1 -Desktop
```

（只建仓库根的就用 `-Shortcut`，两个都要就一起加。脚本会打印生成的 `.lnk` 路径；
如果系统拦了 COM，它会给出「右键 exe → 发送到桌面快捷方式，再在目标末尾补 app 路径」的手工做法。）

**依赖没装也别慌**：界面会自动把「鼠标侧键」置灰并注明「未检测到 uiohook-napi…」，
不会让用户以为选了却没反应。补跑 `cd app && npm install` 再重启即可。

日常启动走的是 `启动.bat`：它先 `set ELECTRON_RUN_AS_NODE=`，再
`start "" "runtime\zcyGal.exe" "%~dp0app" %*`（**末尾 app 路径不能省**，
否则打开的就是 Electron 欢迎页）。

### 1.3 用 `npm start` 跑（有 Node、改代码时）

```bash
cd app
npm install
npm start
```

- `npm install` 会装 Electron 45.2.1（约 158MB 的二进制），`package-lock.json` 已提交
- 启动后 root 自动识别为仓库根，数据落在 `<仓库>/data`（首次运行自建）
- **坑**：`@electron/get` 用 Node 的 `fetch` 下载二进制，挂了加速器/中间人代理时会报
  `TypeError: fetch failed`（证书不被信任）。遇到就改用 1.2 或 1.4

### 1.4 手动准备运行时（脚本跑不了时）

1. 下载 `electron-v45.2.1-win32-x64.zip`（约 158MB，解压后 `runtime/` 约 357MB，其中 exe 238MB）
   （https://github.com/electron/electron/releases）
2. 解压到 `runtime/`
3. 把 `electron.exe` 改名成 `zcyGal.exe`
4. 启动方式：双击 `启动.bat`，或命令行
   `runtime\zcyGal.exe "<仓库>\app"`（**app 路径必填**，裸跑会显示 Electron 欢迎页）

**版本要求 ≥ Electron 22**：`net.fetch` 从 22 才有。低于 22 也能启动，
但代码会回退到 Node `fetch`，挂代理时检查更新会失败。

#### 1.4.1 所谓的「生成 exe」到底是生成什么

**它不是编译出来的，也没有打包步骤。** `runtime/zcyGal.exe` 就是官方 Electron 的
`electron.exe` **改了个名字**，字节没变。整个 `runtime/` 是一份完整的 Electron 发行版
（exe + 一堆 dll + `resources/` + `locales/`），源码在旁边的 `app/`，靠启动参数指过去。

作者本地那份就是这么来的。你也可以直接照这条给用户造一份（不用等他开口问）：

| 来源 | 做法 |
|---|---|
| 官方 zip（推荐，离线可用） | 下载 `electron-v45.2.1-win32-x64.zip` → 解压到 `runtime/` → `electron.exe` 改名 `zcyGal.exe` |
| 跑脚本 | `tools/setup-runtime.ps1` 就是干这个的（镜像优先、失败回退 GitHub） |
| npm 包（`npm install` 成功时） | `app/node_modules/electron/dist/` 里已经是一份解压好的运行时，把它整目录拷到 `runtime/`，再把 `electron.exe` 改名 |

做完用三条核对是否和作者本地一致：

```powershell
# 1. 版本：这个文件由解压时的 Electron 版本决定
Get-Content runtime\version          # → 45.2.1

# 2. 体积：win32-x64 · 45.2.1 的 exe 是 249,788,928 字节
(Get-Item runtime\zcyGal.exe).Length

# 3. 哈希（可选，仅对 45.2.1 有效）
(Get-FileHash runtime\zcyGal.exe -Algorithm SHA256).Hash.ToLower()
#   32e357fc856feadd1e51531f47811d2621483e5a58815eb4999154d7c9baea3b
```

三条都对上，那就是和作者本地完全相同的一份（改名不改变字节，所以哈希一致）。

> 如果已经跑过 1.4.2 的品牌化，哈希会变，这套核对就不再适用——改看 `VersionInfo` 里的 ProductName。

#### 1.4.2 品牌化：换图标与版本信息（可选）

默认那份 exe 的文件图标是 Electron 的原子标，属性里写的也是 Electron。想让它看起来像自己的软件：

```powershell
# 注入图标 + 版本信息（就地改 runtime\zcyGal.exe，自动备份）
powershell -NoProfile -ExecutionPolicy Bypass -File tools\brand-exe.ps1

# 顺便建快捷方式：仓库根 / 桌面（可同时加）
powershell -NoProfile -ExecutionPolicy Bypass -File tools\brand-exe.ps1 -Shortcut
powershell -NoProfile -ExecutionPolicy Bypass -File tools\brand-exe.ps1 -Desktop

# 想还原成原始 electron.exe
powershell -NoProfile -ExecutionPolicy Bypass -File tools\brand-exe.ps1 -Restore
```

实测效果：

```
ProductName     = zcyGal 启动器
FileDescription = zcyGal 启动器
FileVersion     = 1.7.2            （取自 app/package.json）
体积            = 249,973,248 bytes（原 249,788,928，图标 +184KB）
sha256          = c828153c…        （变了，正常）
原始备份        = runtime\zcyGal.exe.brand-backup
```

脚本用的是 rcedit：先在 `tools\rcedit-x64.exe` 找，没有就用 `npm pack rcedit` 取一份并缓存，
都没有会提示手动放置或用 `-Rcedit <路径>` 指定。

**两条硬规则**

- ❗ **品牌化的 exe 仍然留在 `runtime\` 里，不要拷到仓库根或别处。** 实测把单个 exe 拷出来跑会报
  `Invalid file descriptor to ICU data` —— 缺 `icudtl.dat`、那堆 dll 和 `resources\`。
  「外层要有个能双击的东西」这个需求，用 `启动.bat` 或 `-Shortcut` / `-Desktop` 生成的快捷方式解决，
  不是靠搬 exe
- ❗ 品牌化后哈希变了：1.4.1 的「三点核对」只对**未品牌化**的官方副本有效

**几个容易想歪的地方**

- ❌ **不能只拷贝一个 exe**：缺了同目录的 dll / `resources/` / `locales/`，
  双击会直接报错或闪退。要拷就拷整个 `runtime/`（357MB）
- ❌ **别把 exe 挪到仓库根目录、也别改名**：它必须留在 `runtime/` 里，和那堆 dll / pak 作伴。
  「看上去像个独立软件」不代表它能独立跑
- ❌ **别为了让它能双击就魔改结构**（把 `app` 复制进 `runtime/resources/`、改 `resources/app`、
  重新打包 asar 之类）：那样就和作者本地那份不一致了，以后 `git pull` 还会互相打架。
  正确做法永远是「双击 `启动.bat`」
- ⚠️ **不能靠外观判断对不对**：这就是官方 `electron.exe` 换了个名，文件图标仍然是 Electron 的
  原子标。要判断是否一致，看 1.4.1 的三条（`runtime/version`、字节数、SHA256），不要看图标长什么样
- ❌ **`zcyGal.exe --version` 不可靠**：环境里带着 `ELECTRON_RUN_AS_NODE`（**值为空也算**）时它退化成 Node，
  会打印 `v24.22.1`（Node 版本）而不是 `v45.2.1`。查版本看 `runtime/version` 文件更稳
- ⚠️ **版本号别乱改**：exe 的版本由下载的 Electron 决定，改文件名不影响版本；
  想换版本就整目录换一份新的
- ℹ️ 如果哪天要做「真正的单文件 exe」（源码打进去、不带 `app/` 目录），那是 asar /
  electron-builder 的活，**当前项目没做，也不建议**：没有构建链、改一行代码不用重打包

### 1.5 怎么算启动成功

- 窗口正常出现，侧边栏底部显示版本号（如 `v1.7.2`）
- `data/launcher.log` 里有 `启动 root=<仓库绝对路径>`
- 数据目录默认 `<仓库>/data`，可用 `--data <目录>` 覆盖
- 应用是**单实例**的：已经在运行时再启动只会把旧窗口叫到前面。要重新加载代码，先托盘右键 → 退出
- 关窗口 ≠ 退出：默认收进托盘，计时继续

**两个失败长相，一眼就能认出来**：

| 看到什么 | 说明 |
|---|---|
| 窗口标题是 `Electron`、内容是官方欢迎页、仓库里没生成 `data/` | 启动时**没传 app 路径**（裸跑 exe），回去看 1.2 / 1.4 |
| 进程秒退零输出，或报 `Cannot read properties of undefined (reading 'getAppPath')` | 环境里带着 `ELECTRON_RUN_AS_NODE`（**空值也生效**）：bash 用 `env -u ELECTRON_RUN_AS_NODE ...`，cmd 用 `set ELECTRON_RUN_AS_NODE=` |

### 1.6 运行时的目录约定

```
runtime/         Electron 运行时（zcyGal.exe + 一堆 dll/pak），不入库
app/             程序源码，入库
app/node_modules 依赖（uiohook-napi、electron），不入库
data/            用户数据（library.json + covers/ + launcher.log），不入库
```

### 1.7 跑通之后：主动告诉用户可以帮你导入游戏

确认下面三条都成立，才算「装好了」：

- 窗口正常出现，不是白屏、不是报错弹窗
- `data/launcher.log` 里有 `启动 root=<仓库路径>`
- 界面上能看到侧边栏的版本号（如 `v1.7.2`）

**三条都过之后，主动跟用户说一句**，不要等他问。可以照这个意思讲：

> 启动器已经跑起来了（当前版本 vX.Y.Z）。
> 要我帮你导入游戏吗？你可以给我：
> - 游戏 exe 的路径，或者整个游戏目录
> - 如果有封面图，一并给我；没有的话我去 VNDB 按名字匹配
>
> 几个也收，一次几十个也行——我会先备份 `library.json`，导完给你核对列表。

用户答应之后跳到**第 3 节**选具体方式（1~2 个走界面，多个走导入脚本）。

**别做的事**：

- ❌ 别等用户说「帮我装一下运行时」才动手——缺了就按 1.2 自己建
- ❌ 别在没确认启动成功之前就说「可以导入了」——白屏或没装好时导进去也没法验证
- ❌ 别只丢一句「已启动」就结束，用户往往不知道这工具能自动导入
- ❌ 别直接开导：先问清 exe 路径和封面的来源，避免猜错选到 `setup.exe` 之类

---

## 2. 数据结构

`data/library.json` 顶层：

```json
{
  "version": 1,
  "settings": { },
  "games": [ ],
  "sessions": [ ]
}
```

### 2.1 `games[]` 字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | ✅ | `g_` + 12 位小写十六进制，全局唯一，**不要修改已有 id** |
| `name` | string | ✅ | 列表显示名 |
| `exePath` | string | ✅ | 启动文件绝对路径（Windows 用反斜杠，JSON 里转义成 `\\`） |
| `workDir` | string |  | 工作目录，默认取 exe 所在目录 |
| `originalName` | string |  | 原名（日文/英文名），来自 VNDB |
| `cover` | string \| null |  | 封面文件名，如 `g_b0db4e405ae6.jpg`；没有写 `null` |
| `coverVersion` | number |  | 毫秒时间戳。**换封面必须改**，它是缓存键 |
| `developer` | string |  | 开发商，来自 VNDB |
| `released` | string |  | 发售日 `YYYY-MM-DD`，来自 VNDB |
| `vndbId` | string |  | 如 `v17`，VNDB 匹配过才有 |
| `engine` | string |  | 引擎名（如 `KiriKiri`）。**VNDB 不提供、界面也不自动填**，只能手工写 |
| `trackMode` | string | ✅ | `folder` / `process` / `original` / `name`（见 2.3） |
| `trackValue` | string |  | 仅 `trackMode: "name"` 时用，填进程名（不带 .exe） |
| `initialDelay` | number |  | 启动后等多久开始检测（毫秒），默认 `6000` |
| `totalSeconds` | number | ✅ | 累计游玩秒数，新游戏写 `0` |
| `launchCount` | number | ✅ | 启动次数，新游戏写 `0` |
| `firstPlayedAt` | number \| null |  | 首次游玩时间戳，新游戏写 `null` |
| `lastPlayedAt` | number \| null |  | 最近游玩时间戳，新游戏写 `null` |
| `status` | string | ✅ | `unplayed` / `playing` / `cleared` |
| `clearSave` | string |  | `local`（存档在本机）/ `external`（存档不在本地） |
| `tier` | string |  | 通关分级：`top` / `high` / `upperMid` / `mid` / `lowerMid` / `low` |
| `clearedAt` | number |  | 标记通关的时间戳 |
| `notes` | string |  | 备注 |
| `tags` | string[] | ✅ | 标签，没有写 `[]` |
| `addedAt` | number | ✅ | 添加时间戳（毫秒） |
| `updatedAt` | number | ✅ | 最后修改时间戳（毫秒） |

### 2.2 `sessions[]`（游玩记录，一般不要动）

```json
{ "id": "s_3e6f0bc4ef29", "gameId": "g_48300b0e799a", "startedAt": 1794317339063,
  "endedAt": 1794317352065, "seconds": 12, "reason": "stopped",
  "heartbeatAt": 1794317352065, "counted": true }
```

只有用户明确要求「补一条游玩记录」时才追加，`seconds` 要和 `endedAt - startedAt` 对得上。

### 2.3 `trackMode` 怎么选

| 值 | 含义 | 什么时候用 |
|---|---|---|
| `folder` | 目录里有进程在跑就算在玩 | **默认推荐**，对付破解壳/启动器最稳 |
| `process` | 进程及子进程 | 目录里有别的程序会被误判时 |
| `original` | 只认启动的那一个进程 | 多开场景 |
| `name` | 按进程名匹配 | exe 不固定、由启动器拉起进程时 |

---

## 3. 导入游戏：先选方式

| 场景 | 用哪种 |
|---|---|
| 1~2 个游戏，用户就在电脑前 | 方式 A：走界面 |
| 一次 3 个以上、或用户直接给了清单 | 方式 B：`tools/import-games.js` |
| 脚本跑不了（没有 Node）、或要修改已有条目 | 方式 C：手写 JSON |

### 3.1 方式 A：走界面操作

一步步告诉用户：

1. 点右上角「添加游戏」，或按 `N`
2. 填名称（留空会用 exe 文件名）
3. 「启动文件」选游戏目录里平时双击的那个 exe（汉化版通常是 `*_chs.exe`，
   别选 `setup.exe` / `uninst.exe` / 运行库）
4. 封面点「按名称自动匹配」（走 VNDB）→ 挑一张；搜不到就「从本地选择图片」
5. 点「添加」

**界面会自动做的**：校验 exe 路径、下载封面到 `data/covers/<id>.<ext>`、维护 `coverVersion`。
如果**添加之后**又点了详情页的「封面 → 按名称在线匹配」，还会顺带回填
`originalName` / `developer` / `released` / `vndbId`（见第 4 节）。

代价是每个游戏都要手动点一遍，几十个的时候很慢——那种情况用 3.2。

### 3.2 方式 B：用导入脚本（批量）

仓库里带了 `tools/import-games.js`，零依赖，跑一次把清单里的游戏全部写进去。

准备清单 `games.json`：

```json
[
  {
    "name": "千恋万花",
    "exePath": "E:\\gal\\PC\\千恋万花\\senren_chs.exe",
    "originalName": "千恋＊万花",
    "developer": "ゆずソフト",
    "released": "2016-07-29",
    "coverFile": "D:\\cover\\senren.jpg",
    "tags": ["和风", "柚子社"],
    "notes": ""
  },
  {
    "name": "Summer Pockets",
    "exePath": "E:/gal/PC/SummerPockets/SummerPockets_chs.exe",
    "developer": "Key",
    "released": "2018-06-29",
    "coverFile": "D:/cover/summerpockets.png"
  }
]
```

只有 `name` 和 `exePath` 必填；`coverFile` 是**本地**封面路径（jpg / jpeg / png / webp），
没有就留空，之后可以在界面里补。

先 dry run，再真跑：

```bash
node tools/import-games.js --list games.json --data "E:\gal\zcyGal启动器\data" --dry
node tools/import-games.js --list games.json --data "E:\gal\zcyGal启动器\data"
```

单个游戏也可以：

```bash
node tools/import-games.js --name "千恋万花" --exe "E:\gal\...\senren_chs.exe" --cover "D:\cover\senren.jpg"
```

输出大概是这样：

```
✓ 新增 2 个游戏（总数 26）
  + 千恋万花   id=g_ba4e0e0f9681   封面=g_ba4e0e0f9681.jpg
  + Summer Pockets   id=g_f7dd64d2ca42   封面=g_f7dd64d2ca42.jpg
  备份：data\library.json.bak-2026-12-10T12-37-03-279Z
重启启动器即可看到新游戏。
```

脚本帮你兜的底：

- **检测启动器是否在跑**（`tasklist` 查 `zcyGal.exe`），在跑就拒绝执行，除非加 `--force`
- 校验 exe 存在、封面格式合法
- 按 `exePath` 去重：导入过的会跳过，重复跑不会加两遍
- 生成 `g_` + 12 位 hex 的 id、复制封面到 `covers/<id>.<ext>`、写好 `coverVersion`
- 先备份 `library.json.bak-<时间>`，再 `.tmp → rename` 原子落盘
- 写完重新读一遍校验：JSON 合法、id 唯一、exe 与封面都在

### 3.3 方式 C：手写 JSON

脚本用不了时走这条，**必须按顺序做**。

**准备**

1. 让用户退出启动器，确认进程列表里没有 `zcyGal.exe`
2. 备份：`copy data\library.json data\library.json.bak`
3. `JSON.parse` 一次，确认原文件合法

**生成对象**

```js
const crypto = require('crypto');
const id = 'g_' + crypto.randomBytes(6).toString('hex');   // 必须 12 位小写 hex
const now = Date.now();

const game = {
  id,
  name: '千恋万花',
  originalName: '千恋＊万花',
  exePath: 'E:\\gal\\PC\\千恋万花\\senren_chs.exe',
  workDir: 'E:\\gal\\PC\\千恋万花',
  engine: '',
  cover: null,            // 封面就绪后改成 "<id>.jpg"
  coverVersion: 0,
  developer: 'ゆずソフト',
  released: '2016-07-29',
  vndbId: '',
  trackMode: 'folder',
  trackValue: '',
  initialDelay: 6000,
  totalSeconds: 0,
  launchCount: 0,
  firstPlayedAt: null,
  lastPlayedAt: null,
  status: 'unplayed',
  clearSave: 'local',
  notes: '',
  tags: [],
  addedAt: now,
  updatedAt: now
};
```

路径带中文、空格都正常；JSON 里反斜杠写成 `\\`。写完用 `fs.existsSync` 验一次。

**封面**

图片存成 `data/covers/<id>.<ext>`，然后：

```js
game.cover = path.basename(coverFile);   // 只写文件名，不要写绝对路径
game.coverVersion = Date.now();          // 必须更新，否则界面还显示旧图
```

扩展名变了要删掉旧文件，否则 `covers/` 里会同时有 `<id>.jpg` 和 `<id>.png`。

**写回与校验**

```js
data.games.push(game);
fs.writeFileSync('data/library.json.tmp', JSON.stringify(data, null, 2), 'utf8');
fs.renameSync('data/library.json.tmp', 'data/library.json');   // 原子替换

const check = JSON.parse(fs.readFileSync('data/library.json', 'utf8'));
const ids = check.games.map((g) => g.id);
if (new Set(ids).size !== ids.length) throw new Error('id 重复');
for (const g of check.games) {
  if (!fs.existsSync(g.exePath)) console.warn('路径不存在', g.name, g.exePath);
  if (g.cover && !fs.existsSync(path.join('data/covers', g.cover))) console.warn('封面缺失', g.name);
}
```

最后让用户**重启启动器**，确认新游戏出现、封面正常、点「启动」能跑。

---

## 4. 游戏信息从哪来（VNDB）

界面上的「按名称自动匹配」背后调的是 VNDB，**一次会拿到 5 样东西**：

| 写入字段 | 来源 | 备注 |
|---|---|---|
| `cover` | `image.url` | 竖版封面，下载到 `data/covers/<id>.<ext>` |
| `originalName` | `titles` 里的日文标题 | 列表里优先显示原名 |
| `developer` | `developers[].name` | 多个用 ` / ` 连接 |
| `released` | `released` | `YYYY-MM-DD` |
| `vndbId` | `id` | 如 `v17`，留着以后重新匹配 |

**`engine` 不在其中**——VNDB 不提供，界面也没有输入框，想填只能在 JSON 里手写。
留空完全不影响启动和计时，不必强求。

### 4.1 手工查 VNDB（要自己写数据时）

```bash
curl -s https://api.vndb.org/kana/vn \
  -H "Content-Type: application/json" \
  -H "User-Agent: zcyGalLauncher/1.0 (local app)" \
  -d '{"filters":["search","=","千恋万花"],"fields":"id,title,titles.title,image.url,released,developers.name","results":3}'
```

- 命中判断：`title` 或 `titles[].title` 与用户给的名称一致，再对一下 `released` 年份
- 封面取 `image.url`，下载时带 `Referer: https://vndb.org/`
- 取不到（网络不通、VNDB 没收录）就退回「本地图片 / 不设封面」，**不要让导入卡住**

### 4.2 封面要求（必读：封面语言优先级 中文 > 日文 > 英文仅限英文名）

**导入脚本自己不下载封面**：`tools/import-games.js` 只会把 `coverFile` / `--cover` 指向的本地文件复制成
`data/covers/<id>.<ext>` 并写 `cover`、`coverVersion`。没有封面就留空。因此 AI 代导入时，
必须**先下载到本地临时文件，再用 `coverFile` 传进去**。来源按以下顺序：

1. **VNDB `image.url`（首选，唯一默认来源）**
   - 用 4.1 的命令拿 `image.url`；下载时带 `Referer: https://vndb.org/`：
     `curl -sL -e "https://vndb.org/" -A "zcyGalLauncher/1.0 (local app)" -o cover.jpg "<image.url>"`
   - 界面「按名称自动匹配」也是这里；库里多数封面与 VNDB `image.url` 字节一致
2. **下载后必须用看图工具打开确认**（不能只凭 URL 交差）——封面语言按下面优先级选：
   - 🥇 **中文版优先**：标题/logo 带简体或繁体中文的中文代理版封面最好用
   - 🥈 **日文原版其次**：没有中文版封面时，用日文原版封面（标题 logo 是日文）
   - 🥉 **英文封面只给英文名游戏**：仅当游戏名本身就是英文（如 `ATRI -My Dear Moments-`、
     `DRACU-RIOT!`、`WHITE ALBUM2`）时，才优先用英文封面
   - ❌ 游戏名是中文或日文（如「千恋万花」「サノバウィッチ」）→ **不许用英文封面**：
     哪怕 VNDB 默认图就是它；出现 NekoNyan / Sekai Games / JAST USA / MangaGamer /
     Shiravune / Spike Chunsoft 等英文发行商 logo 或标题换成英文大字的，一律判不合格
   - ❌ 另外不要：横版宣传图、截图、logo 单独图
   - 发现语言不符 → 不要凑合用，走第 3 步换图，或留空让用户在界面里换
3. **默认图语言不合要求时的换图办法**（VNDB `vn.image` 只有一张默认图）：
   - 先看该 VN 各发行版图片（`release.images` 常有中文代理版 / 日文原版 package 图）：
     ```bash
     curl -s https://api.vndb.org/kana/release \
       -H "Content-Type: application/json" -H "User-Agent: zcyGalLauncher/1.0 (local app)" \
       -d '{"filters":["vn","=",["id","=","v16044"]],"fields":"id,title,images{url,type}","results":10}'
     ```
     按上面的优先级挑（中文 > 日文；仅英文名游戏才考虑英文），逐个下载并用看图工具确认，
     要求竖版、≥600×900
   - 再不行：去官方站 / 中文代理站 / 日文店铺商品页找对应版本的竖版封面；
     仍拿不到就**不设封面**（留空，比语言不符的封面好）
4. 格式与尺寸：`jpg / jpeg / png / webp`；卡片是 `object-fit: cover`（填满+裁切），
   **竖版 2:3 最合适**，横版会被切；分辨率 600×900 以上够用
5. **禁用搜索引擎随手抓图**（容易失效、版权不干净），也不要用英文译名去搜图——
   那正是拿到英文版封面 / Steam 横版 capsule 的主要来源

---

## 5. 边界与禁忌

- ❌ 不要改 `settings.lock*`（启动密码）相关字段
- ❌ 不要删除不认识的字段——可能是新版本加的
- ❌ 不要改已有游戏的 `id`（游玩记录和封面全会断掉）
- ❌ 不要在启动器运行时写文件（没有热重载，写了也会被覆盖）
- ❌ 不要重排或压缩整个 JSON（丢失可读性，也更容易改错）
- ✅ 批量操作前先备份 `library.json`

---

## 6. 常见问题

| 现象 | 多半是 |
|---|---|
| 窗口是 Electron 欢迎页、没有 `data/` | 启动时没传 app 路径（裸跑 exe），见 1.2 / 1.4 |
| 进程秒退零输出 / 报 `reading 'getAppPath'` | 环境带 `ELECTRON_RUN_AS_NODE`（空值也算），先真正删掉这个变量再启动 |
| 双击 `启动.bat` 一闪而过 | PowerShell 被策略拦 / 下载失败；改用手动方式（1.4） |
| `启动.bat` 报 `字符串缺少终止符` | `setup-runtime.ps1` 的 UTF-8 BOM 丢了 |
| `npm start` 报 `Electron failed to install correctly` | 二进制没下下来；重跑 `setup-runtime.ps1` —— **即使 `runtime\zcyGal.exe` 已存在，它也会补一个 dist junction 指向 `runtime/`** |
| 窗口打开但一片空白 | 渲染进程脚本报错，看 `data/launcher.log` 与开发者工具 |
| 导入后列表没出现 | JSON 语法错 / 没重启启动器 / `games` 没写回 |
| 封面不显示 | `cover` 与 `covers/` 里文件名不一致，或 `coverVersion` 没更新 |
| 封面显示旧图 | 同上，`coverVersion` 是缓存键，换图必须改 |
| 启动后不计时 | `trackMode` 不对，改成 `folder` 或 `process` 再试 |
| 启动提示找不到游戏 | `exePath` 写错（斜杠方向、漏目录层级、盘符大小写都可能导致） |
| 导入脚本拒绝执行 | 启动器还开着，让用户托盘右键 → 退出 |

---

## 7. 收尾自检清单

```
[ ] 项目能起来：runtime/zcyGal.exe 存在，或 npm start 正常
[ ] 数据目录确认过（默认 <仓库>/data，可能被 --data 覆盖）
[ ] 启动器已退出（脚本会自动检查）
[ ] library.json 已备份
[ ] 字段齐全（对照 2.1），没有多删少补
[ ] id 是 g_ + 12 位小写 hex 且不重复
[ ] exePath 真实存在
[ ] 封面文件名 = <id>.<ext>，cover 字段一致，coverVersion 已更新
[ ] JSON.parse 通过
[ ] 重启后界面能看到、封面正常、点「启动」能起
```
