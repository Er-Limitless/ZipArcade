/**
 * Streaming RAR5 & RAR4 Extractor
 *
 * Enables simultaneous downloading + extraction (streaming ~1x disk footprint)
 * for non-solid RAR5 and RAR4 archives by framing inline file blocks into rolling batches,
 * extracting each completed batch in the background via Windows native bsdtar (tar.exe) while
 * the next batch continues streaming, and deleting temporary batch files immediately after unpack.
 *
 * Also supports exact byte-offset checkpointing so Pause / Force-Resume / Auto-Resume picks
 * up mid-archive without losing extracted files or re-downloading completed batches.
 */

import * as fs from 'fs'
import * as path from 'path'
import { execFile } from 'child_process'

export const RAR5_SIG = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])
export const RAR4_SIG = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00])

const RAR5_END_BLOCK = buildRar5Block(Buffer.from([0x05, 0x00, 0x00]))
const RAR4_END_BLOCK = Buffer.from([0xc4, 0x3d, 0x7b, 0x00, 0x40, 0x07, 0x00])

function crc32(buf: Buffer): number {
  let c = -1
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let j = 0; j < 8; j++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
    }
  }
  return (c ^ -1) >>> 0
}

function encodeVint(n: number): Buffer {
  const out: number[] = []
  let v = BigInt(n)
  do {
    let b = Number(v & 0x7fn)
    v >>= 7n
    if (v > 0n) b |= 0x80
    out.push(b)
  } while (v > 0n)
  return Buffer.from(out)
}

function buildRar5Block(body: Buffer): Buffer {
  const sz = encodeVint(body.length)
  const forCrc = Buffer.concat([sz, body])
  const crc = Buffer.alloc(4)
  crc.writeUInt32LE(crc32(forCrc), 0)
  return Buffer.concat([crc, forCrc])
}

function decodeVint(buf: Buffer, offset: number): { value: number; nextOffset: number } | null {
  let value = 0n
  let shift = 0n
  let i = offset
  while (i < buf.length) {
    if (i - offset >= 10) return null // Invalid vint (> 64 bits)
    const byte = buf[i++]
    value |= BigInt(byte & 0x7f) << shift
    if ((byte & 0x80) === 0) {
      return { value: Number(value), nextOffset: i }
    }
    shift += 7n
  }
  return null // Need more bytes
}

export function extractRarArchiveFile(rarPath: string, destDir: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, error: 'Native tar.exe extraction is only supported on Windows.' })
      return
    }
    fs.mkdirSync(destDir, { recursive: true })
    execFile('tar.exe', ['-xf', rarPath, '-C', destDir], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (!err) {
        resolve({ ok: true })
      } else {
        const msg = (stderr || err.message || 'tar.exe failed').trim()
        resolve({ ok: false, error: msg })
      }
    })
  })
}

export function cleanupRarTempFiles(destDir: string): void {
  const tempNames = ['.zadl_rar_dl.part', '.zadl_rar_ext.rar', '.zadl_rar_state.json']
  for (const name of tempNames) {
    const p = path.join(destDir, name)
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p)
    } catch {}
  }
}

export interface RarCheckpointState {
  version: 4 | 5
  prefixHex: string
  batchStartOffset: number
  committedOffset: number
  extractedFiles: number
  extractedBatches: number
  isSolid: boolean
  isMultiVolume: boolean
  isEncrypted: boolean
}

export interface ParsedRarBlockInfo {
  headerStartInBuf: number
  headerBytesLen: number
  dataBytesLen: number
  headerType: number // RAR5: 1=MAIN,2=FILE,3=SERVICE,4=CRYPT,5=END; RAR4: 0x73,0x74,0x7A,0x7B
  entryName?: string
  isSolid: boolean
  isEncrypted: boolean
  isMultiVolume: boolean
  isSplitBlock: boolean
}

/**
 * Stateful parser for RAR4 and RAR5 binary streams.
 * Parses block headers and tracks exact byte boundaries so HTTP chunks can be
 * split on complete entry boundaries into self-contained rolling batch archives.
 */
