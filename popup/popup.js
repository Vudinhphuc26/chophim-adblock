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

const els = {
  subtitle: document.getElementById("status-subtitle"),
  toggleEnabled: document.getElementById("toggle-enabled"),
  toggleMidroll: document.getElementById("toggle-midroll"),
  toggleTvc: document.getElementById("toggle-tvc"),
  togglePopups: document.getElementById("toggle-popups"),
  toggleBanners: document.getElementById("toggle-banners"),
  toggleSkipIntro: document.getElementById("toggle-skip-intro"),
  skipContext: document.getElementById("skip-context"),
  skipForm: document.getElementById("skip-form"),
  inputSkipSeconds: document.getElementById("input-skip-seconds"),
  btnSaveSkip: document.getElementById("btn-save-skip"),
  presetChips: Array.from(document.querySelectorAll("[data-skip-preset]")),
  primaryDomain: document.getElementById("primary-domain"),
  syncMeta: document.getElementById("sync-meta"),
  btnSyncDomain: document.getElementById("btn-sync-domain"),
  btnOpenChophim: document.getElementById("btn-open-chophim"),
  btnAddCurrentDomain: document.getElementById("btn-add-current-domain"),
  btnResetStats: document.getElementById("btn-reset-stats"),
  statMidroll: document.getElementById("stat-midroll"),
  statSavedTime: document.getElementById("stat-saved-time"),
  statTvc: document.getElementById("stat-tvc"),
  statTabCount: document.getElementById("stat-tab-count"),
  statOther: document.getElementById("stat-other"),
  currentVersion: document.getElementById("current-version"),
  btnCheckUpdate: document.getElementById("btn-check-update"),
  updateResult: document.getElementById("update-result"),
  updateStatus: document.getElementById("update-status"),
  btnDownloadUpdate: document.getElementById("btn-download-update"),
};

let currentTabInfo = null;
let latestUpdateUrl = "";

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
    return clampSkipSeconds(Number(mmss[1]) * 60 + Number(mmss[2]));
  }
  if (!/^\d+$/.test(trimmed)) return null;
  return clampSkipSeconds(Number(trimmed));
}

