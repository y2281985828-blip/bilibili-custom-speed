// 离线测试用极简 DOM / 浏览器环境模拟器
// 目的：不依赖真实浏览器，在 Node 中直接加载并执行用户脚本源码，
// 模拟 B 站视频页的播放器重建、切 P 复用 video、SPA 导航、播放器重置倍速等行为。

import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const USERSCRIPT_PATH = path.resolve(__dirname, '../src/bilibili-custom-speed.user.js');
export const USERSCRIPT_CODE = fs.readFileSync(USERSCRIPT_PATH, 'utf8');

/* ------------------------------ 选择器引擎 ------------------------------ */

function parseCompound(str) {
    const compound = { tag: null, id: null, classes: [], attrs: [] };
    const re = /(\*|[a-zA-Z][a-zA-Z0-9-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]"']*)))?\]/g;
    let m;
    while ((m = re.exec(str))) {
        if (m[1]) compound.tag = m[1].toUpperCase();
        else if (m[2]) compound.id = m[2];
        else if (m[3]) compound.classes.push(m[3]);
        else if (m[4]) {
            const value = m[5] !== undefined ? m[5] : m[6] !== undefined ? m[6] : m[7];
            compound.attrs.push({ name: m[4].toLowerCase(), value });
        }
    }
    return compound;
}

function parseSelector(selector) {
    return String(selector)
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .map(group => group.split(/\s+/).map(parseCompound));
}

function matchesCompound(el, c) {
    if (!el || el.nodeType !== 1) return false;
    if (c.tag && c.tag !== '*' && el.tagName !== c.tag) return false;
    if (c.id && el.id !== c.id) return false;
    if (c.classes.length) {
        const cls = String(el.className || '').split(/\s+/).filter(Boolean);
        for (const k of c.classes) {
            if (cls.indexOf(k) === -1) return false;
        }
    }
    for (const a of c.attrs) {
        const val = el.getAttribute(a.name);
        if (val === null || val === undefined) return false;
        if (a.value !== undefined && String(val) !== String(a.value)) return false;
    }
    return true;
}

function matchesGroup(el, group) {
    if (!matchesCompound(el, group[group.length - 1])) return false;
    let idx = group.length - 2;
    let cur = el.parentNode;
    while (idx >= 0 && cur && cur.nodeType === 1) {
        if (matchesCompound(cur, group[idx])) idx--;
        cur = cur.parentNode;
    }
    return idx < 0;
}

function matchesSelector(el, parsed) {
    for (const group of parsed) {
        if (matchesGroup(el, group)) return true;
    }
    return false;
}

/* ------------------------------ 事件 ------------------------------ */

class FakeEventTarget {
    constructor() {
        this._listeners = new Map();
    }
    addEventListener(type, fn) {
        if (!this._listeners.has(type)) this._listeners.set(type, []);
        const arr = this._listeners.get(type);
        if (arr.indexOf(fn) === -1) arr.push(fn);
    }
    removeEventListener(type, fn) {
        const arr = this._listeners.get(type);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
    }
    dispatchEvent(event) {
        const e = typeof event === 'string' ? { type: event } : event;
        if (!e.target) e.target = this;
        if (!e.currentTarget) e.currentTarget = this;
        const arr = (this._listeners.get(e.type) || []).slice();
        for (const fn of arr) fn.call(this, e);
        return true;
    }
    listenerCount(type) {
        return (this._listeners.get(type) || []).length;
    }
}

/* ------------------------------ 元素 ------------------------------ */

let elementSeq = 0;

class FakeElement extends FakeEventTarget {
    constructor(doc, tagName) {
        super();
        this.ownerDocument = doc;
        this.nodeType = 1;
        this.tagName = String(tagName).toUpperCase();
        this.id = '';
        this.className = '';
        this.style = {};
        this.dataset = {};
        this.attributes = {};
        this.children = [];
        this.parentNode = null;
        this.host = null;
        this.shadowRoot = null;
        this._text = '';
        this._rect = { width: 0, height: 0 };
        this.clientWidth = 0;
        this.clientHeight = 0;
        this._uid = ++elementSeq;
    }
    get textContent() {
        return this._text;
    }
    set textContent(v) {
        this._text = String(v);
    }
    get isConnected() {
        let cur = this;
        while (cur) {
            if (cur === this.ownerDocument.documentElement) return true;
            cur = cur.parentNode || cur.host || null;
        }
        return false;
    }
    appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.children.push(child);
        this.ownerDocument._notifyMutation({ type: 'childList', target: this, addedNodes: [child], removedNodes: [] });
        return child;
    }
    removeChild(child) {
        const i = this.children.indexOf(child);
        if (i >= 0) this.children.splice(i, 1);
        child.parentNode = null;
        this.ownerDocument._notifyMutation({ type: 'childList', target: this, addedNodes: [], removedNodes: [child] });
        return child;
    }
    remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
    }
    getAttribute(name) {
        const key = String(name).toLowerCase();
        if (key in this.attributes) return this.attributes[key];
        if (key.startsWith('data-')) {
            const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            if (camel in this.dataset) return String(this.dataset[camel]);
        }
        return null;
    }
    setAttribute(name, value) {
        this.attributes[String(name).toLowerCase()] = String(value);
    }
    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
        const parsed = parseSelector(selector);
        const out = [];
        const walk = node => {
            for (const child of node.children) {
                if (child.nodeType === 1 && matchesSelector(child, parsed)) out.push(child);
                walk(child);
            }
        };
        walk(this);
        return out;
    }
    getBoundingClientRect() {
        return { ...this._rect };
    }
    click() {
        this.dispatchEvent({ type: 'click', target: this });
    }
    focus() {}
    blur() {}
}