export class RarStreamParser {
  public version: 4 | 5 | null = null
  public prefix: Buffer | null = null // SIG + MAIN header
  public isSolid = false
  public isMultiVolume = false
  public isEncrypted = false
  public isEnded = false
  public archiveOffset = 0 // Global byte offset consumed into parser

  // Current pending buffer holding partial header bytes (never holds bulk file data)
  private headerBuf: Buffer = Buffer.alloc(0)
  // Bytes remaining in the current block's data payload before next header begins
  private remainingDataBytes = 0
  private currentBlockIsFile = false
  private currentBlockName = ''

  constructor(initialVersion?: 4 | 5, initialPrefix?: Buffer, resumeOffset = 0) {
    if (initialVersion && initialPrefix) {
      this.version = initialVersion
      this.prefix = Buffer.from(initialPrefix)
      this.archiveOffset = resumeOffset
    }
  }

  /**
   * Feeds a chunk (or slice) of raw archive bytes sequentially.
   * Returns `{ consumedBytes }` so callers can split batches cleanly at exact entry boundaries
   * or hand off unparsed tail bytes directly on solid/fallback transitions.
   */
  feed(
    chunk: Buffer,
    handlers: {
      onSignatureDetected?: (version: 4 | 5) => void
      onPrefixReady?: (version: 4 | 5, prefix: Buffer, archiveEndOffset: number) => void
      onUnsupportedMode?: (reason: 'solid' | 'encrypted' | 'multivolume' | 'invalid') => void
      onRawPayloadBytes?: (slice: Buffer, blockCompleted: boolean, completedEntryName?: string) => boolean | void
      onArchiveEnd?: () => void
    }
  ): { consumedBytes: number; yieldedForRollover: boolean } {
    let cursor = 0
    let sigOffsetAdjustment = 0

    while (cursor < chunk.length && !this.isEnded) {
      // 1. Inside an entry's DataArea: forward raw bytes directly without buffering in RAM!
      if (this.remainingDataBytes > 0) {
        const take = Math.min(this.remainingDataBytes, chunk.length - cursor)
        const slice = chunk.subarray(cursor, cursor + take)
        this.remainingDataBytes -= take
        this.archiveOffset += take
        cursor += take
        const blockCompleted = this.remainingDataBytes === 0
        const shouldYield = handlers.onRawPayloadBytes?.(
          slice,
          blockCompleted,
          blockCompleted && this.currentBlockIsFile ? this.currentBlockName : undefined
        )
        if (shouldYield) {
          return { consumedBytes: cursor + sigOffsetAdjustment, yieldedForRollover: true }
        }
        continue
      }

      // 2. Detecting signature at offset 0
      if (this.version === null) {
        const prevLen = this.headerBuf.length
        this.headerBuf = Buffer.concat([this.headerBuf, chunk.subarray(cursor)])
        cursor = chunk.length

        if (this.headerBuf.length < 7) {
          return { consumedBytes: chunk.length, yieldedForRollover: false }
        }
        if (this.headerBuf.subarray(0, 7).equals(RAR4_SIG)) {
          this.version = 4
          this.archiveOffset = 7
          handlers.onSignatureDetected?.(4)
          const leftover = this.headerBuf.subarray(7)
          this.headerBuf = Buffer.alloc(0)
          if (leftover.length > 0) {
            sigOffsetAdjustment = 7 - prevLen
            chunk = leftover
            cursor = 0
            continue
          }
          return { consumedBytes: chunk.length, yieldedForRollover: false }
        }
        if (this.headerBuf.length < 8) {
          return { consumedBytes: chunk.length, yieldedForRollover: false }
        }
        if (this.headerBuf.subarray(0, 8).equals(RAR5_SIG)) {
          this.version = 5
          this.archiveOffset = 8
          handlers.onSignatureDetected?.(5)
          const leftover = this.headerBuf.subarray(8)
          this.headerBuf = Buffer.alloc(0)
          if (leftover.length > 0) {
            sigOffsetAdjustment = 8 - prevLen
            chunk = leftover
            cursor = 0
            continue
          }
          return { consumedBytes: chunk.length, yieldedForRollover: false }
        }

        // Not a RAR archive -> leave combined buffer intact on this.headerBuf for clean fallback handoff
        handlers.onUnsupportedMode?.('invalid')
        this.isEnded = true
        return { consumedBytes: chunk.length, yieldedForRollover: false }
      }

      // 3. Parsing a block header
      const neededStart = this.headerBuf.length
      const combined = this.headerBuf.length > 0 ? Buffer.concat([this.headerBuf, chunk.subarray(cursor)]) : chunk.subarray(cursor)
      const parsed = this.version === 5 ? this._tryParseRar5Header(combined) : this._tryParseRar4Header(combined)

      if (!parsed) {
        this.headerBuf = Buffer.from(combined)
        if (this.headerBuf.length > 2 * 1024 * 1024) {
          handlers.onUnsupportedMode?.('invalid')
          this.isEnded = true
        }
        return { consumedBytes: chunk.length + sigOffsetAdjustment, yieldedForRollover: false }
      }

      const consumedFromChunk = parsed.headerBytesLen - neededStart
      const exactHeaderSlice = combined.subarray(0, parsed.headerBytesLen)
      this.headerBuf = Buffer.alloc(0)
      cursor += consumedFromChunk
      // Include previously buffered incomplete header bytes (`neededStart`) in archiveOffset now that header is complete
      this.archiveOffset += parsed.headerBytesLen

      if (parsed.isEncrypted) {
        this.isEncrypted = true
        handlers.onUnsupportedMode?.('encrypted')
      }
      if (parsed.isMultiVolume || parsed.isSplitBlock) {
        this.isMultiVolume = true
        handlers.onUnsupportedMode?.('multivolume')
      }
      if (parsed.isSolid) {
        this.isSolid = true
        handlers.onUnsupportedMode?.('solid')
      }

      // Handle MAIN block -> save prefix (SIG + MAIN) and notify
      const isMainBlock = (this.version === 5 && parsed.headerType === 1) || (this.version === 4 && parsed.headerType === 0x73)
      const isEndBlock = (this.version === 5 && parsed.headerType === 5) || (this.version === 4 && parsed.headerType === 0x7b)
      const isFileBlock = (this.version === 5 && parsed.headerType === 2) || (this.version === 4 && parsed.headerType === 0x74)

      if (isMainBlock && !this.prefix) {
        const sig = this.version === 5 ? RAR5_SIG : RAR4_SIG
        this.prefix = Buffer.concat([sig, exactHeaderSlice])
        if (parsed.dataBytesLen === 0) {
          handlers.onPrefixReady?.(this.version, this.prefix, this.archiveOffset)
          if (this.isSolid || this.isEncrypted || this.isMultiVolume) {
            return { consumedBytes: cursor + sigOffsetAdjustment, yieldedForRollover: false }
          }
          continue
        }
      }

      if (this.isSolid || this.isEncrypted || this.isMultiVolume) {
        // Yield right before the block that triggered fallback? No, include `exactHeaderSlice` cleanly then return!
        handlers.onRawPayloadBytes?.(exactHeaderSlice, false)
        return { consumedBytes: cursor + sigOffsetAdjustment, yieldedForRollover: false }
      }

      if (isEndBlock) {
        this.isEnded = true
        handlers.onArchiveEnd?.()
        return { consumedBytes: cursor + sigOffsetAdjustment, yieldedForRollover: false }
      }

      this.currentBlockIsFile = isFileBlock
      this.currentBlockName = parsed.entryName || ''
      this.remainingDataBytes = parsed.dataBytesLen

      // Forward header bytes to batch writer if past prefix
      if (this.prefix) {
        const zeroDataComplete = this.remainingDataBytes === 0
        const shouldYield = handlers.onRawPayloadBytes?.(
          exactHeaderSlice,
          zeroDataComplete,
          zeroDataComplete && isFileBlock ? this.currentBlockName : undefined
        )
        if (shouldYield) {
          return { consumedBytes: cursor + sigOffsetAdjustment, yieldedForRollover: true }
        }
      }
    }

    return { consumedBytes: cursor + sigOffsetAdjustment, yieldedForRollover: false }
  }