function formatSavedSeconds(totalSeconds) {
  const sec = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (sec < 60) return `Tiết kiệm ${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `Tiết kiệm ${mins}m ${rem}s` : `Tiết kiệm ${mins}m`;
}

function renderState(state, tabCount = 0) {
  const settings = { ...DEFAULT_SETTINGS, ...(state.settings || {}) };
  const stats = state.stats || {};

  els.toggleEnabled.checked = Boolean(settings.enabled);
  els.toggleMidroll.checked = Boolean(settings.blockMidroll);
  els.toggleTvc.checked = Boolean(settings.blockTvc);
  els.togglePopups.checked = Boolean(settings.blockPopups);
  els.toggleBanners.checked = Boolean(settings.blockBanners);
  els.toggleSkipIntro.checked = settings.skipIntroEnabled !== false;

  const subToggles = [
    els.toggleMidroll,
    els.toggleTvc,
    els.togglePopups,
    els.toggleBanners,
  ];
  for (const input of subToggles) {
    input.disabled = !settings.enabled;
  }

  els.subtitle.textContent = settings.enabled
    ? "Đang bảo vệ mượt mà"
    : "Đã tạm tắt chặn quảng cáo";
  els.subtitle.dataset.paused = String(!settings.enabled);

  els.primaryDomain.textContent = state.primaryDomain || "chophim.fit";
  const domainsList = Array.isArray(state.activeDomains) ? state.activeDomains : [];
  els.syncMeta.textContent =
    domainsList.length > 0
      ? `Đang bảo vệ: ${domainsList.join(", ")}`
      : "Chưa có tên miền nào";

  const slug = currentTabInfo?.movieSlug || "";
  const perSeries = settings.skipIntroPerSeries || {};
  const activeSkipSec =
    slug && slug in perSeries
      ? clampSkipSeconds(perSeries[slug], 90)
      : clampSkipSeconds(settings.skipIntroDefaultSeconds, 90);

  els.skipContext.textContent = slug
    ? `Đang chỉnh riêng cho: ${slug}`
    : "Mặc định cho mọi phim";

  if (document.activeElement !== els.inputSkipSeconds) {
    els.inputSkipSeconds.value = String(activeSkipSec);
  }
  const skipEnabled = settings.skipIntroEnabled !== false;
  els.inputSkipSeconds.disabled = !skipEnabled;
  els.btnSaveSkip.disabled = !skipEnabled;
  for (const chip of els.presetChips) {
    const val = Number(chip.getAttribute("data-skip-preset"));
    chip.dataset.active = String(val === activeSkipSec);
    chip.disabled = !skipEnabled;
  }

  els.statMidroll.textContent = String(stats.midrollCount || 0);
  els.statSavedTime.textContent = formatSavedSeconds(stats.midrollSeconds || 0);
  els.statTvc.textContent = String(stats.tvcCount || 0);
  els.statTabCount.textContent = `Tab này: ${tabCount}`;
  els.statOther.textContent = String(
    (stats.popupsCount || 0) + (stats.bannersCount || 0)
  );

  updateCurrentDomainButton(domainsList);
}

function updateCurrentDomainButton(activeDomains) {
  if (!currentTabInfo?.hostname) {
    els.btnAddCurrentDomain.hidden = true;
    return;
  }
  const host = currentTabInfo.hostname;
  const alreadyCovered =
    host === "u.gy" ||
    activeDomains.some((d) => host === d || host.endsWith(`.${d}`));
  if (alreadyCovered) {
    els.btnAddCurrentDomain.hidden = true;
  } else {
    els.btnAddCurrentDomain.hidden = false;
    els.btnAddCurrentDomain.textContent = `Kích hoạt cho trang hiện tại (${host})`;
  }
}

async function loadInitialState() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url && /^https?:\/\//i.test(tab.url)) {
    try {
      const parsed = new URL(tab.url);
      const slugMatch = /^\/(?:xem|phim)\/([^/?#]+)/i.exec(parsed.pathname || "");
      currentTabInfo = {
        id: tab.id,
        hostname: parsed.hostname.replace(/^www\./i, "").toLowerCase(),
        movieSlug: slugMatch ? decodeURIComponent(slugMatch[1]) : "",
      };
    } catch {
      currentTabInfo = null;
    }
  }

  const state = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
  let tabCount = 0;
  if (typeof tab?.id === "number") {
    const res = await chrome.runtime.sendMessage({
      type: "GET_TAB_COUNT",
      tabId: tab.id,
    });
    tabCount = res?.count || 0;
  }
  if (state?.ok) {
    renderState(state, tabCount);
  }
}

async function saveSettingsFromInputs() {
  const stored = await chrome.storage.local.get("settings");
  const prev = { ...DEFAULT_SETTINGS, ...(stored?.settings || {}) };
  const settings = {
    ...prev,
    enabled: els.toggleEnabled.checked,
    blockMidroll: els.toggleMidroll.checked,
    blockTvc: els.toggleTvc.checked,
    blockPopups: els.togglePopups.checked,
    blockBanners: els.toggleBanners.checked,
    skipIntroEnabled: els.toggleSkipIntro.checked,
  };
  await chrome.storage.local.set({ settings });
  const state = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
  if (state?.ok) {
    renderState(state);
  }
}

async function saveSkipDuration(seconds) {
  const slug = currentTabInfo?.movieSlug || "";
  const state = await chrome.runtime.sendMessage({
    type: "SET_SKIP_INTRO",
    payload: {
      slug,
      seconds,
      setAsDefault: !slug,
    },
  });
  if (state?.ok) {
    renderState(state);
  }
}

function attachListeners() {
  const toggles = [
    els.toggleEnabled,
    els.toggleMidroll,
    els.toggleTvc,
    els.togglePopups,
    els.toggleBanners,
    els.toggleSkipIntro,
  ];
  for (const toggle of toggles) {
    toggle.addEventListener("change", async () => {
      await saveSettingsFromInputs();
    });
  }

  for (const chip of els.presetChips) {
    chip.addEventListener("click", async () => {
      const val = Number(chip.getAttribute("data-skip-preset"));
      if (Number.isFinite(val)) {
        await saveSkipDuration(val);
      }
    });
  }

  els.skipForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const parsed = parseSkipSeconds(els.inputSkipSeconds.value);
    if (parsed !== null) {
      await saveSkipDuration(parsed);
    }
  });

  els.btnSyncDomain.addEventListener("click", async () => {
    els.btnSyncDomain.disabled = true;
    els.btnSyncDomain.dataset.spinning = "true";
    try {
      const state = await chrome.runtime.sendMessage({ type: "SYNC_DOMAIN" });
      if (state) renderState(state);
    } finally {
      els.btnSyncDomain.disabled = false;
      delete els.btnSyncDomain.dataset.spinning;
    }
  });

  els.btnOpenChophim.addEventListener("click", async () => {
    await chrome.tabs.create({ url: "https://u.gy/chophim" });
    window.close();
  });

  els.btnAddCurrentDomain.addEventListener("click", async () => {
    if (!currentTabInfo?.hostname) return;
    const state = await chrome.runtime.sendMessage({
      type: "ADD_DOMAIN",
      domain: currentTabInfo.hostname,
      tabId: currentTabInfo.id,
    });
    if (state?.ok) {
      renderState(state);
    }
  });

  els.btnResetStats.addEventListener("click", async () => {
    const state = await chrome.runtime.sendMessage({ type: "RESET_STATS" });
    if (state?.ok) {
      renderState(state, 0);
    }
  });

  els.btnCheckUpdate.addEventListener("click", async () => {
    els.btnCheckUpdate.disabled = true;
    els.btnCheckUpdate.textContent = "Đang kiểm tra...";
    els.updateResult.hidden = false;
    els.btnDownloadUpdate.hidden = true;
    els.updateStatus.dataset.hasUpdate = "false";
    els.updateStatus.textContent = "Đang kiểm tra phiên bản trên GitHub...";

    try {
      const res = await chrome.runtime.sendMessage({ type: "CHECK_UPDATE" });
      if (!res?.ok) {
        els.updateStatus.textContent = `Không thể kiểm tra cập nhật (${res?.error || "lỗi mạng"}).`;
        return;
      }
      if (res.hasUpdate) {
        latestUpdateUrl = res.downloadUrl || res.releaseUrl;
        els.updateStatus.dataset.hasUpdate = "true";
        els.updateStatus.textContent = `Có bản mới v${res.latestVersion} (hiện tại v${res.currentVersion}). Tải về, giải nén đè thư mục cũ rồi bấm Reload (↻).`;
        els.btnDownloadUpdate.textContent = `Tải bản v${res.latestVersion} (.zip)`;
        els.btnDownloadUpdate.hidden = false;
      } else {
        els.updateStatus.textContent = `Bạn đang dùng bản mới nhất (v${res.currentVersion}).`;
      }
    } finally {
      els.btnCheckUpdate.disabled = false;
      els.btnCheckUpdate.textContent = "Kiểm tra cập nhật";
    }
  });

  els.btnDownloadUpdate.addEventListener("click", async () => {
    if (!latestUpdateUrl) return;
    await chrome.tabs.create({ url: latestUpdateUrl });
    window.close();
  });

  chrome.storage.onChanged.addListener(async (changes, areaName) => {
    if (areaName !== "local") return;
    if (changes.stats || changes.settings || changes.activeDomains || changes.primaryDomain) {
      const state = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
      if (state?.ok) {
        renderState(state);
      }
    }
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  const version = chrome.runtime.getManifest()?.version;
  if (version && els.currentVersion) {
    els.currentVersion.textContent = `v${version}`;
  }
  attachListeners();
  await loadInitialState();
});
