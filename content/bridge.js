(() => {
  if (window.__CPAB_BRIDGE_ACTIVE__) return;
  window.__CPAB_BRIDGE_ACTIVE__ = true;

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

  function applyDomAttributes(settings) {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.cpabEnabled = String(Boolean(settings.enabled));
    root.dataset.cpabMidroll = String(Boolean(settings.blockMidroll));
    root.dataset.cpabTvc = String(Boolean(settings.blockTvc));
    root.dataset.cpabPopups = String(Boolean(settings.blockPopups));
    root.dataset.cpabBanners = String(Boolean(settings.blockBanners));
    root.dataset.cpabSkipIntro = String(settings.skipIntroEnabled !== false);
  }

  function readCachedSettings() {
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

  function publishSettings(settings) {
    const normalized = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage errors
    }
    applyDomAttributes(normalized);
    window.dispatchEvent(
      new CustomEvent("cpab:settings-updated", { detail: normalized })
    );
  }

  // Synchronous initial bootstrap before first paint
  applyDomAttributes(readCachedSettings());

  async function syncFromExtensionStorage() {
    try {
      const stored = await chrome.storage.local.get("settings");
      publishSettings(stored?.settings || DEFAULT_SETTINGS);
    } catch {
      // Extension context may be invalidated on reload
    }
  }

  syncFromExtensionStorage();

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.settings) {
      publishSettings(changes.settings.newValue);
    }
  });

  window.addEventListener("cpab:stat", (event) => {
    const detail = event?.detail;
    if (!detail || !detail.category) return;
    (async () => {
      try {
        await chrome.runtime.sendMessage({
          type: "RECORD_STAT",
          payload: {
            category: detail.category,
            count: detail.count ?? 1,
            seconds: detail.seconds ?? 0,
          },
        });
      } catch {
        // Ignore if extension context was reloaded
      }
    })();
  });

  window.addEventListener("cpab:update-skip-intro", (event) => {
    const detail = event?.detail;
    if (!detail) return;
    (async () => {
      try {
        await chrome.runtime.sendMessage({
          type: "SET_SKIP_INTRO",
          payload: {
            slug: detail.slug || "",
            seconds: detail.seconds,
            setAsDefault: Boolean(detail.setAsDefault),
          },
        });
      } catch {
        // Ignore if extension context was reloaded
      }
    })();
  });
})();