  public getLeadingHeaderBuffer(): Buffer {
    return this.headerBuf
  }

  public getEndBlock(): Buffer {
    return this.version === 4 ? RAR4_END_BLOCK : RAR5_END_BLOCK
  }

  private _tryParseRar5Header(buf: Buffer): ParsedRarBlockInfo | null {
    // RAR5 Header = 4B CRC32 + vint HeaderSize + [HeaderSize bytes]
    if (buf.length < 6) return null
    const szRes = decodeVint(buf, 4)
    if (!szRes) return null

    const headerBodyStart = szRes.nextOffset
    const headerBodySize = szRes.value
    const totalHeaderLen = headerBodyStart + headerBodySize
    if (buf.length < totalHeaderLen) return null

    let pos = headerBodyStart
    const readV = (): number | null => {
      const r = decodeVint(buf, pos)
      if (!r || r.nextOffset > totalHeaderLen) return null
      pos = r.nextOffset
      return r.value
    }

    const headerType = readV()
    const headerFlags = readV()
    if (headerType == null || headerFlags == null) return null

    if (headerFlags & 0x0001) {
      const extraSz = readV()
      if (extraSz == null) return null
    }
    let dataSize = 0
    if (headerFlags & 0x0002) {
      const dSz = readV()
      if (dSz == null) return null
      dataSize = dSz
    }

    const isSplitBlock = Boolean((headerFlags & 0x0008) || (headerFlags & 0x0010))
    let isSolid = false
    let isEncrypted = headerType === 4 // CRYPT header (encrypted filenames/headers)
    let isMultiVolume = false
    let entryName: string | undefined

    if (headerType === 1) {
      // MAIN archive header
      const archiveFlags = readV() ?? 0
      isMultiVolume = Boolean(archiveFlags & 0x0001)
      isSolid = Boolean(archiveFlags & 0x0004)
    } else if (headerType === 2) {
      // FILE header
      const fileFlags = readV() ?? 0
      readV() // unpacked size
      readV() // attributes
      if (fileFlags & 0x0002) pos += 4 // mtime uint32
      if (fileFlags & 0x0004) pos += 4 // crc32 uint32
      const compInfo = readV() ?? 0
      readV() // hostOs
      const nameLen = readV() ?? 0
      if (pos + nameLen <= totalHeaderLen) {
        entryName = buf.subarray(pos, pos + nameLen).toString('utf8')
      }
      isSolid = Boolean(compInfo & 0x40)
    }

    return {
      headerStartInBuf: 0,
      headerBytesLen: totalHeaderLen,
      dataBytesLen: dataSize,
      headerType,
      entryName,
      isSolid,
      isEncrypted,
      isMultiVolume,
      isSplitBlock
    }
  }

