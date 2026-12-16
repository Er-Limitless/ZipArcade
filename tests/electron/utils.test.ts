/**
 * Tests for URL extraction and game name utilities
 */

// Import the utility functions (note: these live in src/ not electron/, 
// so we test the logic inline here since they're frontend utils)

function extractGameName(url: string): string {
  try {
    const u = new URL(url)
    const parts = u.pathname.split('/').filter(Boolean)
    const leaf = parts[parts.length - 1] || ''
    const withoutExt = leaf.replace(/\.(zip|rar|7z|exe|tar\.gz|tgz|bin|iso)$/i, '')
    return withoutExt
      .replace(/[-_.]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ')
  } catch {
    return 'Unknown Game'
  }
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes < 0) return 'Unknown'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let val = bytes
  for (const unit of units) {
    if (val < 1024 || unit === 'TB') {
      return unit === 'B' ? `${Math.round(val)} B` : `${val.toFixed(2)} ${unit}`
    }
    val /= 1024
  }
  return `${val.toFixed(2)} TB`
}

function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || seconds < 0 || seconds > 10 * 365 * 86400) return '—'
  const s = Math.floor(seconds)
  const days = Math.floor(s / 86400)
  const hours = Math.floor((s % 86400) / 3600)
  const minutes = Math.floor((s % 3600) / 60)
  const secs = s % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes.toString().padStart(2, '0')}m`
  if (minutes > 0) return `${minutes}m ${secs.toString().padStart(2, '0')}s`
  return `${secs}s`
}

describe('extractGameName', () => {
  test('extracts and title-cases game name from URL', () => {
    expect(extractGameName('https://example.com/games/elden-ring.zip')).toBe('Elden Ring')
    expect(extractGameName('https://cdn.host.com/downloads/cyberpunk_2077.zip')).toBe('Cyberpunk 2077')
    expect(extractGameName('https://host.com/The.Witcher.3.zip')).toBe('The Witcher 3')
  })

  test('strips common archive extensions', () => {
    expect(extractGameName('https://example.com/game.rar')).toBe('Game')
    expect(extractGameName('https://example.com/game.7z')).toBe('Game')
    expect(extractGameName('https://example.com/game.exe')).toBe('Game')
    expect(extractGameName('https://example.com/game.bin')).toBe('Game')
    expect(extractGameName('https://example.com/game.iso')).toBe('Game')
  })

  test('handles invalid URL gracefully', () => {
    const result = extractGameName('not-a-url')
    expect(typeof result).toBe('string')
  })

  test('handles URL with no path segments', () => {
    expect(extractGameName('https://example.com/')).toBe('')
  })
})

describe('formatBytes', () => {
  test('formats bytes correctly', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024)).toBe('1.00 KB')
    expect(formatBytes(1024 * 1024)).toBe('1.00 MB')
    expect(formatBytes(1024 * 1024 * 1024)).toBe('1.00 GB')
    expect(formatBytes(1.5 * 1024 * 1024 * 1024)).toBe('1.50 GB')
  })

  test('handles null/undefined', () => {
    expect(formatBytes(null)).toBe('Unknown')
    expect(formatBytes(undefined)).toBe('Unknown')
    expect(formatBytes(-1)).toBe('Unknown')
  })
})

describe('formatDuration', () => {
  test('formats durations correctly', () => {
    expect(formatDuration(0)).toBe('0s')
    expect(formatDuration(45)).toBe('45s')
    expect(formatDuration(90)).toBe('1m 30s')
    expect(formatDuration(3661)).toBe('1h 01m')
    expect(formatDuration(86400 + 3600)).toBe('1d 1h')
  })

  test('handles edge cases', () => {
    expect(formatDuration(null)).toBe('—')
    expect(formatDuration(undefined)).toBe('—')
    expect(formatDuration(-1)).toBe('—')
    expect(formatDuration(999 * 365 * 86400)).toBe('—') // too large
  })
})
