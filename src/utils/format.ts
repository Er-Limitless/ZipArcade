/**
 * formatBytes – converts raw byte count to human-readable string.
 * Returns '—' for null/undefined/NaN inputs.
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || isNaN(bytes as number)) return '—'
  const b = bytes as number
  if (b < 0) return '—'
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`
  if (b < 1024 * 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`
  return `${(b / (1024 * 1024 * 1024 * 1024)).toFixed(2)} TB`
}

/**
 * formatDuration – converts seconds to human-readable time string.
 * Returns '—' for null/undefined/NaN inputs.
 * Examples: 45 → '45s', 130 → '2m 10s', 3665 → '1h 1m', 90000 → '1d 1h'
 */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || isNaN(seconds as number) || (seconds as number) < 0) return '—'
  const s = Math.floor(seconds as number)
  if (s < 60) return `${s}s`
  const mins = Math.floor(s / 60)
  const secs = s % 60
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`
}

/**
 * formatSpeed – formats megabits/megabytes per second.
 * Input is MB/s (megabytes per second).
 * Returns '—' for zero or negative values.
 */
export function formatSpeed(mbps: number): string {
  if (!mbps || mbps <= 0) return '—'
  if (mbps < 1) return `${(mbps * 1024).toFixed(0)} KB/s`
  return `${mbps.toFixed(1)} MB/s`
}

/**
 * formatDate – returns a relative time string for recent timestamps,
 * falling back to absolute date for older ones.
 * Input is a Unix timestamp in milliseconds.
 */
export function formatDate(timestamp: number): string {
  if (!timestamp) return '—'
  const now = Date.now()
  const diff = now - timestamp // ms
  const seconds = Math.floor(diff / 1000)

  if (seconds < 60) return 'just now'
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60)
    return `${m} minute${m !== 1 ? 's' : ''} ago`
  }
  if (seconds < 86400) {
    const h = Math.floor(seconds / 3600)
    return `${h} hour${h !== 1 ? 's' : ''} ago`
  }
  if (seconds < 86400 * 2) return 'yesterday'
  if (seconds < 86400 * 7) {
    const d = Math.floor(seconds / 86400)
    return `${d} days ago`
  }
  // Absolute date for older timestamps
  return new Date(timestamp).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

/**
 * extractDomain – returns the hostname from a URL string.
 * Returns the raw string if parsing fails.
 */
export function extractDomain(url: string): string {
  if (!url) return ''
  try {
    const parsed = new URL(url)
    // Remove 'www.' prefix for cleanliness
    return parsed.hostname.replace(/^www\./, '')
  } catch {
    // Try simple regex extraction
    const match = url.match(/^(?:https?:\/\/)?([^/?\s]+)/)
    return match ? match[1].replace(/^www\./, '') : url
  }
}

/**
 * isTokenOrGibberish – detects random hashes, encrypted base64 CDN tokens, or URL blobs
 * so they are never presented as a game title or used as a Windows folder name.
 */
export function isTokenOrGibberish(raw: string): boolean {
  if (!raw) return false
  const trimmed = raw.trim()
  if (!trimmed) return false

  // Reject absurdly long unbroken strings or URLs
  if (trimmed.length > 120) return true
  if (/^https?:\/\//i.test(trimmed)) return true

  const stripped = trimmed.replace(/\s+/g, '')
  if (stripped.length > 26 && !trimmed.includes(' ') && !trimmed.includes('-') && !trimmed.includes('_') && !trimmed.includes('.')) {
    return true
  }

  // Split by common separators and inspect token chunks (e.g. dlproxy base64 tokens containing - and _)
  const parts = trimmed.split(/[\s\-_.+/=]+/).filter(Boolean)
  const isRandomChunk = (p: string) =>
    p.length >= 16 &&
    /[a-z]/.test(p) &&
    /[A-Z]/.test(p) &&
    /[0-9]/.test(p)

  if (parts.some(isRandomChunk)) return true

  // Hex hashes (MD5/SHA1/SHA256)
  if (parts.some(p => /^[a-f0-9]{24,}$/i.test(p))) return true

  // Reject bare domains / site names (e.g. ankergames.net, steamrip.com, dlproxy.uk)
  if (/^[a-z0-9-]+\.(?:net|com|org|uk|io|to|site|gg|me|cc|tv)$/i.test(trimmed)) return true
  if (/^(ankergames|anker\s*games(?:\.net)?|steamrip(?:\.com)?|dlproxy(?:\.uk)?|fitgirl|dodi|download|game\s*download)$/i.test(trimmed)) {
    return true
  }

  // Long base64-like tokens joined by - or _ with no real dictionary words
  if (!trimmed.includes(' ') && /^[a-zA-Z0-9_\-=+/]{32,}$/.test(trimmed)) {
    const longMixedParts = parts.filter(p => p.length >= 10 && /[0-9]/.test(p) && /[a-zA-Z]/.test(p))
    if (longMixedParts.length >= 2 || parts.length >= 6 && trimmed.length > 45) return true
  }

  return false
}

/**
 * cleanPageTitleToGameTitle – extracts a clean game title from a browser tab title.
 * Example: 'Elden Ring Free Download (v1.12) - AnkerGames' -> 'Elden Ring'
 */
export function cleanPageTitleToGameTitle(rawTitle: string): string {
  if (!rawTitle) return ''
  let cleaned = rawTitle
    .replace(/\s*[-|–—]\s*(AnkerGames|Anker\s*Games|SteamRIP|FitGirl\s*Repacks?|DODI\s*Repacks?|Gofile|Pixeldrain|1fichier|MediaFire|Buzzheavier).*$/i, '')
    .replace(/\b(Free\s+Download|PC\s+Game\s+Download|Direct\s+Download|Repack|Pre-Installed)\b.*$/i, '')
    .replace(/\([^)]*(?:v\d|build|repack|fitgirl|ankergames|steamrip|gog)[^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned || isTokenOrGibberish(cleaned) || cleaned.length > 90) {
    return ''
  }
  return cleaned
}

/**
 * cleanFilenameToGameTitle – removes release groups, scene tags, repack tags,
 * archive extensions, replaces separators with spaces, and title-cases the result.
 * Example: 'Townscaper-AnkerGames.zip' -> 'Townscaper'
 */
export function cleanFilenameToGameTitle(raw: string): string {
  if (!raw) return ''
  if (isTokenOrGibberish(raw)) {
    return 'Game Download'
  }
  // Strip archive extensions
  let cleaned = raw.replace(/\.(zip|rar|7z|tar\.gz|tar\.bz2|iso|exe)$/i, '')
  // Strip release groups, repack tags, and website tags
  cleaned = cleaned.replace(/[-_.]?(AnkerGames|FitGirl|DODI|ElAmigos|CODEX|SKIDROW|FLT|TENOKE|RUNE|GoldBerg|CPY|PLAZA|GOG|Repack|Portable|SteamRip|Build\.\d+|v\d+(\.\d+)*)/gi, '')
  // Replace separators with spaces
  cleaned = cleaned.replace(/[-_.]+/g, ' ')
  cleaned = cleaned.replace(/\s{2,}/g, ' ').trim()
  if (!cleaned || isTokenOrGibberish(cleaned)) return 'Game Download'
  const result = cleanTitle(cleaned)
  return result.slice(0, 90)
}

/**
 * extractGameName – heuristically extracts a game name from a URL path or filename.
 * Uses filename if available, or the last meaningful path segment.
 */
export function extractGameName(url: string, filename?: string): string {
  if (filename) {
    const fromFilename = cleanFilenameToGameTitle(filename)
    if (fromFilename && fromFilename !== 'Game Download') return fromFilename
  }
  if (!url) return 'Game Download'
  try {
    const parsed = new URL(url)
    const segments = parsed.pathname
      .split('/')
      .filter(Boolean)
      .filter(s => !/^\d+$/.test(s)) // skip pure numeric segments

    // Find the last segment that looks like a name (not a file extension or short token)
    const reversed = [...segments].reverse()
    const candidate = reversed.find(s => s.length > 3 && !s.startsWith('download') && !/^(game|games|download|dl|file|u|d)$/i.test(s)) ?? reversed[0]

    if (!candidate) return 'Game Download'

    // Check if candidate looks like a token/hash/gibberish
    if (isTokenOrGibberish(candidate)) {
      return 'Game Download'
    }

    const withoutExt = candidate.replace(/\.[a-z0-9]{1,5}$/i, '')
    const res = cleanFilenameToGameTitle(withoutExt)
    return res && !isTokenOrGibberish(res) ? res : 'Game Download'
  } catch {
    return 'Game Download'
  }
}

const ROMAN_NUMERALS = new Set(['II', 'III', 'IV', 'VI', 'VII', 'VIII', 'IX', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI'])

/**
 * cleanTitle – removes file extensions, replaces separators (dashes/underscores/dots)
 * with spaces, and title-cases the result while keeping Roman numerals uppercase.
 */
export function cleanTitle(raw: string): string {
  if (!raw) return ''
  // Remove common file extensions
  let cleaned = raw.replace(/\.(zip|rar|7z|tar|gz|iso|exe|msi|pkg|dmg|apk|xz|zst)$/i, '')
  // Replace separators with spaces
  cleaned = cleaned.replace(/[-_.]+/g, ' ')
  // Collapse multiple spaces
  cleaned = cleaned.replace(/\s{2,}/g, ' ').trim()
  // Title-case: capitalize first letter of each word, preserve Roman numerals
  return cleaned
    .split(' ')
    .filter(Boolean)
    .map((word, idx) => {
      const upper = word.toUpperCase()
      if (ROMAN_NUMERALS.has(upper)) return upper
      // Keep short articles/prepositions lowercase unless first word
      const lower = ['a', 'an', 'the', 'of', 'in', 'on', 'at', 'to', 'and', 'or', 'but']
      return lower.includes(word.toLowerCase()) && idx !== 0
        ? word.toLowerCase()
        : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
    })
    .join(' ')
}

/**
 * statusColor – returns a Tailwind text color class for a given download status.
 */
export function statusColor(status: string): string {
  switch (status) {
    case 'Downloading':
    case 'Starting':
      return 'text-blue-400'
    case 'Completed':
    case 'Verifying':
      return 'text-green-400'
    case 'Error':
    case 'Failed':
      return 'text-red-400'
    case 'Paused':
    case 'Pausing':
    case 'Interrupted':
      return 'text-yellow-400'
    case 'Extracting':
      return 'text-cyan-400'
    case 'Queued':
    case 'Inspecting':
      return 'text-nf-text-dim'
    case 'Cancelled':
      return 'text-gray-500'
    default:
      return 'text-nf-text-dim'
  }
}

/**
 * statusBg – returns a Tailwind background color class for a given download status.
 */
export function statusBg(status: string): string {
  switch (status) {
    case 'Downloading':
    case 'Starting':
      return 'bg-blue-500/20'
    case 'Completed':
    case 'Verifying':
      return 'bg-green-500/20'
    case 'Error':
    case 'Failed':
      return 'bg-red-500/20'
    case 'Paused':
    case 'Pausing':
    case 'Interrupted':
      return 'bg-yellow-500/20'
    case 'Extracting':
      return 'bg-cyan-500/20'
    case 'Queued':
    case 'Inspecting':
      return 'bg-nf-border/40'
    case 'Cancelled':
      return 'bg-gray-600/20'
    default:
      return 'bg-nf-border/40'
  }
}
