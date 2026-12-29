# 安装说明

本文档说明如何在 Chrome 浏览器中安装、更新、卸载「B站精细倍速控制」用户脚本。

## 一、准备工作

### 1. 安装 Tampermonkey（篡改猴）

- 打开 Chrome 应用商店：<https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo>
- 点击「添加至 Chrome」→「添加扩展程序」。
- 安装完成后，浏览器右上角扩展栏出现 Tampermonkey 图标。

> 如果之前没打开过「开发者模式」也没关系，商店安装不需要。只有在手动加载“解压的扩展”时才需要开发者模式。

### 2. 允许 Tampermonkey 运行用户脚本

- 点击 Tampermonkey 图标 → 「管理面板」→ 右上角「设置」。
- 「安全」一栏中，将「配置模式」保持默认的「初学者」即可，不需要修改。
- 确认「常规」里的「允许访问文件网址」无需开启（本脚本只匹配 `https://www.bilibili.com/video/*`）。

## 二、安装脚本

### 方法一：从 GitHub 地址直接安装（推荐）

1. 在 Chrome 地址栏打开脚本原始地址：

   ```
   https://raw.githubusercontent.com/y2281985828-blip/bilibili-custom-speed/main/src/bilibili-custom-speed.user.js
   ```

2. Tampermonkey 会自动拦截并弹出安装确认页，页面显示脚本名称「B站精细倍速控制（按BV号独立记忆）」、版本 `1.0.0`、匹配站点 `https://www.bilibili.com/video/*`。
3. 点击「安装」。
4. 打开 B 站任意视频页验证，例如：

   ```
   https://www.bilibili.com/video/BV1EWtV6GEEP/?p=30
   ```

5. 页面右上角（视频标题右侧区域）出现标题为「B站精细倍速」的深色悬浮面板，第二行显示 `BV1EWtV6GEEP · 1.00x`，即安装成功。

> 如果打开地址后显示的是一堆代码而不是安装页：说明 Tampermonkey 没有接管，请检查扩展是否启用，或改用下面的方法二。

### 方法二：手动新建脚本

1. 点击 Tampermonkey 图标 → 「添加新脚本…」。
2. 在编辑器中全选（`Ctrl + A`）并删除默认模板。
3. 打开本仓库的 `src/bilibili-custom-speed.user.js`，复制全部内容，粘贴到编辑器。
4. 按 `Ctrl + S` 保存。
5. 打开 B 站视频页验证（同方法一第 4、5 步）。

## 三、首次使用检查清单

| 检查项 | 预期 |
| --- | --- |
| 打开新课程 | 面板显示 `BV号 · 1.00x`，视频倍速为 1.00x |
| 点击 `1.15x` | 视频立即变快，面板高亮 `1.15x`，状态变为 `BV号 · 1.15x` |
| 刷新页面 | 恢复 1.15x |
| 切到下一 P | 保持 1.15x |
| 打开另一门课 | 显示 1.00x，与上一门课互不影响 |
| 点面板右上角「收起」 | 面板收起，只剩标题行；再点「展开」恢复 |

## 四、更新脚本

- 当仓库发布新版本（见 [Releases](https://github.com/y2281985828-blip/bilibili-custom-speed/releases)）后：
  1. 打开 Tampermonkey → 「管理面板」，找到本脚本，点击名称进入编辑页；
  2. 用新版本 `src/bilibili-custom-speed.user.js` 的全部内容覆盖保存；
  3. 或在脚本的「设置」页把「更新地址」设为上面的 raw 地址，之后 Tampermonkey 会自动检查更新。
- 升级不会影响已经保存的倍速记录（存储键 `bili_custom_speed_by_bvid_v1` 不变）。

## 五、卸载

1. Tampermonkey 「管理面板」中找到本脚本 → 点击右侧垃圾桶图标删除。
2. （可选）清理本地记录：在 B 站视频页打开开发者工具 Console，执行：

   ```js
   localStorage.removeItem('bili_custom_speed_by_bvid_v1');
   localStorage.removeItem('bili_speed_by_bvid_v3');
   ```

## 六、常见问题

**Q1：面板没有出现？**

按顺序排查：
1. 当前地址是不是 `https://www.bilibili.com/video/BV...` 开头的视频播放页（不是首页、动态页、直播间）；
2. Tampermonkey 图标上是否有数字角标（表示当前页有脚本在运行）；
3. 打开 Tampermonkey → 「管理面板」，确认脚本处于启用状态；
4. 按 `F12` 打开 Console，看是否有 `[BiliSpeed]` 开头的报错。

**Q2：为什么我用 B 站自带菜单改成 1.5x，它又跳回 1.15x？**

这是脚本的设计行为：为了让「切 P、播放器重建、倍速被重置后自动恢复」生效，脚本会把倍速拉回当前课程保存的档位。请统一用悬浮面板调倍速。

**Q3：在别的电脑上还要重新设置吗？**

是的。倍速记录保存在**当前浏览器、当前站点的 `localStorage`** 里，不会联网同步。换电脑、换浏览器、清理浏览器站点数据后需要重新设置。

**Q4：一门课设置 1.15x 会影响别的视频吗？**

不会。脚本只按 BV 号读写，不同 BV 号互不影响；新课程默认 1.00x。

**Q5：看番剧 / 直播能用吗？**

当前版本只匹配 `https://www.bilibili.com/video/*`，番剧、直播、课程等页面不在范围内。

**Q6：隐私安全吗？**

脚本声明 `@grant none`，不请求任何特殊权限，不联网，只读写 `www.bilibili.com` 的 `localStorage` 中一个键。
