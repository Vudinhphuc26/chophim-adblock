const STATIC_DOMAINS = ["chophim.fit", "chophim.app", "chophim.fun"];
const SHORTLINK_URL = "https://u.gy/chophim";
const GITHUB_LATEST_RELEASE_API =
  "https://api.github.com/repos/Vudinhphuc26/chophim-adblock/releases/latest";
const SYNC_ALARM_NAME = "sync-chophim-domain";
const DYNAMIC_RULE_IDS = Array.from({ length: 20 }, (_, i) => i + 1);
const DYNAMIC_SCRIPT_IDS = ["cpab-bridge-dyn", "cpab-main-dyn"];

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

function clampSkipSeconds(value, fallback = 90) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return fallback;
  return Math.min(600, Math.max(5, num));
}

function normalizePerSeriesMap(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result = {};
  const entries = Object.entries(raw).slice(-200);
  for (const [slug, sec] of entries) {
    if (typeof slug === "string" && slug.trim()) {
      result[slug.trim()] = clampSkipSeconds(sec, 90);
    }
  }
  return result;
}

const DEFAULT_STATS = {
  midrollCount: 0,
  midrollSeconds: 0,
  tvcCount: 0,
  popupsCount: 0,
  bannersCount: 0,
};

const AD_REDIRECT_DOMAINS = [
  "zo88chinhhang.club",
  "fabet.forsale",
  "789b668.me",
  "shortlink.linkroyal.workers.dev",
  "hpasoj.cc",
  "khuyenmaitic88.space",
  "thlink.pages.dev",
  "tinyurl.com",
  "bit.ly",
];

function normalizeDomain(input) {
  if (!input || typeof input !== "string") return "";
  try {
    const trimmed = input.trim();
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const host = new URL(withProto).hostname.replace(/^www\./i, "").toLowerCase();
    if (!host || !host.includes(".") || host === "u.gy") return "";
    return host;
  } catch {
    return "";
  }
}

async function getState() {
  const stored = await chrome.storage.local.get([
    "settings",
    "stats",
    "primaryDomain",
    "activeDomains",
    "lastSyncedAt",
  ]);
  const rawSettings = stored.settings || {};
  const settings = {
    ...DEFAULT_SETTINGS,
    ...rawSettings,
    skipIntroEnabled: rawSettings.skipIntroEnabled !== false,
    skipIntroDefaultSeconds: clampSkipSeconds(rawSettings.skipIntroDefaultSeconds, 90),
    skipIntroPerSeries: normalizePerSeriesMap(rawSettings.skipIntroPerSeries),
  };
  const stats = { ...DEFAULT_STATS, ...(stored.stats || {}) };
  const primaryDomain = normalizeDomain(stored.primaryDomain) || "chophim.fit";
  const mergedSet = new Set([
    ...STATIC_DOMAINS,
    primaryDomain,
    ...((stored.activeDomains || []).map(normalizeDomain).filter(Boolean)),
  ]);
  return {
    settings,
    stats,
    primaryDomain,
    activeDomains: Array.from(mergedSet),
    lastSyncedAt: stored.lastSyncedAt || 0,
  };
}

async function ensureInitialized() {
  const state = await getState();
  await chrome.storage.local.set({
    settings: state.settings,
    stats: state.stats,
    primaryDomain: state.primaryDomain,
    activeDomains: state.activeDomains,
    lastSyncedAt: state.lastSyncedAt,
  });
  return state;
}

