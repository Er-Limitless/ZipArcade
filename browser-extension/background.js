// ============================================================================
// Zip Arcade Companion Service Worker (Manifest V3)
// ============================================================================

const ZIPARCADE_BRIDGE = 'http://127.0.0.1:48124'

// In-memory configuration cache (fail-safe until chrome.storage.local resolves)
let config = {
  enabled: true,
  updatedAt: 0,
  filterMode: 'all',
  includedSites: ['ankergames.net', 'dlproxy.uk', 'pixeldrain.com', '1fichier.com', 'gofile.io', 'steamrip.com'],
  excludedSites: ['google.com', 'github.com', 'youtube.com']
}

let configLoaded = false
const configReady = new Promise((resolve) => {
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    try {
      chrome.storage.local.get(config, (stored) => {
        if (stored) {
          config = { ...config, ...stored }
        }
        configLoaded = true
        resolve(config)
      })
      return
    } catch {}
  }
  configLoaded = true
  resolve(config)
})

function ensureConfigLoaded() {
  return configLoaded ? Promise.resolve(config) : configReady
}

// React to configuration changes dynamically
if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
      configLoaded = true
      for (const key of Object.keys(changes)) {
        config[key] = changes[key].newValue
      }
      if (Object.prototype.hasOwnProperty.call(changes, 'enabled')) {
        checkZipArcadeStatus()
      }
    }
  })
}

// Tracking intercepted download IDs and recent URLs to prevent duplicate actions
const interceptedIds = new Set()
const pendingIntercepts = new Map() // downloadId -> { timer, rawUrl, referrer, tabId, fileSize }
const recentCatches = new Map() // url -> timestamp

function hostMatchesDomain(urlStr, domainPattern) {
  if (!urlStr || !domainPattern) return false
  const cleanPattern = domainPattern.toLowerCase().trim()
  if (!cleanPattern) return false
  try {
    const host = new URL(urlStr).hostname.toLowerCase()
    return host === cleanPattern || host.endsWith('.' + cleanPattern) || urlStr.toLowerCase().includes(cleanPattern)
  } catch {
    return urlStr.toLowerCase().includes(cleanPattern)
  }
}

/**
 * Determine whether a real browser download (from chrome.downloads) should be intercepted by Zip Arcade
 */
function shouldInterceptDownload(rawUrl, referrer, mime, filename) {
  if (!configLoaded || !config.enabled) return false
  if (!rawUrl) return false

  const lower = rawUrl.toLowerCase()

  // Skip browser internals and loopback
  if (
    lower.startsWith('chrome://') ||
    lower.startsWith('chrome-extension://') ||
    lower.startsWith('blob:') ||
    lower.startsWith('data:') ||
    lower.includes('127.0.0.1') ||
    lower.includes('localhost')
  ) {
    return false
  }

  // Never intercept saving plain HTML web pages or unsupported legacy .acpkg files
  if (mime && mime.toLowerCase() === 'text/html') {
    return false
  }
  const cleanPath = lower.split('?')[0].split('#')[0]
  if (cleanPath.endsWith('.html') || cleanPath.endsWith('.htm') || cleanPath.endsWith('.acpkg')) {
    return false
  }
  if (filename && /\.(html?|mhtml|acpkg)$/i.test(filename)) {
    return false
  }

  // Always check excluded sites against target URL first
  const excluded = config.excludedSites || []
  if (excluded.some(site => hostMatchesDomain(rawUrl, site))) {
    return false
  }

  // Filter Mode logic
  if (config.filterMode === 'include_only') {
    const included = config.includedSites || []
    return included.some(
      site => hostMatchesDomain(rawUrl, site) || (referrer && hostMatchesDomain(referrer, site))
    )
  }

  // Mode 'all': catch all genuine browser downloads unless excluded
  return true
}

// ----------------------------------------------------------------------------
// CHROME DOWNLOADS INTERCEPTOR (Fires ONLY on real browser file downloads)
// ----------------------------------------------------------------------------

function cleanGenericFilename(raw) {
  if (!raw) return ''
  // Extract basename in case Chrome provided a local download path
  const base = String(raw).split(/[/\\]/).pop().trim()
  if (!base) return ''
  if (/^(download|download now|fast download|direct download|mirror\s*\d*|link\s*\d*|click here)$/i.test(base)) {
    return ''
  }
  return base
}

function extractPositiveFileSize(downloadItem) {
  if (!downloadItem) return null
  if (typeof downloadItem.totalBytes === 'number' && downloadItem.totalBytes > 0) return downloadItem.totalBytes
  if (typeof downloadItem.fileSize === 'number' && downloadItem.fileSize > 0) return downloadItem.fileSize
  return null
}

