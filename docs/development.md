# 开发说明

本文档面向想改代码、跑测试或提 PR 的开发者，说明脚本架构、关键设计取舍、测试方式和发布流程。

## 一、运行环境与文件

- 唯一运行时代码：`src/bilibili-custom-speed.user.js`（单文件 IIFE，`@grant none`，无外部依赖）。
- 测试：Node.js 18+（开发时使用 v22），无需安装任何 npm 包，直接 `node tests/run-tests.mjs`。
- 目标页面：`https://www.bilibili.com/video/*`。

```
src/bilibili-custom-speed.user.js   用户脚本主体
tests/harness.mjs                   迷你 DOM / 浏览器环境模拟器（虚拟时钟、模拟 storage、MutationObserver、shadow DOM）
tests/run-tests.mjs                 21 项自动化测试
tests/test-cases.md                 用例设计说明
tests/test-report.md                最近一次测试报告
```

## 二、架构总览

脚本只有一个全局状态对象 `state`，所有逻辑围绕一个幂等的 `reconcile()` 展开：

```
                 ┌──────────── 触发源 ────────────┐
                 │ init 首次执行                  │
                 │ setInterval(reconcile, 500ms)  │  ← 看门狗 + URL 轮询
                 │ popstate / hashchange          │  ← SPA 前进/后退
                 │ MutationObserver（防抖 200ms） │  ← 播放器/面板节点增删
                 └────────────────┬───────────────┘
                                  ▼
                             reconcile()
        1. location.href 变化 → syncCourse()  切换当前 BV / 倍速，token++
        2. ensurePanel()                       面板保活（被删就重建，全屏就搬家）
        3. pickVideo()                         找主视频元素
           ├─ 元素变了      → detach 旧监听，绑定新监听，token++，applySpeed
           ├─ 同元素换片源  → videoSrc 变化，token++，applySpeed
           └─ 都没变        → applySpeed 兜底（倍速被重置就拉回）
        4. refreshPanel()                      仅在文本/高亮变化时写 DOM
```

所有事件回调最终都只做一件事：带着 `(video, token)` 调 `applySpeed()`。

### `applySpeed(video, token)` 的四道校验

```js
if (!video || token !== state.token) return;                     // 1. 代际令牌仍是当前代
if (video !== state.video) return;                               // 2. 还是当前主视频
if (!video.isConnected) return;                                  // 3. 仍在文档中
if (extractBvid(location.pathname) !== state.bvid) return;       // 4. 地址栏 BV 没变
```

只有四道都通过、且 `|video.playbackRate - state.speed| > 0.001` 时才真正写值。
这保证了：**任何延迟到达的旧回调，都不可能把旧课程的倍速写到新课程上。**

### 代际令牌（`state.token`）

每次发生以下任一事件就自增：

- 地址栏 BV 号变化（`syncCourse`）
- 主视频元素被替换（`reconcile`）
- 同一个视频元素换了片源，即 `currentSrc` 变化（`reconcile`）

`loadedmetadata`、`canplay`、`loadstart` 等加载事件会按 `0 / 120 / 500ms` 预约几次补写，
预约时闭包记录当时的 `token`；如果期间切了课程或换了视频，`token` 已变，补写自然失效。

### 为什么保留 `ratechange` 监听

B 站播放器在切 P、重建播放器、起播时会把 `playbackRate` 重置为 1.0。
监听 `ratechange` 可以在同一事件循环内立刻拉回；看门狗（500ms）和无事件补写只作为兜底。
写入相同值时不会再次触发 `ratechange`（浏览器规范：值未变不派发），因此不会死循环。

## 三、关键设计取舍

### 1. 记忆标识为什么是 BV 号

B 站多 P 视频切 P 时 `?p=` 会变，但 `/video/BV.../` 这一段的 BV 号不变。
因此从 `location.pathname` 用 `/\/video\/(BV[0-9A-Za-z]+)/i` 提取 BV 号作为唯一键；
不使用完整 URL，也不使用 P 参数。

### 2. 主视频元素怎么找（`pickVideo`）

1. 优先在 `#bilibili-player` 范围内找；找不到（或页面里有多个播放器）时退回整个 `document`。
2. 先找普通 `<video>`，再找 `<bwp-video>` 的 `shadowRoot` 里的 `<video>`（新版播放器把原生 video 藏在 shadow DOM 中）。
3. 多个候选时取 `getBoundingClientRect()` 面积最大的一个，排除播放器里的推荐小窗预览。
4. 面积相同则保留先找到的。

### 3. 性能：为什么不直接 500ms 全量扫描