  private _tryParseRar4Header(buf: Buffer): ParsedRarBlockInfo | null {
    // RAR4 Header = 2B CRC + 1B Type + 2B Flags + 2B HeaderSize (= min 7 bytes)
    if (buf.length < 7) return null
    const headerType = buf[2]
    const headerFlags = buf.readUInt16LE(3)
    const headerSize = buf.readUInt16LE(5)
    if (headerSize < 7) return null
    if (buf.length < headerSize) return null

    let dataSize = 0
    let entryName: string | undefined
    let isSolid = false
    let isEncrypted = false
    let isMultiVolume = false
    const isSplitBlock = headerType === 0x74 && Boolean((headerFlags & 0x0001) || (headerFlags & 0x0002))

    if (headerType === 0x73) {
      // MAIN_HEAD
      isMultiVolume = Boolean(headerFlags & 0x0001)
      isSolid = Boolean(headerFlags & 0x0008)
      isEncrypted = Boolean(headerFlags & 0x0080)
    } else if (headerType === 0x74) {
      // FILE_HEAD
      if (headerSize < 32) return null
      const packLow = buf.readUInt32LE(7)
      let packHigh = 0
      const nameSize = buf.readUInt16LE(26)
      let nameOffset = 32
      if (headerFlags & 0x0100) {
        // LHD_LARGE (64-bit sizes)
        if (headerSize >= 40) {
          packHigh = buf.readUInt32LE(32)
        }
        nameOffset = 40
      }
      dataSize = Number((BigInt(packHigh) << 32n) | BigInt(packLow))
      if (nameOffset + nameSize <= headerSize) {
        entryName = buf.subarray(nameOffset, nameOffset + nameSize).toString('utf8')
      }
      isSolid = Boolean(headerFlags & 0x0010)
      isEncrypted = Boolean(headerFlags & 0x0004)
    } else if (headerFlags & 0x8000) {
      // LONG_BLOCK (ADD_SIZE present at offset 7..10)
      if (headerSize >= 11) {
        dataSize = buf.readUInt32LE(7)
      }
    }

    return {
      headerStartInBuf: 0,
      headerBytesLen: headerSize,
      dataBytesLen: dataSize,
      headerType,
      entryName,
      isSolid,
      isEncrypted,
      isMultiVolume,
      isSplitBlock
    }
  }
}

