/**
 * Archive Inspector
 *
 * Reads the ZIP / ZIP64 central directory via HTTP Range requests without
 * downloading the entire archive, and gathers Content-Length / Content-Disposition
 * metadata for direct HTTP downloads.
 */

import * as https from 'https'
import * as http from 'http'

export interface InspectionResult {
  payloadBytes: number | null
  estimatedPayloadBytes?: number | null
  downloadBytes: number | null
  filesCount: number | null
  source: string
  note: string
  urlFinal: string
  filename?: string
  contentType?: string
}

function estimateExtractedBytes(downloadBytes: number | null, filename?: string, url?: string): number | null {
  if (downloadBytes == null || downloadBytes <= 0) return null
  const hint = `${filename || ''} ${url || ''}`.toLowerCase()
  if (/\.(iso|exe|msi|bin|img|dmg|vhd|vhdx|pkg)(?:[?#]|$)/i.test(hint)) {
    return downloadBytes
  }
  if (/\.(zip|rar|7z|tar\.gz|tgz|tar\.xz|txz)(?:[?#]|$)/i.test(hint)) {
    return Math.round(downloadBytes * 1.18)
  }
  return Math.round(downloadBytes * 1.15)
}

const MAX_CENTRAL_DIRECTORY = 32 * 1024 * 1024 // 32 MiB
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const ROMAN_NUMERALS = new Set(['II', 'III', 'IV', 'VI', 'VII', 'VIII', 'IX', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI'])

// Deduplicate simultaneous in-flight inspectRemote calls (e.g., Downloads.tsx inspect + metadata.recognize)
const inFlightInspections = new Map<string, Promise<InspectionResult>>()

function parseContentDispositionFilename(cd?: string): string | undefined {
  if (!cd) return undefined
  try {
    const starMatch = cd.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i)
    const rawMatch = starMatch || cd.match(/filename\s*=\s*"?([^";\r\n]+)"?/i)
    if (rawMatch && rawMatch[1]) {
      let decoded = rawMatch[1].replace(/["']/g, '').trim()
      try { decoded = decodeURIComponent(decoded) } catch {}
      if (decoded && decoded.length <= 180) {
        return decoded
      }
    }
  } catch {}
  return undefined
}

export async function inspectRemote(url: string, referrer?: string): Promise<InspectionResult> {
  const cacheKey = `${url}::${referrer || ''}`
  const existing = inFlightInspections.get(cacheKey)
  if (existing) {
    return existing.then(res => ({ ...res }))
  }

  const runPromise = _inspectRemoteUncached(url, referrer)
    .finally(() => {
      inFlightInspections.delete(cacheKey)
    })

  inFlightInspections.set(cacheKey, runPromise)
  return runPromise.then(res => ({ ...res }))
}

async function _inspectRemoteUncached(url: string, referrer?: string): Promise<InspectionResult> {
  const result: InspectionResult = {
    payloadBytes: null,
    downloadBytes: null,
    filesCount: null,
    source: 'unknown',
    note: 'The server does not expose enough archive metadata for a pre-download size estimate.',
    urlFinal: url
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      result.note = 'Only HTTP and HTTPS URLs are supported for archive inspection.'
      return result
    }
  } catch {
    result.note = 'Invalid URL format.'
    return result
  }

  // Reject unsupported proprietary .acpkg format clearly
  const pathLower = parsedUrl.pathname.toLowerCase()
  if (/\.acpkg(?:[?#]|$)/i.test(pathLower) || /\.acpkg(?:[?#]|$)/i.test(url)) {
    result.source = 'unsupported'
    result.note = 'Unsupported format: .acpkg packages are proprietary and no longer supported. Please use a standard .zip or .rar download link.'
    return result
  }

  // --- Start immediately with HTTP Range tail fetch: gives Content-Range total size, Content-Disposition filename, Content-Type AND EOCD ---
  let tailResult = await fetchRange(url, 'bytes=-65557', 65557, referrer)
  if (tailResult) {
    result.urlFinal = tailResult.finalUrl || url
    result.downloadBytes = tailResult.totalBytes ?? result.downloadBytes
    if (tailResult.filename) result.filename = tailResult.filename
    if (tailResult.contentType) result.contentType = tailResult.contentType
  }

  // Fallback 1: HEAD request if tail fetch did not provide both size and filename
  if (!result.downloadBytes || !result.filename) {
    try {
      const head = await headRequest(result.urlFinal || url, referrer)
      if (head.status >= 200 && head.status < 300) {
        const cl = head.headers['content-length']
        if (cl && /^\d+$/.test(cl) && !result.downloadBytes) {
          result.downloadBytes = parseInt(cl, 10)
        }
        result.urlFinal = head.finalUrl || result.urlFinal
        if (!result.contentType && head.headers['content-type']) {
          result.contentType = head.headers['content-type']
        }
        const parsedCdName = parseContentDispositionFilename(head.headers['content-disposition'])
        if (parsedCdName && !result.filename) {
          result.filename = parsedCdName
        }
      }
    } catch {}
  }

  // Fallback 2: 1-byte Range GET from byte 0 if neither tail nor HEAD exposed filename/size
  if (!result.filename && !result.downloadBytes) {
    const startProbe = await fetchRange(result.urlFinal || url, 'bytes=0-0', 1024, referrer)
    if (startProbe) {
      result.urlFinal = startProbe.finalUrl || result.urlFinal
      result.downloadBytes = startProbe.totalBytes ?? result.downloadBytes
      if (startProbe.filename) result.filename = startProbe.filename
      if (!result.contentType && startProbe.contentType) result.contentType = startProbe.contentType
    }
  }

  // Fallback 3: If negative suffix range (bytes=-65557) failed or returned empty data, but we now know downloadBytes,
  // try explicit positive range bytes=(N-65557)-(N-1) for CDNs that reject negative suffix ranges.
  if ((!tailResult || tailResult.data.length === 0) && result.downloadBytes && result.downloadBytes > 0) {
    const tailStart = Math.max(0, result.downloadBytes - 65557)
    const positiveTail = await fetchRange(
      result.urlFinal || url,
      `bytes=${tailStart}-${result.downloadBytes - 1}`,
      65557,
      referrer
    )
    if (positiveTail && positiveTail.data.length > 0) {
      tailResult = positiveTail
      result.urlFinal = positiveTail.finalUrl || result.urlFinal
      result.downloadBytes = positiveTail.totalBytes ?? result.downloadBytes
      if (positiveTail.filename && !result.filename) result.filename = positiveTail.filename
      if (!result.contentType && positiveTail.contentType) result.contentType = positiveTail.contentType
    }
  }

  // Fallback 4: derive filename from final URL pathname if not already present
  if (!result.filename) {
    try {
      const finalUrlObj = new URL(result.urlFinal || url)
      const lastPart = finalUrlObj.pathname.split('/').filter(Boolean).pop()
      if (lastPart && lastPart.length <= 160 && /\.(?:zip|rar|7z|tar\.gz|tar\.bz2|iso|exe)$/i.test(lastPart)) {
        result.filename = decodeURIComponent(lastPart)
      }
    } catch {}
  }

  const tail = tailResult?.data?.length ? tailResult.data : undefined
  if (!tail) {
    result.note = 'Could not read the archive tail via HTTP Range. The server may not support range requests, or this is not a standard ZIP.'
    result.estimatedPayloadBytes = estimateExtractedBytes(result.downloadBytes, result.filename, result.urlFinal)
    return result
  }

  const eocdIndex = lastIndexOf(tail, Buffer.from([0x50, 0x4B, 0x05, 0x06]))
  if (eocdIndex < 0 || tail.length < eocdIndex + 22) {
    result.note = 'No ZIP end-of-central-directory record found. This may be a non-ZIP or an unsupported archive format.'
    result.estimatedPayloadBytes = estimateExtractedBytes(result.downloadBytes, result.filename, result.urlFinal)
    return result
  }

  try {
    const eocd = tail.slice(eocdIndex, eocdIndex + 22)
    const disk = eocd.readUInt16LE(4)
    const cdDisk = eocd.readUInt16LE(6)
    let entriesTotal = eocd.readUInt16LE(10)
    let cdSize = eocd.readUInt32LE(12)
    let cdOffset = eocd.readUInt32LE(16)

    const zip64 = entriesTotal === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF

    if (zip64) {
      const locatorPos = eocdIndex - 20
      if (locatorPos < 0 || !tail.slice(locatorPos, locatorPos + 4).equals(Buffer.from([0x50, 0x4B, 0x06, 0x07]))) {
        result.note = 'ZIP64 archive found but the ZIP64 locator is not readable in the tail.'
        result.estimatedPayloadBytes = estimateExtractedBytes(result.downloadBytes, result.filename, result.urlFinal)
        return result
      }
      const z64Offset = Number(tail.readBigUInt64LE(locatorPos + 8))
      const z64HeaderResult = await fetchRange(result.urlFinal || url, `bytes=${z64Offset}-${z64Offset + 55}`, 56, referrer)
      const z64Header = z64HeaderResult?.data
      if (!z64Header || !z64Header.slice(0, 4).equals(Buffer.from([0x50, 0x4B, 0x06, 0x06]))) {
        result.note = 'Could not read the ZIP64 end-of-central-directory from the server.'
        result.estimatedPayloadBytes = estimateExtractedBytes(result.downloadBytes, result.filename, result.urlFinal)
        return result
      }
      entriesTotal = Number(z64Header.readBigUInt64LE(32))
      cdSize = Number(z64Header.readBigUInt64LE(40))
      cdOffset = Number(z64Header.readBigUInt64LE(48))
    }

    if (cdSize < 0 || cdSize > MAX_CENTRAL_DIRECTORY) {
      result.note = 'The ZIP central directory is too large to pre-scan safely (>32 MiB).'
      result.estimatedPayloadBytes = estimateExtractedBytes(result.downloadBytes, result.filename, result.urlFinal)
      return result
    }

    let cdData: Buffer
    if (cdSize === 0) {
      cdData = Buffer.alloc(0)
    } else {
      const cdResult = await fetchRange(result.urlFinal || url, `bytes=${cdOffset}-${cdOffset + cdSize - 1}`, MAX_CENTRAL_DIRECTORY, referrer)
      if (!cdResult?.data || cdResult.data.length === 0) {
        result.note = 'The server did not return the ZIP central directory using HTTP Range.'
        result.estimatedPayloadBytes = estimateExtractedBytes(result.downloadBytes, result.filename, result.urlFinal)
        return result
      }
      cdData = cdResult.data
    }

    let pos = 0
    let payload = 0
    let count = 0
    const PK0102 = Buffer.from([0x50, 0x4B, 0x01, 0x02])

    while (pos + 46 <= cdData.length) {
      if (!cdData.slice(pos, pos + 4).equals(PK0102)) break

      const compSize = cdData.readUInt32LE(pos + 20)
      const uncompSize = cdData.readUInt32LE(pos + 24)
      const nameLen = cdData.readUInt16LE(pos + 28)
      const extraLen = cdData.readUInt16LE(pos + 30)
      const commentLen = cdData.readUInt16LE(pos + 32)

      const entryEnd = pos + 46 + nameLen + extraLen + commentLen
      if (entryEnd > cdData.length) {
        result.note = 'The ZIP central directory was truncated. Output size estimate is incomplete.'
        return result
      }

      const name = cdData.slice(pos + 46, pos + 46 + nameLen).toString('utf8')
      const extra = cdData.slice(pos + 46 + nameLen, pos + 46 + nameLen + extraLen)

      const { uncompressed } = parseZip64Extra(extra, uncompSize, compSize)

      if (!name.endsWith('/')) {
        payload += Math.max(0, uncompressed)
        count++
      }

      pos = entryEnd
    }

    if (count === 0 && entriesTotal > 0) {
      result.note = 'The ZIP central directory could not be parsed. Output size estimate is unavailable.'
      return result
    }

    result.payloadBytes = payload
    result.filesCount = count
    result.source = 'ZIP central directory'
    result.note = `Exact uncompressed sizes summed from the remote ZIP index (${count} files).`
    return result
  } catch (err: any) {
    result.note = `ZIP inspection did not complete (${err?.constructor?.name || 'Error'}): ${err?.message || err}. Size remains unknown.`
    return result
  }
}

function parseZip64Extra(
  extra: Buffer,
  uncompSize: number,
  compSize: number
): { uncompressed: number; compressed: number } {
  let i = 0
  while (i + 4 <= extra.length) {
    const tag = extra.readUInt16LE(i)
    const size = extra.readUInt16LE(i + 2)
    const body = extra.slice(i + 4, i + 4 + size)
    if (tag === 0x0001) {
      let pos = 0
      let unc = uncompSize
      let comp = compSize
      if (uncompSize === 0xFFFFFFFF && pos + 8 <= body.length) {
        unc = Number(body.readBigUInt64LE(pos))
        pos += 8
      }
      if (compSize === 0xFFFFFFFF && pos + 8 <= body.length) {
        comp = Number(body.readBigUInt64LE(pos))
        pos += 8
      }
      return { uncompressed: unc, compressed: comp }
    }
    i += 4 + size
  }
  return { uncompressed: uncompSize, compressed: compSize }
}

interface FetchRangeResult {
  data: Buffer
  totalBytes: number | null
  finalUrl: string
  filename?: string
  contentType?: string
}

async function fetchRange(
  url: string,
  range: string,
  maxBytes: number,
  referrer?: string
): Promise<FetchRangeResult | null> {
  return new Promise((resolve) => {
    const doReq = (reqUrl: string, redirectCount = 0) => {
      if (redirectCount > 5) { resolve(null); return }

      let u: URL
      try {
        u = new URL(reqUrl)
      } catch {
        resolve(null)
        return
      }
      const lib = u.protocol === 'https:' ? https : http

      const reqHeaders: Record<string, string> = {
        'Range': range,
        'Accept-Encoding': 'identity',
        'User-Agent': BROWSER_UA,
        'Connection': 'close'
      }
      if (referrer && /^https?:\/\//i.test(referrer)) {
        reqHeaders['Referer'] = referrer
      }

      const req = lib.request(reqUrl, {
        method: 'GET',
        headers: reqHeaders
      }, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume()
          try {
            const nextUrl = new URL(res.headers.location, reqUrl).toString()
            doReq(nextUrl, redirectCount + 1)
          } catch {
            resolve(null)
          }
          return
        }
        const parsedName = parseContentDispositionFilename(res.headers['content-disposition'])
        const contentType = res.headers['content-type'] as string | undefined
        if (res.statusCode === 200) {
          // Server ignored Range header and sent full response; capture Content-Length/Filename metadata without downloading body
          const cl = res.headers['content-length']
          const total200 = cl && /^\d+$/.test(cl) ? parseInt(cl, 10) : null
          res.on('error', () => {})
          req.destroy()
          resolve({
            data: Buffer.alloc(0),
            totalBytes: total200,
            finalUrl: reqUrl,
            filename: parsedName,
            contentType
          })
          return
        }
        if (res.statusCode !== 206) {
          res.resume()
          resolve(null)
          return
        }
        
        let totalBytes: number | null = null
        const cr = res.headers['content-range'] || ''
        const crMatch = cr.match(/\/(\d+)$/)
        if (crMatch) totalBytes = parseInt(crMatch[1], 10)

        const filename = parsedName

        const chunks: Buffer[] = []
        let received = 0

        res.on('data', (chunk: Buffer) => {
          received += chunk.length
            if (received > maxBytes + 4096) {
            res.on('error', () => {})
            req.destroy()
            resolve(null)
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          resolve({
            data: Buffer.concat(chunks),
            totalBytes,
            finalUrl: reqUrl,
            filename,
            contentType
          })
        })
        res.on('error', () => resolve(null))
      })

      req.setTimeout(10000, () => { req.destroy(); resolve(null) })
      req.on('error', () => resolve(null))
      req.end()
    }
    doReq(url)
  })
}

async function fetchBounded(url: string, maxBytes: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const doReq = (reqUrl: string, redirectCount = 0) => {
      if (redirectCount > 5) { resolve(null); return }
      let u: URL
      try {
        u = new URL(reqUrl)
      } catch {
        resolve(null)
        return
      }
      const lib = u.protocol === 'https:' ? https : http
      const req = lib.request(reqUrl, {
        method: 'GET',
        headers: { 'User-Agent': BROWSER_UA, 'Connection': 'close' }
      }, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume()
          try {
            const nextUrl = new URL(res.headers.location, reqUrl).toString()
            doReq(nextUrl, redirectCount + 1)
          } catch {
            resolve(null)
          }
          return
        }
        if (!res.statusCode || res.statusCode >= 400) {
          res.resume(); resolve(null); return
        }
        const ct = String(res.headers['content-type'] || '').toLowerCase()
        if (ct && (ct.includes('zip') || ct.includes('octet-stream') || ct.includes('x-rar') || ct.includes('x-7z'))) {
          res.on('error', () => {})
          req.destroy(); resolve(null); return
        }
        const chunks: Buffer[] = []
        let received = 0
        res.on('data', (chunk: Buffer) => {
          // Immediately abort if first chunk is clearly not JSON (prevents downloading MBs of binary)
          if (received === 0) {
            const firstTrim = chunk.toString('utf8', 0, Math.min(chunk.length, 64)).trimStart()
            if (firstTrim && !firstTrim.startsWith('{')) {
              res.on('error', () => {})
              req.destroy(); resolve(null); return
            }
          }
          received += chunk.length
          if (received > maxBytes) { res.on('error', () => {}); req.destroy(); resolve(null); return }
          chunks.push(chunk)
        })
        res.on('end', () => resolve(Buffer.concat(chunks)))
        res.on('error', () => resolve(null))
      })
      req.setTimeout(6000, () => { req.destroy(); resolve(null) })
      req.on('error', () => resolve(null))
      req.end()
    }
    doReq(url)
  })
}

interface HeadResult {
  status: number
  headers: Record<string, string>
  finalUrl: string
}

async function headRequest(url: string, referrer?: string): Promise<HeadResult> {
  return new Promise((resolve, reject) => {
    const doReq = (reqUrl: string, redirectCount = 0) => {
      if (redirectCount > 5) { reject(new Error('Too many redirects')); return }
      let u: URL
      try {
        u = new URL(reqUrl)
      } catch (err) {
        reject(err)
        return
      }
      const lib = u.protocol === 'https:' ? https : http
      const headers: Record<string, string> = {
        'Accept-Encoding': 'identity',
        'User-Agent': BROWSER_UA,
        'Connection': 'close'
      }
      if (referrer && /^https?:\/\//i.test(referrer)) {
        headers['Referer'] = referrer
      }
      const req = lib.request(reqUrl, {
        method: 'HEAD',
        headers
      }, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume()
          try {
            const nextUrl = new URL(res.headers.location, reqUrl).toString()
            doReq(nextUrl, redirectCount + 1)
          } catch (err) {
            reject(err)
          }
          return
        }
        res.resume()
        resolve({
          status: res.statusCode || 0,
          headers: res.headers as Record<string, string>,
          finalUrl: reqUrl
        })
      })
      req.setTimeout(6000, () => { req.destroy(); reject(new Error('HEAD timeout')) })
      req.on('error', reject)
      req.end()
    }
    doReq(url)
  })
}

