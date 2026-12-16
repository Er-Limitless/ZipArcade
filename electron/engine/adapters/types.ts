/**
 * Website Adapter Architecture
 * 
 * Modular adapter interface for game information and download pages.
 * Isolates website-specific DOM/page scraping logic so it can be updated
 * independently without modifying the core download engine.
 */

export interface AdapterResult {
  isSupported: boolean
  domain: string
  gameTitle?: string
  coverUrl?: string
  version?: string
  description?: string
  estimatedSize?: number
  downloadUrls?: string[]
  directDownloadUrl?: string
  requiresBrowser?: boolean
  message?: string
}

export interface WebsiteAdapter {
  readonly id: string
  readonly name: string
  readonly defaultDomain: string

  /**
   * Returns true if this adapter handles the specified URL or hostname.
   */
  canHandle(url: string): boolean

  /**
   * Resolves publicly available page information and permitted download links.
   * Does NOT bypass CAPTCHA, logins, DRM, or anti-bot protections.
   * If automated resolution is prevented, returns requiresBrowser=true with guidance.
   */
  resolve(url: string): Promise<AdapterResult>
}