class FakeVideo extends FakeElement {
    constructor(doc) {
        super(doc, 'video');
        this._rate = 1;
        this.readyState = 4;
        this.duration = 1000;
        this.currentSrc = '';
        this.src = '';
        this.paused = true;
        this.muted = false;
        this._rect = { width: 1280, height: 720 };
        this.clientWidth = 1280;
        this.clientHeight = 720;
    }
    get playbackRate() {
        return this._rate;
    }
    set playbackRate(v) {
        const n = Number(v);
        if (!Number.isFinite(n)) throw new TypeError('playbackRate 必须是数字');
        if (this._rate !== n) {
            this._rate = n;
            this.dispatchEvent({ type: 'ratechange', target: this });
        }
    }
    play() {
        this.paused = false;
        this.dispatchEvent({ type: 'play', target: this });
        return Promise.resolve();
    }
    pause() {
        this.paused = true;
    }
    load() {}
}

/* ------------------------------ 文档 ------------------------------ */

class FakeDocument extends FakeEventTarget {
    constructor() {
        super();
        this.nodeType = 9;
        this._observers = [];
        this.documentElement = new FakeElement(this, 'html');
        this.head = new FakeElement(this, 'head');
        this.body = new FakeElement(this, 'body');
        this.documentElement.appendChild(this.head);
        this.documentElement.appendChild(this.body);
        this.fullscreenElement = null;
        this.visibilityState = 'visible';
    }
    createElement(tag) {
        if (String(tag).toLowerCase() === 'video') return new FakeVideo(this);
        return new FakeElement(this, tag);
    }
    createTextNode(text) {
        return { nodeType: 3, textContent: String(text), parentNode: null };
    }
    querySelector(selector) {
        return this.documentElement.querySelector(selector);
    }
    querySelectorAll(selector) {
        return this.documentElement.querySelectorAll(selector);
    }
    getElementById(id) {
        let found = null;
        const walk = node => {
            for (const child of node.children) {
                if (child.id === id) {
                    found = child;
                    return;
                }
                walk(child);
                if (found) return;
            }
        };
        walk(this.documentElement);
        return found;
    }
    _notifyMutation(mutation) {
        for (const obs of this._observers.slice()) {
            if (!obs._target) continue;
            // 真实浏览器里 observe(body, subtree) 只能观察到 body 子树内的变动
            let cur = mutation.target;
            let inside = false;
            while (cur) {
                if (cur === obs._target) {
                    inside = true;
                    break;
                }
                cur = cur.parentNode;
            }
            if (!inside) continue;
            obs._callback([mutation], obs);
        }
    }
}

