// 离线自动化测试：加载真实的 src/bilibili-custom-speed.user.js 并逐项验证
// 运行：node tests/run-tests.mjs

import { createBrowser, USERSCRIPT_CODE } from './harness.mjs';

const COURSE_A = 'BV1EWtV6GEEP';
const COURSE_B = 'BV1GJ411x7h7';
const COURSE_C = 'BV1xx411c7mD';

const STORAGE_KEY = 'bili_custom_speed_by_bvid_v1';
const LEGACY_KEY = 'bili_speed_by_bvid_v3';

const videoUrl = (bvid, p = 1) => `https://www.bilibili.com/video/${bvid}/?p=${p}`;
const cdn = (bvid, p) => `https://cdn.example.com/${bvid}_p${p}.m4s`;

function assert(cond, msg) {
    if (!cond) throw new Error(msg);
}
function assertEqual(actual, expected, msg) {
    if (actual !== expected) {
        throw new Error(`${msg}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`);
    }
}
function assertClose(actual, expected, msg) {
    if (Math.abs(actual - expected) > 0.001) {
        throw new Error(`${msg}（期望 ${expected}，实际 ${actual}）`);
    }
}
function readState(page) {
    const raw = page.storage.getItem(STORAGE_KEY);
    return raw === null ? null : JSON.parse(raw);
}

// 打开一门课程：创建页面（可选先挂好播放器）→ 执行用户脚本 → 推进 600ms 让初始化/看门狗稳定
function openCourse(browser, bvid, p = 1, { mount = true } = {}) {
    const page = browser.open(videoUrl(bvid, p), { runScript: false });
    if (mount) page.mountPlayer({ src: cdn(bvid, p), p });
    page.runScript();
    page.tick(600);
    return page;
}

const results = [];
function test(id, name, fn) {
    try {
        fn();
        results.push({ id, name, pass: true });
        console.log(`  PASS  ${id}  ${name}`);
    } catch (error) {
        results.push({ id, name, pass: false, error: error.message });
        console.log(`  FAIL  ${id}  ${name}\n        ${error.message}`);
    }
}

console.log('B站精细倍速控制 V1.0.0 - 离线自动化测试');
console.log('脚本长度：' + USERSCRIPT_CODE.length + ' 字符\n');

/* ==================== 必需测试（对应需求第五节） ==================== */

test('TC-01', '首次打开新 BV 号：默认 1.00x，不写入脏数据', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 30);

    assertEqual(page.video.playbackRate, 1, '新课程默认倍速应为 1.00x');
    assertEqual(page.statusText, `${COURSE_A} · 1.00x`, '面板状态文本');
    assertEqual(page.getActiveButtonSpeed(), 1, '默认高亮 1.00x 按钮');
    assertEqual(readState(page), null, '未设置过倍速时不应写入存储');
    assertEqual(page.storage.getItem(LEGACY_KEY), null, '旧键不应被创建');
});

test('TC-02', '设置课程 A 为 1.15x：立即生效并持久化', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 30);

    page.clickSpeed(1.15);

    // 不推进任何时间，必须是同步立即生效
    assertClose(page.video.playbackRate, 1.15, '点击 1.15x 后视频倍速应立刻变为 1.15');
    assertEqual(page.statusText, `${COURSE_A} · 1.15x`, '面板状态文本');
    assertEqual(page.getActiveButtonSpeed(), 1.15, '高亮 1.15x 按钮');
    assertEqual(readState(page)[COURSE_A], 1.15, '应写入 localStorage');

    // 再等几拍看门狗/重试，倍速保持稳定
    page.tick(1000);
    assertClose(page.video.playbackRate, 1.15, '稳定后倍速仍为 1.15');
});

test('TC-03', 'P30 自动切换 P31（同一 video 复用换源）：保持 1.15x', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 30);
    page.clickSpeed(1.15);
    const video = page.video;

    // B 站自动播放下一集：地址栏 pushState 到 p=31，同一个 video 元素换片源
    page.navigate(videoUrl(COURSE_A, 31));
    video.currentSrc = cdn(COURSE_A, 31);
    video.dispatchEvent({ type: 'loadstart' });
    video.dispatchEvent({ type: 'loadedmetadata' });
    page.tick(700);

    assert(page.video === video, '同一 video 元素被复用');
    assertClose(video.playbackRate, 1.15, '自动切到 P31 后应保持 1.15');
    assertEqual(readState(page)[COURSE_A], 1.15, '存储仍为 1.15');
    assertEqual(Object.keys(readState(page)).length, 1, '不应产生其他课程条目');
});