- 看门狗每次只做：比较 `location.href` 字符串、`pickVideo()` 的结果引用、`currentSrc` 字符串、`playbackRate` 数值。没有变化时不写 DOM、不读存储。
- `MutationObserver` 有 200ms 防抖，且只对“相关节点”的 `childList` 变动做出反应：
  - `VIDEO` / `BWP-VIDEO` 元素；
  - `id` 为 `bilibili-player`、面板或样式节点的元素；
  - 自身或子树里包含 `video` / `bwp-video` 的元素。
- 弹幕、评论、推荐列表这类高频无关增删会被直接过滤，不会触发 `reconcile()`。
- 测试 TC-16 对此有量化断言：1 秒内插入 200 个无关节点，`document` 扫描次数与静默基准（2 次）持平；新增 `video` 节点则在防抖后立即触发 1 次扫描。

### 4. 数据格式与迁移

`localStorage['bili_custom_speed_by_bvid_v1'] = JSON.stringify({ "BV...": 1.15 })`

- 读取时 `sanitizeSettings()` 过滤：键必须匹配 `/^BV[0-9A-Za-z]+$/i`，值必须 `Number()` 后落在 11 个档位内。
- 若新键不存在而旧键 `bili_speed_by_bvid_v3` 存在，则自动把合法条目迁移到新键。
- 写入失败（配额满 / 隐私模式）只 `console.warn`，本次会话内倍速仍然生效。
- 未识别到 BV 号时，点击档位只影响当前会话，不写存储。

### 5. 面板与全屏

- 面板用内联 `<style>` + class 控制样式，避免逐按钮写内联样式。
- `fullscreenchange` 时把面板挂到 `document.fullscreenElement`（若全屏元素有 shadowRoot 则挂进 shadowRoot），退出后搬回 `document.body`。
- 面板节点若被站点脚本移除，下次 `reconcile` 会重建（`ensurePanel`），且带 `isConnected` 检查，不会重复创建。

### 6. 多标签页同步

监听 `window` 的 `storage` 事件：当 `bili_custom_speed_by_bvid_v1` 被其它标签页修改时，重新读存储，若当前课程倍速变了则立即应用。

## 四、测试

```bash
node tests/run-tests.mjs
```

- `tests/harness.mjs` 提供：最小选择器引擎（标签 / `#id` / `.class` / `[attr=value]` / 逗号 / 后代组合）、`FakeElement`、`FakeVideo`（带 `playbackRate` setter 并派发 `ratechange`）、`FakeDocument`、`MutationObserver`、**虚拟时钟**（`tick(ms)` 确定性地触发 `setTimeout/setInterval`）、`FakeStorage`、`FakeBrowser`（`open()` 模拟刷新，`restart()` 模拟重启浏览器）。
- 测试把 `src/bilibili-custom-speed.user.js` 原样放进 `vm.runInNewContext` 执行，属于黑盒测试：只通过真实 DOM（面板按钮点击）、`video.playbackRate`、`localStorage` 来断言。
- 新增用例时：在 `tests/run-tests.mjs` 里用 `test('TC-xx', '名称', () => {...})`，并在 `tests/test-cases.md` 补一行说明。

**测试覆盖不到的部分**（改动相关代码后需人工在真实页面确认）：

- B 站真实播放器在自动连播时的实际 DOM 行为（是否复用 `video`、何时重置 `playbackRate`）；
- 真实页面上 `bwp-video` 的具体结构；
- 全屏、宽屏、网页全屏切换时面板位置。

## 五、本地调试

- 脚本日志前缀统一为 `[BiliSpeed]`，在 B 站视频页 `F12` → Console 中过滤即可。
- 查看已保存的数据：Console 执行 `JSON.parse(localStorage.getItem('bili_custom_speed_by_bvid_v1'))`。
- 临时装到浏览器调试：Tampermonkey 新建脚本并粘贴 `src/` 内容保存，改完刷新页面即生效。

## 六、发布流程

1. 修改 `src/bilibili-custom-speed.user.js` 头部 `@version`（语义化版本号）。
2. 在 `CHANGELOG.md` 顶部补充该版本变更。
3. 运行 `node tests/run-tests.mjs` 确认全部通过，更新 `tests/test-report.md`。
4. 提交到 `main` 分支。
5. 在 GitHub Releases 以同名 tag（如 `v1.0.0`）创建 Release，附上 `src/bilibili-custom-speed.user.js` 作为附件，正文直接引用 CHANGELOG 对应段落。
6. 用户在 Tampermonkey 中检查更新即可（若配置了更新地址）。

## 七、代码约束

- 保持单文件、无依赖、`@grant none`；
- 任何新增逻辑不得绕过 `applySpeed` 的四道校验；
- 不在高频路径（看门狗、`ratechange`）里做 DOM 查询以外的重活，不写存储；
- 优先保证 Tampermonkey 版稳定，不为了加功能牺牲稳定性。