class FakeMutationObserver {
    constructor(cb) {
        this._callback = cb;
        this._target = null;
    }
    observe(target, options) {
        this._target = target;
        this._options = options;
        target.ownerDocument._observers.push(this);
    }
    disconnect() {
        if (!this._target) return;
        const list = this._target.ownerDocument._observers;
        const i = list.indexOf(this);
        if (i >= 0) list.splice(i, 1);
    }
    takeRecords() {
        return [];
    }
}

/* ------------------------------ 定时器（虚拟时钟） ------------------------------ */

class FakeClock {
    constructor() {
        this.now = 0;
        this._timers = new Map();
        this._nextId = 1;
    }
    setTimeout(fn, delay = 0, ...args) {
        const id = this._nextId++;
        this._timers.set(id, {
            id,
            fn,
            args,
            at: this.now + Math.max(0, Number(delay) || 0),
            interval: null
        });
        return id;
    }
    setInterval(fn, delay = 0, ...args) {
        const id = this._nextId++;
        const ms = Math.max(1, Number(delay) || 0);
        this._timers.set(id, { id, fn, args, at: this.now + ms, interval: ms });
        return id;
    }
    clearTimeout(id) {
        this._timers.delete(id);
    }
    clearInterval(id) {
        this._timers.delete(id);
    }
    // 推进虚拟时间，按时间顺序执行到期的定时器
    tick(ms) {
        const target = this.now + ms;
        for (let guard = 0; guard < 100000; guard++) {
            let next = null;
            for (const t of this._timers.values()) {
                if (t.at > target) continue;
                if (!next || t.at < next.at || (t.at === next.at && t.id < next.id)) next = t;
            }
            if (!next) break;
            this.now = next.at;
            if (next.interval) {
                next.at = this.now + next.interval;
            } else {
                this._timers.delete(next.id);
            }
            next.fn(...next.args);
        }
        this.now = target;
    }
}

/* ------------------------------ 存储 ------------------------------ */

class FakeStorage {
    constructor(initial) {
        this._map = new Map(Object.entries(initial || {}));
    }
    getItem(k) {
        return this._map.has(String(k)) ? this._map.get(String(k)) : null;
    }
    setItem(k, v) {
        this._map.set(String(k), String(v));
    }
    removeItem(k) {
        this._map.delete(String(k));
    }
    clear() {
        this._map.clear();
    }
    snapshot() {
        return Object.fromEntries(this._map);
    }
}

/* ------------------------------ 浏览器 / 页面 ------------------------------ */

export class FakeBrowser {
    constructor(initialStorage) {
        // 模拟浏览器本地持久化：刷新、重启后数据仍在
        this.storage = new FakeStorage(initialStorage);
        this.pages = [];
    }
    // 新建一个标签页并执行用户脚本（相当于一次"打开页面/刷新"）
    open(url, { runScript = true } = {}) {
        const page = new FakePage(this, url);
        this.pages.push(page);
        if (runScript) page.runScript();
        return page;
    }
    // 模拟"重启浏览器"：同一份本地数据，全新的浏览器进程对象
    restart() {
        return new FakeBrowser(this.storage.snapshot());
    }
}