export interface StreamingRarExtractSessionOptions {
  destDir: string
  totalBytesHint?: number
  batchThresholdBytes?: number // Defaults to 48 MiB
  onLog?: (line: string) => void
  onEntryExtracted?: (entryName: string, extractedFilesCount: number, committedBytes: number) => void
  onProgress?: (downloadedBytes: number, extractedFilesCount: number) => void
}

/**
 * Coordinates rolling batch writing & concurrent background extraction via tar.exe,
 * ensuring simultaneous downloading + unpacking (~1x disk footprint) and atomic resume checkpoints.
 */
export class StreamingRarBatchSession {
  private destDir: string
  private batchThresholdBytes: number
  private dlPartPath: string
  private extBatchPath: string
  private statePath: string
  private onLog: (line: string) => void
  private onEntryExtracted?: (entryName: string, count: number, committedBytes: number) => void

  public parser: RarStreamParser
  public fallbackMode: 'none' | 'solid' | 'encrypted' | 'multivolume' | 'invalid' = 'none'
  public fallbackTriggeredReason = ''
  public extractedFiles = 0
  public extractedBatches = 0
  public committedOffset = 0
  public batchStartOffset = 0
  public dlBytesWrittenToCurrentBatch = 0
  public dlPartFilePath(): string { return this.dlPartPath }
  public stateFilePath(): string { return this.statePath }

  private dlStream: fs.WriteStream | null = null
  private currentBatchEntries = 0
  private pendingBatchEntries: string[] = []
  private extractQueuePromise: Promise<void> = Promise.resolve()
  private extractError: string | null = null
  private closed = false

  constructor(opts: StreamingRarExtractSessionOptions) {
    this.destDir = opts.destDir
    this.batchThresholdBytes = opts.batchThresholdBytes ?? 48 * 1024 * 1024
    this.dlPartPath = path.join(opts.destDir, '.zadl_rar_dl.part')
    this.extBatchPath = path.join(opts.destDir, '.zadl_rar_ext.rar')
    this.statePath = path.join(opts.destDir, '.zadl_rar_state.json')
    this.onLog = opts.onLog ?? (() => {})
    this.onEntryExtracted = opts.onEntryExtracted
    this.parser = new RarStreamParser()
    fs.mkdirSync(this.destDir, { recursive: true })
  }

