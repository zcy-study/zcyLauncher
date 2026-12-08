# AGENTS.md · 给 AI 助手的操作指南

这个文件是写给 AI 编码助手（Claude Code / Cursor / Copilot / WorkBuddy / ChatGPT 等）看的。
当用户说「帮我把这个游戏加进 zcyGal 启动器」「帮我换一下封面」「帮我批量导入这几个 galgame」时，
先读完本文再动手。

> 面向人类的说明书在同目录的 `使用说明.txt`，本文只讲「怎么安全地改数据」。

---

## 0. 先记住三件事

1. **数据文件**：`data/library.json`（UTF-8、无 BOM 的 JSON）
2. **封面目录**：`data/covers/`，文件名必须是 `<游戏id>.<扩展名>`
3. **改文件前必须让用户退出启动器**（托盘图标右键 → 退出）。
   主进程内存里常驻一份 store，运行中改磁盘会在它下次保存时被覆盖，看起来就是「改了没用」。
   两种导入方式见第 2、3 节，按用户的情况自己选。

---

## 1. 数据结构

`data/library.json` 顶层：

```json
{
  "version": 1,
  "settings": { },
  "games": [ ],
  "sessions": [ ]
}
```

### 1.1 `games[]` 字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | ✅ | `g_` + 12 位小写十六进制，全局唯一，**不要修改已有 id** |
| `name` | string | ✅ | 列表显示名 |
| `exePath` | string | ✅ | 启动文件绝对路径（Windows 用反斜杠，JSON 里要转义成 `\\`） |
| `workDir` | string |  | 工作目录，默认取 exe 所在目录 |
| `originalName` | string |  | 原名（日文/英文名） |
| `cover` | string \| null |  | 封面文件名，如 `g_b0db4e405ae6.jpg`；没有就写 `null` |
| `coverVersion` | number |  | 毫秒时间戳。**换了封面必须改**，用于破缓存 |
| `developer` | string |  | 开发商 |
| `released` | string |  | 发售日 `YYYY-MM-DD` |
| `vndbId` | string |  | 如 `v17`，从 VNDB 抓过才有 |
| `engine` | string |  | 引擎名，如 `KiriKiri` / `RenPy` |
| `trackMode` | string | ✅ | `folder` / `process` / `original` / `name`（见 1.3） |
| `trackValue` | string |  | 仅 `trackMode: "name"` 时用，填进程名（不带 .exe） |
| `initialDelay` | number |  | 启动后等多久开始检测（毫秒），默认 `6000` |
| `totalSeconds` | number | ✅ | 累计游玩秒数，新游戏写 `0` |
| `launchCount` | number | ✅ | 启动次数，新游戏写 `0` |
| `firstPlayedAt` | number \| null |  | 首次游玩时间戳，新游戏写 `null` |
| `lastPlayedAt` | number \| null |  | 最近游玩时间戳，新游戏写 `null` |
| `status` | string | ✅ | `unplayed` / `playing` / `cleared` |
| `clearSave` | string |  | `local`（存档在本机）/ `external`（存档不在本地） |
| `tier` | string |  | 通关分级：`top` / `high` / `upperMid` / `mid` / `lowerMid` / `low`，未分级就省略 |
| `clearedAt` | number |  | 标记通关的时间戳 |
| `notes` | string |  | 备注 |
| `tags` | string[] | ✅ | 标签，没有就写 `[]` |
| `addedAt` | number | ✅ | 添加时间戳（毫秒） |
| `updatedAt` | number | ✅ | 最后修改时间戳（毫秒） |

### 1.2 `sessions[]`（游玩记录，一般不要动）

```json
{ "id": "s_3e6f0bc4ef29", "gameId": "g_48300b0e799a", "startedAt": 1794317339063,
  "endedAt": 1794317352065, "seconds": 12, "reason": "stopped",
  "heartbeatAt": 1794317352065, "counted": true }
```

只有用户明确要求「补一条游玩记录」时才追加，且 `seconds` 要和 `endedAt - startedAt` 对得上。

### 1.3 `trackMode` 怎么选

| 值 | 含义 | 什么时候用 |
|---|---|---|
| `folder` | 目录里有进程在跑就算在玩 | **默认推荐**，对付破解壳/启动器最稳 |
| `process` | 进程及子进程 | 目录里有别的程序也会被误判时 |
| `original` | 只认启动的那一个进程 | 多开场景 |
| `name` | 按进程名匹配 | 启动器自己拉起进程、exe 不固定的情况 |

---

## 2. 方式 A：走界面操作

一步步告诉用户：

1. 点右上角「添加游戏」，或按 `N`
2. 填名称
3. 「启动文件」选游戏目录里平时双击的那个 exe（汉化版通常是 `*_chs.exe`）
4. 封面点「按名称自动匹配」（走 VNDB），搜不到就「从本地选择图片」
5. 点「添加」