test('TC-04', 'P31 手动切换 P32（播放器重建 video 元素）：保持 1.15x', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 31);
    page.clickSpeed(1.15);
    const oldVideo = page.video;

    // 手动点下一 P：B 站可能重建播放器/video（模拟异步：先换 URL，后重建 DOM）
    page.navigate(videoUrl(COURSE_A, 32));
    page.tick(100);
    const newVideo = page.rebuildPlayer({ src: cdn(COURSE_A, 32), p: 32 });
    page.tick(300); // 等待 MutationObserver 防抖

    assert(page.video === newVideo, '已切换到新的 video 元素');
    assert(newVideo !== oldVideo, '旧 video 已被替换');
    assertEqual(newVideo.playbackRate, 1.15, '手动切到 P32 后应保持 1.15');
    assertEqual(page.document.querySelectorAll('#bili-custom-speed-panel').length, 1, '页面上只有一个倍速面板');
});

test('TC-05', '刷新课程 A：恢复 1.15x', () => {
    const browser = createBrowser();
    const page1 = openCourse(browser, COURSE_A, 30);
    page1.clickSpeed(1.15);

    // 刷新 = 新的页面环境 + 同一份 localStorage
    const page2 = openCourse(browser, COURSE_A, 30);
    assertClose(page2.video.playbackRate, 1.15, '刷新后恢复 1.15');
    assertEqual(page2.statusText, `${COURSE_A} · 1.15x`, '刷新后面板状态正确');
    assert(page2.video !== page1.video, '确认是新的 video 元素');
});

test('TC-06', '重启浏览器：恢复 1.15x', () => {
    const browser1 = createBrowser();
    const page1 = openCourse(browser1, COURSE_A, 30);
    page1.clickSpeed(1.15);

    // 重启 = 全新的浏览器对象，仅保留磁盘上的本地数据
    const browser2 = browser1.restart();
    const page2 = openCourse(browser2, COURSE_A, 30);
    assertClose(page2.video.playbackRate, 1.15, '重启浏览器后恢复 1.15');
    assertEqual(page2.getActiveButtonSpeed(), 1.15, '按钮高亮 1.15');
});

test('TC-07', '打开课程 B：互不影响，默认 1.00x', () => {
    const browser = createBrowser();
    const pageA = openCourse(browser, COURSE_A, 30);
    pageA.clickSpeed(1.15);

    const pageB = openCourse(browser, COURSE_B, 1);
    assertEqual(pageB.video.playbackRate, 1, '课程 B 默认 1.00x');
    assertEqual(pageB.statusText, `${COURSE_B} · 1.00x`, '课程 B 面板状态');
    assertEqual(readState(pageB)[COURSE_B], undefined, '课程 B 不应被写入课程 A 的倍速');
    assertEqual(readState(pageB)[COURSE_A], 1.15, '课程 A 的记录保持不变');
});

test('TC-08', '返回课程 A：恢复 1.15x（新开页面与 SPA 返回两种方式）', () => {
    const browser = createBrowser();
    const pageA1 = openCourse(browser, COURSE_A, 30);
    pageA1.clickSpeed(1.15);
    openCourse(browser, COURSE_B, 1);

    // 方式一：重新打开课程 A 页面
    const pageA2 = openCourse(browser, COURSE_A, 30);
    assertClose(pageA2.video.playbackRate, 1.15, '重新打开课程 A 恢复 1.15');

    // 方式二：从课程 B 的标签页 SPA 返回课程 A（同一 video 元素换源）
    const pageB = openCourse(browser, COURSE_B, 1);
    pageB.navigate(videoUrl(COURSE_A, 30));
    pageB.video.currentSrc = cdn(COURSE_A, 30);
    pageB.video.dispatchEvent({ type: 'loadedmetadata' });
    pageB.tick(700);
    assertClose(pageB.video.playbackRate, 1.15, 'SPA 返回课程 A 后恢复 1.15');
    assertEqual(pageB.statusText, `${COURSE_A} · 1.15x`, '面板状态同步为课程 A');
});

