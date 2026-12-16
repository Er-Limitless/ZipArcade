/**
 * Adapter Registry and Resolution Manager
 */

import { WebsiteAdapter, AdapterResult } from './types'
import { AnkerGamesAdapter } from './ankergames'

class AdapterRegistry {
  private adapters: WebsiteAdapter[] = []

  constructor() {
    this.register(new AnkerGamesAdapter())
  }

  register(adapter: WebsiteAdapter): void {
    this.adapters.push(adapter)
  }

  findAdapter(url: string): WebsiteAdapter | undefined {
    return this.adapters.find(a => a.canHandle(url))
  }

  async resolveUrl(url: string): Promise<AdapterResult> {
    const adapter = this.findAdapter(url)
    if (adapter) {
      return adapter.resolve(url)
    }

    // Default resolution for direct download streams and file links
    let domain = 'unknown'
    let pathname = ''
    try {
      const u = new URL(url)
      domain = u.hostname
      pathname = u.pathname.toLowerCase()
    } catch {}

    if (/\.acpkg(?:[?#]|$)/i.test(pathname) || /\.acpkg(?:[?#]|$)/i.test(url)) {
      return {
        isSupported: false,
        domain,
        requiresBrowser: false,
        message: 'Unsupported format: .acpkg packages are proprietary and no longer supported. Use a standard .zip or .rar download link.'
      }
    }

    const isArchiveExt = /\.(?:zip|rar|7z|tar\.gz|tar\.bz2|iso|exe)$/i.test(url)
    const isDownloadPath = pathname.includes('/download') || pathname.includes('/dl/') || pathname.includes('/file/') || url.includes('?sig=') || url.includes('?token=') || url.includes('&sig=') || url.includes('&token=')
    const isKnownCdn = /dlproxy|qiwi|gofile|pixeldrain|buzzheavier|datanodes|1fichier|mediafire/i.test(domain)

    const isDirectDownload = isArchiveExt || isDownloadPath || isKnownCdn

    return {
      isSupported: true,
      domain,
      directDownloadUrl: url,
      requiresBrowser: !isDirectDownload,
      message: isDirectDownload
        ? 'Direct archive stream detected. Ready for high-speed download and stream-extraction.'
        : 'Web link detected. If this is a direct download link, you can start downloading immediately.'
    }
  }
}

export const adapters = new AdapterRegistry()
export * from './types'
export * from './ankergames'
