// ============================================================================
// Zip Arcade Companion Content Script - Strict Direct Download Interceptor
// Only intercepts genuine direct download links — never normal website/game page links.
// Browser-initiated downloads (redirects, JS buttons, mirrors) are caught cleanly
// by background.js via chrome.downloads.
// ============================================================================

const ARCHIVE_EXTENSIONS = [
  '.zip', '.rar', '.7z', '.iso', '.bin', '.tar', '.gz', '.tgz', '.xz', '.txz',
  '.exe', '.msi', '.pkg', '.dmg', '.vhd', '.vhdx', '.apk'
]

// Sync extension settings dynamically so user toggles and allow/exclude lists are respected
let extConfigLoaded = false
let extConfig = {
  enabled: true,
  filterMode: 'all',
  includedSites: ['ankergames.net', 'dlproxy.uk', 'pixeldrain.com', '1fichier.com', 'gofile.io', 'steamrip.com'],
  excludedSites: ['google.com', 'github.com', 'youtube.com']
}

try {
  chrome.storage.local.get(extConfig, (stored) => {
    if (stored) extConfig = { ...extConfig, ...stored }
    extConfigLoaded = true
  })
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
      extConfigLoaded = true
      for (const key of Object.keys(changes)) {
        extConfig[key] = changes[key].newValue
      }
    }
  })
} catch {
  extConfigLoaded = true
}

function hostMatches(urlStr, pattern) {
  if (!urlStr || !pattern) return false
  const clean = pattern.toLowerCase().trim()
  if (!clean) return false
  try {
    const h = new URL(urlStr).hostname.toLowerCase()
    return h === clean || h.endsWith('.' + clean) || urlStr.toLowerCase().includes(clean)
  } catch {
    return urlStr.toLowerCase().includes(clean)
  }
}

function shouldCatchForSite(targetUrl, pageUrl) {
  if (!extConfigLoaded || !extConfig.enabled) return false

  const excluded = extConfig.excludedSites || []
  if (excluded.some(site => hostMatches(targetUrl, site) || hostMatches(pageUrl, site))) {
    return false
  }

  if (extConfig.filterMode === 'include_only') {
    const included = extConfig.includedSites || []
    return included.some(site => hostMatches(targetUrl, site) || hostMatches(pageUrl, site))
  }

  return true
}

/**
 * Strictly determine whether a clicked link is an actual direct file download link.
 * Rejects all article pages (ankergames.net/game/..., steamrip.com/..., etc.) and
 * file-host viewer pages (gofile.io/d/..., pixeldrain.com/u/..., 1fichier.com/?..., etc.)
 * so browsing works uninterrupted and only real downloads are intercepted.
 */
function isStrictDirectDownloadUrl(rawUrl, anchorEl) {
  if (!rawUrl) return false
  const trimmed = rawUrl.trim()
  if (
    trimmed.startsWith('#') ||
    trimmed.toLowerCase().startsWith('javascript:') ||
    trimmed.toLowerCase().startsWith('mailto:') ||
    trimmed.toLowerCase().startsWith('blob:') ||
    trimmed.toLowerCase().startsWith('data:')
  ) {
    return false
  }

  let parsed
  try {
    parsed = new URL(trimmed, window.location.href)
  } catch {
    return false
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false
  }

  const host = parsed.hostname.toLowerCase()
  const pathname = parsed.pathname.toLowerCase()
  const fullLower = parsed.href.toLowerCase()

  if (host === '127.0.0.1' || host === 'localhost') {
    return false
  }

  // Reject explicit webpage extensions
  if (pathname.endsWith('.html') || pathname.endsWith('.htm') || pathname.endsWith('/')) {
    // Unless the anchor explicitly has a valid `download` attribute
    if (!(anchorEl && anchorEl.hasAttribute('download') && trimmed !== window.location.href)) {
      return false
    }
  }

  // 1. Explicit HTML5 download attribute on <a> (never hash-only)
  if (anchorEl && anchorEl.tagName === 'A' && anchorEl.hasAttribute('download')) {
    const attrHref = (anchorEl.getAttribute('href') || '').trim()
    if (attrHref && attrHref !== '#' && !attrHref.toLowerCase().startsWith('javascript:')) {
      return true
    }
  }

  // 2. Direct archive or multipart file extension at the end of the URL path
  const isDirectExt =
    ARCHIVE_EXTENSIONS.some(ext => pathname.endsWith(ext)) ||
    /\.part\d+\.rar$/i.test(pathname) ||
    /\.(zip|7z|rar)\.\d{3}$/i.test(pathname) ||
    /\.r\d{2}$/i.test(pathname)

  if (isDirectExt) {
    return true
  }

  // 3. Explicit direct-stream download CDN endpoints (strictly path-matched!)
  if ((host === 'dlproxy.uk' || host.endsWith('.dlproxy.uk')) &&
      (pathname.startsWith('/download/') || pathname.startsWith('/dl/'))) {
    return true
  }

  if (host.includes('pixeldrain.com') && pathname.startsWith('/api/file/')) {
    return true
  }

  if (fullLower.includes('response-content-disposition=attachment')) {
    return true
  }

  // Everything else (AnkerGames pages, SteamRip pages, Gofile /d/, 1fichier pages, JS buttons)
  // navigates normally in Chrome; when the server begins sending the actual file download,
  // background.js chrome.downloads catches it reliably!
  return false
}