test('TC-09', '播放器重新创建：自动恢复当前课程倍速', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 30);
    page.clickSpeed(1.15);

    // 模拟 B 站重建整个播放器容器（例如切换宽屏/网页全屏/重新初始化播放器）
    const newVideo = page.rebuildPlayer({ src: cdn(COURSE_A, 30), p: 30 });
    page.tick(300);
    assertClose(newVideo.playbackRate, 1.15, '新视频元素恢复 1.15');

    // 再极端一点：重建后播放器延迟 150ms 把倍速重置为 1.0
    newVideo.playbackRate = 1;
    assertClose(newVideo.playbackRate, 1.15, '播放器重置倍速后被立刻拉回 1.15');

    // 再重建一次，但这次无任何事件（纯靠看门狗）
    const another = page.rebuildPlayer({ src: cdn(COURSE_A, 30), p: 30 });
    page.tick(600);
    assertClose(another.playbackRate, 1.15, '仅靠看门狗也能恢复 1.15');
});

/* ==================== 扩展测试 ==================== */

test('TC-10', '播放器内部重置 playbackRate：事件触发立即拉回 + 无事件时看门狗兜底', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 30);
    page.clickSpeed(1.2);

    // 事件路径：ratechange 触发，应同步拉回
    page.video.playbackRate = 1;
    assertClose(page.video.playbackRate, 1.2, 'ratechange 后同步拉回 1.2');

    // 无事件路径：直接改内部值（不触发 ratechange），靠看门狗
    page.video._rate = 1;
    page.tick(600);
    assertClose(page.video.playbackRate, 1.2, '看门狗兜底恢复 1.2');
});

test('TC-11', '异步回调安全：切到课程 B 后，旧视频的延迟回调/定时器不会写入 B', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 30);
    page.clickSpeed(1.15);
    const oldVideo = page.video;

    // 课程 A 播放期间触发加载事件，脚本预约了 0/120/500ms 的补写定时器
    oldVideo.dispatchEvent({ type: 'loadstart' });
    oldVideo.dispatchEvent({ type: 'canplay' });

    // 还没到定时器触发，就切到课程 B：地址栏已变（B 站 pushState 不一定有事件），播放器替换为新 video
    page.setUrlSilently(videoUrl(COURSE_B, 1));
    // 旧视频的延迟回调此时才触发（此刻脚本还没 reconcile，最危险的时序）
    oldVideo.dispatchEvent({ type: 'loadedmetadata' });
    oldVideo.dispatchEvent({ type: 'canplay' });

    const newVideo = page.rebuildPlayer({ src: cdn(COURSE_B, 1), p: 1 });
    page.tick(900); // 让所有旧定时器、看门狗都跑完

    assertClose(newVideo.playbackRate, 1, '课程 B 的新视频必须是 1.00x，不能被 A 的 1.15 污染');
    assertClose(oldVideo.playbackRate, 1.15, '已被移除的旧视频不应再被改写为新课程倍速');
    assertEqual(page.statusText, `${COURSE_B} · 1.00x`, '面板显示课程 B · 1.00x');
    assertEqual(readState(page)[COURSE_B], undefined, '课程 B 不应被写入存储');
});

test('TC-12', '数据隔离：同 BV 多 P 共用，不同 BV 互不串用', () => {
    const browser = createBrowser();

    const a30 = openCourse(browser, COURSE_A, 30);
    a30.clickSpeed(1.15);

    const b1 = openCourse(browser, COURSE_B, 1);
    assertEqual(b1.video.playbackRate, 1, 'B 初始 1.00x');
    b1.clickSpeed(1.3);
    assertClose(b1.video.playbackRate, 1.3, 'B 设置为 1.3x');

    // A 的另一个 P
    const a31 = openCourse(browser, COURSE_A, 31);
    assertClose(a31.video.playbackRate, 1.15, 'A 的 P31 同为 1.15');

    // B 的另一个 P
    const b2 = openCourse(browser, COURSE_B, 2);
    assertClose(b2.video.playbackRate, 1.3, 'B 的 P2 同为 1.3');

    // 全新课程 C
    const c = openCourse(browser, COURSE_C, 1);
    assertEqual(c.video.playbackRate, 1, 'C 默认 1.00x');

    const state = readState(c);
    assertEqual(Object.keys(state).length, 2, '存储中应只有 A、B 两条');
    assertEqual(state[COURSE_A], 1.15, 'A=1.15');
    assertEqual(state[COURSE_B], 1.3, 'B=1.3');
});