  /**
   * Restores state from checkpoint + `.zadl_rar_dl.part` if resuming a paused/interrupted streaming RAR download.
   * Returns exact HTTP byte offset to resume from (or 0 for a fresh start).
   */
  async prepareResume(): Promise<{ resumeOffset: number; switchedToSolidFile?: string }> {
    // Finish extracting any orphaned `.zadl_rar_ext.rar` from an abrupt crash/restart
    if (fs.existsSync(this.extBatchPath)) {
      this.onLog('[Stream-RAR] Recovering previous extraction batch...')
      const res = await extractRarArchiveFile(this.extBatchPath, this.destDir)
      if (res.ok) {
        try { fs.unlinkSync(this.extBatchPath) } catch {}
      } else {
        // Leave intact or fall back safely; remove orphan temp so next batch can overwrite only if extracted
        this.onLog(`[Stream-RAR] Previous batch recovery warning: ${res.error}`)
        try { fs.unlinkSync(this.extBatchPath) } catch {}
      }
    }

    if (!fs.existsSync(this.statePath)) {
      return { resumeOffset: 0 }
    }

    try {
      const saved: RarCheckpointState = JSON.parse(fs.readFileSync(this.statePath, 'utf8'))
      if (!saved || !saved.prefixHex || !saved.version) {
        return { resumeOffset: 0 }
      }

      const prefix = Buffer.from(saved.prefixHex, 'hex')
      this.extractedFiles = saved.extractedFiles || 0
      this.extractedBatches = saved.extractedBatches || 0
      this.committedOffset = saved.committedOffset || prefix.length
      this.batchStartOffset = saved.batchStartOffset || prefix.length

      if (saved.isSolid || saved.isMultiVolume) {
        this.fallbackMode = saved.isSolid ? 'solid' : 'multivolume'
        return { resumeOffset: 0 } // Caller handles regular .zadl resume for solid/multi-volume
      }

      if (fs.existsSync(this.dlPartPath)) {
        const dlStat = fs.statSync(this.dlPartPath)
        const payloadLen = Math.max(0, dlStat.size - prefix.length)
        const resumeOffset = this.batchStartOffset + payloadLen

        // Reconstruct exact RarStreamParser position up to `resumeOffset` by scanning the local partial batch (< 48 MB)
        this.parser = new RarStreamParser(saved.version, prefix, this.batchStartOffset)
        if (payloadLen > 0) {
          const fd = fs.openSync(this.dlPartPath, 'r')
          const chunk = Buffer.alloc(65536)
          let pos = prefix.length
          let bytesRead = 0
          while ((bytesRead = fs.readSync(fd, chunk, 0, Math.min(chunk.length, dlStat.size - pos), pos)) > 0) {
            const sub = chunk.subarray(0, bytesRead)
            this.parser.feed(sub, {
              onRawPayloadBytes: (_slice, completed, entryName) => {
                if (completed && entryName) {
                  this.currentBatchEntries++
                  this.pendingBatchEntries.push(entryName)
                }
              },
              onUnsupportedMode: (mode) => {
                this.fallbackMode = mode
              }
            })
            pos += bytesRead
          }
          fs.closeSync(fd)
        }

        this.dlBytesWrittenToCurrentBatch = dlStat.size
        this.dlStream = fs.createWriteStream(this.dlPartPath, { flags: 'a' })
        this.onLog(`[Stream-RAR] Resuming stream from byte ${resumeOffset} (${this.extractedFiles} files already extracted)`)
        return { resumeOffset }
      }

      // Batch part didn't exist -> resume cleanly from `committedOffset`
      this.parser = new RarStreamParser(saved.version, prefix, this.committedOffset)
      this.batchStartOffset = this.committedOffset
      this._openFreshBatchFile(prefix)
      return { resumeOffset: this.committedOffset }
    } catch {
      return { resumeOffset: 0 }
    }
  }

  private _openFreshBatchFile(prefix: Buffer): void {
    if (this.dlStream) {
      try { this.dlStream.end() } catch {}
    }
    fs.writeFileSync(this.dlPartPath, prefix)
    this.dlBytesWrittenToCurrentBatch = prefix.length
    this.currentBatchEntries = 0
    this.pendingBatchEntries = []
    this.dlStream = fs.createWriteStream(this.dlPartPath, { flags: 'a' })
  }

  private _saveCheckpoint(): void {
    if (!this.parser.prefix || !this.parser.version) return
    const state: RarCheckpointState = {
      version: this.parser.version,
      prefixHex: this.parser.prefix.toString('hex'),
      batchStartOffset: this.batchStartOffset,
      committedOffset: this.committedOffset,
      extractedFiles: this.extractedFiles,
      extractedBatches: this.extractedBatches,
      isSolid: this.fallbackMode === 'solid',
      isMultiVolume: this.fallbackMode === 'multivolume',
      isEncrypted: this.fallbackMode === 'encrypted'
    }
    try {
      fs.writeFileSync(this.statePath, JSON.stringify(state))
    } catch {}
  }

