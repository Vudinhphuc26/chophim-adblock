import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { stripHlsAds } from "../shared/hls-sanitizer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const pngSig = "89504e470d0a1a0a";
  assert.equal(buf.subarray(0, 8).toString("hex"), pngSig, `${filePath} is not a valid PNG`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

// Re-implementation of chophim.fit's own lq() detector to ensure 0 green ranges remain
function chophimLqDetector(playlistText) {
  const lines = playlistText.split(/\r?\n/);
  const lK = "#EXT-X-DISCONTINUITY";
  const lH = /^#EXT-X-KEY:(?:[^,]*,)*METHOD=NONE(?:,|$)/i;
  const lV = /^\/v\d+\//i;
  const lW = (line) => Boolean(line.trim()) && !line.trim().startsWith("#");

  const discIndices = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === lK) discIndices.push(i);
  }
  const matches = [];
  for (let k = 0; k < discIndices.length - 1; k++) {
    const start = discIndices[k];
    const end = discIndices[k + 1];
    const slice = lines.slice(start + 1, end);
    if (slice.some((l) => lH.test(l.trim())) && slice.some((l) => lW(l) && lV.test(l.trim()))) {
      matches.push({ start, end });
    }
  }
  return matches;
}

// 1. Validate manifest.json, referenced files, and PNG dimensions
const manifestPath = path.join(ROOT, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
assert.equal(manifest.manifest_version, 3, "manifest_version must be 3");
assert.ok(manifest.background?.service_worker, "background.service_worker required");
assert.ok(fs.existsSync(path.join(ROOT, manifest.background.service_worker)), "SW file missing");
assert.ok(fs.existsSync(path.join(ROOT, manifest.action.default_popup)), "Popup HTML missing");

for (const cs of manifest.content_scripts || []) {
  for (const jsFile of cs.js || []) {
    assert.ok(fs.existsSync(path.join(ROOT, jsFile)), `Missing content script: ${jsFile}`);
  }
  for (const cssFile of cs.css || []) {
    assert.ok(fs.existsSync(path.join(ROOT, cssFile)), `Missing content CSS: ${cssFile}`);
  }
  for (const match of cs.matches || []) {
    assert.notEqual(match, "<all_urls>", "Static content_scripts must not use <all_urls>");
  }
}

for (const [sizeStr, iconRelPath] of Object.entries(manifest.icons || {})) {
  const expected = Number(sizeStr);
  const full = path.join(ROOT, iconRelPath);
  assert.ok(fs.existsSync(full), `Missing icon ${iconRelPath}`);
  const dims = readPngDimensions(full);
  assert.equal(dims.width, expected, `${iconRelPath} width mismatch`);
  assert.equal(dims.height, expected, `${iconRelPath} height mismatch`);
}

// 2. Static MV3 & code quality checks
const jsFiles = [
  "shared/hls-sanitizer.js",
  "background/service-worker.js",
  "content/bridge.js",
  "content/injected-main.js",
  "popup/popup.js",
];

for (const rel of jsFiles) {
  const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
  assert.ok(!src.includes(".then("), `${rel} must use async/await, found .then(`);
  assert.ok(!/\beval\s*\(/.test(src), `${rel} must not use eval(`);
}

const swSrc = fs.readFileSync(path.join(ROOT, "background/service-worker.js"), "utf8");
const topLevelMutable = swSrc
  .split("\n")
  .filter((line) => /^(let|var)\s+/.test(line));
assert.equal(
  topLevelMutable.length,
  0,
  `service-worker.js must have zero top-level mutable globals, found: ${topLevelMutable.join("; ")}`
);

const popupHtml = fs.readFileSync(path.join(ROOT, "popup/popup.html"), "utf8");
assert.ok(!/<script(?![^>]*\bsrc=)/i.test(popupHtml), "popup.html must not have inline scripts");
assert.ok(!/\son[a-z]+\s*=/i.test(popupHtml), "popup.html must not have inline event handlers");

const popupCss = fs.readFileSync(path.join(ROOT, "popup/popup.css"), "utf8");
assert.ok(!/^\s*\*\s*\{/m.test(popupCss), "popup.css must not use global * reset");

// 3. HLS Sanitizer Unit Tests
// Test 1: KK Naruto Shippuden Tập 262 pattern
{
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", "#EXT-X-MEDIA-SEQUENCE:0"];
  for (let i = 0; i < 40; i++) {
    lines.push("#EXTINF:6.000,", `/20240903/kyW8tnvO/2000kb/hls/convertv7/seg_${i}.ts`);
  }
  lines.push(
    "#EXT-X-DISCONTINUITY",
    "#EXT-X-KEY:METHOD=NONE",
    "#EXTINF:5.000,",
    "/v7/ad001.ts",
    "#EXTINF:5.000,",
    "/v7/ad002.ts",
    "#EXTINF:5.000,",
    "/v7/ad003.ts",
    "#EXT-X-DISCONTINUITY"
  );
  for (let i = 40; i < 80; i++) {
    lines.push("#EXTINF:6.000,", `/20240903/kyW8tnvO/2000kb/hls/convertv7/seg_${i}.ts`);
  }
  lines.push("#EXT-X-ENDLIST");

  const raw = lines.join("\n");
  assert.equal(chophimLqDetector(raw).length, 1, "Pre-condition: input should have 1 KK green ad block");
  const out = stripHlsAds(raw, "https://s4.phim1280.tv/20240903/kyW8tnvO/2000kb/hls/index.m3u8");
  assert.equal(out.removedBlocks, 1);
  assert.equal(out.removedSeconds, 15);
  assert.ok(!out.text.includes("/v7/ad001.ts"), "Ad segments must be stripped");
  assert.ok(out.text.includes("convertv7/seg_0.ts"), "Movie convertv7 segments must remain");
  assert.ok(out.text.includes("convertv7/seg_79.ts"), "Trailing movie segments must remain");
  assert.equal(chophimLqDetector(out.text).length, 0, "Output must have 0 green ad blocks");
}

// Test 2: Multi-server foreign directory & encrypted-to-NONE heuristic
{
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-TARGETDURATION:6",
    '#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/key.bin"',
  ];
  for (let i = 0; i < 35; i++) {
    lines.push("#EXTINF:6.000,", `seg_${i}.ts`);
  }
  lines.push(
    "#EXT-X-DISCONTINUITY",
    "#EXT-X-KEY:METHOD=NONE",
    "#EXTINF:5.000,",
    "https://ads.othercdn.net/promo/a1.ts",
    "#EXTINF:5.000,",
    "https://ads.othercdn.net/promo/a2.ts",
    "#EXTINF:5.000,",
    "https://ads.othercdn.net/promo/a3.ts",
    "#EXTINF:5.000,",
    "https://ads.othercdn.net/promo/a4.ts",
    "#EXTINF:5.000,",
    "https://ads.othercdn.net/promo/a5.ts",
    "#EXT-X-DISCONTINUITY",
    '#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/key.bin"'
  );
  for (let i = 35; i < 60; i++) {
    lines.push("#EXTINF:6.000,", `seg_${i}.ts`);
  }
  lines.push("#EXT-X-ENDLIST");

  const out = stripHlsAds(lines.join("\n"), "https://cdn.example.com/movie/ep1/index.m3u8");
  assert.equal(out.removedBlocks, 1);
  assert.equal(out.removedSeconds, 25);
  assert.ok(!out.text.includes("ads.othercdn.net"));
  assert.ok(out.text.includes("seg_0.ts") && out.text.includes("seg_59.ts"));
}

// Test 3: False-positive safety (same directory discontinuity + short <180s clip)
{
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6"];
  for (let i = 0; i < 12; i++) {
    lines.push("#EXTINF:6.000,", `part_${i}.ts`);
  }
  lines.push("#EXT-X-DISCONTINUITY");
  for (let i = 12; i < 20; i++) {
    lines.push("#EXTINF:6.000,", `part_${i}.ts`);
  }
  lines.push("#EXT-X-DISCONTINUITY");
  for (let i = 20; i < 25; i++) {
    lines.push("#EXTINF:6.000,", `part_${i}.ts`);
  }
  lines.push("#EXT-X-ENDLIST");

  const raw = lines.join("\n");
  const out = stripHlsAds(raw, "https://cdn.example.com/clip/index.m3u8");
  assert.equal(out.removedBlocks, 0);
  assert.equal(out.text, raw);
}

// Test 4: Mixed same-origin directories (hls/*.ts + hls/convertv7/*.ts with discontinuity) must NOT be stripped
{
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6"];
  for (let i = 0; i < 31; i++) {
    lines.push("#EXTINF:3.000,", `/20240903/kyW8tnvO/2000kb/hls/main_${i}.ts`);
  }
  lines.push("#EXT-X-DISCONTINUITY");
  for (let i = 0; i < 15; i++) {
    lines.push("#EXTINF:3.000,", `/20240903/kyW8tnvO/2000kb/hls/convertv7/mid_${i}.ts`);
  }
  lines.push("#EXT-X-DISCONTINUITY");
  for (let i = 31; i < 120; i++) {
    lines.push("#EXTINF:3.000,", `/20240903/kyW8tnvO/2000kb/hls/main_${i}.ts`);
  }
  lines.push("#EXT-X-ENDLIST");

  const raw = lines.join("\n");
  const out = stripHlsAds(raw, "https://s4.phim1280.tv/20240903/kyW8tnvO/2000kb/hls/index.m3u8");
  assert.equal(out.removedBlocks, 0, "Legitimate same-origin convertv7 block must NOT be stripped");
  assert.equal(out.text, raw);

  // Test 4b: Sibling CDN subdomain (s5.phim1280.tv vs s4.phim1280.tv) must NOT be treated as foreign ad host
  const siblingRaw = raw.replace(
    /\/20240903\/kyW8tnvO\/2000kb\/hls\/convertv7\/mid_/g,
    "https://s5.phim1280.tv/20240903/kyW8tnvO/2000kb/hls/convertv7/mid_"
  );
  const siblingOut = stripHlsAds(siblingRaw, "https://s4.phim1280.tv/20240903/kyW8tnvO/2000kb/hls/index.m3u8");
  assert.equal(siblingOut.removedBlocks, 0, "Sibling CDN subdomain must NOT be stripped");
}

// 4. Behavioral Runtime Simulations for content/injected-main.js
async function runBehavioralTests() {
  const kkPlaylistLines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-TARGETDURATION:6",
    "#EXT-X-MEDIA-SEQUENCE:0",
  ];
  for (let i = 0; i < 30; i++) {
    kkPlaylistLines.push("#EXTINF:6.000,", `/20240903/kyW8tnvO/2000kb/hls/convertv7/seg_${i}.ts`);
  }
  kkPlaylistLines.push(
    "#EXT-X-DISCONTINUITY",
    "#EXT-X-KEY:METHOD=NONE",
    "#EXTINF:5.000,",
    "/v7/ad001.ts",
    "#EXTINF:5.000,",
    "/v7/ad002.ts",
    "#EXT-X-DISCONTINUITY"
  );
  for (let i = 30; i < 60; i++) {
    kkPlaylistLines.push("#EXTINF:6.000,", `/20240903/kyW8tnvO/2000kb/hls/convertv7/seg_${i}.ts`);
  }
  kkPlaylistLines.push("#EXT-X-ENDLIST");
  const kkPlaylist = kkPlaylistLines.join("\n");

  class MockEventTarget {
    constructor() {
      this._listeners = new Map();
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    dispatchEvent(event) {
      const list = this._listeners.get(event.type) || [];
      for (const fn of list) fn.call(this, event);
      return true;
    }
  }

  class Element extends MockEventTarget {
    constructor(tagName = "DIV") {
      super();
      this.tagName = String(tagName).toUpperCase();
      this._attrs = new Map();
      this.children = [];
      this.parentElement = null;
      this.isConnected = true;
      this.style = {};
      this.textContent = "";
      this.className = "";
      this.hidden = false;
      this.value = "";
      this.isContentEditable = false;
    }
    setAttribute(k, v) {
      this._attrs.set(k, String(v));
    }
    getAttribute(k) {
      return this._attrs.has(k) ? this._attrs.get(k) : null;
    }
    removeAttribute(k) {
      this._attrs.delete(k);
    }
    get nextSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentElement.children.length
        ? this.parentElement.children[idx + 1]
        : null;
    }
    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      const idx = this.children.indexOf(refNode);
      if (idx === -1) return this.appendChild(newNode);
      newNode.parentElement = this;
      this.children.splice(idx, 0, newNode);
      return newNode;
    }
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
      this.isConnected = false;
    }
    _matches(sel) {
      if (sel.startsWith(".")) {
        const cls = sel.slice(1);
        return this.className.split(/\s+/).includes(cls);
      }
      if (sel === 'button[aria-label="Tua toi 10 giay"]') {
        return this.tagName === "BUTTON" && this.getAttribute("aria-label") === "Tua toi 10 giay";
      }
      return this.tagName.toLowerCase() === sel.toLowerCase();
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur._matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(sel) {
      for (const child of this.children) {
        if (child._matches(sel)) return child;
        const found = child.querySelector(sel);
        if (found) return found;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      for (const child of this.children) {
        if (child._matches(sel)) out.push(child);
        out.push(...child.querySelectorAll(sel));
      }
      return out;
    }
  }

  class HTMLElement extends Element {}
  class HTMLVideoElement extends HTMLElement {
    constructor() {
      super("VIDEO");
      this.muted = false;
      this.paused = false;
      this.duration = 1200;
      this.currentTime = 0;
    }
    pause() {
      this.paused = true;
    }
  }

  class MockXMLHttpRequest extends MockEventTarget {
    constructor() {
      super();
      this.readyState = 0;
      this.status = 0;
      this.responseType = "";
      this._rawText = "";
    }
    open() {}
    send() {}
    get responseText() {
      return this._rawText;
    }
    get response() {
      return this._rawText;
    }
  }

  const storageMap = new Map();
  const localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };

  let tvcContainer = null;
  let mainVideo = null;
  let playerLeftGroup = null;
  let observerCb = null;
  const statsLog = [];
  const skipUpdates = [];
  const intervals = new Set();

  const documentElement = new HTMLElement("HTML");
  const document = {
    documentElement,
    activeElement: null,
    _listeners: new Map(),
    createElement(tag) {
      return new HTMLElement(tag);
    },
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const list = this._listeners.get(event.type) || [];
      for (const fn of list) fn.call(this, event);
      return true;
    },
    querySelector(sel) {
      if (sel === '[aria-label="Tiếp tục xem trong tab mới"]') return tvcContainer;
      if (playerLeftGroup) {
        if (playerLeftGroup._matches(sel)) return playerLeftGroup;
        const found = playerLeftGroup.querySelector(sel);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "video") return mainVideo ? [mainVideo] : [];
      if (playerLeftGroup) return playerLeftGroup.querySelectorAll(sel);
      return [];
    },
  };

  const sandboxWindow = new MockEventTarget();
  Object.assign(sandboxWindow, {
    location: new URL("https://chophim.fit/xem/naruto-shippuden"),
    localStorage,
    document,
    XMLHttpRequest: MockXMLHttpRequest,
    Element,
    HTMLElement,
    HTMLVideoElement,
    Event,
    CustomEvent,
    URL,
    Response,
    Headers,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => setTimeout(cb, 16),
    setInterval: (fn, ms) => {
      const id = setInterval(fn, ms);
      intervals.add(id);
      return id;
    },
    clearInterval: (id) => {
      intervals.delete(id);
      clearInterval(id);
    },
    MutationObserver: class {
      constructor(cb) {
        observerCb = cb;
      }
      observe() {}
    },
    open: () => ({ closed: false }),
    fetch: async () =>
      new Response(kkPlaylist, {
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl" },
      }),
  });
  sandboxWindow.window = sandboxWindow;

  sandboxWindow.addEventListener("cpab:stat", (e) => {
    statsLog.push(e.detail);
  });
  sandboxWindow.addEventListener("cpab:update-skip-intro", (e) => {
    skipUpdates.push(e.detail);
  });

  const injectedSrc = fs.readFileSync(path.join(ROOT, "content/injected-main.js"), "utf8");
  vm.runInNewContext(injectedSrc, sandboxWindow);

  try {
    // Behavioral Test 1: XHR listener ordering (open -> caller attaches readystatechange -> readyState=4)
    {
      const xhr = new sandboxWindow.XMLHttpRequest();
      xhr.open("GET", "https://s4.phim1280.tv/20240903/kyW8tnvO/2000kb/hls/index.m3u8");
      let hlsSeenResponseText = "";
      let hlsSeenResponse = "";
      xhr.addEventListener("readystatechange", () => {
        if (xhr.readyState === 4) {
          hlsSeenResponseText = xhr.responseText;
          hlsSeenResponse = xhr.response;
        }
      });
      xhr._rawText = kkPlaylist;
      xhr.status = 200;
      xhr.readyState = 4;
      xhr.dispatchEvent(new Event("readystatechange"));

      assert.ok(!hlsSeenResponseText.includes("/v7/ad001.ts"), "XHR responseText must strip /v7/ ads");
      assert.ok(!hlsSeenResponse.includes("/v7/ad001.ts"), "XHR response must strip /v7/ ads");
      assert.ok(hlsSeenResponseText.includes("convertv7/seg_0.ts"), "Movie segments must remain");
      assert.ok(statsLog.some((s) => s.category === "midroll"), "midroll stat must fire");
    }

    // Behavioral Test 2: fetch .m3u8 hook
    {
      const res = await sandboxWindow.fetch(
        "https://s4.phim1280.tv/20240903/kyW8tnvO/2000kb/hls/fetch-test.m3u8"
      );
      const body = await res.text();
      assert.ok(!body.includes("/v7/ad001.ts"), "fetch response must strip /v7/ ads");
      assert.ok(body.includes("convertv7/seg_59.ts"), "fetch response must preserve movie segments");
    }

    // Behavioral Test 3: Delayed SSR Hydration TVC bypass (<350ms, not 3,000ms)
    {
      const t0 = Date.now();
      const video = new HTMLVideoElement();
      tvcContainer = new HTMLElement("DIV");
      tvcContainer.children.push(video);
      observerCb?.([]);

      // Simulate React hydrating <video onEnded={...}> 180ms after initial SSR HTML
      let unmountedAt = null;
      await new Promise((resolve) => {
        setTimeout(() => {
          video.addEventListener("ended", () => {
            video.isConnected = false;
            tvcContainer = null;
            unmountedAt = Date.now();
            resolve();
          });
        }, 180);
        setTimeout(() => resolve(), 500);
      });

      assert.notEqual(unmountedAt, null, "Delayed-hydrated TVC video must be ended & unmounted");
      const elapsed = unmountedAt - t0;
      assert.ok(elapsed < 350, `Expected TVC bypass under 350ms, took ${elapsed}ms`);
      assert.ok(statsLog.some((s) => s.category === "tvc"), "tvc stat must fire");
    }

    // Behavioral Test 4: Popunder guards & window.open block
    {
      assert.equal(documentElement.getAttribute("data-popunder-exempt"), "true");
      assert.ok(Boolean(localStorage.getItem("chophim:popunder-last-shown")));
      const opened = sandboxWindow.open("https://tinyurl.com/2wrb84c7", "_blank");
      assert.equal(opened, null, "Ad redirect window.open must return null");
      assert.ok(statsLog.some((s) => s.category === "popups"), "popups stat must fire");
    }

    // Behavioral Test 5: Skip Intro control bar mount, click (+90s), inline edit (1:25 -> 85s), and S shortcut
    {
      playerLeftGroup = new HTMLElement("DIV");
      const seekGroup = new HTMLElement("DIV");
      const forwardBtn = new HTMLElement("BUTTON");
      forwardBtn.setAttribute("aria-label", "Tua toi 10 giay");
      seekGroup.appendChild(forwardBtn);
      const volumeTimeGroup = new HTMLElement("DIV");
      playerLeftGroup.appendChild(seekGroup);
      playerLeftGroup.appendChild(volumeTimeGroup);

      mainVideo = new HTMLVideoElement();
      mainVideo.duration = 1424;
      mainVideo.currentTime = 10;

      // Trigger scan via settings update (avoids waiting for rAF)
      sandboxWindow.dispatchEvent(
        new CustomEvent("cpab:settings-updated", {
          detail: {
            enabled: true,
            blockMidroll: true,
            blockTvc: true,
            blockPopups: true,
            blockBanners: true,
            skipIntroEnabled: true,
            skipIntroDefaultSeconds: 90,
            skipIntroPerSeries: {},
          },
        })
      );

      const wrap = playerLeftGroup.querySelector(".cpab-skip-intro-wrap");
      assert.ok(wrap, "Skip Intro control must mount inside player leftGroup");
      assert.equal(
        playerLeftGroup.children[1],
        wrap,
        "Skip Intro control must mount immediately after seekGroup, BEFORE volumeTimeGroup"
      );
      const skipBtn = wrap.querySelector(".cpab-skip-btn");
      assert.equal(skipBtn.textContent, "Skip +1:30");
      assert.equal(skipBtn.getAttribute("data-short-label"), "+1:30");

      // Spy on skipBtn.textContent writes to confirm 0 redundant TextNode thrashing on identical updates
      let textWrites = 0;
      let storedText = skipBtn.textContent;
      Object.defineProperty(skipBtn, "textContent", {
        configurable: true,
        get: () => storedText,
        set: (v) => {
          textWrites += 1;
          storedText = v;
        },
      });
      sandboxWindow.dispatchEvent(
        new CustomEvent("cpab:settings-updated", {
          detail: {
            enabled: true,
            blockMidroll: true,
            blockTvc: true,
            blockPopups: true,
            blockBanners: true,
            skipIntroEnabled: true,
            skipIntroDefaultSeconds: 90,
            skipIntroPerSeries: {},
          },
        })
      );
      assert.equal(textWrites, 0, "Identical settings update must perform 0 redundant textContent writes");

      // Click Skip button -> +90s (10 -> 100)
      skipBtn.dispatchEvent({
        type: "click",
        preventDefault() {},
        stopPropagation() {},
      });
      assert.equal(mainVideo.currentTime, 100, "Clicking Skip must advance +90s");

      // Edit duration via inline form with mm:ss ("1:25" -> 85s)
      const input = wrap.querySelector(".cpab-skip-input");
      const form = wrap.querySelector(".cpab-skip-form");
      input.value = "1:25";
      form.dispatchEvent({
        type: "submit",
        preventDefault() {},
        stopPropagation() {},
      });

      assert.equal(skipBtn.textContent, "Skip +1:25", "Button label must update to +1:25");
      assert.equal(skipBtn.getAttribute("data-short-label"), "+1:25", "Short label must update to +1:25");
      assert.ok(
        skipUpdates.some(
          (u) => u.slug === "naruto-shippuden" && u.seconds === 85 && u.setAsDefault === false
        ),
        "Must emit cpab:update-skip-intro for current series slug"
      );

      // Press 'S' shortcut -> +85s (100 -> 185)
      let prevented = false;
      document.dispatchEvent({
        type: "keydown",
        key: "s",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        target: documentElement,
        preventDefault() {
          prevented = true;
        },
      });
      assert.equal(prevented, true, "S key should preventDefault when skipping");
      assert.equal(mainVideo.currentTime, 185, "S shortcut must advance by per-series 85s");

      // Pressing 'S' while focused in an <input> must NOT skip
      const textInput = new HTMLElement("INPUT");
      document.dispatchEvent({
        type: "keydown",
        key: "S",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        target: textInput,
        preventDefault() {},
      });
      assert.equal(mainVideo.currentTime, 185, "S inside INPUT must not skip video");
    }
  } finally {
    for (const id of intervals) clearInterval(id);
  }
}

await runBehavioralTests();
console.log("ALL CHECKS PASSED");