async function resolveTabContext(preferredTabId, fallbackReferrer) {
  let pageUrl = fallbackReferrer || ''
  let pageTitle = ''
  try {
    let tab = null
    if (preferredTabId != null && preferredTabId >= 0) {
      try { tab = await chrome.tabs.get(preferredTabId) } catch {}
    }
    if (!tab || !tab.url || !tab.url.startsWith('http')) {
      const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
      if (activeTabs && activeTabs[0]) tab = activeTabs[0]
    }
    // If download spawned a blank/proxy redirect tab, inspect its openerTabId for the real game page & title
    if (tab && tab.openerTabId != null && (!tab.title || hostMatchesDomain(tab.url, 'dlproxy') || tab.url === 'about:blank')) {
      try {
        const opener = await chrome.tabs.get(tab.openerTabId)
        if (opener && opener.url && opener.url.startsWith('http')) {
          tab = opener
        }
      } catch {}
    }
    if (tab) {
      if (tab.url && tab.url.startsWith('http')) {
        // Prefer full game page URL over bare origin referrer
        if (!pageUrl || tab.url.length > pageUrl.length) {
          pageUrl = tab.url
        }
      }
      if (tab.title) {
        pageTitle = tab.title
      }
    }
  } catch {}
  return { pageUrl, pageTitle }
}

function finalizeDownloadInterception(downloadItem, overrideFilename) {
  const downloadId = downloadItem.id
  if (interceptedIds.has(downloadId)) return
  interceptedIds.add(downloadId)

  const pending = pendingIntercepts.get(downloadId)
  if (pending) {
    clearTimeout(pending.timer)
    pendingIntercepts.delete(downloadId)
  }

  const rawUrl = downloadItem.finalUrl || downloadItem.url || pending?.rawUrl || ''
  const referrer = downloadItem.referrer || pending?.referrer || ''
  const tabId = downloadItem.tabId != null && downloadItem.tabId >= 0 ? downloadItem.tabId : pending?.tabId
  const fileSize = extractPositiveFileSize(downloadItem) ?? pending?.fileSize ?? null
  const filename = cleanGenericFilename(overrideFilename || downloadItem.filename)

  // Immediately cancel Chrome's download so it does not write duplicate files to disk
  chrome.downloads.cancel(downloadId, () => {
    try { chrome.downloads.erase({ id: downloadId }) } catch {}
  })

  sendToZipArcade(rawUrl, filename, referrer, tabId, { fileSize })
}

function handleDeterminingFilename(downloadItem, suggest) {
  if (interceptedIds.has(downloadItem.id)) {
    try {
      chrome.downloads.cancel(downloadItem.id, () => {
        try { chrome.downloads.erase({ id: downloadItem.id }) } catch {}
      })
    } catch {}
    return
  }

  const pending = pendingIntercepts.get(downloadItem.id)
  const rawUrl = downloadItem.finalUrl || downloadItem.url || pending?.rawUrl || ''
  if (!shouldInterceptDownload(rawUrl, downloadItem.referrer || pending?.referrer, downloadItem.mime, downloadItem.filename)) {
    if (pending) {
      clearTimeout(pending.timer)
      pendingIntercepts.delete(downloadItem.id)
    }
    suggest({ filename: downloadItem.filename })
    return
  }

  finalizeDownloadInterception(downloadItem, downloadItem.filename)
}

if (typeof chrome !== 'undefined' && chrome.downloads) {
  chrome.downloads.onCreated.addListener(async (downloadItem) => {
    await ensureConfigLoaded()
    if (!config.enabled) return
    if (interceptedIds.has(downloadItem.id)) return

    const rawUrl = downloadItem.finalUrl || downloadItem.url || ''
    if (!shouldInterceptDownload(rawUrl, downloadItem.referrer, downloadItem.mime, downloadItem.filename)) return

    const immediateName = cleanGenericFilename(downloadItem.filename)
    if (immediateName) {
      finalizeDownloadInterception(downloadItem, immediateName)
      return
    }

    // Chrome populates downloadItem.filename asynchronously in onDeterminingFilename right after headers arrive.
    // Hold cancellation briefly (700ms max) so onDeterminingFilename can supply the real Content-Disposition filename.
    const fileSize = extractPositiveFileSize(downloadItem)
    const timer = setTimeout(() => {
      if (!interceptedIds.has(downloadItem.id)) {
        finalizeDownloadInterception(downloadItem, '')
      }
    }, 700)

    pendingIntercepts.set(downloadItem.id, {
      timer,
      rawUrl,
      referrer: downloadItem.referrer || '',
      tabId: downloadItem.tabId,
      fileSize
    })
  })

  chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
    if (!configLoaded) {
      ensureConfigLoaded().then(() => handleDeterminingFilename(downloadItem, suggest))
      return true
    }
    handleDeterminingFilename(downloadItem, suggest)
    return true
  })
}