test('TC-13', '错误处理：损坏的存储数据、非法倍速、写入失败都不崩溃', () => {
    // 非 JSON
    const b1 = createBrowser({ [STORAGE_KEY]: 'not-json{{{' });
    const p1 = openCourse(b1, COURSE_A, 30);
    assertEqual(p1.video.playbackRate, 1, '损坏数据时退化为默认 1.00x');

    // 非法值被丢弃 / 容错
    const b2 = createBrowser({
        [STORAGE_KEY]: JSON.stringify({
            [COURSE_A]: 3.33,
            [COURSE_B]: 'abc',
            'not-a-bvid': 1.15,
            [COURSE_C]: '1.2'
        })
    });
    assertEqual(openCourse(b2, COURSE_A, 30).video.playbackRate, 1, '3.33 不在档位内 → 默认 1.00x');
    assertEqual(openCourse(b2, COURSE_B, 1).video.playbackRate, 1, '"abc" 非数字 → 默认 1.00x');
    assertClose(openCourse(b2, COURSE_C, 1).video.playbackRate, 1.2, '字符串 "1.2" 容错解析为 1.2x');

    // 写入失败（如隐私模式/配额满）：仍要本次生效，不抛异常
    const b3 = createBrowser();
    const p3 = openCourse(b3, COURSE_A, 30);
    p3.storage.setItem = () => {
        throw new Error('QuotaExceededError');
    };
    p3.clickSpeed(1.15);
    assertClose(p3.video.playbackRate, 1.15, '写入失败时倍速仍立即生效');
    assert(p3.consoleLogs.some(l => l.level === 'warn' && l.text.includes('保存本地数据失败')), '应有告警日志');
});

test('TC-14', '兼容 V3 原型：自动迁移旧键 bili_speed_by_bvid_v3 中的数据', () => {
    const browser = createBrowser({
        [LEGACY_KEY]: JSON.stringify({ [COURSE_A]: 1.15, junk: 9, [COURSE_B]: 'bad' })
    });
    const page = openCourse(browser, COURSE_A, 30);
    assertClose(page.video.playbackRate, 1.15, '迁移后课程 A 恢复 1.15');

    const migrated = readState(page);
    assertEqual(migrated[COURSE_A], 1.15, '新键已写入 A=1.15');
    assertEqual(migrated.junk, undefined, '非法键被过滤');
    assertEqual(migrated[COURSE_B], undefined, '非法值被过滤');
});

test('TC-15', 'SPA 导航：无刷新切换课程（含静默 pushState 只靠看门狗的场景）', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 30);
    page.clickSpeed(1.15);
    const video = page.video;

    // 1) 点击相关推荐跳到课程 B：pushState 无 popstate，靠看门狗发现 URL 变化
    page.setUrlSilently(videoUrl(COURSE_B, 1));
    video.currentSrc = cdn(COURSE_B, 1);
    video.dispatchEvent({ type: 'loadedmetadata' });
    page.tick(600);

    assertEqual(page.video.playbackRate, 1, 'SPA 切到课程 B 后为 1.00x');
    assertEqual(page.statusText, `${COURSE_B} · 1.00x`, '面板同步为 B');

    // 2) 在 B 上设置 1.25x，然后浏览器后退回 A（popstate）
    page.clickSpeed(1.25);
    assertClose(video.playbackRate, 1.25, 'B 设置为 1.25x');

    page.navigate(videoUrl(COURSE_A, 31));
    video.currentSrc = cdn(COURSE_A, 31);
    video.dispatchEvent({ type: 'loadedmetadata' });
    page.tick(700);

    assertClose(video.playbackRate, 1.15, '返回课程 A（P31）恢复 1.15');
    assertEqual(readState(page)[COURSE_B], 1.25, '课程 B 保留 1.25');
});