async function syncDynamicRegistrations() {
  await navigator.locks.request("cpab-sync-registrations", async () => {
    const { settings, activeDomains } = await getState();
    const dynamicDomains = activeDomains.filter((d) => !STATIC_DOMAINS.includes(d));

    // 1. Sync dynamic content scripts for mirror domains beyond manifest static matches
    try {
      const existing = await chrome.scripting.getRegisteredContentScripts({
        ids: DYNAMIC_SCRIPT_IDS,
      });
      if (existing.length > 0) {
        await chrome.scripting.unregisterContentScripts({
          ids: existing.map((item) => item.id),
        });
      }
    } catch {
      // Ignore if none registered yet
    }

    if (dynamicDomains.length > 0) {
      const matches = dynamicDomains.map((d) => `*://*.${d}/*`);
      await chrome.scripting.registerContentScripts([
        {
          id: "cpab-bridge-dyn",
          matches,
          js: ["content/bridge.js"],
          css: ["content/cosmetic.css"],
          runAt: "document_start",
          world: "ISOLATED",
        },
        {
          id: "cpab-main-dyn",
          matches,
          js: ["content/injected-main.js"],
          runAt: "document_start",
          world: "MAIN",
        },
      ]);
    }

    // 2. Sync declarativeNetRequest dynamic rules
    const addRules = [];
    if (settings.enabled && activeDomains.length > 0) {
      if (settings.blockTvc) {
        addRules.push({
          id: 1,
          priority: 1,
          action: { type: "block" },
          condition: {
            urlFilter: "/public/m3u8/",
            initiatorDomains: activeDomains,
            resourceTypes: ["xmlhttprequest", "media", "other"],
          },
        });
      }

      if (settings.blockBanners) {
        addRules.push(
          {
            id: 2,
            priority: 1,
            action: { type: "block" },
            condition: {
              urlFilter: "||bartererfaxtingling.com^",
              initiatorDomains: activeDomains,
              resourceTypes: ["script", "xmlhttprequest", "sub_frame", "image", "other"],
            },
          },
          {
            id: 3,
            priority: 1,
            action: { type: "block" },
            condition: {
              urlFilter: "||analytics.chophim.app^",
              initiatorDomains: activeDomains,
              resourceTypes: ["script", "xmlhttprequest", "ping", "other"],
            },
          },
          {
            id: 4,
            priority: 1,
            action: { type: "block" },
            condition: {
              urlFilter: "/ads/webp/",
              initiatorDomains: activeDomains,
              resourceTypes: ["image", "other"],
            },
          },
          {
            id: 5,
            priority: 1,
            action: { type: "block" },
            condition: {
              urlFilter: "/ads-blocker.jpg",
              initiatorDomains: activeDomains,
              resourceTypes: ["image", "other"],
            },
          }
        );
      }

      if (settings.blockPopups) {
        AD_REDIRECT_DOMAINS.forEach((domain, idx) => {
          addRules.push({
            id: 10 + idx,
            priority: 1,
            action: { type: "block" },
            condition: {
              urlFilter: `||${domain}^`,
              initiatorDomains: activeDomains,
              resourceTypes: ["main_frame", "sub_frame", "script", "xmlhttprequest", "other"],
            },
          });
        });
      }
    }

    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: DYNAMIC_RULE_IDS,
      addRules,
    });
  });
}

async function addDomainAndSync(domain, setPrimary = false) {
  const normalized = normalizeDomain(domain);
  if (!normalized) return null;

  const state = await getState();
  const nextDomains = Array.from(new Set([...state.activeDomains, normalized]));
  const nextPrimary = setPrimary ? normalized : state.primaryDomain;

  await chrome.storage.local.set({
    activeDomains: nextDomains,
    primaryDomain: nextPrimary,
    lastSyncedAt: Date.now(),
  });
  await syncDynamicRegistrations();
  return { primaryDomain: nextPrimary, activeDomains: nextDomains };
}

async function syncDomainFromShortlink() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    let response = await fetch(SHORTLINK_URL, {
      method: "HEAD",
      redirect: "follow",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response || response.status === 405 || response.status === 403) {
      response = await fetch(SHORTLINK_URL, {
        method: "GET",
        redirect: "follow",
        cache: "no-store",
        signal: controller.signal,
      });
    }
    const resolvedHost = normalizeDomain(response?.url || "");
    if (resolvedHost) {
      return await addDomainAndSync(resolvedHost, true);
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function updateTabBadge(tabId, explicitCount = null) {
  if (typeof tabId !== "number" || tabId < 0) return;
  const { settings } = await getState();
  if (!settings.enabled) {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#64748b" });
    await chrome.action.setBadgeText({ tabId, text: "OFF" });
    return;
  }

  let count = explicitCount;
  if (count === null) {
    const { tabCounts = {} } = await chrome.storage.session.get("tabCounts");
    count = tabCounts[String(tabId)] || 0;
  }
  await chrome.action.setBadgeBackgroundColor({ tabId, color: "#10b981" });
  await chrome.action.setBadgeText({ tabId, text: count > 0 ? String(count) : "" });
}

async function refreshOpenTabBadges() {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (typeof tab.id === "number") {
      await updateTabBadge(tab.id);
    }
  }
}

async function injectScriptsNow(tabId) {
  try {
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: ["content/cosmetic.css"],
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/bridge.js"],
      world: "ISOLATED",
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/injected-main.js"],
      world: "MAIN",
    });
  } catch {
    // Tab may have closed or navigated away
  }
}

