const ZIPARCADE_BRIDGE = 'http://127.0.0.1:48124'

// DOM Elements
const statusDot = document.getElementById('statusDot')
const statusTitle = document.getElementById('statusTitle')
const statusDesc = document.getElementById('statusDesc')
const btnLaunch = document.getElementById('btnLaunch')

const chkAutoCatch = document.getElementById('chkAutoCatch')
const currentDomainEl = document.getElementById('currentDomain')
const btnAllowCurrent = document.getElementById('btnAllowCurrent')
const btnExcludeCurrent = document.getElementById('btnExcludeCurrent')

const tabModeAll = document.getElementById('tabModeAll')
const tabModeInclude = document.getElementById('tabModeInclude')

const btnTabAllow = document.getElementById('btnTabAllow')
const btnTabExclude = document.getElementById('btnTabExclude')
const txtSites = document.getElementById('txtSites')
const btnSave = document.getElementById('btnSave')

let currentHost = ''
let activeListTab = 'allow' // 'allow' | 'exclude'

let settings = {
  enabled: true,
  updatedAt: 0,
  filterMode: 'all',
  includedSites: ['ankergames.net', 'dlproxy.uk', 'pixeldrain.com', '1fichier.com', 'gofile.io', 'steamrip.com'],
  excludedSites: ['google.com', 'github.com', 'youtube.com']
}

// 1. Detect active browser tab host
chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  if (tabs && tabs[0] && tabs[0].url) {
    try {
      const url = new URL(tabs[0].url)
      if (url.protocol.startsWith('http')) {
        currentHost = url.hostname.toLowerCase().replace(/^www\./, '')
        currentDomainEl.textContent = currentHost
      } else {
        currentDomainEl.textContent = 'Browser Internal'
        btnAllowCurrent.disabled = true
        btnExcludeCurrent.disabled = true
        btnAllowCurrent.style.opacity = '0.5'
        btnExcludeCurrent.style.opacity = '0.5'
      }
    } catch {
      currentDomainEl.textContent = 'Unknown'
    }
  } else {
    currentDomainEl.textContent = 'No tab'
  }
})

// 2. Load stored extension settings
chrome.storage.local.get(settings, (stored) => {
  if (stored) {
    settings = { ...settings, ...stored }
  }

  chkAutoCatch.checked = settings.enabled !== false
  updateModeTabs(settings.filterMode)
  renderSitesList()
})

function updateModeTabs(mode) {
  settings.filterMode = mode
  if (mode === 'include_only') {
    tabModeInclude.className = 'segment-tab active'
    tabModeAll.className = 'segment-tab'
  } else {
    tabModeAll.className = 'segment-tab active'
    tabModeInclude.className = 'segment-tab'
  }
}

tabModeAll.addEventListener('click', () => {
  updateModeTabs('all')
  saveSettings(false)
})

tabModeInclude.addEventListener('click', () => {
  updateModeTabs('include_only')
  saveSettings(false)
})

// 3. Tabbed Sites Editor (Allowed vs Excluded)
function syncActiveTextareaToMemory() {
  const lines = txtSites.value
    .split('\n')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean)

  if (activeListTab === 'allow') {
    settings.includedSites = [...new Set(lines)]
  } else {
    settings.excludedSites = [...new Set(lines)]
  }
}

function renderSitesList() {
  if (activeListTab === 'allow') {
    btnTabAllow.className = 'tab-btn active-allow'
    btnTabExclude.className = 'tab-btn'
    txtSites.placeholder = 'ankergames.net\ndlproxy.uk\npixeldrain.com'
    txtSites.value = (settings.includedSites || []).join('\n')
  } else {
    btnTabAllow.className = 'tab-btn'
    btnTabExclude.className = 'tab-btn active-exclude'
    txtSites.placeholder = 'google.com\ngithub.com\nyoutube.com'
    txtSites.value = (settings.excludedSites || []).join('\n')
  }
}

btnTabAllow.addEventListener('click', () => {
  syncActiveTextareaToMemory()
  activeListTab = 'allow'
  renderSitesList()
})

btnTabExclude.addEventListener('click', () => {
  syncActiveTextareaToMemory()
  activeListTab = 'exclude'
  renderSitesList()
})

txtSites.addEventListener('input', () => {
  syncActiveTextareaToMemory()
})

