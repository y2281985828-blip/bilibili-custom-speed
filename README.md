# B站精细倍速控制（bilibili-custom-speed）

一个 Tampermonkey 用户脚本：给 B 站视频加上 **1.05x / 1.10x / 1.15x** 这类精细倍速，并且**按 BV 号独立记忆倍速**——同一门课的不同 P 自动继承，不同课程互不影响。

[![Version](https://img.shields.io/badge/version-1.0.0-blue)](CHANGELOG.md)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

## 解决什么问题

B 站自带的倍速只有 0.5 / 0.75 / 1.0 / 1.25 / 1.5 / 2.0 这几档，而且：

- 没有 1.05x、1.10x、1.15x 这类“稍微快一点但跟得上”的档位；
- 同一门课换 P（例如 P30 → P31）或重新打开视频后，倍速会被重置回 1.00x；
- 想“某门课固定 1.15x，其他视频保持 1.00x”做不到。

这个脚本把倍速记在 **BV 号**名下（不是完整 URL，也不是 P 参数），所以：

| 场景 | 行为 |
| --- | --- |
| 第一次打开某门课 | 默认 1.00x |
| 把课程 A 设为 1.15x | 立即生效，并写入浏览器本地存储 |
| 课程 A 自动切到下一 P（P30 → P31） | 保持 1.15x |
| 手动点下一 P / 选集（P31 → P32） | 保持 1.15x |
| 刷新页面 / 关闭重开浏览器 | 恢复 1.15x |
| 打开另一门课程 B | 默认 1.00x，和 A 互不影响 |
| 播放器被重建 / 倍速被播放器改回 1.0 | 自动恢复当前课程的倍速 |

## 支持的倍速档位

`1.00x · 1.05x · 1.10x · 1.15x · 1.20x · 1.25x · 1.30x · 1.40x · 1.50x · 1.75x · 2.00x`

## 安装

### 方法一：从 GitHub 一键安装（推荐）

1. 给 Chrome（或其他浏览器）安装 [Tampermonkey 篡改猴扩展](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo)。
2. 打开脚本地址，Tampermonkey 会自动弹出安装页，点击「安装」即可：

   `https://raw.githubusercontent.com/y2281985828-blip/bilibili-custom-speed/main/src/bilibili-custom-speed.user.js`

3. 打开任意 B 站视频页（如 `https://www.bilibili.com/video/BV1EWtV6GEEP/?p=30`），页面右侧出现「B站精细倍速」悬浮面板即安装成功。

更详细的图文步骤、手动粘贴方式、升级与卸载方法见 [docs/installation.md](docs/installation.md)。

### 方法二：手动新建脚本

1. 点击 Tampermonkey 图标 → 「添加新脚本」。
2. 清空编辑框，把 [src/bilibili-custom-speed.user.js](src/bilibili-custom-speed.user.js) 的全部内容粘贴进去。
3. `Ctrl + S` 保存。

## 使用方法

- 打开视频页后，页面右上角有一个悬浮面板，标题是「B站精细倍速」，第二行显示当前状态：

  ```
  BV1EWtV6GEEP · 1.15x
  ```

  前半段是当前识别到的课程 BV 号（没有识别到时显示「未识别视频」），后半段是当前倍速。
- 点击任意档位按钮（如 `1.15x`），倍速立即生效，同时记到当前课程名下并保存到本地。
- 面板右上角的「收起 / 展开」可以折叠面板，避免挡住画面。
- 进入全屏播放时，面板会自动搬到全屏容器里，依然可用。
- 同一课程自动、手动切换 P 都不用管，脚本会把倍速带过去。
- **建议统一用悬浮面板调倍速**：如果你用 B 站自带的倍速菜单改了倍速，脚本会认为“倍速被播放器重置了”，再把它拉回当前课程保存的档位。这是为了让“切 P / 播放器重置后自动恢复”生效所必需的。

## 技术原理（简要）

- **记忆标识用 BV 号**：从 `location.pathname` 中提取 `/video/(BV...)`，同一 BV 下所有 P 共用同一个记录；不同 BV 各自独立。
- **存储格式**：`localStorage` 的 `bili_custom_speed_by_bvid_v1` 键下存一个对象：

  ```json
  { "BV1EWtV6GEEP": 1.15, "BV1GJ411x7h7": 1.3 }
  ```

  刷新页面、重启浏览器后依然保留。V3 原型使用的旧键 `bili_speed_by_bvid_v3` 会在首次加载时自动迁移。
- **防“倍速被重置”**：监听 `video` 的 `ratechange` 事件，一旦播放器把倍速改回 1.0，立即拉回目标倍速；同时有一个 500ms 的轻量看门狗兜底。
- **兼容播放器切换**：同时兼容 `video` 元素被重建、`video` 元素被复用但 `currentSrc` 变化、SPA 导航不刷新页面、以及新版播放器把原生 `video` 放在 `<bwp-video>` 的 shadow DOM 里这几种情况。
- **异步安全**：每次切课程、换视频、换片源都会自增一个“代际令牌”；旧视频的 `loadedmetadata`、`canplay` 等异步回调和延时补写执行前都会校验令牌、视频身份和当前地址栏 BV 号，不会把旧课程的倍速写到新课程上。
- **性能**：`MutationObserver` 只对和播放器/面板相关的节点增删做出反应（带 200ms 防抖），弹幕、评论这类高频无关 DOM 变动不会触发额外扫描；看门狗每次只做几个字符串/引用比较。

更多实现细节见 [docs/development.md](docs/development.md)。

## 项目结构

```
bilibili-custom-speed/
│
├── README.md
├── LICENSE
├── CHANGELOG.md
│
├── src/
│   └── bilibili-custom-speed.user.js   # 正式版 Tampermonkey 脚本（可直接安装）
│
├── docs/
│   ├── installation.md                 # 安装 / 升级 / 卸载 / 常见问题
│   └── development.md                  # 架构说明、关键设计、调试与发布流程
│
└── tests/
    ├── harness.mjs                     # 离线 DOM 模拟器（模拟 B 站播放器环境）
    ├── run-tests.mjs                   # 自动化测试用例（21 项）
    ├── test-cases.md                   # 测试用例设计
    ├── test-report.md                  # 测试报告
    └── last-run.log                    # 最近一次测试运行日志
```

## 开发与测试

不需要浏览器，装好 Node.js（建议 18 及以上）直接运行：

```bash
node tests/run-tests.mjs
```

测试会加载**真实的用户脚本源码**，在模拟的 B 站播放器环境中逐项验证：默认倍速、立即生效、切 P 继承、刷新/重启恢复、课程隔离、播放器重建、倍速被重置、异步回调安全、脏数据容错、旧键迁移、SPA 导航、性能、shadow DOM 兼容等 21 项。

> **测试范围说明**：当前测试全部为离线模拟测试，未连接真实的 B 站页面。真实页面上的播放器 DOM 行为、自动连播等仍需在浏览器中人工确认，详见 [tests/test-report.md](tests/test-report.md)。

## 兼容性

- 浏览器：Google Chrome（Tampermonkey 新版；Edge / Firefox 等支持 `@grant none` 用户脚本的同类管理器理论上可用，但未实测）
- 页面：`https://www.bilibili.com/video/*`
- 权限：`@grant none`，不请求任何特殊权限，只读写当前站点的 `localStorage`，不联网、不收集任何数据

## 已知限制

- 只在 B 站视频播放页生效；番剧、直播、课程等其它页面类型不在 `@match` 范围内。
- 建议只用悬浮面板调节倍速；使用 B 站原生倍速菜单会被脚本拉回已保存的档位（见上文说明）。
- 仅支持预设的 11 个档位；自定义倍速输入、无级调速滑块、Chrome 扩展版属于后续规划（见 [CHANGELOG.md](CHANGELOG.md) 的 Roadmap）。

## 更新日志

见 [CHANGELOG.md](CHANGELOG.md)。

## License

[MIT](LICENSE)