async function ensureAlarm() {
  const existing = await chrome.alarms.get(SYNC_ALARM_NAME);
  if (!existing) {
    chrome.alarms.create(SYNC_ALARM_NAME, { periodInMinutes: 360 });
  }
}

function compareSemver(a, b) {
  const pa = String(a || "")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || "")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

async function checkLatestRelease() {
  const currentVersion = chrome.runtime.getManifest().version;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(GITHUB_LATEST_RELEASE_API, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, currentVersion, error: `HTTP ${res.status}` };
    }
    const data = await res.json();
    const latestVersion = String(data?.tag_name || "").replace(/^v/i, "").trim();
    if (!latestVersion) {
      return { ok: false, currentVersion, error: "Không đọc được phiên bản mới." };
    }
    const isFirefoxBuild = Boolean(chrome.runtime.getManifest()?.browser_specific_settings?.gecko);
    const zipAsset = Array.isArray(data.assets)
      ? data.assets.find((a) => {
          const name = String(a?.name || "");
          return name.endsWith(".zip") && name.includes("firefox") === isFirefoxBuild;
        })
      : null;
    const releaseUrl = data.html_url || "https://github.com/Vudinhphuc26/chophim-adblock/releases";
    const downloadUrl = zipAsset?.browser_download_url || releaseUrl;
    return {
      ok: true,
      currentVersion,
      latestVersion,
      hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
      releaseUrl,
      downloadUrl,
    };
  } catch (err) {
    return { ok: false, currentVersion, error: err?.message || "Lỗi kết nối GitHub." };
  } finally {
    clearTimeout(timer);
  }
}

// --- Top-level synchronous listener registrations ---

chrome.runtime.onInstalled.addListener(async () => {
  await ensureInitialized();
  await ensureAlarm();
  await syncDynamicRegistrations();
  await syncDomainFromShortlink();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureInitialized();
  await ensureAlarm();
  await syncDynamicRegistrations();
  await syncDomainFromShortlink();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === SYNC_ALARM_NAME) {
    await syncDomainFromShortlink();
  }
});

chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== "local") return;
  if (changes.settings || changes.activeDomains) {
    await syncDynamicRegistrations();
  }
  if (changes.settings) {
    await refreshOpenTabBadges();
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { tabCounts = {}, shortlinkTabs = {} } = await chrome.storage.session.get([
    "tabCounts",
    "shortlinkTabs",
  ]);
  const key = String(tabId);
  if (key in tabCounts) {
    delete tabCounts[key];
    await chrome.storage.session.set({ tabCounts });
  }
  if (key in shortlinkTabs) {
    delete shortlinkTabs[key];
    await chrome.storage.session.set({ shortlinkTabs });
  }
});

chrome.webNavigation.onBeforeNavigate.addListener(async (details) => {
  if (details.frameId !== 0) return;
  try {
    const parsed = new URL(details.url);
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    if (host === "u.gy" && parsed.pathname.toLowerCase().startsWith("/chophim")) {
      const { shortlinkTabs = {} } = await chrome.storage.session.get("shortlinkTabs");
      shortlinkTabs[String(details.tabId)] = Date.now();
      await chrome.storage.session.set({ shortlinkTabs });
    }
  } catch {
    // Ignore invalid URLs
  }
});

