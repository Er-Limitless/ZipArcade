/**
 * AnkerGames Website Adapter
 * 
 * Safely extracts publicly accessible game page information (title, poster, 
 * version, direct links) from AnkerGames public game pages.
 * 
 * Complies with strict architectural constraints:
 * - Uses ordinary public HTTP GET requests with standard user agent
 * - Never attempts to bypass CAPTCHA, Cloudflare challenges, or paywalls
 * - If protected or redirecting, falls back to browser delegation
 */

import * as https from 'https'
import * as http from 'http'
import { WebsiteAdapter, AdapterResult } from './types'

export class AnkerGamesAdapter implements WebsiteAdapter {
  readonly id = 'ankergames'
  readonly name = 'AnkerGames'
  readonly defaultDomain = 'ankergames.net'

  canHandle(url: string): boolean {
    try {
      const parsed = new URL(url)
      const host = parsed.hostname.toLowerCase()
      // If it's a download proxy or direct download endpoint, handle as direct stream
      if (host.includes('dlproxy') || parsed.pathname.includes('/download/')) {
        return false
      }
      return host.includes('ankergames') || host.includes('anker-games')
    } catch {
      return false
    }
  }

  async resolve(url: string): Promise<AdapterResult> {
    const domain = new URL(url).hostname

    try {
      const html = await this._fetchHtml(url)
      if (!html) {
        return {
          isSupported: true,
          domain,
          requiresBrowser: true,
          message: 'Could not fetch public page content. Please open in browser or paste direct download link.'
        }
      }

      // Check for anti-bot or verification challenge pages
      if (
        html.includes('cf-browser-verification') ||
        html.includes('Attention Required! | Cloudflare') ||
        html.includes('challenge-platform')
      ) {
        return {
          isSupported: true,
          domain,
          requiresBrowser: true,
          message: 'Page is protected by Cloudflare bot verification. Open in browser to copy direct download URL.'
        }
      }

      // Extract title from og:title, <title>, or h1
      let title: string | undefined
      const ogTitleMatch = html.match(/<meta\s+property=["']og:title["']\s+content=["'](.*?)["']/i)
      if (ogTitleMatch) {
        title = this._cleanTitle(ogTitleMatch[1])
      } else {
        const titleTag = html.match(/<title>(.*?)<\/title>/i)
        if (titleTag) {
          title = this._cleanTitle(titleTag[1])
        }
      }

      // Extract cover image from og:image
      let coverUrl: string | undefined
      const ogImageMatch = html.match(/<meta\s+property=["']og:image["']\s+content=["'](.*?)["']/i)
      if (ogImageMatch) {
        coverUrl = ogImageMatch[1]
      }

      // Extract description from og:description
      let description: string | undefined
      const ogDescMatch = html.match(/<meta\s+property=["']og:description["']\s+content=["'](.*?)["']/i)
      if (ogDescMatch) {
        description = ogDescMatch[1]
      }

      // Look for public download links on page (e.g. .zip, .rar, direct mirrors)
      const directLinks: string[] = []
      const linkRegex = /href=["'](https?:\/\/[^"']+\.(?:zip|rar|7z))["']/gi
      let match: RegExpExecArray | null
      while ((match = linkRegex.exec(html)) !== null) {
        if (!directLinks.includes(match[1])) {
          directLinks.push(match[1])
        }
      }

      return {
        isSupported: true,
        domain,
        gameTitle: title,
        coverUrl,
        description,
        downloadUrls: directLinks,
        directDownloadUrl: directLinks[0],
        requiresBrowser: directLinks.length === 0,
        message: directLinks.length > 0
          ? `Found ${directLinks.length} direct download link(s) on game page.`
          : 'Game recognized. Direct download link requires browser interaction.'
      }

    } catch (err: any) {
      return {
        isSupported: true,
        domain,
        requiresBrowser: true,
        message: `Could not resolve page: ${err.message}`
      }
    }
  }

  private _cleanTitle(raw: string): string {
    const cleaned = raw
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&#039;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\|.*$/g, '')
      .replace(/- AnkerGames.*$/gi, '')
      .replace(/Free Download.*$/gi, '')
      .replace(/Download.*$/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!cleaned || cleaned.length > 100 || /just a moment|attention required|cloudflare|403|404/i.test(cleaned)) {
      return ''
    }
    return cleaned
  }

  private _fetchHtml(url: string): Promise<string> {
    return new Promise((resolve) => {
      const parsed = new URL(url)
      const lib = parsed.protocol === 'https:' ? https : http

      const req = lib.request(
        url,
        {
          method: 'GET',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.5'
          }
        },
        (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            this._fetchHtml(res.headers.location).then(resolve)
            return
          }
          if (!res.statusCode || res.statusCode >= 400) {
            resolve('')
            return
          }
          let data = ''
          res.on('data', chunk => data += chunk)
          res.on('end', () => resolve(data))
          res.on('error', () => resolve(''))
        }
      )
      req.setTimeout(8000, () => { req.destroy(); resolve('') })
      req.on('error', () => resolve(''))
      req.end()
    })
  }
}
