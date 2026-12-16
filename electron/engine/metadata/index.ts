import path from 'path'
import { searchRawg, getRawgDetails } from './rawg'
import { searchSteam, getSteamDetails } from './steam'
import getDB from '../../db/schema'
import { adapters } from '../adapters'
import { inspectRemote, extractGameTitleFromFilename } from '../archiveInspector'

import { getHltbStats } from './hltb'

export interface GameMetadata {
  id: string
  provider: string // 'rawg' | 'steam' | 'manual'
  title: string
  coverUrl?: string
  backgroundUrl?: string
  trailerUrl?: string
  screenshots?: string[]
  description?: string
  shortDescription?: string
  genres?: string[]
  developer?: string
  publisher?: string
  releaseDate?: string
  platforms?: string[]
  playtimeMain?: number // hours
  playtimeMainExtra?: number
  playtimeCompletionist?: number
  steamId?: string
  rawgId?: string
  igdbId?: string
  websiteUrl?: string
}

function getRawgApiKey(): string {
  try {
    const db = getDB()
    const row = db.prepare("SELECT value FROM settings WHERE key = 'rawgApiKey'").get() as
      | { value: string }
      | undefined
    if (!row) return ''
    try {
      return JSON.parse(row.value) ?? ''
    } catch {
      return row.value ?? ''
    }
  } catch {
    return ''
  }
}

function isGibberishOrToken(str: string): boolean {
  if (!str) return true
  const trimmed = str.trim()
  if (!trimmed || trimmed.length > 100 || /^https?:\/\//i.test(trimmed)) return true
  if (/^[a-z0-9-]+\.(?:net|com|org|uk|io|to|site|gg)$/i.test(trimmed)) return true
  if (/^(ankergames|anker\s*games(?:\.net)?|steamrip(?:\.com)?|dlproxy(?:\.uk)?|fitgirl|dodi|download|game\s*download)$/i.test(trimmed)) {
    return true
  }
  const stripped = trimmed.replace(/\s+/g, '')
  // Very long uninterrupted token or hash
  if (stripped.length > 25 && !trimmed.includes(' ') && !trimmed.includes('-')) return true
  if (stripped.length > 20 && /^[a-zA-Z0-9_\-=]+$/.test(stripped) && !/[aeiou]{2,}/i.test(stripped)) return true
  if (/^[a-f0-9]{24,}$/i.test(stripped)) return true
  if (/^[a-zA-Z0-9_\-=+/]{30,}$/.test(trimmed)) return true
  const parts = trimmed.split(/[\s\-_.+/=]+/).filter(Boolean)
  if (parts.some(p => p.length >= 16 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /[0-9]/.test(p))) return true
  return false
}

/**
 * Extracts a human-readable game name from a download URL.
 * Strips the path, extension, replaces separators, and title-cases.
 */
function extractNameFromUrl(url: string): string {
  try {
    const urlObj = new URL(url)
    const segments = urlObj.pathname.split('/').filter(Boolean)
    const last = segments[segments.length - 1] ?? ''
    if (isGibberishOrToken(last)) return ''
    // Remove common archive extensions
    const withoutExt = last.replace(/\.(zip|rar|7z|tar\.gz|tar\.bz2|gz|bz2|iso|exe|msi|dmg)$/i, '')
    // Replace dashes, underscores, dots with spaces
    const spaced = withoutExt.replace(/[-_.+]/g, ' ').replace(/\s+/g, ' ').trim()
    if (isGibberishOrToken(spaced)) return ''
    // Title-case
    return spaced
      .split(' ')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ')
  } catch {
    return ''
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    promise
      .then((res) => { clearTimeout(timer); resolve(res) })
      .catch(() => { clearTimeout(timer); resolve(fallback) })
  })
}