  /**
   * Feeds live HTTP chunk bytes sequentially.
   * Splits cleanly on exact entry boundaries so batch boundaries never bisect a file,
   * and preserves 100% verbatim bytes on solid/fallback transitions.
   */
  async feedChunk(chunk: Buffer): Promise<{
    fallbackReadyFile?: string
    fallbackByteOffset?: number
    invalidFullBuffer?: Buffer
  }> {
    if (this.extractError) {
      throw new Error(this.extractError)
    }

    let offsetInChunk = 0

    while (offsetInChunk < chunk.length && !this.parser.isEnded) {
      let pendingRollover = false
      let needsDrain = false

      const sliceToFeed = chunk.subarray(offsetInChunk)
      const { consumedBytes, yieldedForRollover } = this.parser.feed(sliceToFeed, {
        onSignatureDetected: (ver) => {
          this.onLog(`[Stream-RAR] Detected RAR${ver} stream header — activating simultaneous 1x download & extraction`)
        },
        onPrefixReady: (_ver, prefix, endOffset) => {
          this.batchStartOffset = endOffset
          this.committedOffset = endOffset
          if (this.fallbackMode === 'none') {
            this._openFreshBatchFile(prefix)
            this._saveCheckpoint()
          } else {
            fs.writeFileSync(this.dlPartPath, prefix)
            this.dlBytesWrittenToCurrentBatch = prefix.length
            this._saveCheckpoint()
          }
        },
        onUnsupportedMode: (mode) => {
          if (this.fallbackMode === 'none') {
            this.fallbackMode = mode
            this.fallbackTriggeredReason =
              mode === 'solid'
                ? 'Solid RAR archive detected (dictionary shared across files).'
                : mode === 'multivolume'
                ? 'Multi-volume RAR detected.'
                : mode === 'encrypted'
                ? 'Encrypted RAR header detected.'
                : 'Non-streamable archive header.'
            this.onLog(`[Stream-RAR] ${this.fallbackTriggeredReason}`)
          }
        },
        onRawPayloadBytes: (slice, blockCompleted, completedEntryName) => {
          if (!this.dlStream) return false
          const ok = this.dlStream.write(slice)
          if (!ok) needsDrain = true
          this.dlBytesWrittenToCurrentBatch += slice.length

          if (blockCompleted && completedEntryName) {
            this.currentBatchEntries++
            this.pendingBatchEntries.push(completedEntryName)
            if (this.dlBytesWrittenToCurrentBatch >= this.batchThresholdBytes && this.fallbackMode === 'none') {
              pendingRollover = true
              return true // Stop consuming chunk right at entry boundary!
            }
          }
          return false
        },
        onArchiveEnd: () => {
          if (this.fallbackMode === 'none' && this.currentBatchEntries > 0) {
            pendingRollover = true
          }
        }
      })

      offsetInChunk += consumedBytes

      if (this.fallbackMode !== 'none') {
        const remainingTail = offsetInChunk < chunk.length ? chunk.subarray(offsetInChunk) : null
        if (remainingTail && remainingTail.length > 0) {
          if (this.dlStream) {
            this.dlStream.write(remainingTail)
            this.dlBytesWrittenToCurrentBatch += remainingTail.length
          } else if (fs.existsSync(this.dlPartPath)) {
            fs.appendFileSync(this.dlPartPath, remainingTail)
            this.dlBytesWrittenToCurrentBatch += remainingTail.length
          }
        }
        await this.closeStreamsOnly()
        try { await this.extractQueuePromise } catch {}
        this._saveCheckpoint()
        return {
          fallbackReadyFile: fs.existsSync(this.dlPartPath) ? this.dlPartPath : undefined,
          fallbackByteOffset: this.parser.archiveOffset,
          invalidFullBuffer: this.fallbackMode === 'invalid' ? Buffer.from(this.parser.getLeadingHeaderBuffer()) : undefined
        }
      }

      if (needsDrain && this.dlStream && !pendingRollover && !yieldedForRollover) {
        const s = this.dlStream
        await new Promise<void>((resolve) => {
          if (!s.writableNeedDrain) { resolve(); return }
          s.once('drain', resolve)
        })
      }

      if (pendingRollover || yieldedForRollover) {
        await this.flushCurrentBatch(this.parser.isEnded)
      }

      if (consumedBytes === 0) break
    }

    return {}
  }