// 4. Quick Allow / Exclude Current Host
btnAllowCurrent.addEventListener('click', () => {
  if (!currentHost) return
  syncActiveTextareaToMemory()

  if (!settings.includedSites.includes(currentHost)) {
    settings.includedSites.push(currentHost)
  }
  settings.excludedSites = settings.excludedSites.filter(s => s !== currentHost)

  renderSitesList()
  saveSettings(true)
})

btnExcludeCurrent.addEventListener('click', () => {
  if (!currentHost) return
  syncActiveTextareaToMemory()

  if (!settings.excludedSites.includes(currentHost)) {
    settings.excludedSites.push(currentHost)
  }
  settings.includedSites = settings.includedSites.filter(s => s !== currentHost)

  renderSitesList()
  saveSettings(true)
})

// 5. Master Toggle
chkAutoCatch.addEventListener('change', () => {
  settings.enabled = chkAutoCatch.checked
  settings.updatedAt = Date.now()
  saveSettings(false, true)
  statusDesc.textContent = settings.enabled
    ? (statusDot.className.includes('online') ? 'Ready to capture game downloads' : 'Start Zip Arcade to capture downloads')
    : 'Auto Capture is paused'
})

async function pushAutoCaptureSetting(enabled, updatedAt) {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1500)
    await fetch(`${ZIPARCADE_BRIDGE}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        autoCaptureEnabled: Boolean(enabled),
        autoCaptureUpdatedAt: updatedAt || Date.now(),
        source: 'browser-extension-popup'
      }),
      signal: controller.signal
    })
    clearTimeout(timer)
  } catch {}
}

// 6. Ping Bridge Connection & Reconcile Auto Capture State
async function checkBridge() {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1200)
    const res = await fetch(`${ZIPARCADE_BRIDGE}/ping`, { signal: controller.signal })
    clearTimeout(timer)
    if (res.ok) {
      let pingData = null
      try { pingData = await res.json() } catch {}
      if (pingData && typeof pingData.autoCaptureEnabled === 'boolean') {
        const localTs = Number(settings.updatedAt || 0)
        const remoteTs = Number(pingData.autoCaptureUpdatedAt || 0)
        if (remoteTs > localTs) {
          settings.enabled = Boolean(pingData.autoCaptureEnabled)
          settings.updatedAt = remoteTs
          chkAutoCatch.checked = settings.enabled
          chrome.storage.local.set({ enabled: settings.enabled, updatedAt: remoteTs })
        } else if (localTs > remoteTs) {
          await pushAutoCaptureSetting(settings.enabled, localTs)
        }
      }

      statusDot.className = 'indicator-dot online'
      statusTitle.textContent = 'Connected to Zip Arcade'
      statusDesc.textContent = chkAutoCatch.checked
        ? 'Ready to capture game downloads'
        : 'Auto Capture is paused'
      btnLaunch.style.display = 'none'
      return
    }
  } catch {}

  statusDot.className = 'indicator-dot standby'
  statusTitle.textContent = 'Zip Arcade Offline'
  statusDesc.textContent = chkAutoCatch.checked
    ? 'Start Zip Arcade to capture downloads'
    : 'Auto Capture is paused'
  btnLaunch.style.display = 'block'
}

checkBridge()

btnLaunch.addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs && tabs[0] && tabs[0].id) {
      chrome.tabs.update(tabs[0].id, { url: 'ziparcade://open' })
    } else {
      chrome.tabs.create({ url: 'ziparcade://open' })
    }
  })
})

// 7. Save Settings
function saveSettings(showVisualFeedback = true, syncAutoCapture = false) {
  syncActiveTextareaToMemory()
  settings.enabled = chkAutoCatch.checked
  if (syncAutoCapture || !settings.updatedAt) {
    settings.updatedAt = Date.now()
  }

  chrome.storage.local.set({
    enabled: settings.enabled,
    updatedAt: settings.updatedAt,
    filterMode: settings.filterMode,
    includedSites: settings.includedSites,
    excludedSites: settings.excludedSites
  }, () => {
    if (syncAutoCapture) {
      pushAutoCaptureSetting(settings.enabled, settings.updatedAt)
    }
    if (showVisualFeedback) {
      const origText = btnSave.textContent
      btnSave.textContent = '✓ Settings Saved!'
      btnSave.style.background = '#10b981'
      setTimeout(() => {
        btnSave.textContent = origText
        btnSave.style.background = ''
      }, 1500)
    }
  })
}

btnSave.addEventListener('click', () => saveSettings(true, true))