// ----------------------------------------------------------------------------
// Visual In-Page Toast Notification
// ----------------------------------------------------------------------------
let hudContainer = null

function showHudToast(type, title, message) {
  if (!document.body) return

  if (!hudContainer) {
    hudContainer = document.createElement('div')
    hudContainer.id = 'ziparcade-companion-hud-container'
    hudContainer.style.cssText = `
      position: fixed;
      top: 18px;
      right: 18px;
      z-index: 2147483647;
      display: flex;
      flex-direction: column;
      gap: 8px;
      pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    `
    document.body.appendChild(hudContainer)
  }

  const toast = document.createElement('div')
  toast.style.cssText = `
    min-width: 320px;
    max-width: 440px;
    background: #0d0d14;
    color: #ffffff;
    border-radius: 12px;
    padding: 12px 14px;
    box-shadow: 0 10px 30px rgba(0,0,0,0.7), 0 0 15px rgba(59, 130, 246, 0.3);
    border: 1px solid rgba(59, 130, 246, 0.4);
    display: flex;
    flex-direction: column;
    gap: 4px;
    pointer-events: auto;
    transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1);
  `

  let accentColor = '#3b82f6'
  let icon = '⚡'
  if (type === 'SUCCESS') {
    accentColor = '#10b981'
    icon = '✓'
    toast.style.borderColor = 'rgba(16, 185, 129, 0.5)'
    toast.style.boxShadow = '0 10px 30px rgba(0,0,0,0.7), 0 0 15px rgba(16, 185, 129, 0.3)'
  }

  toast.innerHTML = `
    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
      <div style="display: flex; align-items: center; gap: 6px;">
        <span style="font-size: 13px;">${icon}</span>
        <span style="font-size: 11px; font-weight: 800; letter-spacing: 0.05em; color: ${accentColor}; text-transform: uppercase;">
          Zip Arcade Download Manager
        </span>
      </div>
      <span style="font-size: 9px; font-family: monospace; color: #71717a;">CAPTURED</span>
    </div>
    <div style="font-size: 12px; font-weight: 700; color: #f4f4f5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
      ${escapeHtml(title)}
    </div>
    <div style="font-size: 11px; color: #a1a1aa; line-height: 1.3;">
      ${escapeHtml(message)}
    </div>
  `

  hudContainer.appendChild(toast)

  setTimeout(() => {
    toast.style.opacity = '0'
    toast.style.transform = 'translateY(-10px)'
    setTimeout(() => {
      try { toast.remove() } catch {}
    }, 350)
  }, 4000)
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// ----------------------------------------------------------------------------
// In-Page Click Interceptor (Strict Download Links Only)
// ----------------------------------------------------------------------------
document.addEventListener('click', (e) => {
  if (!extConfigLoaded || !extConfig.enabled) return

  // Ignore modified clicks (Ctrl+Click to open in background tab etc.) unless direct download
  const link = e.target && e.target.closest ? e.target.closest('a') : null
  if (!link || !link.href) return

  const targetUrl = link.href.trim()
  const rawDownloadAttr = (link.getAttribute('download') || '').trim()
  const rawLabel = rawDownloadAttr || link.innerText?.trim() || ''
  const isGenericBtnText = /^(download|download now|fast download|direct download|mirror\s*\d*|link\s*\d*|click here)$/i.test(rawLabel)
  const label = isGenericBtnText ? '' : rawLabel

  if (!isStrictDirectDownloadUrl(targetUrl, link)) {
    return
  }

  if (!shouldCatchForSite(targetUrl, window.location.href)) {
    return
  }

  // Prevent Chrome from simultaneously starting a redundant download
  e.preventDefault()
  e.stopPropagation()

  try {
    chrome.runtime.sendMessage(
      {
        action: 'CATCH_DOWNLOAD',
        url: targetUrl,
        filename: label || '',
        referrer: window.location.href,
        pageUrl: window.location.href,
        pageTitle: document.title || ''
      },
      (res) => {
        if (chrome.runtime.lastError) return
        if (res && res.method === 'disabled') return
        const toastTitle = label || document.title?.split(/[-|]/)[0]?.trim() || 'Game Download'
        if (res && res.method === 'bridge') {
          showHudToast('SUCCESS', toastTitle, 'Captured! Streaming directly into Zip Arcade.')
        } else {
          showHudToast('INFO', toastTitle, 'Opening Zip Arcade to capture this download...')
        }
      }
    )
  } catch {}
}, true)