test('TC-16', '性能：无关 DOM 高频变动不触发额外扫描（防抖 + 相关性过滤）', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 30);
    page.clickSpeed(1.15);
    const panelBefore = page.panel;

    // 统计脚本对 document 的扫描次数（pickVideo 每次 reconcile 会调用一次 document.querySelector）
    const doc = page.document;
    const originalQS = doc.querySelector.bind(doc);
    let scans = 0;
    doc.querySelector = sel => {
        scans++;
        return originalQS(sel);
    };

    // 基准：1 秒内只有看门狗 2 次
    page.tick(1000);
    const baseline = scans;
    assertEqual(baseline, 2, '1 秒基准扫描次数应为 2（看门狗 500ms 一次）');

    // 模拟弹幕/评论：1 秒内持续插入 200 个无关节点
    scans = 0;
    for (let i = 0; i < 200; i++) {
        const div = doc.createElement('div');
        div.className = 'danmaku-item';
        div.textContent = '弹幕 ' + i;
        doc.body.appendChild(div);
        if (i % 10 === 0) page.tick(50);
    }
    page.tick(1000 - 20 * 50 + 100);
    const withNoise = scans;
    assert(withNoise <= baseline + 1, `无关 DOM 变动不应带来额外扫描（基准 ${baseline}，噪声下 ${withNoise}）`);

    // 相关变动（新增 video）应在防抖后立即触发一次扫描
    scans = 0;
    const extra = doc.createElement('video');
    extra.currentSrc = cdn(COURSE_A, 99);
    page.player.appendChild(extra);
    page.tick(250);
    assert(scans >= 1, '新增 video 节点应触发一次及时扫描');

    // 面板全程不被重建、倍速不受影响
    assert(page.panel === panelBefore, '面板对象不应被重建');
    assertEqual(doc.querySelectorAll('#bili-custom-speed-panel').length, 1, '页面上只有一个面板');
    assertClose(page.video.playbackRate, 1.15, '倍速保持 1.15');
});

test('TC-17', '非课程地址（无 BV 号）：面板显示未识别，点击倍速不写入存储', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 30);
    page.clickSpeed(1.15);

    page.setUrlSilently('https://www.bilibili.com/');
    page.tick(600);
    assertEqual(page.statusText, '未识别视频 · 1.00x', '无 BV 号时面板显示未识别');

    page.clickSpeed(1.25);
    assertEqual(readState(page)[COURSE_A], 1.15, '未识别状态下点击不覆盖课程 A 的倍速');
    assertEqual(Object.keys(readState(page)).length, 1, '不产生垃圾条目');

    page.setUrlSilently(videoUrl(COURSE_A, 30));
    page.tick(600);
    assertClose(page.video.playbackRate, 1.15, '回到课程 A 恢复 1.15');
});

test('TC-18', '面板交互：折叠/展开、全屏时挂载到全屏容器、被页面移除后自动恢复', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 30);
    const panel = page.panel;

    // 折叠/展开
    const toggle = panel.querySelector('.bcs-toggle');
    toggle.click();
    assert(panel.className.includes('bcs-collapsed'), '点击后折叠');
    assertEqual(toggle.textContent, '展开', '按钮文案变为展开');
    toggle.click();
    assert(!panel.className.includes('bcs-collapsed'), '再次点击展开');
    assertEqual(toggle.textContent, '收起', '按钮文案变为收起');

    // 全屏
    page.document.fullscreenElement = page.player;
    page.document.dispatchEvent({ type: 'fullscreenchange' });
    assertEqual(panel.parentNode, page.player, '全屏时面板挂载到全屏容器内');
    page.document.fullscreenElement = null;
    page.document.dispatchEvent({ type: 'fullscreenchange' });
    assertEqual(panel.parentNode, page.document.body, '退出全屏后回到 body');

    // 面板被页面脚本移除
    panel.remove();
    assertEqual(page.panel, null, '面板已被移除');
    page.tick(300);
    assert(page.panel !== null, '面板自动恢复');
    assertEqual(page.document.querySelectorAll('#bili-custom-speed-panel').length, 1, '不会出现多个面板');
    assertEqual(page.statusText, `${COURSE_A} · 1.00x`, '恢复后的面板状态正确');
});

