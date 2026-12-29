// ==UserScript==
// @name         B站精细倍速控制（按BV号独立记忆）
// @namespace    https://github.com/y2281985828-blip/bilibili-custom-speed
// @version      1.0.0
// @description  1.05x / 1.10x / 1.15x 等精细倍速；按 BV 号独立记忆，同一课程跨 P 自动继承，不同课程互不影响，刷新/重启浏览器后仍保留
// @author       y2281985828-blip
// @match        https://www.bilibili.com/video/*
// @run-at       document-idle
// @noframes
// @grant        none
// @license      MIT
// ==/UserScript==

(function () {
    'use strict';

    /* ============================== 常量 ============================== */

    const VERSION = '1.0.0';

    // 按 BV 号存倍速：{ "BV1EWtV6GEEP": 1.15 }
    const STORAGE_KEY = 'bili_custom_speed_by_bvid_v1';
    // V3 原型使用过的旧键，首次加载时自动迁移
    const LEGACY_STORAGE_KEY = 'bili_speed_by_bvid_v3';

    const DEFAULT_SPEED = 1;
    const SPEEDS = Object.freeze([
        1, 1.05, 1.1, 1.15, 1.2,
        1.25, 1.3, 1.4, 1.5, 1.75, 2
    ]);

    const PANEL_ID = 'bili-custom-speed-panel';
    const STYLE_ID = 'bili-custom-speed-style';

    const WATCHDOG_MS = 500;           // 看门狗周期：轻量比较，发现变化才处理
    const MUTATION_DEBOUNCE_MS = 200;  // DOM 变动防抖
    const RETRY_DELAYS = [0, 120, 500]; // 换源/加载后播放器可能延迟重置倍速，补几拍
    const RATE_EPSILON = 0.001;

    /* ============================== 状态 ============================== */

    const state = {
        bvid: '',            // 当前课程 BV 号
        speed: DEFAULT_SPEED,// 当前课程目标倍速
        video: null,         // 当前主视频元素
        videoSrc: '',        // 当前主视频的片源地址
        token: 0,            // 代际令牌：切课程 / 换视频 / 换片源时自增，作废旧异步回调
        lastHref: '',
        videoHandlers: null, // 绑定在 video 上的事件处理器，换视频时解绑
        panel: null,
        panelStatus: null,
        panelButtons: [],
        panelCollapsed: false,
        mutateTimer: 0
    };

    /* ============================== 工具函数 ============================== */

    function isValidSpeed(speed) {
        return typeof speed === 'number' &&
            Number.isFinite(speed) &&
            SPEEDS.indexOf(speed) !== -1;
    }

    function extractBvid(pathname) {
        const match = /\/video\/(BV[0-9A-Za-z]+)/i.exec(String(pathname || ''));
        return match ? match[1] : '';
    }

    function getVideoSrc(video) {
        return String(video.currentSrc || video.src || '');
    }

    function getVideoArea(video) {
        try {
            const rect = video.getBoundingClientRect
                ? video.getBoundingClientRect()
                : null;
            if (rect && rect.width && rect.height) {
                return rect.width * rect.height;
            }
        } catch (error) {
            // 忽略：不同环境可能没有布局信息
        }
        return (video.clientWidth || 0) * (video.clientHeight || 0);
    }

    /* ============================== 本地存储 ============================== */

    function readStore(key) {
        try {
            const raw = localStorage.getItem(key);
            if (!raw) return null;
            const data = JSON.parse(raw);
            return data && typeof data === 'object' && !Array.isArray(data)
                ? data
                : null;
        } catch (error) {
            console.warn('[BiliSpeed] 读取本地数据失败：', error);
            return null;
        }
    }

    function writeStore(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
            return true;
        } catch (error) {
            console.warn('[BiliSpeed] 保存本地数据失败：', error);
            return false;
        }
    }

    // 只保留 "BV 号 -> 合法倍速" 的条目，脏数据一律丢弃
    function sanitizeSettings(data) {
        const clean = {};
        if (!data) return clean;
        Object.keys(data).forEach(key => {
            if (!/^BV[0-9A-Za-z]+$/i.test(key)) return;
            const speed = Number(data[key]);
            if (isValidSpeed(speed)) clean[key] = speed;
        });
        return clean;
    }

    function loadSettings() {
        const current = readStore(STORAGE_KEY);
        if (current) return sanitizeSettings(current);

        // 兼容 V3 原型：旧键里有数据就迁移到新键
        const legacy = readStore(LEGACY_STORAGE_KEY);
        if (legacy) {
            const migrated = sanitizeSettings(legacy);
            if (Object.keys(migrated).length > 0) {
                writeStore(STORAGE_KEY, migrated);
            }
            return migrated;
        }
        return {};
    }

    let settings = loadSettings();

    function saveSettings() {
        return writeStore(STORAGE_KEY, settings);
    }

    function getSavedSpeed(bvid) {
        const speed = Number(settings[bvid]);
        return isValidSpeed(speed) ? speed : DEFAULT_SPEED;
    }

    /* ============================== 倍速应用 ============================== */

    // 带校验的倍速写入：
    // 1. token 必须仍是当前代际（过期回调直接丢弃）；
    // 2. video 必须仍是当前主视频且仍在文档中；
    // 3. 地址栏里的 BV 必须仍是当前课程（切换课程的一瞬间不会把旧倍速写错地方）。
    function applySpeed(video, token) {
        if (!video || token !== state.token) return;
        if (video !== state.video) return;
        if (!video.isConnected) return;
        if (extractBvid(location.pathname) !== state.bvid) return;
        if (!isValidSpeed(state.speed)) return;

        if (Math.abs(video.playbackRate - state.speed) <= RATE_EPSILON) return;

        try {
            video.playbackRate = state.speed;
        } catch (error) {
            console.warn('[BiliSpeed] 设置倍速失败：', error);
        }
    }

    // 换源/加载后播放器常常延迟把倍速重置回 1.0，这里预约几次补写
    function scheduleRetry(video, token) {
        RETRY_DELAYS.forEach(delay => {
            setTimeout(() => {
                applySpeed(video, token);
            }, delay);
        });
    }

    function detachVideo(video) {
        const handlers = state.videoHandlers;
        if (!video || !handlers) {
            state.videoHandlers = null;
            return;
        }
        Object.keys(handlers).forEach(type => {
            try {
                video.removeEventListener(type, handlers[type]);
            } catch (error) {
                // 忽略解绑异常
            }
        });
        state.videoHandlers = null;
    }

    function attachVideo(video) {
        const handlers = {};

        // B 站播放器内部会把倍速改回 1.0（换源、新建播放器、切 P 后常见）。
        // 一旦发现倍速被改回去，只要这个视频仍是当前主视频，就拉回目标倍速。
        handlers.ratechange = () => {
            if (state.video !== video) return;
            applySpeed(video, state.token);
        };

        // 加载类事件：回调可能在切课程之后才触发，因此闭包里记录当时的 token，
        // 真正写入前 applySpeed 会再次校验 token / 视频身份 / 当前 BV。
        const onMediaEvent = () => {
            if (state.video !== video) return;
            scheduleRetry(video, state.token);
        };

        ['emptied', 'loadstart', 'loadedmetadata', 'loadeddata', 'canplay', 'playing']
            .forEach(type => {
                handlers[type] = onMediaEvent;
            });

        Object.keys(handlers).forEach(type => {
            video.addEventListener(type, handlers[type]);
        });

        state.videoHandlers = handlers;
    }

    /* ============================== 课程切换 ============================== */

    // 地址栏 BV 号变化时：切换当前课程与目标倍速
    function syncCourse() {
        const bvid = extractBvid(location.pathname);
        if (bvid === state.bvid) return false;

        state.bvid = bvid;
        state.speed = bvid ? getSavedSpeed(bvid) : DEFAULT_SPEED;
        state.token++; // 作废旧课程挂起的异步回调

        refreshPanel();

        if (state.video) applySpeed(state.video, state.token);
        return true;
    }

    // 用户点击面板按钮
    function setSpeed(speed) {
        if (!isValidSpeed(speed)) return;

        syncCourse();
        state.speed = speed;

        // 只把倍速记在当前 BV 号名下，不会写到别的课程
        if (state.bvid) {
            settings[state.bvid] = speed;
            saveSettings();
        }

        if (state.video) applySpeed(state.video, state.token);
        refreshPanel();
    }

    /* ============================== 视频元素识别 ============================== */

    // 找到当前真正在用的主视频元素：
    // - 普通 <video>（#bilibili-player 范围内优先）
    // - B 站新版播放器把原生 video 藏在 <bwp-video> 的 shadow DOM 里
    // - 多个候选时取可见面积最大的那个（排除播放器里的推荐小窗预览）
    function pickVideo() {
        const scope = document.querySelector('#bilibili-player') || document;
        const candidates = [];

        const push = video => {
            if (video && video.isConnected && candidates.indexOf(video) === -1) {
                candidates.push(video);
            }
        };

        scope.querySelectorAll('video').forEach(push);

        scope.querySelectorAll('bwp-video').forEach(host => {
            const root = host.shadowRoot;
            if (!root) return;
            root.querySelectorAll('video').forEach(push);
        });

        let best = null;
        let bestArea = -1;
        candidates.forEach(video => {
            const area = getVideoArea(video);
            if (area > bestArea) {
                best = video;
                bestArea = area;
            }
        });

        return best;
    }

    /* ============================== 悬浮面板 ============================== */

    function ensureStyle() {
        if (document.getElementById(STYLE_ID)) return;

        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent =
            '#' + PANEL_ID + ' { position: fixed; top: 110px; right: 20px; z-index: 999999; width: 196px; box-sizing: border-box; padding: 10px; border-radius: 10px; background: rgba(25, 25, 25, 0.95); color: #fff; font: 13px/1.4 Arial, "Microsoft YaHei", sans-serif; box-shadow: 0 2px 12px rgba(0, 0, 0, 0.35); text-align: left; user-select: none; }' +
            '#' + PANEL_ID + ' .bcs-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; font-weight: bold; }' +
            '#' + PANEL_ID + ' .bcs-toggle { border: none; background: transparent; color: #aaa; cursor: pointer; font-size: 12px; padding: 2px 4px; }' +
            '#' + PANEL_ID + ' .bcs-toggle:hover { color: #fff; }' +
            '#' + PANEL_ID + ' .bcs-status { text-align: center; color: #bbb; margin-bottom: 8px; word-break: break-all; }' +
            '#' + PANEL_ID + ' .bcs-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }' +
            '#' + PANEL_ID + ' .bcs-btn { border: none; border-radius: 5px; padding: 6px 0; background: #444; color: #fff; cursor: pointer; font-size: 12px; }' +
            '#' + PANEL_ID + ' .bcs-btn:hover { background: #666; }' +
            '#' + PANEL_ID + ' .bcs-btn.bcs-active { background: #00aeec; }' +
            '#' + PANEL_ID + '.bcs-collapsed .bcs-status, #' + PANEL_ID + '.bcs-collapsed .bcs-grid { display: none; }';

        (document.head || document.documentElement).appendChild(style);
    }

    // 把面板挂到 body；进入全屏时挂进全屏容器，保证全屏可见
    function mountPanel() {
        if (!state.panel) return;

        const host = document.fullscreenElement || document.body;
        if (!host) return;

        const target = host.shadowRoot || host;
        if (state.panel.parentNode !== target) {
            target.appendChild(state.panel);
        }
    }

    function createPanel() {
        ensureStyle();

        const panel = document.createElement('div');
        panel.id = PANEL_ID;

        const header = document.createElement('div');
        header.className = 'bcs-header';

        const title = document.createElement('span');
        title.textContent = 'B站精细倍速';

        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'bcs-toggle';
        toggle.textContent = '收起';
        toggle.addEventListener('click', () => {
            state.panelCollapsed = !state.panelCollapsed;
            toggle.textContent = state.panelCollapsed ? '展开' : '收起';
            panel.className = state.panelCollapsed ? 'bcs-collapsed' : '';
        });

        header.appendChild(title);
        header.appendChild(toggle);

        const status = document.createElement('div');
        status.className = 'bcs-status';

        const grid = document.createElement('div');
        grid.className = 'bcs-grid';

        const buttons = [];
        SPEEDS.forEach(speed => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'bcs-btn';
            button.textContent = speed.toFixed(2) + 'x';
            button.dataset.speed = String(speed);
            button.addEventListener('click', () => {
                setSpeed(speed);
            });
            grid.appendChild(button);
            buttons.push(button);
        });

        panel.appendChild(header);
        panel.appendChild(status);
        panel.appendChild(grid);

        state.panel = panel;
        state.panelStatus = status;
        state.panelButtons = buttons;

        mountPanel();
        refreshPanel();
    }

    // 面板被页面清理掉（或还没创建）时补回来，已存在则只做轻量检查
    function ensurePanel() {
        if (state.panel && state.panel.isConnected) {
            mountPanel();
            return;
        }
        createPanel();
    }

    function refreshPanel() {
        if (!state.panel) return;

        const statusText = (state.bvid || '未识别视频') + ' · ' + state.speed.toFixed(2) + 'x';
        if (state.panelStatus.textContent !== statusText) {
            state.panelStatus.textContent = statusText;
        }

        state.panelButtons.forEach(button => {
            const active = Number(button.dataset.speed) === state.speed;
            const className = active ? 'bcs-btn bcs-active' : 'bcs-btn';
            if (button.className !== className) {
                button.className = className;
            }
        });
    }

    /* ============================== 核心调度 ============================== */

    function reconcile() {
        // 1. URL 变化（含 SPA 导航、切 P）→ 同步课程
        const href = location.href;
        if (href !== state.lastHref) {
            state.lastHref = href;
            syncCourse();
        }

        // 2. 面板保活
        ensurePanel();

        // 3. 视频元素识别与绑定
        const video = pickVideo();

        if (video !== state.video) {
            // 视频元素被重建 / 被替换
            detachVideo(state.video);
            state.video = video;
            state.videoSrc = video ? getVideoSrc(video) : '';
            state.token++;

            if (video) {
                attachVideo(video);
                applySpeed(video, state.token);
            }
        } else if (video) {
            const src = getVideoSrc(video);
            if (src !== state.videoSrc) {
                // 同一个 <video> 被复用换了片源（B 站切 P 常见行为）
                state.videoSrc = src;
                state.token++;
                applySpeed(video, state.token);
            } else {
                // 看门狗兜底：播放器内部把倍速改了也拉回来
                applySpeed(video, state.token);
            }
        }

        refreshPanel();
    }

    /* ============================== 事件监听 ============================== */

    function isRelevantNode(node) {
        if (!node || node.nodeType !== 1) return false;

        const tag = String(node.tagName || '').toUpperCase();
        if (tag === 'VIDEO' || tag === 'BWP-VIDEO') return true;
        if (node.id === 'bilibili-player' || node.id === PANEL_ID || node.id === STYLE_ID) return true;

        try {
            return !!(node.querySelector && node.querySelector('video, bwp-video'));
        } catch (error) {
            return false;
        }
    }

    function scheduleReconcile() {
        if (state.mutateTimer) return;
        state.mutateTimer = setTimeout(() => {
            state.mutateTimer = 0;
            reconcile();
        }, MUTATION_DEBOUNCE_MS);
    }

    // 只对"跟播放器/面板有关"的 DOM 变动做出反应，
    // 弹幕、评论等高频无关变动不会触发额外扫描
    function onMutations(mutations) {
        for (let i = 0; i < mutations.length; i++) {
            const mutation = mutations[i];
            if (mutation.type !== 'childList') continue;

            const lists = [mutation.addedNodes, mutation.removedNodes];
            for (let j = 0; j < lists.length; j++) {
                const nodes = lists[j];
                if (!nodes) continue;
                for (let k = 0; k < nodes.length; k++) {
                    if (isRelevantNode(nodes[k])) {
                        scheduleReconcile();
                        return;
                    }
                }
            }
        }
    }

    function init() {
        state.lastHref = location.href;
        syncCourse();
        ensurePanel();
        reconcile();

        // 看门狗：只做轻量比较（href、video 引用、currentSrc、playbackRate）
        setInterval(reconcile, WATCHDOG_MS);

        // SPA 前进/后退
        window.addEventListener('popstate', reconcile);
        window.addEventListener('hashchange', reconcile);

        // 播放器/视频节点增删（带防抖 + 相关性过滤）
        if (typeof MutationObserver !== 'undefined') {
            const observer = new MutationObserver(onMutations);
            const root = document.body || document.documentElement;
            if (root) {
                observer.observe(root, { childList: true, subtree: true });
            }
        }

        // 全屏切换时把面板搬进/搬出全屏容器
        document.addEventListener('fullscreenchange', mountPanel);

        // 同源其他标签页修改了倍速时保持同步
        window.addEventListener('storage', event => {
            if (event && event.key && event.key !== STORAGE_KEY && event.key !== LEGACY_STORAGE_KEY) {
                return;
            }
            settings = sanitizeSettings(readStore(STORAGE_KEY));
            if (state.bvid) {
                state.speed = getSavedSpeed(state.bvid);
                if (state.video) applySpeed(state.video, state.token);
                refreshPanel();
            }
        });
    }

    init();

})();
