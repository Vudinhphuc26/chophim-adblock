const DEFAULT_SETTINGS = {
  enabled: true,
  blockMidroll: true,
  blockTvc: true,
  blockPopups: true,
  blockBanners: true,
};

const els = {
  subtitle: document.getElementById("status-subtitle"),
  toggleEnabled: document.getElementById("toggle-enabled"),
  toggleMidroll: document.getElementById("toggle-midroll"),
  toggleTvc: document.getElementById("toggle-tvc"),
  togglePopups: document.getElementById("toggle-popups"),
  toggleBanners: document.getElementById("toggle-banners"),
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
};

let currentTabInfo = null;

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
      currentTabInfo = {
        id: tab.id,
        hostname: parsed.hostname.replace(/^www\./i, "").toLowerCase(),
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
  const settings = {
    enabled: els.toggleEnabled.checked,
    blockMidroll: els.toggleMidroll.checked,
    blockTvc: els.toggleTvc.checked,
    blockPopups: els.togglePopups.checked,
    blockBanners: els.toggleBanners.checked,
  };
  await chrome.storage.local.set({ settings });
  const state = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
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
  ];
  for (const toggle of toggles) {
    toggle.addEventListener("change", async () => {
      await saveSettingsFromInputs();
    });
  }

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
  attachListeners();
  await loadInitialState();
});