// ----------------------------------------------------------------------------
// Launch ziparcade:// Protocol On The SAME Active Tab (No New Tab!)
// ----------------------------------------------------------------------------
async function launchProtocolOnActiveTab(protocolUrl, preferredTabId) {
  try {
    // Always prefer the tab the user is currently working on in the active window
    const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
    let targetTab = activeTabs && activeTabs.length > 0 ? activeTabs[0] : null

    // If active tab isn't found, try preferredTabId
    if (!targetTab && preferredTabId && preferredTabId >= 0) {
      try {
        targetTab = await chrome.tabs.get(preferredTabId)
      } catch {}
    }

    if (targetTab && targetTab.id) {
      await chrome.tabs.update(targetTab.id, { url: protocolUrl })
      return true
    }
  } catch (err) {
    console.warn('[Zip Arcade Companion] Active tab update failed, falling back:', err)
  }

  // Last-resort fallback only if no open browser tab exists
  try {
    chrome.tabs.create({ url: protocolUrl })
  } catch {}
  return false
}

// ----------------------------------------------------------------------------
// Forward Download to Zip Arcade Desktop Bridge
// ----------------------------------------------------------------------------
async function sendToZipArcade(url, filename, referrer, preferredTabId, extra = {}) {
  await ensureConfigLoaded()
  if (!extra.manual && !config.enabled) {
    return { ok: false, method: 'disabled' }
  }

  const now = Date.now()
  const prevTs = recentCatches.get(url)
  if (prevTs && now - prevTs < 3000) {
    return { ok: true, method: 'deduped' }
  }
  recentCatches.set(url, now)
  if (recentCatches.size > 100) {
    for (const [k, ts] of recentCatches.entries()) {
      if (now - ts > 10000) recentCatches.delete(k)
    }
  }

  const tabCtx = await resolveTabContext(preferredTabId, extra.pageUrl || referrer)
  const resolvedPageUrl = extra.pageUrl && extra.pageUrl.length > tabCtx.pageUrl.length ? extra.pageUrl : (tabCtx.pageUrl || referrer || '')
  const resolvedPageTitle = extra.pageTitle || tabCtx.pageTitle || ''
  const resolvedFilename = cleanGenericFilename(filename)

  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 2500)

    const res = await fetch(`${ZIPARCADE_BRIDGE}/catch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        filename: resolvedFilename,
        referrer: referrer || resolvedPageUrl,
        pageUrl: resolvedPageUrl,
        pageTitle: resolvedPageTitle,
        fileSize: extra.fileSize || null,
        manual: Boolean(extra.manual)
      }),
      signal: controller.signal
    })
    clearTimeout(timer)

    if (res.status === 403) {
      // Desktop reports Auto Capture is OFF — do not launch protocol fallback
      config.enabled = false
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.set({ enabled: false, updatedAt: Date.now() })
      }
      return { ok: false, method: 'disabled' }
    }

    if (res.ok) {
      if (typeof chrome !== 'undefined' && chrome.action) {
        chrome.action.setBadgeText({ text: '✓' })
        chrome.action.setBadgeBackgroundColor({ color: '#10b981' })
        setTimeout(() => checkZipArcadeStatus(), 4000)
      }
      return { ok: true, method: 'bridge' }
    }
  } catch (err) {
    console.warn('[Zip Arcade Companion] Desktop bridge not reachable, launching protocol on current tab...', err)
  }

  // Fallback when Zip Arcade desktop app is closed: trigger ziparcade:// on the CURRENT active tab
  const protocolUrl = `ziparcade://download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(resolvedFilename)}&referrer=${encodeURIComponent(referrer || resolvedPageUrl)}&pageUrl=${encodeURIComponent(resolvedPageUrl)}&pageTitle=${encodeURIComponent(resolvedPageTitle)}&fileSize=${encodeURIComponent(extra.fileSize || '')}`
  await launchProtocolOnActiveTab(protocolUrl, preferredTabId)
  return { ok: false, method: 'protocol' }
}

// Message handler for content.js direct archive catches
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.action === 'CATCH_DOWNLOAD' && msg.url) {
      ensureConfigLoaded()
        .then(() => {
          if (!config.enabled) {
            return { ok: false, method: 'disabled' }
          }
          return sendToZipArcade(msg.url, msg.filename, msg.referrer, sender?.tab?.id, {
            pageUrl: msg.pageUrl || msg.referrer,
            pageTitle: msg.pageTitle || sender?.tab?.title || ''
          })
        })
        .then((result) => sendResponse(result))
        .catch(() => sendResponse({ ok: false, method: 'error' }))
      return true
    }
  })
}