function cleanPageTitleHint(rawTitle?: string): string {
  if (!rawTitle) return ''
  const cleaned = rawTitle
    .replace(/\s*[-|–—]\s*(AnkerGames|Anker\s*Games|SteamRIP|FitGirl\s*Repacks?|DODI\s*Repacks?|Gofile|Pixeldrain|1fichier|MediaFire|Buzzheavier).*$/i, '')
    .replace(/\b(Free\s+Download|PC\s+Game\s+Download|Direct\s+Download|Repack|Pre-Installed)\b.*$/i, '')
    .replace(/\([^)]*(?:v\d|build|repack|fitgirl|ankergames|steamrip|gog)[^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return isGibberishOrToken(cleaned) ? '' : cleaned
}

export async function recognizeFromUrl(
  url: string,
  hints?: { filename?: string; pageUrl?: string; pageTitle?: string }
): Promise<GameMetadata | null> {
  // 1. Check if a dedicated website adapter handles this domain (e.g. AnkerGames game page)
  let name = ''
  let adapterCover: string | undefined
  let adapterDesc: string | undefined
  const adapterRes = await withTimeout(adapters.resolveUrl(url), 6000, null)
  if (adapterRes?.gameTitle && !isGibberishOrToken(adapterRes.gameTitle)) {
    name = adapterRes.gameTitle
    adapterCover = adapterRes.coverUrl
    adapterDesc = adapterRes.description
  } else {
    name = extractNameFromUrl(url)
  }

  // 2. Try caller hints (extension filename, pageTitle, or pageUrl slug) before making extra network probes
  if ((!name || isGibberishOrToken(name)) && hints?.filename) {
    const fnTitle = extractGameTitleFromFilename(hints.filename)
    if (fnTitle && !isGibberishOrToken(fnTitle)) name = fnTitle
  }
  if ((!name || isGibberishOrToken(name)) && hints?.pageTitle) {
    const ptTitle = cleanPageTitleHint(hints.pageTitle)
    if (ptTitle && !isGibberishOrToken(ptTitle)) name = ptTitle
  }
  if ((!name || isGibberishOrToken(name)) && hints?.pageUrl) {
    const puTitle = extractNameFromUrl(hints.pageUrl)
    if (puTitle && !isGibberishOrToken(puTitle)) name = puTitle
  }

  // 3. If name is still empty or gibberish, probe remote headers/ZIP CD (shares in-flight inspectRemote promise!)
  if (!name || isGibberishOrToken(name)) {
    const inspectData = await withTimeout(inspectRemote(url, hints?.pageUrl), 15000, null)
    if (inspectData?.filename) {
      const titleFromFn = extractGameTitleFromFilename(inspectData.filename)
      if (titleFromFn && !isGibberishOrToken(titleFromFn)) {
        name = titleFromFn
      }
    }
  }

  if (!name || isGibberishOrToken(name)) return null

  const apiKey = getRawgApiKey()
  const normQuery = name.toLowerCase().trim()

  let result: GameMetadata | null = null

  if (apiKey) {
    const rawgResults = await searchRawg(name, apiKey)
    if (rawgResults.length > 0) {
      const best =
        rawgResults.find(r => r.title?.toLowerCase().trim() === normQuery) ||
        rawgResults[0]
      const details = await getRawgDetails(best.rawgId ?? best.id, apiKey)
      result = details ?? best
    }
  }

  // Fallback: Steam search (No API key required), preferring exact title match
  if (!result) {
    const steamResults = await searchSteam(name)
    if (steamResults.length > 0) {
      const best =
        steamResults.find(r => r.title?.toLowerCase().trim() === normQuery) ||
        steamResults.find(r => r.title?.toLowerCase().startsWith(normQuery)) ||
        steamResults[0]
      if (best.steamId) {
        const details = await getSteamDetails(best.steamId)
        result = details ?? best
      } else {
        result = best
      }
    }
  }

  // Fallback: return extracted metadata
  if (!result && name) {
    result = {
      id: name.toLowerCase().replace(/\s+/g, '-'),
      provider: adapterCover ? 'adapter' : 'url',
      title: name,
      coverUrl: adapterCover,
      description: adapterDesc,
    }
  }

  if (result) {
    // Automatically enrich with live HowLongToBeat stats (strictly bounded to 3.5s so analysis never hangs)
    const hltb = await withTimeout(getHltbStats(result.title || name), 3500, null)
    if (hltb) {
      result.playtimeMain = hltb.mainHours
      result.playtimeMainExtra = hltb.extraHours
      result.playtimeCompletionist = hltb.completionistHours
    }
  }

  return result
}

export async function getGameHltb(gameName: string) {
  return getHltbStats(gameName)
}

export async function searchGames(query: string): Promise<GameMetadata[]> {
  const apiKey = getRawgApiKey()

  if (apiKey) {
    const rawgResults = await searchRawg(query, apiKey)
    if (rawgResults.length > 0) return rawgResults.slice(0, 10)
  }

  // Fallback to Steam
  const steamResults = await searchSteam(query)
  return steamResults.slice(0, 10)
}

export async function getGameDetails(id: string, provider: string): Promise<GameMetadata | null> {
  const apiKey = getRawgApiKey()

  if (provider === 'rawg') {
    if (!apiKey) return null
    return getRawgDetails(id, apiKey)
  }

  if (provider === 'steam') {
    return getSteamDetails(id)
  }

  // Unknown provider — try both
  if (apiKey) {
    const rawg = await getRawgDetails(id, apiKey)
    if (rawg) return rawg
  }

  return getSteamDetails(id)
}