test('TC-19', '兼容性：bwp-video（shadow DOM 内的 video）可识别，多 video 时选主视频', () => {
    const browser = createBrowser();
    const page = browser.open(videoUrl(COURSE_A, 30), { runScript: false });
    const doc = page.document;

    // #bilibili-player 里有：主视频藏在 bwp-video 的 shadow DOM，外加一个推荐小窗预览 video
    const player = doc.createElement('div');
    player.id = 'bilibili-player';

    const preview = doc.createElement('video');
    preview._rect = { width: 160, height: 90 };
    preview.currentSrc = 'https://cdn.example.com/preview.m4s';
    player.appendChild(preview);

    const host = doc.createElement('bwp-video');
    const shadow = doc.createElement('shadow-root');
    shadow.host = host;
    shadow.ownerDocument = doc;
    host.shadowRoot = shadow;
    const mainVideo = doc.createElement('video');
    mainVideo.currentSrc = cdn(COURSE_A, 30);
    shadow.appendChild(mainVideo);
    player.appendChild(host);
    doc.body.appendChild(player);

    page.runScript();
    page.tick(600);

    assertEqual(page.statusText, `${COURSE_A} · 1.00x`, '面板正常识别课程');
    page.clickSpeed(1.15);
    assertClose(mainVideo.playbackRate, 1.15, 'shadow DOM 内的主视频被设置为 1.15');
    assertEqual(preview.playbackRate, 1, '小窗预览视频不应被改动');

    // 主视频被替换（重建）
    shadow.removeChild(mainVideo);
    const newMain = doc.createElement('video');
    newMain.currentSrc = cdn(COURSE_A, 31);
    shadow.appendChild(newMain);
    page.tick(600);
    assertClose(newMain.playbackRate, 1.15, 'shadow DOM 内视频重建后恢复 1.15');
});

test('TC-20', '多标签页同步：其他标签页修改同一课程的倍速时本页跟随', () => {
    const browser = createBrowser();
    const page = openCourse(browser, COURSE_A, 30);
    page.clickSpeed(1.15);

    // 模拟另一个标签页把 A 改为 1.3x
    page.storage.setItem(STORAGE_KEY, JSON.stringify({ [COURSE_A]: 1.3 }));
    page.window.dispatchEvent({ type: 'storage', key: STORAGE_KEY });

    assertClose(page.video.playbackRate, 1.3, '本页倍速跟随变为 1.3');
    assertEqual(page.statusText, `${COURSE_A} · 1.30x`, '面板状态同步');

    // 其他 key 的 storage 事件应被忽略
    page.storage.setItem('unrelated_key', 'whatever');
    page.window.dispatchEvent({ type: 'storage', key: 'unrelated_key' });
    assertClose(page.video.playbackRate, 1.3, '无关 storage 事件不影响倍速');
});

test('TC-21', '无视频元素时（页面还在加载）：面板正常显示，视频出现后自动接管', () => {
    const browser = createBrowser();
    const page = browser.open(videoUrl(COURSE_A, 30), { runScript: false });
    page.runScript();
    page.tick(600);

    assert(page.panel !== null, '没有视频时面板也已创建');
    assertEqual(page.statusText, `${COURSE_A} · 1.00x`, '面板状态正常');
    page.clickSpeed(1.15);
    assertEqual(readState(page)[COURSE_A], 1.15, '提前设置倍速也会记录到当前 BV');

    const video = page.mountPlayer({ src: cdn(COURSE_A, 30), p: 30 });
    page.tick(300);
    assertClose(video.playbackRate, 1.15, '播放器出现后自动应用已保存的 1.15');
});

/* ==================== 汇总 ==================== */

const passed = results.filter(r => r.pass).length;
const failed = results.length - passed;
console.log(`\n共 ${results.length} 项：通过 ${passed}，失败 ${failed}`);
if (failed > 0) {
    process.exitCode = 1;
} else {
    console.log('全部通过 ✅');
}