class FakePage {
    constructor(browser, url) {
        this.browser = browser;
        this.storage = browser.storage;
        this.document = new FakeDocument();
        this.clock = new FakeClock();
        this._url = new URL(url);
        this._errors = [];

        const page = this;
        this.window = new FakeEventTarget();
        this.window.location = null;

        this.location = {
            get href() {
                return page._url.href;
            },
            get pathname() {
                return page._url.pathname;
            },
            get search() {
                return page._url.search;
            },
            get origin() {
                return page._url.origin;
            },
            set href(v) {
                page._url = new URL(v, page._url.origin);
            }
        };

        this.sandbox = {
            window: this.window,
            self: this.window,
            document: this.document,
            location: this.location,
            localStorage: this.storage,
            MutationObserver: FakeMutationObserver,
            setTimeout: (fn, delay, ...args) => this.clock.setTimeout(fn, delay, ...args),
            clearTimeout: id => this.clock.clearTimeout(id),
            setInterval: (fn, delay, ...args) => this.clock.setInterval(fn, delay, ...args),
            clearInterval: id => this.clock.clearInterval(id),
            console: {
                log: (...a) => this._log('log', a),
                warn: (...a) => this._log('warn', a),
                error: (...a) => this._log('error', a)
            }
        };
        this.consoleLogs = [];
    }
    _log(level, args) {
        this.consoleLogs.push({ level, text: args.map(String).join(' ') });
    }
    runScript() {
        vm.runInNewContext(USERSCRIPT_CODE, this.sandbox, {
            filename: 'bilibili-custom-speed.user.js'
        });
        return this;
    }
    tick(ms) {
        this.clock.tick(ms);
        return this;
    }
    // 模拟 SPA 导航（不刷新页面，仅改地址栏 + 触发 popstate）
    navigate(url, { dispatchPopstate = true } = {}) {
        this._url = new URL(url, this._url.origin);
        if (dispatchPopstate) {
            this.window.dispatchEvent({ type: 'popstate' });
        }
        return this;
    }
    // 仅静默修改地址栏（不触发任何事件，模拟 B 站只做 pushState 不打事件）
    setUrlSilently(url) {
        this._url = new URL(url, this._url.origin);
        return this;
    }

    /* ---- 测试辅助 ---- */
    get panel() {
        return this.document.getElementById('bili-custom-speed-panel');
    }
    get statusText() {
        const panel = this.panel;
        if (!panel) return null;
        const status = panel.querySelector('.bcs-status');
        return status ? status.textContent : null;
    }
    get speedButtons() {
        const panel = this.panel;
        return panel ? panel.querySelectorAll('button[data-speed]') : [];
    }
    getSpeedButton(speed) {
        return this.speedButtons.find(b => Number(b.dataset.speed) === speed) || null;
    }
    clickSpeed(speed) {
        const btn = this.getSpeedButton(speed);
        if (!btn) throw new Error('找不到倍速按钮：' + speed);
        btn.click();
        return this;
    }
    getActiveButtonSpeed() {
        const active = this.speedButtons.find(b => String(b.className).split(/\s+/).indexOf('bcs-active') !== -1);
        return active ? Number(active.dataset.speed) : null;
    }

    // 在 #bilibili-player 中挂载一个视频元素
    mountPlayer({ src = 'https://cdn.example.com/video/p30.m4s', p = 30 } = {}) {
        const doc = this.document;
        const player = doc.createElement('div');
        player.id = 'bilibili-player';
        const wrap = doc.createElement('div');
        wrap.className = 'bpx-player-video-wrap';
        const video = doc.createElement('video');
        video._p = p;
        video.currentSrc = src;
        video.readyState = 4;
        wrap.appendChild(video);
        player.appendChild(wrap);
        doc.body.appendChild(player);
        this._player = player;
        this._wrap = wrap;
        return video;
    }
    get video() {
        return this.document.querySelector('#bilibili-player video');
    }
    get player() {
        return this.document.getElementById('bilibili-player');
    }
    // 播放器整体重建：移除旧容器，插入新容器 + 新 video
    rebuildPlayer({ src = 'https://cdn.example.com/video/p30.m4s', p = 30 } = {}) {
        if (this._player) this._player.remove();
        return this.mountPlayer({ src, p });
    }
}

export function createBrowser(initialStorage) {
    return new FakeBrowser(initialStorage);
}

export function parseStorage(page) {
    const raw = page.storage.getItem('bili_custom_speed_by_bvid_v1');
    return raw ? JSON.parse(raw) : null;
}
