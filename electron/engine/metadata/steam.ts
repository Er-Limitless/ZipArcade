import https from 'https'
import { GameMetadata } from './index'

function httpsGet(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 10000 }, (res) => {
      let data = ''
      res.on('data', (chunk: Buffer) => { data += chunk.toString() })
      res.on('end', () => {
        try {
          resolve(JSON.parse(data))
        } catch (e) {
          reject(new Error(`Failed to parse JSON from ${url}: ${(e as Error).message}`))
        }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy()
      reject(new Error(`Request timed out: ${url}`))
    })
  })
}

function buildCoverUrl(appId: number | string): string {
  return `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`
}

function buildBackgroundUrl(appId: number | string): string {
  return `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/page_bg_generated_v6b.jpg`
}

function mapSteamSearchItem(item: any): GameMetadata {
  const appId = item.id ?? item.appid
  return {
    id: String(appId),
    provider: 'steam',
    title: item.name ?? '',
    coverUrl: item.tiny_image || buildCoverUrl(appId),
    backgroundUrl: buildBackgroundUrl(appId),
    screenshots: [],
    steamId: String(appId),
  }
}

function mapSteamDetails(appId: string, data: any): GameMetadata {
  const genres: string[] = Array.isArray(data.genres)
    ? data.genres.map((g: any) => g?.description).filter(Boolean)
    : []

  const platforms: string[] = []
  if (data.platforms?.windows) platforms.push('Windows')
  if (data.platforms?.mac) platforms.push('macOS')
  if (data.platforms?.linux) platforms.push('Linux')

  const screenshots: string[] = Array.isArray(data.screenshots)
    ? data.screenshots.map((s: any) => s?.path_full).filter(Boolean)
    : []

  const developers: string[] = Array.isArray(data.developers) ? data.developers : []
  const publishers: string[] = Array.isArray(data.publishers) ? data.publishers : []

  const releaseDate: string | undefined = data.release_date?.coming_soon === false
    ? data.release_date?.date
    : undefined

  const cover = data.header_image || data.capsule_image || buildCoverUrl(appId)

  let trailerUrl: string | undefined
  if (Array.isArray(data.movies) && data.movies.length > 0) {
    // Pick the highlight movie first or the first movie
    const movie = data.movies.find((m: any) => m?.highlight) || data.movies[0]
    if (movie) {
      if (typeof movie.hls_h264 === 'string' && movie.hls_h264) {
        trailerUrl = movie.hls_h264
      } else if (movie.mp4 && (movie.mp4.max || movie.mp4['480'])) {
        trailerUrl = movie.mp4.max || movie.mp4['480']
      } else if (movie.webm && (movie.webm.max || movie.webm['480'])) {
        trailerUrl = movie.webm.max || movie.webm['480']
      } else if (movie.id) {
        trailerUrl = `https://cdn.cloudflare.steamstatic.com/steam/apps/${movie.id}/movie480.mp4`
      }
    }
  }

  return {
    id: appId,
    provider: 'steam',
    title: data.name ?? '',
    coverUrl: cover,
    backgroundUrl:
      data.background_raw ?? data.background ?? buildBackgroundUrl(appId),
    screenshots,
    trailerUrl,
    description: data.detailed_description ?? data.about_the_game ?? undefined,
    shortDescription: data.short_description ?? undefined,
    genres,
    developer: developers[0] ?? undefined,
    publisher: publishers[0] ?? undefined,
    releaseDate,
    platforms,
    websiteUrl: data.website ?? undefined,
    steamId: appId,
  }
}

export async function searchSteam(query: string): Promise<GameMetadata[]> {
  try {
    const encodedQuery = encodeURIComponent(query)
    const url = `https://store.steampowered.com/api/storesearch/?term=${encodedQuery}&l=english&cc=US`
    const json = await httpsGet(url)
    if (!json || !json.items || !Array.isArray(json.items)) return []
    return json.items.slice(0, 10).map(mapSteamSearchItem)
  } catch {
    return []
  }
}

export async function getSteamDetails(appId: string): Promise<GameMetadata | null> {
  try {
    const url = `https://store.steampowered.com/api/appdetails?appids=${encodeURIComponent(appId)}&cc=us&l=english`
    const json = await httpsGet(url)
    if (!json || !json[appId]) return null
    const entry = json[appId]
    if (!entry.success || !entry.data) return null
    return mapSteamDetails(appId, entry.data)
  } catch {
    return null
  }
}
