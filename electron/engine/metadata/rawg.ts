import https from 'https'
import { GameMetadata } from './index'

const RAWG_BASE = 'https://api.rawg.io/api'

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

function mapRawgGame(game: any): GameMetadata {
  const platforms: string[] = Array.isArray(game.platforms)
    ? game.platforms.map((p: any) => p?.platform?.name).filter(Boolean)
    : []

  const genres: string[] = Array.isArray(game.genres)
    ? game.genres.map((g: any) => g?.name).filter(Boolean)
    : []

  const developers: string[] = Array.isArray(game.developers)
    ? game.developers.map((d: any) => d?.name).filter(Boolean)
    : []

  const publishers: string[] = Array.isArray(game.publishers)
    ? game.publishers.map((p: any) => p?.name).filter(Boolean)
    : []

  return {
    id: String(game.id),
    provider: 'rawg',
    title: game.name ?? '',
    coverUrl: game.background_image ?? undefined,
    backgroundUrl: game.background_image ?? undefined,
    screenshots: [],
    description: game.description ?? game.description_raw ?? undefined,
    shortDescription: undefined,
    genres,
    developer: developers[0] ?? undefined,
    publisher: publishers[0] ?? undefined,
    releaseDate: game.released ?? undefined,
    platforms,
    playtimeMain: game.playtime ?? undefined,
    websiteUrl: game.website ?? undefined,
    rawgId: String(game.id),
    steamId: game.stores
      ? (() => {
          const steamStore = game.stores?.find?.((s: any) => s?.store?.slug === 'steam')
          return steamStore?.url_en
            ? steamStore.url_en.match(/\/app\/(\d+)/)?.[1]
            : undefined
        })()
      : undefined,
  }
}

export async function searchRawg(query: string, apiKey: string): Promise<GameMetadata[]> {
  try {
    const encodedQuery = encodeURIComponent(query)
    const url = `${RAWG_BASE}/games?search=${encodedQuery}&page_size=10&key=${encodeURIComponent(apiKey)}`
    const json = await httpsGet(url)
    if (!json || !Array.isArray(json.results)) return []
    return json.results.map(mapRawgGame)
  } catch {
    return []
  }
}

export async function getRawgDetails(id: string, apiKey: string): Promise<GameMetadata | null> {
  try {
    const encodedKey = encodeURIComponent(apiKey)
    const detailUrl = `${RAWG_BASE}/games/${encodeURIComponent(id)}?key=${encodedKey}`
    const screenshotsUrl = `${RAWG_BASE}/games/${encodeURIComponent(id)}/screenshots?key=${encodedKey}`

    const [gameJson, screenshotsJson] = await Promise.all([
      httpsGet(detailUrl).catch(() => null),
      httpsGet(screenshotsUrl).catch(() => null),
    ])

    if (!gameJson || gameJson.detail === 'Not found.') return null

    const metadata = mapRawgGame(gameJson)

    if (screenshotsJson && Array.isArray(screenshotsJson.results)) {
      metadata.screenshots = screenshotsJson.results
        .map((s: any) => s?.image)
        .filter(Boolean)
    }

    return metadata
  } catch {
    return null
  }
}