async function pushAutoCaptureToDesktop(enabled, updatedAt) {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1500)
    await fetch(`${ZIPARCADE_BRIDGE}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        autoCaptureEnabled: Boolean(enabled),
        autoCaptureUpdatedAt: updatedAt || Date.now(),
        source: 'browser-extension'
      }),
      signal: controller.signal
    })
    clearTimeout(timer)
  } catch {}
}

async function reconcileAutoCaptureWithDesktop(desktopEnabled, desktopUpdatedAt) {
  await ensureConfigLoaded()
  const localTs = Number(config.updatedAt || 0)
  const remoteTs = Number(desktopUpdatedAt || 0)
  const remoteEnabled = Boolean(desktopEnabled)

  if (remoteTs > localTs) {
    if (config.enabled !== remoteEnabled || localTs !== remoteTs) {
      config.enabled = remoteEnabled
      config.updatedAt = remoteTs
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.set({ enabled: config.enabled, updatedAt: remoteTs })
      }
    }
  } else if (localTs > remoteTs) {
    await pushAutoCaptureToDesktop(config.enabled, localTs)
  } else if (localTs === 0 && remoteTs === 0 && config.enabled !== remoteEnabled) {
    // Fail-closed: if one side has disabled Auto Capture with no timestamp, OFF takes precedence
    if (!config.enabled) {
      const ts = Date.now()
      config.updatedAt = ts
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.set({ enabled: false, updatedAt: ts })
      }
      await pushAutoCaptureToDesktop(false, ts)
    } else {
      config.enabled = false
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.set({ enabled: false })
      }
    }
  }

  return { enabled: config.enabled, updatedAt: config.updatedAt }
}

// ----------------------------------------------------------------------------
// Status Check & Action Badge
// ----------------------------------------------------------------------------
async function checkZipArcadeStatus() {
  await ensureConfigLoaded()
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1200)
    const res = await fetch(`${ZIPARCADE_BRIDGE}/ping`, {
      method: 'GET',
      signal: controller.signal
    })
    clearTimeout(timer)
    if (res.ok) {
      let pingData = null
      try { pingData = await res.json() } catch {}
      if (pingData && typeof pingData.autoCaptureEnabled === 'boolean') {
        await reconcileAutoCaptureWithDesktop(pingData.autoCaptureEnabled, pingData.autoCaptureUpdatedAt)
      }
      if (typeof chrome !== 'undefined' && chrome.action) {
        if (config.enabled) {
          chrome.action.setBadgeText({ text: 'ON' })
          chrome.action.setBadgeBackgroundColor({ color: '#10b981' })
          chrome.action.setTitle({ title: 'Zip Arcade: Connected' })
        } else {
          chrome.action.setBadgeText({ text: 'OFF' })
          chrome.action.setBadgeBackgroundColor({ color: '#71717a' })
          chrome.action.setTitle({ title: 'Zip Arcade: Connected (Auto Capture OFF)' })
        }
      }
      return true
    }
  } catch {}

  if (typeof chrome !== 'undefined' && chrome.action) {
    chrome.action.setBadgeText({ text: config.enabled ? '' : 'OFF' })
    if (!config.enabled) {
      chrome.action.setBadgeBackgroundColor({ color: '#71717a' })
      chrome.action.setTitle({ title: 'Zip Arcade: Standby (Auto Capture OFF)' })
    } else {
      chrome.action.setTitle({ title: 'Zip Arcade: Standby' })
    }
  }
  return false
}

// ----------------------------------------------------------------------------
// Context Menus ("Download with Zip Arcade")
// ----------------------------------------------------------------------------
try {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: 'ziparcade-download-link',
        title: 'Download with Zip Arcade',
        contexts: ['link', 'image', 'video', 'audio']
      })
      chrome.contextMenus.create({
        id: 'ziparcade-download-page',
        title: 'Download current page with Zip Arcade',
        contexts: ['page']
      })
    })
    checkZipArcadeStatus()
  })

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    const targetUrl = info.linkUrl || info.srcUrl || info.pageUrl
    if (targetUrl) {
      sendToZipArcade(targetUrl, tab?.title, tab?.url, tab?.id, { manual: true })
    }
  })
} catch {}

// Heartbeat alarm for connection badge & settings sync
try {
  if (typeof chrome !== 'undefined' && chrome.alarms) {
    chrome.alarms.create('checkStatus', { periodInMinutes: 0.5 })
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === 'checkStatus') checkZipArcadeStatus()
    })
    checkZipArcadeStatus()
  }
} catch {}

// Allow automated unit tests in Node/Jest to inspect extension decision & sync logic directly
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    shouldInterceptDownload,
    reconcileAutoCaptureWithDesktop,
    sendToZipArcade,
    ensureConfigLoaded,
    __getConfig: () => ({ ...config, loaded: configLoaded }),
    __setConfigForTest: (patch) => {
      config = { ...config, ...patch }
      configLoaded = true
    },
  }
}
