# zcyGal 启动器

本地 galgame 库启动器：展示游戏、启动、记录时长、截图。

Electron + 原生 JavaScript（主进程 / 渲染进程都是 CommonJS，无框架、无打包步骤），
数据落在一个 `library.json` 里。

## 版本

当前版本 **1.10.5**。

- 版本改动摘要 → [CHANGELOG.md](CHANGELOG.md)
- 按时间线的开发过程、技术决策与踩坑 → [开发记录.md](开发记录.md)

## 超分辨率（实验性）

左侧 **高级 → 超分辨率**。启动游戏时用 [Magpie](https://github.com/Blinue/Magpie) 把窗口
实时放大到 4K：自动识别游戏窗口尺寸、算倍数、选模型、写 Magpie 配置并托管它的进程。

- **只支持 4K 屏幕**；A 卡兼容性可能有问题，建议不开
- **首次使用点一次「安装」**：自动从官方 release 下载 Magpie（约 10MB）解压到
  `tools/Magpie/<版本>`（已在 `.gitignore` 里，不进仓库），随后自动初始化配置并补齐 4 个预设档
- 默认关闭；装好后自动开启。每个游戏可以在它的详情页单独开关、单独选模型
- 游戏要跑在**窗口模式**（无边框全屏也算全屏，不生效）

## 发版

改 `app/package.json`（和 `package-lock.json`）的版本号 → 在 `CHANGELOG.md` 顶部加一段
`## [x.y.z] - YYYY-MM-DD` → commit → 打 tag 推上去：

```bash
git tag -a v1.9.0 -m "v1.9.0：一句话说明"
git push origin main --follow-tags
```

`.github/workflows/release.yml` 会在 tag 推送后自动建 Release（用仓库自带的 `GITHUB_TOKEN`，
不需要额外的 token、也不用开网页），正文直接取 CHANGELOG 里对应的那一段。
补发历史版本：Actions → `release` → **Run workflow**，填一个已存在的 tag。

## 怎么用

- **人看**：[使用说明.txt](使用说明.txt) —— 添加游戏、选封面、计时规则、截图、通关分级、常见问题
- **AI 助手看**：[AGENTS.md](AGENTS.md) —— clone 后怎么跑起来、数据结构、封面规范、
  三种导入方式与校验清单。
  把这个仓库丢给 Claude Code / Cursor / WorkBuddy 之类的工具，让它读这份文件就能帮你导游戏、
  换封面、检查数据有没有写坏
- **批量导入**：`node tools/import-games.js --list games.json --data <数据目录>`，
  清单只有 `name` 和 `exePath` 是必填，脚本会自动备份、去重、校验

## 目录结构

```
app/
  main/       主进程：窗口、Store、进程追踪、截图、元数据抓取、鼠标钩子
  preload.js  contextIsolation 下的 IPC 白名单
  renderer/   界面：原生 JS + CSS + HTML，无构建
assets/       应用图标（ico / png）
clock/        内置桌面时钟（独立小应用，用启动器的 Electron 直接拉起，无需安装）
tools/        批量导入脚本（import-games.js）、运行时准备脚本（setup-runtime.ps1）
启动.bat       一键准备运行时并启动（首次会下载 Electron）
使用说明.txt   面向使用者的功能说明
AGENTS.md     面向 AI 助手的操作指南（导入游戏 / 封面 / 数据校验）
CLAUDE.md     指向 AGENTS.md 的入口
```

## 功能

- 游戏库：封面网格 / 沉浸布局、搜索、排序、标签、备注
- 启动与计时：目录/进程/进程名三种追踪方式，崩溃恢复，时长统计
- 桌面时钟：**内置在仓库里**（`clock/`），启动游戏时顺带拉起、退出自动关闭；
  始终浮在最上层（含 Magpie 超分时），可拖到屏幕最底、压着任务栏放；也支持换成外部时钟
- 启动密码：毛玻璃锁屏，多密码、提示、密码管理
- 截图：鼠标侧键 / 快捷键触发，预览后保存到游戏目录下的「我的截图」，
  支持整图复制与框选裁剪复制
- 通关档案：六档分级看板 + 可手动排序的通关记录，支持拖拽分档
- 统计：总时长、游玩热力（范围 / 年份、时长或封面、紧凑或分月），选项会记住
- 封面预览：详情页点封面看原图，滚轮缩放 / 拖拽平移 / 双击 200% / 一键还原
- 托盘：关闭窗口收进托盘；可选「启动游戏后自动隐藏」「结束后自动唤回」
- **关联启动**（高级）：左下角 GitHub 图标上方出现已接入应用的快捷图标，点击即启动；
  支持自定义启动路径、启动时联动桌面时钟、随启动器自启动（并在窗口出现后自动最小化）。
  目前接入 Kazumi 与 WorkBuddy（Kazumi 走 MSIX AUMID 自动识别；WorkBuddy 自动探测本机安装的 WorkBuddy.exe）
- 侧边栏底部直达项目 GitHub 仓库（用系统浏览器打开）

## 说明

- **不含游戏文件**：仓库里只有启动器代码，不包含任何游戏本体、补丁或存档。
- **内置密码仅为便捷锁**：`0d000721` 是写在代码里的固定密码，用来防止误开启动器，
  不是安全机制，也不用于保护任何敏感数据。需要真正防人请自行加固。
- **需自备 Electron 运行时**：`runtime/` 不入库（357MB 的二进制），获取方式见下方「本地运行」。
- **桌面时钟需自备**：默认时钟路径为 `D:\dsFile\Clock.vbs`，指向一个本机自用的桌面置顶时钟小工具，
  **该文件不在本仓库内**，需要的话请单独联系作者获取。
  用不到这个功能的话，在设置里取消勾选「启动游戏时同时打开桌面时钟」即可。

## 本地运行

**clone 下来没有 exe 是正常的。** `runtime/` 是 357MB 的 Electron 二进制，被 `.gitignore` 排除了；
仓库里只有程序源码（`app/`），exe 只是用来跑这些源码的「浏览器内核」。

三种启动方式，按顺手程度选：

### 方式一：双击 `启动.bat`（最省事）

```
双击仓库根目录的 启动.bat
```

第一次运行会自动下载 Electron 45.2.1（zip 约 158MB，先走国内镜像，失败回退 GitHub），
解压到 `runtime/` 并改名成 `zcyGal.exe`，然后启动。之后每次双击都是秒开。

- 拉不下来时：手动下载 `electron-v45.2.1-win32-x64.zip` 放到任意位置，
  设一个环境变量指向它（`ZCYGAL_ELECTRON_ZIP`），再双击一次 `启动.bat` 即可跳过下载
- 需要能联网、且系统允许运行 `.ps1`（脚本里已带 `-ExecutionPolicy Bypass`）
- 鼠标侧键截图要依赖 `uiohook-napi`，先 `cd app && npm install`；没装时设置页那个选项会置灰并说明原因
- 也可以交给 AI 助手做：把仓库丢给它，`AGENTS.md` 1.2 写了让它自己把运行时和 `zcyGal.exe` 造出来、
  再用版本/体积/哈希自证结果

### 方式二：`npm start`（有 Node，改代码时推荐）

```bash
cd app
npm install
npm start
```

`npm install` 会把 Electron 一并装上（和上面的 zip 是同一个包，约 158MB），`npm start` 直接拉起窗口。
数据默认落在仓库的 `data/`（首次运行自动创建），改完代码重启窗口即可生效。

> 如果显示 `Electron failed to install correctly`，说明二进制没下下来。跑一次
> `启动.bat`（等价于 `tools/setup-runtime.ps1`），脚本会把 `app/node_modules/electron`
> 指到 `runtime/`，`npm start` 就能复用现成的运行时，不用再下一份。

> 如果卡在下载 Electron 报 `fetch failed`，通常是挂了加速器或公司代理——先关掉再装，
> 或改用方式一 / 方式三。

### 方式三：手动放运行时（完全离线）

1. 从 https://github.com/electron/electron/releases 下载 `electron-v45.2.1-win32-x64.zip`
   （约 158MB，解压后 `runtime/` 约 357MB）
2. 解压到 `runtime/`，把 `electron.exe` 改名成 `zcyGal.exe`
3. **双击 `启动.bat`** 启动 —— 它会带上 `app` 目录作为参数

> ⚠️ 别直接双击 `runtime\zcyGal.exe`：Electron 只会在自己的 `resources\` 里找应用，
> 找不到就显示它自带的欢迎页，不会去加载同级的 `app/`。命令行的话要显式给路径：
> `runtime\zcyGal.exe "E:\gal\zcyGal启动器\app"`
>
> 也正因为这个 exe 就是官方 Electron 改名的，**它的文件图标是 Electron 的原子标**，
> 带 `Electron` 字样——别靠外观判断对不对，用上面的「版本 / 体积 / 哈希」核对。

Electron 别低于 **22**（`net.fetch` 从这个版本才有；再低也能启动，但挂代理时检查更新会失败）。

`uiohook-napi` 是可选依赖（鼠标侧键截图），没装就自动降级成只用键盘快捷键，不影响启动。

### 可选：给 exe 换图标和版本信息

默认那份 exe 的图标是 Electron 的原子标，属性里也写着 Electron（它就是官方 `electron.exe` 改名的）。
想让它在资源管理器里看起来像自己的软件：

```bash
powershell -NoProfile -ExecutionPolicy Bypass -File tools\brand-exe.ps1
```

注入后 `ProductName` / `FileDescription` / `FileVersion` 都会变成自己的（版本取自 `app/package.json`），
原文件备份成同目录的 `.brand-backup`，随时可以 `-Restore` 还原；加 `-Shortcut` 会在仓库根生成快捷方式，
加 `-Desktop` 会在桌面生成 `zcyGal 启动器.lnk`（都带注入后的图标，双击直接进库）。

exe 的位置不变——**仍必须待在 `runtime/`**，单独拷出去会因为缺 `icudtl.dat` 和那堆 dll 而启动失败。

## 平台

仅 Windows。用到了 `uiohook-napi`（全局鼠标侧键）与 `taskkill`（关闭时钟进程）。