  /**
   * Finalizes current `.zadl_rar_dl.part` with RAR END block, queues background extraction via tar.exe,
   * and immediately opens a fresh `.zadl_rar_dl.part` (unless archive ended) so HTTP streaming continues in parallel.
   */
  async flushCurrentBatch(isFinalBatch: boolean): Promise<void> {
    if (!this.dlStream || !this.parser.prefix) return

    const endBlock = this.parser.getEndBlock()
    const streamToClose = this.dlStream
    this.dlStream = null

    await new Promise<void>((resolve, reject) => {
      streamToClose.write(endBlock)
      streamToClose.end((err?: Error | null) => err ? reject(err) : resolve())
    })

    const batchEndOffset = this.parser.archiveOffset
    const batchFileCount = this.currentBatchEntries
    const batchNames = [...this.pendingBatchEntries]

    // Wait only if the *previous* background batch extraction is still running
    await this.extractQueuePromise
    if (this.extractError) {
      throw new Error(this.extractError)
    }

    if (batchFileCount === 0) {
      try { if (fs.existsSync(this.dlPartPath)) fs.unlinkSync(this.dlPartPath) } catch {}
      this.committedOffset = batchEndOffset
      this.batchStartOffset = batchEndOffset
      if (!isFinalBatch) {
        this._openFreshBatchFile(this.parser.prefix)
      }
      this._saveCheckpoint()
      return
    }

    // Rename completed download batch -> `.zadl_rar_ext.rar`
    if (fs.existsSync(this.extBatchPath)) {
      try { fs.unlinkSync(this.extBatchPath) } catch {}
    }
    fs.renameSync(this.dlPartPath, this.extBatchPath)

    // Update checkpoint for next batch while background extraction starts
    this.batchStartOffset = batchEndOffset
    if (!isFinalBatch) {
      this._openFreshBatchFile(this.parser.prefix)
    }

    const extractOneBatch = async () => {
      const t0 = Date.now()
      const res = await extractRarArchiveFile(this.extBatchPath, this.destDir)
      if (!res.ok) {
        this.extractError = res.error || 'RAR batch extraction failed'
        throw new Error(this.extractError)
      }
      try { fs.unlinkSync(this.extBatchPath) } catch {}

      this.extractedBatches++
      this.extractedFiles += batchFileCount
      this.committedOffset = batchEndOffset
      this._saveCheckpoint()

      const lastEntry = batchNames[batchNames.length - 1] || `${batchFileCount} files`
      const dtSec = ((Date.now() - t0) / 1000).toFixed(1)
      this.onLog(`[Extract] Batch #${this.extractedBatches}: unpacked ${batchFileCount} file(s) in ${dtSec}s (latest: ${lastEntry})`)
      this.onEntryExtracted?.(lastEntry, this.extractedFiles, batchEndOffset)
    }

    this.extractQueuePromise = extractOneBatch()
    if (isFinalBatch) {
      await this.extractQueuePromise
    }
  }

  /**
   * Awaits any in-progress extraction batch and finalizes or preserves state cleanly on completion/pause.
   */
  async finalizeAll(): Promise<void> {
    if (this.currentBatchEntries > 0 && this.dlStream && this.fallbackMode === 'none') {
      await this.flushCurrentBatch(true)
    } else {
      await this.closeStreamsOnly()
      await this.extractQueuePromise
    }
    if (this.extractError) {
      throw new Error(this.extractError)
    }
    cleanupRarTempFiles(this.destDir)
  }

  async pauseGracefully(): Promise<void> {
    this.closed = true
    await this.closeStreamsOnly()
    this._saveCheckpoint()
    try { await this.extractQueuePromise } catch {}
    this._saveCheckpoint()
  }

  private async closeStreamsOnly(): Promise<void> {
    if (this.dlStream) {
      const s = this.dlStream
      this.dlStream = null
      await new Promise<void>((resolve) => {
        try { s.end(() => resolve()) } catch { resolve() }
      })
    }
  }
}
