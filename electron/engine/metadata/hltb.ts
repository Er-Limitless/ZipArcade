import https from 'https'

export interface HltbStats {
  mainHours: number
  extraHours: number
  completionistHours: number
}

function httpsRequest(url: string, options: https.RequestOptions, postData?: string): Promise<{ status: number; data: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(url, options, (res) => {
      let d = ''
      res.on('data', chunk => { d += chunk.toString() })
      res.on('end', () => resolve({ status: res.statusCode || 0, data: d }))
    })
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy()
      reject(new Error(`HLTB request timed out: ${url}`))
    })
    if (postData) req.write(postData)
    req.end()
  })
}

// In-memory cache to avoid repeated queries for the same game
const cache = new Map<string, HltbStats | null>()

export async function getHltbStats(gameName: string): Promise<HltbStats | null> {
  const cleanName = gameName.trim().toLowerCase()
  if (!cleanName) return null
  if (cache.has(cleanName)) return cache.get(cleanName)!

  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'

  try {
    // 1. Obtain dynamic security token
    const initRes = await httpsRequest(`https://howlongtobeat.com/api/search/site/init?t=${Date.now()}`, {
      method: 'GET',
      headers: {
        'User-Agent': ua,
        'Referer': 'https://howlongtobeat.com/',
        'Accept': 'application/json',
      },
      timeout: 8000,
    })

    if (initRes.status !== 200 || !initRes.data) {
      cache.set(cleanName, null)
      return null
    }

    const { token } = JSON.parse(initRes.data)
    if (!token) {
      cache.set(cleanName, null)
      return null
    }

    // 2. Query search
    const terms = gameName
      .replace(/[^a-zA-Z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)

    const payload = {
      searchType: 'games',
      searchTerms: terms,
      searchPage: 1,
      size: 5,
      searchOptions: {
        games: {
          userId: 0,
          platform: '',
          sortCategory: 'popular',
          rangeCategory: 'main',
          rangeTime: { min: null, max: null },
          gameplay: { perspective: '', flow: '', genre: '', difficulty: '' },
          modifier: ''
        },
        users: { sortCategory: 'postcount' },
        lists: { sortCategory: 'follows' },
        filter: '',
        sort: 0,
        randomizer: 0
      },
      useCache: true
    }

    const searchRes = await httpsRequest('https://howlongtobeat.com/api/search/site', {
      method: 'POST',
      headers: {
        'User-Agent': ua,
        'Referer': 'https://howlongtobeat.com/',
        'Content-Type': 'application/json',
        'x-auth-token': token,
      },
      timeout: 8000,
    }, JSON.stringify(payload))

    if (searchRes.status !== 200) {
      cache.set(cleanName, null)
      return null
    }

    const json = JSON.parse(searchRes.data)
    if (!json.data || !Array.isArray(json.data) || json.data.length === 0) {
      cache.set(cleanName, null)
      return null
    }

    const best = json.data[0]
    const stats: HltbStats = {
      mainHours: Math.round((best.comp_main || 0) / 3600),
      extraHours: Math.round((best.comp_plus || 0) / 3600),
      completionistHours: Math.round((best.comp_100 || 0) / 3600),
    }

    cache.set(cleanName, stats)
    return stats
  } catch (err) {
    console.warn(`[HLTB] Failed to fetch stats for ${gameName}:`, err)
    cache.set(cleanName, null)
    return null
  }
}