界面会替你做掉这些事：校验 exe 路径存在、下载封面到 `data/covers/`、维护 `coverVersion`。
代价是每个游戏都要手动点一遍，几十个的时候很慢——那种情况用第 3 节。

---

## 3. 方式 B：直接改 JSON

适合批量导入（一次 5 个以上）、用户机器上打不开界面、或者用户明确说「你自己改文件」。

### 3.1 准备

```
1) 让用户退出启动器（托盘右键 → 退出），确认进程里没有 zcyGal.exe
2) 备份：  copy data\library.json data\library.json.bak
3) 读文件，JSON.parse 一下确认原本是合法的
```

### 3.2 生成一个游戏对象

```js
const crypto = require('crypto');
const id = 'g_' + crypto.randomBytes(6).toString('hex');   // 必须 12 位小写 hex
const now = Date.now();

const game = {
  id,
  name: '9-nine- 九次九日九重色',
  originalName: '9-nine-ここのつここのかここのいろ',
  exePath: 'E:\\gal\\PC\\9-nine-1\\9-nine-九次九日九重色_chs.exe',
  workDir: 'E:\\gal\\PC\\9-nine-1',
  engine: '',
  cover: null,          // 封面就绪后改成 "<id>.jpg"
  coverVersion: 0,
  developer: '',
  released: '',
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

**路径要点**：`exePath` 必须真实存在（改完用 `fs.existsSync` 验证一次）；
带中文、空格都正常，不用转义；JSON 里反斜杠写成 `\\`。

### 3.3 封面

三个来源，按优先级：

1. **VNDB（推荐）**
   ```http
   POST https://api.vndb.org/kana/vn
   Content-Type: application/json
   User-Agent: zcyGalLauncher

   { "filters": ["search", "=", "9-nine"], "fields": "id,title,image.url", "results": 5 }
   ```
   取 `results[].image.url`（竖版封面），下载后存成 `data/covers/<id>.<ext>`。

2. **用户本地图片**：`jpg / jpeg / png / webp`，其他格式请先转码。

3. **不要**用搜索引擎随便抓图：链接经常失效，且版权不干净。

存好文件后：

```js
game.cover = path.basename(coverFile);   // 只写文件名，不要写绝对路径
game.coverVersion = Date.now();          // 必须更新，否则界面还显示旧图
```

> 文件名必须与 `<id>` 完全一致（含扩展名）。扩展名变了要删掉旧文件，
> 否则 `covers/` 里会同时存在 `<id>.jpg` 和 `<id>.png`。

### 3.4 写回

```js
data.games.push(game);
fs.writeFileSync('data/library.json', JSON.stringify(data, null, 2), 'utf8');
```

### 3.5 校验（必做）

```js
// 1. JSON 合法
JSON.parse(fs.readFileSync('data/library.json', 'utf8'));

// 2. id 唯一
const ids = data.games.map((g) => g.id);
if (new Set(ids).size !== ids.length) throw new Error('id 重复');

// 3. exe 存在
for (const g of data.games) if (!fs.existsSync(g.exePath)) console.warn('路径不存在', g.name, g.exePath);

// 4. 封面文件对得上
for (const g of data.games) {
  if (g.cover && !fs.existsSync(path.join('data/covers', g.cover))) console.warn('封面缺失', g.name);
}
```

最后让用户**重启启动器**，确认新游戏出现在列表里、封面能显示、点「启动」能跑起来。

---

## 4. 边界与禁忌

- ❌ 不要改任何 `settings.lock*`（启动密码）字段，密码逻辑有内置兜底，改坏了用户会被锁在外面
- ❌ 不要删除不认识的字段——可能是新版本加的
- ❌ 不要改已有游戏的 `id`（会把游玩记录、封面全断掉）
- ❌ 不要在启动器运行时写文件
- ❌ 不要重排或压缩整个 JSON（会丢失可读性，也更容易改错）
- ✅ 批量操作前一定先备份 `library.json`

---

## 5. 常见问题

| 现象 | 多半是 |
|---|---|
| 添加后列表没出现 | JSON 语法错 / 没重启启动器 / `games` 数组没写回 |
| 封面不显示 | `cover` 与 `covers/` 里的文件名不一致，或 `coverVersion` 没更新 |
| 封面显示旧图 | 同上，`coverVersion` 是缓存键 |
| 启动后不计时 | `trackMode` 不对，改成 `folder` 或 `process` 再试 |
| 一启动就提示找不到游戏 | `exePath` 写错（常见是斜杠方向、漏了目录层级） |

---

## 6. 快速自检清单

```
[ ] 启动器已退出
[ ] library.json 已备份
[ ] 新增对象字段齐全（对照 1.1）
[ ] id 是 g_ + 12 位小写 hex 且不重复
[ ] exePath 真实存在
[ ] 封面文件名 = <id>.<ext>，cover 字段一致，coverVersion 已更新
[ ] JSON.parse 通过
[ ] 重启后界面能看到、能启动
```