function lastIndexOf(haystack: Buffer, needle: Buffer): number {
  for (let i = haystack.length - needle.length; i >= 0; i--) {
    let found = true
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) { found = false; break }
    }
    if (found) return i
  }
  return -1
}

/**
 * Extracts a clean, title-cased game title from a download filename or archive name.
 * Automatically cleans scene/repack/website tags, version strings, and separators.
 * Example: 'Townscaper-AnkerGames.zip' -> 'Townscaper'
 */
export function extractGameTitleFromFilename(filename: string): string {
  if (!filename) return ''
  let name = filename
    // Strip file extensions
    .replace(/\.(zip|rar|7z|tar\.gz|tar\.bz2|iso|exe)$/i, '')
    // Strip common release group / scene / repack / website tags
    .replace(/[-_.]?(AnkerGames|FitGirl|DODI|ElAmigos|CODEX|SKIDROW|FLT|TENOKE|RUNE|GoldBerg|CPY|PLAZA|GOG|Repack|Portable|SteamRip|Build\.\d+|v\d+(\.\d+)*)/gi, '')
    // Replace separators with spaces
    .replace(/[-_.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!name) {
    // If stripped everything, fallback to raw filename without extension
    name = filename.replace(/\.(zip|rar|7z|tar\.gz|tar\.bz2|iso|exe)$/i, '').replace(/[-_.]+/g, ' ').trim()
  }

  // Title-case while preserving Roman numerals (II, III, VII, etc.)
  return name
    .split(' ')
    .filter(Boolean)
    .map(w => {
      const upper = w.toUpperCase()
      if (ROMAN_NUMERALS.has(upper)) return upper
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
    })
    .join(' ')
}