chrome.webNavigation.onCommitted.addListener(async (details) => {
  if (details.frameId !== 0) return;
  const tabKey = String(details.tabId);
  const { shortlinkTabs = {}, tabCounts = {} } = await chrome.storage.session.get([
    "shortlinkTabs",
    "tabCounts",
  ]);

  // Reset per-tab counter on top-level navigation
  if (tabKey in tabCounts) {
    delete tabCounts[tabKey];
    await chrome.storage.session.set({ tabCounts });
    await updateTabBadge(details.tabId, 0);
  }

  const startedAt = shortlinkTabs[tabKey];
  if (!startedAt) return;

  const landedHost = normalizeDomain(details.url);
  if (!landedHost) return;

  delete shortlinkTabs[tabKey];
  await chrome.storage.session.set({ shortlinkTabs });

  const state = await getState();
  const isNewDomain = !state.activeDomains.includes(landedHost);
  await addDomainAndSync(landedHost, true);
  if (isNewDomain || !STATIC_DOMAINS.includes(landedHost)) {
    await injectScriptsNow(details.tabId);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      if (message?.type === "GET_SETTINGS") {
        const state = await getState();
        sendResponse({ ok: true, ...state });
        return;
      }

      if (message?.type === "RECORD_STAT") {
        const { category, count = 1, seconds = 0 } = message.payload || {};
        const state = await getState();
        const nextStats = { ...state.stats };
        const safeCount = Math.max(0, Number(count) || 0);
        const safeSec = Math.max(0, Number(seconds) || 0);

        if (category === "midroll") {
          nextStats.midrollCount += safeCount;
          nextStats.midrollSeconds = Math.round((nextStats.midrollSeconds + safeSec) * 10) / 10;
        } else if (category === "tvc") {
          nextStats.tvcCount += safeCount;
        } else if (category === "popups") {
          nextStats.popupsCount += safeCount;
        } else if (category === "banners") {
          nextStats.bannersCount += safeCount;
        }

        await chrome.storage.local.set({ stats: nextStats });

        const tabId = sender?.tab?.id;
        if (typeof tabId === "number") {
          const { tabCounts = {} } = await chrome.storage.session.get("tabCounts");
          const nextTabCount = (tabCounts[String(tabId)] || 0) + safeCount;
          tabCounts[String(tabId)] = nextTabCount;
          await chrome.storage.session.set({ tabCounts });
          await updateTabBadge(tabId, nextTabCount);
        }
        sendResponse({ ok: true, stats: nextStats });
        return;
      }

      if (message?.type === "SYNC_DOMAIN") {
        const result = await syncDomainFromShortlink();
        const state = await getState();
        sendResponse({ ok: Boolean(result), ...state });
        return;
      }

      if (message?.type === "ADD_DOMAIN") {
        const domain = normalizeDomain(message.domain);
        if (!domain) {
          sendResponse({ ok: false, error: "Tên miền không hợp lệ." });
          return;
        }
        await addDomainAndSync(domain, true);
        if (typeof message.tabId === "number") {
          await injectScriptsNow(message.tabId);
        }
        const state = await getState();
        sendResponse({ ok: true, ...state });
        return;
      }

      if (message?.type === "RESET_STATS") {
        await chrome.storage.local.set({ stats: { ...DEFAULT_STATS } });
        await chrome.storage.session.set({ tabCounts: {} });
        await refreshOpenTabBadges();
        const state = await getState();
        sendResponse({ ok: true, ...state });
        return;
      }

      if (message?.type === "GET_TAB_COUNT") {
        const { tabCounts = {} } = await chrome.storage.session.get("tabCounts");
        const count = tabCounts[String(message.tabId)] || 0;
        sendResponse({ ok: true, count });
        return;
      }

      if (message?.type === "CHECK_UPDATE") {
        const result = await checkLatestRelease();
        sendResponse(result);
        return;
      }

      if (message?.type === "SET_SKIP_INTRO") {
        const { slug = "", seconds, setAsDefault = false } = message.payload || {};
        const clamped = clampSkipSeconds(seconds, 90);
        const state = await getState();
        const nextSettings = {
          ...state.settings,
          skipIntroPerSeries: { ...(state.settings.skipIntroPerSeries || {}) },
        };
        const cleanSlug = typeof slug === "string" ? slug.trim() : "";

        if (setAsDefault || !cleanSlug) {
          nextSettings.skipIntroDefaultSeconds = clamped;
        }
        if (cleanSlug && !setAsDefault) {
          delete nextSettings.skipIntroPerSeries[cleanSlug];
          nextSettings.skipIntroPerSeries[cleanSlug] = clamped;
          const keys = Object.keys(nextSettings.skipIntroPerSeries);
          if (keys.length > 200) {
            for (const oldKey of keys.slice(0, keys.length - 200)) {
              delete nextSettings.skipIntroPerSeries[oldKey];
            }
          }
        }

        await chrome.storage.local.set({ settings: nextSettings });
        const updated = await getState();
        sendResponse({ ok: true, ...updated });
        return;
      }

      sendResponse({ ok: false, error: "Unknown message type" });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || "Internal error" });
    }
  })();
  return true;
});
