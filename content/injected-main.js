(() => {
  if (window.__CPAB_MAIN_ACTIVE__) return;
  window.__CPAB_MAIN_ACTIVE__ = true;

  const SETTINGS_KEY = "cpab:settings";
  const DEFAULT_SETTINGS = {
    enabled: true,
    blockMidroll: true,
    blockTvc: true,
    blockPopups: true,
    blockBanners: true,
    skipIntroEnabled: true,
    skipIntroDefaultSeconds: 90,
    skipIntroPerSeries: {},
  };

  let settings = loadSettings();

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
      }
    } catch {
      // Ignore storage access errors
    }
    return { ...DEFAULT_SETTINGS };
  }

  // --- HLS (.m3u8) Ad Stripper ---
  const DISCONTINUITY_TAG = "#EXT-X-DISCONTINUITY";
  const ENDLIST_TAG = "#EXT-X-ENDLIST";
  const KEY_NONE_RE = /^#EXT-X-KEY:(?:[^,]*,)*METHOD=NONE(?:,|$)/i;
  const KEY_METHOD_RE = /^#EXT-X-KEY:(?:[^,]*,)*METHOD=([^,\s]+)/i;
  const EXTINF_RE = /^#EXTINF:([0-9]+(?:\.[0-9]+)?)/i;
  const KK_AD_URI_RE = /(?:^|https?:\/\/[^/]+)\/v\d+\//i;
  const EXPLICIT_AD_TOKEN_RE = /\/(?:adjump|ad_ts|ads_hls|qc_hls|preroll|midroll)\//i;

  function getSegmentOrigin(uri, playlistUrl = "") {
    const trimmed = uri.trim();
    if (!trimmed) return "";
    try {
      if (playlistUrl && /^https?:\/\//i.test(playlistUrl)) {
        return new URL(trimmed, playlistUrl).origin;
      }
      if (/^https?:\/\//i.test(trimmed)) {
        return new URL(trimmed).origin;
      }
    } catch {
      // Fallback below
    }
    return "";
  }

  function getRootHost(origin) {
    if (!origin) return "";
    try {
      const host = new URL(origin).hostname.toLowerCase();
      const parts = host.split(".");
      return parts.length >= 2 ? parts.slice(-2).join(".") : host;
    } catch {
      return "";
    }
  }

  function parseSegments(lines, playlistUrl) {
    const segments = [];
    let currentKeyMethod = "NONE";
    let pendingDuration = 0;
    let totalDuration = 0;
    let encryptedDuration = 0;
    const originCounts = new Map();

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;

      if (trimmed.startsWith("#")) {
        const keyMatch = KEY_METHOD_RE.exec(trimmed);
        if (keyMatch) currentKeyMethod = keyMatch[1].toUpperCase();
        const extinfMatch = EXTINF_RE.exec(trimmed);
        if (extinfMatch) pendingDuration = Number.parseFloat(extinfMatch[1]) || 0;
        continue;
      }

      const dur = pendingDuration;
      pendingDuration = 0;
      const segOrigin = getSegmentOrigin(trimmed, playlistUrl);
      segments.push({ lineIndex: i, uri: trimmed, duration: dur, keyMethod: currentKeyMethod, origin: segOrigin });
      totalDuration += dur;
      if (currentKeyMethod !== "NONE") encryptedDuration += dur;
      if (segOrigin) originCounts.set(segOrigin, (originCounts.get(segOrigin) || 0) + 1);
    }

    let dominantOrigin = null;
    if (segments.length >= 20) {
      let topOrigin = null;
      let topCount = 0;
      for (const [orig, count] of originCounts.entries()) {
        if (count > topCount) {
          topOrigin = orig;
          topCount = count;
        }
      }
      if (topOrigin && topCount / segments.length >= 0.75) {
        dominantOrigin = topOrigin;
      }
    }

    return {
      segments,
      totalDuration,
      hasEncryptedMain: totalDuration > 0 && encryptedDuration >= totalDuration * 0.5,
      dominantOrigin,
    };
  }

  function buildCandidateBlocks(lines) {
    const discIndices = [];
    let endListIdx = -1;
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (trimmed === DISCONTINUITY_TAG) discIndices.push(i);
      else if (trimmed === ENDLIST_TAG && endListIdx === -1) endListIdx = i;
    }

    const blocks = [];
    for (let k = 0; k < discIndices.length - 1; k++) {
      blocks.push({ startIdx: discIndices[k], endIdx: discIndices[k + 1] });
    }
    if (discIndices.length > 0 && endListIdx > discIndices[discIndices.length - 1]) {
      blocks.push({ startIdx: discIndices[discIndices.length - 1], endIdx: endListIdx });
    }
    return blocks;
  }

  function shouldStripBlock(lines, startIdx, endIdx, meta, playlistUrl) {
    let hasMethodNoneTag = false;
    let hasKkAdUri = false;
    let segCount = 0;
    let blockDuration = 0;
    let pendingDur = 0;
    let allForeignOrigin = true;
    let allExplicitAdToken = true;

    for (let i = startIdx + 1; i < endIdx; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;

      if (trimmed.startsWith("#")) {
        if (KEY_NONE_RE.test(trimmed)) hasMethodNoneTag = true;
        const extinfMatch = EXTINF_RE.exec(trimmed);
        if (extinfMatch) pendingDur = Number.parseFloat(extinfMatch[1]) || 0;
        continue;
      }

      segCount += 1;
      blockDuration += pendingDur;
      pendingDur = 0;

      if (KK_AD_URI_RE.test(trimmed)) hasKkAdUri = true;
      if (!EXPLICIT_AD_TOKEN_RE.test(trimmed)) allExplicitAdToken = false;
      if (
        !meta.dominantOrigin ||
        getRootHost(getSegmentOrigin(trimmed, playlistUrl)) === getRootHost(meta.dominantOrigin)
      ) {
        allForeignOrigin = false;
      }
    }

    if (segCount === 0) return { match: false, duration: 0 };
    if (hasMethodNoneTag && hasKkAdUri) return { match: true, duration: blockDuration };

    const passesDurationBounds =
      meta.totalDuration >= 180 &&
      blockDuration > 1 &&
      blockDuration <= 90 &&
      blockDuration < meta.totalDuration * 0.2;

    if (passesDurationBounds) {
      if (
        (meta.dominantOrigin && allForeignOrigin) ||
        (meta.hasEncryptedMain && hasMethodNoneTag) ||
        allExplicitAdToken
      ) {
        return { match: true, duration: blockDuration };
      }
    }

    return { match: false, duration: 0 };
  }

  function stripHlsAds(playlistText, playlistUrl = "") {
    if (
      typeof playlistText !== "string" ||
      !playlistText.includes("#EXTM3U") ||
      !playlistText.includes("#EXTINF:") ||
      playlistText.includes("#EXT-X-STREAM-INF")
    ) {
      return { text: playlistText, removedBlocks: 0, removedSeconds: 0 };
    }

    const eol = playlistText.includes("\r\n") ? "\r\n" : "\n";
    const lines = playlistText.split(/\r?\n/);
    const meta = parseSegments(lines, playlistUrl);
    const candidateBlocks = buildCandidateBlocks(lines);
    if (candidateBlocks.length === 0) {
      return { text: playlistText, removedBlocks: 0, removedSeconds: 0 };
    }

    const firstSegLineIdx = meta.segments.length > 0 ? meta.segments[0].lineIndex : Infinity;
    const removeIndices = new Set();
    let removedBlocks = 0;
    let removedSeconds = 0;

    for (const { startIdx, endIdx } of candidateBlocks) {
      const verdict = shouldStripBlock(lines, startIdx, endIdx, meta, playlistUrl);
      if (!verdict.match) continue;

      removedBlocks += 1;
      removedSeconds += verdict.duration;

      const isLeadingPreroll = firstSegLineIdx > startIdx && firstSegLineIdx < endIdx;
      const inclusiveEnd =
        isLeadingPreroll && lines[endIdx].trim() === DISCONTINUITY_TAG ? endIdx : endIdx - 1;
      for (let idx = startIdx; idx <= inclusiveEnd; idx++) {
        removeIndices.add(idx);
      }
    }

    if (removedBlocks === 0) {
      return { text: playlistText, removedBlocks: 0, removedSeconds: 0 };
    }

    const filtered = [];
    for (let i = 0; i < lines.length; i++) {
      if (removeIndices.has(i)) continue;
      const trimmed = lines[i].trim();
      if (
        trimmed === DISCONTINUITY_TAG &&
        filtered.length > 0 &&
        filtered[filtered.length - 1].trim() === DISCONTINUITY_TAG
      ) {
        continue;
      }
      filtered.push(lines[i]);
    }

    const cleaned = [];
    for (let i = 0; i < filtered.length; i++) {
      const trimmed = filtered[i].trim();
      const nextTrimmed = i + 1 < filtered.length ? filtered[i + 1].trim() : "";
      if (trimmed === DISCONTINUITY_TAG && nextTrimmed === ENDLIST_TAG) continue;
      cleaned.push(filtered[i]);
    }

    return {
      text: cleaned.join(eol),
      removedBlocks,
      removedSeconds: Math.round(removedSeconds * 10) / 10,
    };
  }

  // --- Stats & Deduplication ---
  const reportedPlaylists = new Set();
  const seenTvcNodes = new WeakSet();
  const activeTvcTimers = new WeakSet();
  const seenBannerNodes = new WeakSet();
  const seenPopupNodes = new WeakSet();
  const skippedOverlayButtons = new WeakSet();

  function emitStat(category, count = 1, seconds = 0) {
    window.dispatchEvent(
      new CustomEvent("cpab:stat", { detail: { category, count, seconds } })
    );
  }

  function reportMidrollOnce(url, blocks, seconds) {
    const key = `${url || "inline"}:${blocks}:${seconds}`;
    if (reportedPlaylists.has(key)) return;
    reportedPlaylists.add(key);
    emitStat("midroll", blocks, seconds);
  }

  // --- XHR & Fetch Interception for .m3u8 ---
  const xhrMeta = new WeakMap();
  const hookedXhrs = new WeakSet();
  const origOpen = XMLHttpRequest.prototype.open;
  const origResponseTextDesc = Object.getOwnPropertyDescriptor(
    XMLHttpRequest.prototype,
    "responseText"
  );

  XMLHttpRequest.prototype.open = function cpabOpen(method, url) {
    xhrMeta.set(this, { url: typeof url === "string" ? url : String(url || "") });

    if (!hookedXhrs.has(this)) {
      hookedXhrs.add(this);
      this.addEventListener("readystatechange", () => {
        if (this.readyState !== 4 || this.status < 200 || this.status >= 300) return;
        if (!settings.enabled || !settings.blockMidroll) return;
        if (this.responseType !== "" && this.responseType !== "text") return;

        let rawText = "";
        try {
          rawText = origResponseTextDesc?.get ? origResponseTextDesc.get.call(this) : this.responseText;
        } catch {
          return;
        }
        if (typeof rawText !== "string" || !rawText.includes("#EXTM3U") || !rawText.includes("#EXTINF:")) {
          return;
        }

        const meta = xhrMeta.get(this);
        const result = stripHlsAds(rawText, meta?.url || "");
        if (result.removedBlocks > 0) {
          try {
            Object.defineProperty(this, "responseText", {
              configurable: true,
              get: () => result.text,
            });
            Object.defineProperty(this, "response", {
              configurable: true,
              get: () => result.text,
            });
            reportMidrollOnce(meta?.url, result.removedBlocks, result.removedSeconds);
          } catch {
            // Ignore non-configurable edge cases
          }
        }
      });
    }

    return origOpen.apply(this, arguments);
  };

  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = async function cpabFetch(input, init) {
      const response = await origFetch.apply(this, arguments);
      if (!settings.enabled || !settings.blockMidroll || !response || !response.ok) {
        return response;
      }

      const reqUrl =
        typeof input === "string"
          ? input
          : input && typeof input.url === "string"
            ? input.url
            : response.url || "";
      const contentType = (response.headers?.get("content-type") || "").toLowerCase();
      const looksLikePlaylist =
        reqUrl.toLowerCase().includes(".m3u8") ||
        contentType.includes("mpegurl") ||
        contentType.includes("x-mpegurl");

      if (!looksLikePlaylist) {
        return response;
      }

      try {
        const cloned = response.clone();
        const text = await cloned.text();
        if (!text.includes("#EXTM3U") || !text.includes("#EXTINF:")) {
          return response;
        }

        const result = stripHlsAds(text, reqUrl);
        if (result.removedBlocks > 0) {
          reportMidrollOnce(reqUrl, result.removedBlocks, result.removedSeconds);
          return new Response(result.text, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        }
      } catch {
        // Return original response if reading fails
      }
      return response;
    };
  }

  // --- Popunder, Sequential Popup & Banner Storage Guards ---
  const AD_REDIRECT_HOST_RE =
    /(?:^|\.)(tinyurl\.com|bit\.ly|fabet\.forsale|789b668\.me|zo88chinhhang\.club|linkroyal\.workers\.dev|hpasoj\.cc|khuyenmaitic88\.space|thlink\.pages\.dev)$/i;
  let appliedBannerGuard = false;

  function applyGuards() {
    const root = document.documentElement;
    if (settings.enabled && settings.blockPopups) {
      try {
        localStorage.setItem("chophim:popunder-last-shown", String(Date.now()));
        localStorage.setItem(
          "chophim:popup-ad-dismissed-until",
          String(Date.now() + 7 * 86400000)
        );
        window.dispatchEvent(new Event("chophim:popup-ads-dismissed"));
      } catch {
        // Ignore storage errors
      }
      root?.setAttribute("data-popunder-exempt", "true");
    } else {
      root?.removeAttribute("data-popunder-exempt");
    }

    if (settings.enabled && settings.blockBanners) {
      try {
        localStorage.setItem(
          "chophim:banner-blocked-until",
          String(Date.now() + 7 * 86400000)
        );
        window.dispatchEvent(new Event("chophim:banner-blocked"));
        appliedBannerGuard = true;
      } catch {
        // Ignore storage errors
      }
    } else if (appliedBannerGuard) {
      try {
        localStorage.removeItem("chophim:banner-blocked-until");
        window.dispatchEvent(new Event("chophim:banner-blocked"));
        appliedBannerGuard = false;
      } catch {
        // Ignore storage errors
      }
    }
  }

  applyGuards();
  setInterval(() => {
    if (settings.enabled && settings.blockPopups) {
      try {
        localStorage.setItem("chophim:popunder-last-shown", String(Date.now()));
      } catch {
        // Ignore
      }
    }
  }, 10 * 60 * 1000);

  // Wrap window.open to stop popunder & ad redirects
  const origWindowOpen = window.open;
  window.open = function cpabWindowOpen(url, target, features) {
    if (settings.enabled && settings.blockPopups) {
      try {
        const parsed = new URL(String(url || ""), location.href);
        const isAdHost = AD_REDIRECT_HOST_RE.test(parsed.hostname);
        const isSelfPopunder =
          parsed.origin === location.origin &&
          (parsed.href === location.href || parsed.searchParams.get("tvc") === "1");
        if (isAdHost || isSelfPopunder || !url) {
          emitStat("popups", 1, 0);
          return null;
        }
      } catch {
        emitStat("popups", 1, 0);
        return null;
      }
    }
    return origWindowOpen.apply(this, arguments);
  };

  // Capture-phase click blocker for TVC overlay & sponsored links
  document.addEventListener(
    "click",
    (event) => {
      if (!settings.enabled) return;
      const target = event.target;
      if (!(target instanceof Element)) return;

      if (settings.blockTvc && target.closest('[aria-label="Tiếp tục xem trong tab mới"]')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      if (
        settings.blockBanners &&
        target.closest('a[rel~="sponsored"][aria-label^="Mo quang cao "]')
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );

  // --- DOM Observers: Instant TVC End, Popup/Banner Stats, Mid-roll Auto-Skip Fallback ---
  function bypassTvcIfPresent() {
    if (!settings.enabled || !settings.blockTvc) return;
    const tvcWrapper = document.querySelector('[aria-label="Tiếp tục xem trong tab mới"]');
    const tvcButton = document.querySelector(
      'button[aria-label="Tắt tiếng TVC"], button[aria-label="Bật tiếng TVC"]'
    );
    const container = tvcWrapper || tvcButton?.closest("div.relative") || null;
    if (!container) return;

    const video = container.querySelector("video") || tvcWrapper?.querySelector("video");
    if (video && !activeTvcTimers.has(video)) {
      activeTvcTimers.add(video);

      const triggerEnded = () => {
        video.muted = true;
        if (!video.paused) {
          try {
            video.pause();
          } catch {
            // Ignore
          }
        }
        video.dispatchEvent(new Event("ended"));
      };

      triggerEnded();

      let attempts = 0;
      const timerId = setInterval(() => {
        attempts += 1;
        if (
          !video.isConnected ||
          !settings.enabled ||
          !settings.blockTvc ||
          attempts >= 60
        ) {
          clearInterval(timerId);
          return;
        }
        triggerEnded();
      }, 60);
    }

    if (!seenTvcNodes.has(container)) {
      seenTvcNodes.add(container);
      emitStat("tvc", 1, 0);
    }
  }

  // --- Skip Intro Control Bar Button, Per-Series Duration & Shortcut (S) ---
  const SKIP_PRESETS = [60, 85, 90, 120];

  function clampSkipSeconds(value, fallback = 90) {
    const num = Math.round(Number(value));
    if (!Number.isFinite(num)) return fallback;
    return Math.min(600, Math.max(5, num));
  }

  function parseSkipSeconds(raw) {
    if (typeof raw === "number") return clampSkipSeconds(raw);
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim().toLowerCase().replace(/s$/, "");
    if (!trimmed) return null;
    const mmss = /^(\d{1,2}):([0-5]?\d)$/.exec(trimmed);
    if (mmss) {
      const total = Number(mmss[1]) * 60 + Number(mmss[2]);
      return clampSkipSeconds(total);
    }
    if (!/^\d+$/.test(trimmed)) return null;
    return clampSkipSeconds(Number(trimmed));
  }

  function formatSkipLabel(seconds) {
    const sec = clampSkipSeconds(seconds, 90);
    if (sec >= 60) {
      const mins = Math.floor(sec / 60);
      const rem = sec % 60;
      return `${mins}:${String(rem).padStart(2, "0")}`;
    }
    return `${sec}s`;
  }

  function getCurrentMovieSlug() {
    const match = /^\/(?:xem|phim)\/([^/?#]+)/i.exec(location.pathname || "");
    return match ? decodeURIComponent(match[1]) : "";
  }

  function getActiveSkipSeconds() {
    const slug = getCurrentMovieSlug();
    const perSeries = settings.skipIntroPerSeries;
    if (slug && perSeries && typeof perSeries === "object" && slug in perSeries) {
      return clampSkipSeconds(perSeries[slug], 90);
    }
    return clampSkipSeconds(settings.skipIntroDefaultSeconds, 90);
  }

  function persistSkipIntroSeconds(seconds) {
    const clamped = clampSkipSeconds(seconds, 90);
    const slug = getCurrentMovieSlug();
    const nextPerSeries = { ...(settings.skipIntroPerSeries || {}) };
    if (slug) {
      nextPerSeries[slug] = clamped;
    } else {
      settings.skipIntroDefaultSeconds = clamped;
    }
    settings = {
      ...settings,
      skipIntroDefaultSeconds: slug ? settings.skipIntroDefaultSeconds : clamped,
      skipIntroPerSeries: nextPerSeries,
    };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Ignore storage errors
    }
    window.dispatchEvent(
      new CustomEvent("cpab:update-skip-intro", {
        detail: { slug, seconds: clamped, setAsDefault: !slug },
      })
    );
    updateSkipIntroUi();
  }

  function isMainVideoCandidate(v) {
    if (!(v instanceof HTMLVideoElement)) return false;
    if (v.closest('[aria-label="Tiếp tục xem trong tab mới"]')) return false;
    if (v.style?.left === "-9999px") return false;
    return true;
  }

  function findMainVideo() {
    const wrap = document.querySelector(".cpab-skip-intro-wrap");
    let ancestor = wrap?.parentElement || null;
    while (ancestor) {
      const vids = ancestor.querySelectorAll ? ancestor.querySelectorAll("video") : [];
      for (const v of vids) {
        if (isMainVideoCandidate(v) && Number.isFinite(v.duration) && v.duration > 0) {
          return v;
        }
      }
      ancestor = ancestor.parentElement || null;
    }

    const videos = document.querySelectorAll("video");
    let fallback = null;
    for (const v of videos) {
      if (!isMainVideoCandidate(v)) continue;
      if (Number.isFinite(v.duration) && v.duration > 0) return v;
      if (!fallback) fallback = v;
    }
    return fallback;
  }

  function performSkipIntro() {
    if (settings.skipIntroEnabled === false) return false;
    const video = findMainVideo();
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return false;
    const skipSec = getActiveSkipSeconds();
    video.currentTime = Math.min(
      video.currentTime + skipSec,
      Math.max(0, video.duration - 0.5)
    );
    video.dispatchEvent(new Event("timeupdate"));
    return true;
  }

  function positionSkipPopover(wrap, popover) {
    if (!wrap || !popover || typeof wrap.getBoundingClientRect !== "function") return;
    const rect = wrap.getBoundingClientRect();
    const left = Math.min(
      Math.max(12, rect.left),
      Math.max(12, window.innerWidth - 236)
    );
    const bottom = Math.max(12, window.innerHeight - rect.top + 10);
    popover.style.left = `${Math.round(left)}px`;
    popover.style.bottom = `${Math.round(bottom)}px`;
  }

  function closeSkipPopover() {
    const popover = document.querySelector(".cpab-skip-popover");
    if (popover instanceof HTMLElement) {
      if (typeof popover.hidePopover === "function") {
        try {
          popover.hidePopover();
        } catch {}
      }
      popover.hidden = true;
    }
  }

  function updateSkipIntroUi() {
    const wrap = document.querySelector(".cpab-skip-intro-wrap");
    if (!wrap) return;
    const activeSec = getActiveSkipSeconds();
    const label = formatSkipLabel(activeSec);
    const shortLabel = `+${label}`;
    const nextText = `Skip +${label}`;
    const nextTitle = `Bỏ qua Intro +${label} (Phím S)`;
    const nextAria = `Bỏ qua Intro +${label}`;

    const skipBtn = wrap.querySelector(".cpab-skip-btn");
    if (skipBtn) {
      if (skipBtn.textContent !== nextText) skipBtn.textContent = nextText;
      if (skipBtn.getAttribute("data-short-label") !== shortLabel) {
        skipBtn.setAttribute("data-short-label", shortLabel);
      }
      if (skipBtn.getAttribute("title") !== nextTitle) skipBtn.setAttribute("title", nextTitle);
      if (skipBtn.getAttribute("aria-label") !== nextAria) skipBtn.setAttribute("aria-label", nextAria);
    }
    const input = wrap.querySelector(".cpab-skip-input");
    const activeSecStr = String(activeSec);
    if (input && document.activeElement !== input && input.value !== activeSecStr) {
      input.value = activeSecStr;
    }
    const presets = wrap.querySelectorAll(".cpab-skip-preset");
    for (const btn of presets) {
      const val = Number(btn.getAttribute("data-seconds"));
      const activeStr = String(val === activeSec);
      if (btn.getAttribute("data-active") !== activeStr) {
        btn.setAttribute("data-active", activeStr);
      }
    }
  }

  function stopControlEvent(event) {
    event.stopPropagation();
  }

  function buildSkipIntroControl() {
    const wrap = document.createElement("div");
    wrap.className = "cpab-skip-intro-wrap";

    const skipBtn = document.createElement("button");
    skipBtn.type = "button";
    skipBtn.className = "cpab-skip-btn";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "cpab-skip-edit-btn";
    editBtn.textContent = "✎";
    editBtn.setAttribute("aria-label", "Chỉnh thời gian Skip Intro");
    editBtn.setAttribute("title", "Chỉnh thời gian Skip Intro");

    const popover = document.createElement("div");
    popover.className = "cpab-skip-popover";
    if (typeof popover.showPopover === "function") {
      popover.setAttribute("popover", "manual");
    }
    popover.hidden = true;

    const title = document.createElement("div");
    title.className = "cpab-skip-popover-title";
    title.textContent = "Thời lượng Skip Intro";

    const presetsRow = document.createElement("div");
    presetsRow.className = "cpab-skip-presets";
    for (const sec of SKIP_PRESETS) {
      const pBtn = document.createElement("button");
      pBtn.type = "button";
      pBtn.className = "cpab-skip-preset";
      pBtn.setAttribute("data-seconds", String(sec));
      pBtn.textContent = `${sec}s`;
      pBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        persistSkipIntroSeconds(sec);
        closeSkipPopover();
      });
      presetsRow.appendChild(pBtn);
    }

    const form = document.createElement("form");
    form.className = "cpab-skip-form";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "cpab-skip-input";
    input.placeholder = "90 hoặc 1:30";
    input.setAttribute("aria-label", "Số giây hoặc mm:ss");

    const saveBtn = document.createElement("button");
    saveBtn.type = "submit";
    saveBtn.className = "cpab-skip-save";
    saveBtn.textContent = "Lưu";

    form.appendChild(input);
    form.appendChild(saveBtn);

    popover.appendChild(title);
    popover.appendChild(presetsRow);
    popover.appendChild(form);

    wrap.appendChild(skipBtn);
    wrap.appendChild(editBtn);
    wrap.appendChild(popover);

    for (const evtName of [
      "mousedown",
      "pointerdown",
      "touchstart",
      "touchend",
      "click",
      "keydown",
    ]) {
      wrap.addEventListener(evtName, stopControlEvent);
    }

    skipBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeSkipPopover();
      performSkipIntro();
    });

    editBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const willOpen = popover.hidden;
      if (willOpen) {
        popover.hidden = false;
        positionSkipPopover(wrap, popover);
        if (typeof popover.showPopover === "function") {
          try {
            popover.showPopover();
          } catch {}
        }
        input.value = String(getActiveSkipSeconds());
        input.focus?.();
        input.select?.();
      } else {
        closeSkipPopover();
      }
    });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const parsed = parseSkipSeconds(input.value);
      if (parsed !== null) {
        persistSkipIntroSeconds(parsed);
        closeSkipPopover();
      }
    });

    return wrap;
  }

  function ensureSkipIntroButton() {
    const existing = document.querySelector(".cpab-skip-intro-wrap");
    if (settings.skipIntroEnabled === false || !location.pathname.startsWith("/xem/")) {
      if (existing) existing.remove();
      return;
    }

    const forwardBtn = document.querySelector('button[aria-label="Tua toi 10 giay"]');
    const seekGroup = forwardBtn?.parentElement;
    const leftGroup = seekGroup?.parentElement;
    if (!leftGroup) return;

    if (!leftGroup.querySelector(".cpab-skip-intro-wrap")) {
      const wrap = buildSkipIntroControl();
      if (seekGroup.nextSibling) {
        leftGroup.insertBefore(wrap, seekGroup.nextSibling);
      } else {
        leftGroup.appendChild(wrap);
      }
    }
    updateSkipIntroUi();
  }

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!target.closest(".cpab-skip-intro-wrap")) {
        closeSkipPopover();
      }
    },
    true
  );

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeSkipPopover();
      return;
    }
    if (settings.skipIntroEnabled === false) return;
    if (event.key !== "s" && event.key !== "S") return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if (!location.pathname.startsWith("/xem/")) return;

    const target = event.target;
    if (target instanceof Element) {
      const tag = target.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target.isContentEditable
      ) {
        return;
      }
    }

    if (performSkipIntro()) {
      event.preventDefault();
    }
  });

  function scanAdsAndFallbacks() {
    ensureSkipIntroButton();
    if (!settings.enabled) return;

    bypassTvcIfPresent();

    if (settings.blockPopups) {
      const popup = document.querySelector('section[aria-label="Demo popup quang cao"]');
      if (popup && !seenPopupNodes.has(popup)) {
        seenPopupNodes.add(popup);
        emitStat("popups", 1, 0);
        const closeBtn = popup.querySelector('button[aria-label="Dong popup quang cao"]');
        if (closeBtn instanceof HTMLElement) closeBtn.click();
      }
    }

    if (settings.blockBanners) {
      const bannerNodes = document.querySelectorAll(
        'section[aria-label="Quang cao"], [data-cl-spot], a[rel~="sponsored"][aria-label^="Mo quang cao "]'
      );
      let newBanners = 0;
      for (const node of bannerNodes) {
        if (!seenBannerNodes.has(node)) {
          seenBannerNodes.add(node);
          newBanners += 1;
        }
      }
      if (newBanners > 0) {
        emitStat("banners", newBanners, 0);
      }
    }

    if (settings.blockMidroll) {
      // Fallback 1: Click manual skip button if it ever appears
      const buttons = document.querySelectorAll("button");
      for (const btn of buttons) {
        if (
          !skippedOverlayButtons.has(btn) &&
          btn.textContent?.trim() === "Bỏ qua quảng cáo"
        ) {
          skippedOverlayButtons.add(btn);
          btn.click();
          emitStat("midroll", 1, 0);
        }
      }
    }
  }

  // Fallback 2: Seek past any remaining green marker if a server injects ad ranges outside .m3u8
  document.addEventListener(
    "timeupdate",
    (event) => {
      if (!settings.enabled || !settings.blockMidroll) return;
      const video = event.target;
      if (!(video instanceof HTMLVideoElement)) return;
      if (video.closest('[aria-label="Tiếp tục xem trong tab mới"]')) return;
      if (!Number.isFinite(video.duration) || video.duration <= 0) return;

      const markers = document.querySelectorAll('div[class*="bg-emerald-400"]');
      for (const marker of markers) {
        if (!(marker instanceof HTMLElement)) continue;
        const leftPct = Number.parseFloat(marker.style.left);
        const widthPct = Number.parseFloat(marker.style.width);
        if (!Number.isFinite(leftPct) || !Number.isFinite(widthPct) || widthPct <= 0) continue;

        const startSec = (leftPct / 100) * video.duration;
        const endSec = ((leftPct + widthPct) / 100) * video.duration;
        if (video.currentTime >= startSec && video.currentTime < endSec - 0.05) {
          video.currentTime = Math.min(endSec + 0.05, Math.max(0, video.duration - 0.5));
          break;
        }
      }
    },
    true
  );

  let rafPending = false;
  function scheduleScan() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      scanAdsAndFallbacks();
    });
  }

  const observer = new MutationObserver(() => {
    bypassTvcIfPresent();
    scheduleScan();
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  } else {
    document.addEventListener("DOMContentLoaded", () => {
      if (document.documentElement) {
        observer.observe(document.documentElement, { childList: true, subtree: true });
      }
      scanAdsAndFallbacks();
    });
  }

  window.addEventListener("cpab:settings-updated", (event) => {
    settings = { ...DEFAULT_SETTINGS, ...(event?.detail || {}) };
    applyGuards();
    scanAdsAndFallbacks();
  });
})();
