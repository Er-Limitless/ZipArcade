import * as crypto from 'crypto';
import { setMaxListeners } from 'events';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import * as zlib from 'zlib';
import { Readable, Writable } from 'stream';
import type { WritableStream as NodeWebWritableStream } from 'stream/web';
import * as zip from '@zip.js/zip.js';
import * as fzstd from 'fzstd';

const ZIP_COMPRESSION_METHOD_ZSTD = 93;

/**
 * Streaming Web `TransformStream` adapter around `fzstd.Decompress` for ZIP compression method 93 (Zstandard).
 * Streams decompressed chunks incrementally without buffering the full entry in memory,
 * and validates trailing frame completion in `flush()` so truncated/corrupt streams fail explicitly.
 */
class ZstdDecompressionStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(_format?: string, _options?: zip.DecompressionStreamOptions) {
    let decompressor: fzstd.Decompress;
    super({
      start(controller) {
        decompressor = new fzstd.Decompress((chunk) => {
          if (chunk && chunk.byteLength > 0) {
            // Slice to decouple from any internal decoder view before enqueueing downstream
            controller.enqueue(chunk.slice());
          }
        });
      },
      transform(chunk, controller) {
        try {
          const input = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
          decompressor.push(input, false);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          controller.error(new Error(`Zstandard decompression failed: ${msg}`));
        }
      },
      flush(controller) {
        try {
          decompressor.push(new Uint8Array(0), true);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          controller.error(new Error(`Zstandard decompression failed: ${msg}`));
        }
      },
    });
  }
}

// Run zip.js synchronously / via Node built-in zlib & codecs without browser Web Workers
zip.configure({ useWebWorkers: false });
zip.registerCodec({
  compressionMethod: ZIP_COMPRESSION_METHOD_ZSTD,
  format: 'zstd',
  DecompressionStream: ZstdDecompressionStream as unknown as typeof zip.DecompressionStreamLike,
  versionNeeded: 63,
});

export type ZipErrorCode =
  | 'HTTP_ERROR'
  | 'RANGE_UNSUPPORTED'
  | 'RANGE_MISMATCH'
  | 'INVALID_ARCHIVE'
  | 'CRC_MISMATCH'
  | 'PATH_TRAVERSAL'
  | 'SYMLINK_FORBIDDEN'
  | 'ENCRYPTED_UNSUPPORTED'
  | 'UNSUPPORTED_COMPRESSION'
  | 'ZIP_BOMB'
  | 'OVERWRITE_CONFLICT'
  | 'RESUME_INCOMPATIBLE'
  | 'PAUSED'
  | 'CANCELLED'
  | 'IO_ERROR';

export class ZipExtractionError extends Error {
  public readonly code: ZipErrorCode;
  public readonly entryName?: string;
  public readonly httpStatus?: number;
  public readonly cause?: unknown;

  constructor(
    code: ZipErrorCode,
    message: string,
    details?: { entryName?: string; httpStatus?: number; cause?: unknown }
  ) {
    super(message);
    this.name = 'ZipExtractionError';
    this.code = code;
    this.entryName = details?.entryName;
    this.httpStatus = details?.httpStatus;
    this.cause = details?.cause;
    Object.setPrototypeOf(this, ZipExtractionError.prototype);
  }
}

export type OverwritePolicy = 'error' | 'skip' | 'overwrite';

export interface ZipBombLimits {
  maxTotalUncompressedBytes?: number;
  maxEntryUncompressedBytes?: number;
  maxCompressionRatio?: number;
  minCompressionRatioCheckBytes?: number;
  maxEntryCount?: number;
}

export interface ZipExtractionProgress {
  mode: 'range' | 'stream';
  state: 'probing' | 'reading_directory' | 'extracting' | 'paused' | 'completed' | 'cancelled' | 'error';
  totalEntries: number;
  completedEntries: number;
  totalBytes: number;
  extractedBytes: number;
  downloadedBytes: number;
  verifiedBytes?: number;
  activeBytes?: number;
  networkTotalBytes?: number;
  remainingNetworkBytes?: number;
  etaSeconds?: number;
  etaReliable?: boolean;
  currentEntry?: string;
  speedBps: number;
  resumedBytes?: number;
  resumedFromEntries?: number;
  warning?: string;
}

/**
 * Rolling time-window network speed calculator based strictly on actual wire bytes received.
 * Never uses decompressed payload size and decays cleanly to 0 when stalled.
 */
export class RollingSpeedTracker {
  private readonly samples: Array<{ ts: number; bytes: number }> = [];
  private readonly windowMs: number;
  private readonly staleMs: number;
  private lastByteAt = 0;

  constructor(windowMs = 4000, staleMs = 2500) {
    this.windowMs = windowMs;
    this.staleMs = staleMs;
  }

  public reset(now = Date.now()): void {
    this.samples.length = 0;
    this.samples.push({ ts: now, bytes: 0 });
    this.lastByteAt = 0;
  }

  public record(totalNetworkBytes: number, now = Date.now()): void {
    if (this.samples.length === 0) {
      this.samples.push({ ts: now, bytes: 0 });
    }
    const clamped = Math.max(0, totalNetworkBytes);
    const prev = this.samples[this.samples.length - 1];
    if (clamped <= prev.bytes) {
      return;
    }
    this.lastByteAt = now;
    if (now - prev.ts < 40) {
      prev.bytes = clamped;
      prev.ts = now;
    } else {
      this.samples.push({ ts: now, bytes: clamped });
    }
    const cutoff = now - this.windowMs;
    while (this.samples.length > 2 && this.samples[1].ts < cutoff) {
      this.samples.shift();
    }
  }

  public getSpeedBps(now = Date.now()): number {
    if (this.samples.length < 2 || this.lastByteAt === 0) return 0;
    if (now - this.lastByteAt > this.staleMs) return 0;

    const latest = this.samples[this.samples.length - 1];
    const cutoff = now - this.windowMs;
    let base = this.samples[0];
    for (let i = 0; i < this.samples.length - 1; i++) {
      if (this.samples[i].ts >= cutoff) {
        base = this.samples[i];
        break;
      }
    }
    const deltaBytes = latest.bytes - base.bytes;
    if (deltaBytes <= 0) return 0;
    const elapsedSec = Math.max(0.25, (latest.ts - base.ts) / 1000);
    return Math.round(deltaBytes / elapsedSec);
  }
}

export interface CompletedResumeEntry {
  filename: string;
  uncompressedSize: number;
  crc32?: number;
  diskSize: number;
}

export interface PartialStoreResumeEntry {
  filename: string;
  tempPath: string;
  uncompressedSize: number;
  compressedSize: number;
  crc32: number;
  offset: number;
  dataOffset: number;
  bytesWritten: number;
  partialCrc32?: number;
}

export interface ZipResumeState {
  version: 1;
  url: string;
  destDir: string;
  totalArchiveBytes: number;
  etag?: string;
  lastModified?: string;
  mode: 'range';
  completedEntries: CompletedResumeEntry[];
  partialStoreEntries?: PartialStoreResumeEntry[];
}

export interface ZipParallelRangeOptions {
  /** Minimum entry span bytes before enabling intra-entry parallel Range fetching (default: 2 MiB) */
  minEntryBytes?: number;
  /** Byte size of each HTTP Range sub-chunk (default: 512 KiB) */
  chunkBytes?: number;
  /** Maximum buffered out-of-order bytes per entry in RAM (default: 16 MiB) */
  maxEntryBufferBytes?: number;
  /** Maximum lookahead buffered bytes across all concurrent entries in RAM (default: 32 MiB) */
  maxGlobalBufferBytes?: number;
}

export interface ZipConcurrencySample {
  activeRequests: number;
  peakActiveRequests: number;
  bufferedBytes: number;
  peakBufferedBytes: number;
}

export interface ExtractRemoteZipOptions {
  url: string;
  destDir: string;
  headers?: Record<string, string>;
  concurrency?: number;
  maxConcurrency?: number;
  parallelRange?: ZipParallelRangeOptions;
  overwritePolicy?: OverwritePolicy;
  limits?: ZipBombLimits;
  checkCrc32?: boolean;
  timeoutMs?: number;
  maxRedirects?: number;
  resumeStateFile?: string;
  onProgress?: (progress: ZipExtractionProgress) => void;
  onConcurrencySample?: (sample: ZipConcurrencySample) => void;
}

export interface ZipExtractionResult {
  mode: 'range' | 'stream';
  totalEntries: number;
  extractedFiles: string[];
  skippedFiles: string[];
  directoriesCreated: string[];
  totalExtractedBytes: number;
  totalDownloadedBytes: number;
  resumedFromEntries: number;
  warnings: string[];
}

interface ResolvedLimits {
  maxTotalUncompressedBytes: number;
  maxEntryUncompressedBytes: number;
  maxCompressionRatio: number;
  minCompressionRatioCheckBytes: number;
  maxEntryCount: number;
}

interface ProbeResult {
  supportsRange: boolean;
  resolvedUrl: string;
  totalBytes: number;
  etag?: string;
  lastModified?: string;
  responseStream?: http.IncomingMessage;
}

interface ContentRangeInfo {
  start: number;
  end: number;
  total: number | null;
}

interface EntryMetadata {
  filename: string;
  directory: boolean;
  symlink: boolean;
  encrypted: boolean;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  hasDataDescriptor: boolean;
}

interface RuntimeByteTracker {
  totalActualBytes: number;
  declaredTotalBytes: number;
  entryCount: number;
}

const DEFAULT_BOMB_LIMITS: ResolvedLimits = {
  maxTotalUncompressedBytes: 100 * 1024 * 1024 * 1024, // 100 GiB
  maxEntryUncompressedBytes: 50 * 1024 * 1024 * 1024,  // 50 GiB
  maxCompressionRatio: 500,
  minCompressionRatioCheckBytes: 10 * 1024 * 1024,     // 10 MiB threshold avoids small sparse/text false positives
  maxEntryCount: 100_000,
};

// Supported ZIP compression methods: 0 (Store), 8 (Deflate), 9 (Deflate64), 93 (Zstandard)
const SUPPORTED_COMPRESSION_METHODS = new Set<number>([0, 8, 9, ZIP_COMPRESSION_METHOD_ZSTD]);

const WINDOWS_RESERVED_NAMES = new Set<string>([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

const PAGE_BLOCK_SIZE = 64 * 1024;
const MAX_CACHED_PAGES = 64;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_MAX_CONCURRENCY = 32;
const HARD_MAX_CONCURRENCY = 64;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_REDIRECTS = 8;

const DEFAULT_PARALLEL_MIN_ENTRY_BYTES = 2 * 1024 * 1024; // 2 MiB
const DEFAULT_PARALLEL_CHUNK_BYTES = 512 * 1024; // 512 KiB
const DEFAULT_PARALLEL_MAX_ENTRY_BUFFER_BYTES = 16 * 1024 * 1024; // 16 MiB
const DEFAULT_PARALLEL_MAX_GLOBAL_BUFFER_BYTES = 32 * 1024 * 1024; // 32 MiB

const PAUSE_ABORT_REASON = '__ZIP_STREAM_PAUSED__';
const CANCEL_ABORT_REASON = '__ZIP_STREAM_CANCELLED__';

function setSignalMaxListeners(signal: AbortSignal, max: number): void {
  try {
    setMaxListeners(max, signal);
  } catch {
    // Ignore on runtimes without EventTarget setMaxListeners support
  }
}

interface ResolvedParallelRangeConfig {
  minEntryBytes: number;
  chunkBytes: number;
  maxEntryBufferBytes: number;
  maxGlobalBufferBytes: number;
}

function resolveParallelRangeConfig(opts?: ZipParallelRangeOptions): ResolvedParallelRangeConfig {
  const chunkBytes =
    typeof opts?.chunkBytes === 'number' && Number.isFinite(opts.chunkBytes) && opts.chunkBytes >= 1024
      ? Math.min(Math.floor(opts.chunkBytes), 8 * 1024 * 1024)
      : DEFAULT_PARALLEL_CHUNK_BYTES;
  const minEntryBytes =
    typeof opts?.minEntryBytes === 'number' && Number.isFinite(opts.minEntryBytes) && opts.minEntryBytes >= 1024
      ? Math.floor(opts.minEntryBytes)
      : DEFAULT_PARALLEL_MIN_ENTRY_BYTES;
  const maxEntryBufferBytes =
    typeof opts?.maxEntryBufferBytes === 'number' && Number.isFinite(opts.maxEntryBufferBytes) && opts.maxEntryBufferBytes >= chunkBytes * 2
      ? Math.floor(opts.maxEntryBufferBytes)
      : Math.max(chunkBytes * 2, DEFAULT_PARALLEL_MAX_ENTRY_BUFFER_BYTES);
  const maxGlobalBufferBytes =
    typeof opts?.maxGlobalBufferBytes === 'number' && Number.isFinite(opts.maxGlobalBufferBytes) && opts.maxGlobalBufferBytes >= chunkBytes * 2
      ? Math.floor(opts.maxGlobalBufferBytes)
      : Math.max(maxEntryBufferBytes, DEFAULT_PARALLEL_MAX_GLOBAL_BUFFER_BYTES);
  return { minEntryBytes, chunkBytes, maxEntryBufferBytes, maxGlobalBufferBytes };
}

function resolveLimits(limits?: ZipBombLimits): ResolvedLimits {
  return {
    maxTotalUncompressedBytes: limits?.maxTotalUncompressedBytes ?? DEFAULT_BOMB_LIMITS.maxTotalUncompressedBytes,
    maxEntryUncompressedBytes: limits?.maxEntryUncompressedBytes ?? DEFAULT_BOMB_LIMITS.maxEntryUncompressedBytes,
    maxCompressionRatio: limits?.maxCompressionRatio ?? DEFAULT_BOMB_LIMITS.maxCompressionRatio,
    minCompressionRatioCheckBytes: limits?.minCompressionRatioCheckBytes ?? DEFAULT_BOMB_LIMITS.minCompressionRatioCheckBytes,
    maxEntryCount: limits?.maxEntryCount ?? DEFAULT_BOMB_LIMITS.maxEntryCount,
  };
}

function clampConcurrency(value?: number, maxConcurrency?: number): number {
  const upper =
    typeof maxConcurrency === 'number' && Number.isFinite(maxConcurrency) && maxConcurrency >= 1
      ? Math.min(Math.floor(maxConcurrency), HARD_MAX_CONCURRENCY)
      : DEFAULT_MAX_CONCURRENCY;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return Math.min(DEFAULT_CONCURRENCY, upper);
  }
  return Math.min(Math.floor(value), upper);
}

function normalizePathForCompare(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isWithinDestDir(destRoot: string, candidatePath: string): boolean {
  const normRoot = normalizePathForCompare(destRoot);
  const normCandidate = normalizePathForCompare(candidatePath);
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normCandidate === normRoot || normCandidate.startsWith(prefix);
}

/**
 * Validates and resolves an archive entry path safely under `destRoot`.
 * Rejects traversal (`..`), drive prefixes, UNC paths, leading slashes, NUL/control bytes,
 * and Windows reserved device names. Returns `null` only for a benign `./` root directory entry.
 */
export function sanitizeArchiveEntryPath(
  rawFilename: string,
  isDirectory: boolean,
  destRoot: string
): { targetPath: string; relativePosixPath: string } | null {
  if (typeof rawFilename !== 'string' || rawFilename.length === 0) {
    throw new ZipExtractionError('PATH_TRAVERSAL', 'Archive entry has an empty filename', {
      entryName: String(rawFilename),
    });
  }

  // Reject NUL bytes and ASCII control characters
  for (let i = 0; i < rawFilename.length; i++) {
    const code = rawFilename.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new ZipExtractionError(
        'PATH_TRAVERSAL',
        `Archive entry contains forbidden control character in path: ${JSON.stringify(rawFilename)}`,
        { entryName: rawFilename }
      );
    }
  }

  // Reject UNC prefixes, drive prefixes, and leading slashes before normalization
  if (rawFilename.startsWith('/') || rawFilename.startsWith('\\') || /^[A-Za-z]:/.test(rawFilename)) {
    throw new ZipExtractionError(
      'PATH_TRAVERSAL',
      `Archive entry uses an absolute or drive-prefixed path: ${rawFilename}`,
      { entryName: rawFilename }
    );
  }

  const normalized = rawFilename.replace(/\\/g, '/').replace(/\/+$/g, '');
  if (normalized.length === 0 || normalized === '.') {
    if (isDirectory) {
      return null;
    }
    throw new ZipExtractionError('PATH_TRAVERSAL', `Invalid file entry path: ${rawFilename}`, {
      entryName: rawFilename,
    });
  }

  const rawSegments = normalized.split('/');
  const cleanSegments: string[] = [];

  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..' || /^[A-Za-z]:/.test(segment)) {
      throw new ZipExtractionError(
        'PATH_TRAVERSAL',
        `Archive entry escapes destination directory via traversal segment: ${rawFilename}`,
        { entryName: rawFilename }
      );
    }
    const baseUpper = segment.split('.')[0].toUpperCase();
    if (WINDOWS_RESERVED_NAMES.has(baseUpper)) {
      throw new ZipExtractionError(
        'PATH_TRAVERSAL',
        `Archive entry uses reserved Windows device name "${segment}": ${rawFilename}`,
        { entryName: rawFilename }
      );
    }
    cleanSegments.push(segment);
  }

  if (cleanSegments.length === 0) {
    if (isDirectory) {
      return null;
    }
    throw new ZipExtractionError('PATH_TRAVERSAL', `Archive entry resolves to empty path: ${rawFilename}`, {
      entryName: rawFilename,
    });
  }

  const resolvedRoot = path.resolve(destRoot);
  const targetPath = path.resolve(resolvedRoot, ...cleanSegments);
  if (!isWithinDestDir(resolvedRoot, targetPath) || normalizePathForCompare(targetPath) === normalizePathForCompare(resolvedRoot)) {
    throw new ZipExtractionError(
      'PATH_TRAVERSAL',
      `Resolved entry path escapes destination root: ${rawFilename}`,
      { entryName: rawFilename }
    );
  }

  return {
    targetPath,
    relativePosixPath: cleanSegments.join('/'),
  };
}

/**
 * Verifies no existing path component between `destRoot` and `targetPath` (inclusive) is a symlink.
 */
async function assertNoSymlinkInHierarchy(destRoot: string, targetPath: string, entryName: string): Promise<void> {
  const resolvedRoot = path.resolve(destRoot);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ZipExtractionError('PATH_TRAVERSAL', `Invalid target hierarchy for ${entryName}`, { entryName });
  }

  try {
    const rootStat = await fs.promises.lstat(resolvedRoot);
    if (rootStat.isSymbolicLink()) {
      throw new ZipExtractionError(
        'SYMLINK_FORBIDDEN',
        `Destination root cannot be a symbolic link: ${resolvedRoot}`,
        { entryName }
      );
    }
  } catch (err: any) {
    if (err instanceof ZipExtractionError) throw err;
    if (err?.code !== 'ENOENT') {
      throw new ZipExtractionError('IO_ERROR', `Failed to inspect root ${resolvedRoot}: ${err?.message || err}`, {
        entryName,
        cause: err,
      });
    }
  }

  if (rel === '') {
    return;
  }

  let current = resolvedRoot;
  for (const part of rel.split(path.sep)) {
    if (!part) continue;
    current = path.join(current, part);
    try {
      const stat = await fs.promises.lstat(current);
      if (stat.isSymbolicLink()) {
        throw new ZipExtractionError(
          'SYMLINK_FORBIDDEN',
          `Refusing to traverse or extract into symbolic link at ${current}`,
          { entryName }
        );
      }
    } catch (err: any) {
      if (err instanceof ZipExtractionError) {
        throw err;
      }
      if (err?.code === 'ENOENT') {
        break; // Non-existent remainder will be created as regular dirs/files
      }
      throw new ZipExtractionError('IO_ERROR', `Failed to inspect path ${current}: ${err?.message || err}`, {
        entryName,
        cause: err,
      });
    }
  }
}

async function checkFileOverwritePolicy(
  targetPath: string,
  policy: OverwritePolicy,
  entryName: string
): Promise<'proceed' | 'skip'> {
  let stat: fs.Stats | null = null;
  try {
    stat = await fs.promises.lstat(targetPath);
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      return 'proceed';
    }
    throw new ZipExtractionError('IO_ERROR', `Failed to inspect destination ${targetPath}: ${err?.message || err}`, {
      entryName,
      cause: err,
    });
  }

  if (stat.isSymbolicLink()) {
    throw new ZipExtractionError('SYMLINK_FORBIDDEN', `Destination path is a symbolic link: ${targetPath}`, {
      entryName,
    });
  }

  if (stat.isDirectory()) {
    throw new ZipExtractionError(
      'OVERWRITE_CONFLICT',
      `Cannot overwrite existing directory with file entry: ${entryName}`,
      { entryName }
    );
  }

  if (policy === 'error') {
    throw new ZipExtractionError(
      'OVERWRITE_CONFLICT',
      `Destination file already exists and overwritePolicy is 'error': ${targetPath}`,
      { entryName }
    );
  }

  if (policy === 'skip') {
    return 'skip';
  }

  return 'proceed';
}

function validateEntrySecurityAndLimits(
  entry: EntryMetadata,
  limits: ResolvedLimits,
  tracker: RuntimeByteTracker
): void {
  if (entry.symlink) {
    throw new ZipExtractionError(
      'SYMLINK_FORBIDDEN',
      `Symbolic link entries are forbidden for security: ${entry.filename}`,
      { entryName: entry.filename }
    );
  }

  if (entry.encrypted) {
    throw new ZipExtractionError(
      'ENCRYPTED_UNSUPPORTED',
      `Encrypted ZIP entries are not supported: ${entry.filename}`,
      { entryName: entry.filename }
    );
  }

  if (!entry.directory && !SUPPORTED_COMPRESSION_METHODS.has(entry.compressionMethod)) {
    throw new ZipExtractionError(
      'UNSUPPORTED_COMPRESSION',
      `Unsupported ZIP compression method (${entry.compressionMethod}) for entry: ${entry.filename}`,
      { entryName: entry.filename }
    );
  }

  tracker.entryCount += 1;
  if (tracker.entryCount > limits.maxEntryCount) {
    throw new ZipExtractionError(
      'ZIP_BOMB',
      `Archive exceeds maximum allowed entry count (${limits.maxEntryCount})`,
      { entryName: entry.filename }
    );
  }

  if (entry.directory) {
    return;
  }

  const declaredUncompressed = Number.isFinite(entry.uncompressedSize) ? Math.max(0, entry.uncompressedSize) : 0;
  const declaredCompressed = Number.isFinite(entry.compressedSize) ? Math.max(0, entry.compressedSize) : 0;

  if (declaredUncompressed > limits.maxEntryUncompressedBytes) {
    throw new ZipExtractionError(
      'ZIP_BOMB',
      `Entry "${entry.filename}" declared size (${declaredUncompressed} bytes) exceeds limit (${limits.maxEntryUncompressedBytes} bytes)`,
      { entryName: entry.filename }
    );
  }

  tracker.declaredTotalBytes += declaredUncompressed;
  if (tracker.declaredTotalBytes > limits.maxTotalUncompressedBytes) {
    throw new ZipExtractionError(
      'ZIP_BOMB',
      `Archive cumulative declared uncompressed size (${tracker.declaredTotalBytes} bytes) exceeds limit (${limits.maxTotalUncompressedBytes} bytes)`,
      { entryName: entry.filename }
    );
  }

  if (declaredUncompressed >= limits.minCompressionRatioCheckBytes) {
    if (declaredCompressed === 0 && !entry.hasDataDescriptor) {
      throw new ZipExtractionError(
        'ZIP_BOMB',
        `Suspicious entry "${entry.filename}" declares ${declaredUncompressed} bytes from 0 compressed bytes`,
        { entryName: entry.filename }
      );
    }
    if (declaredCompressed > 0) {
      const ratio = declaredUncompressed / declaredCompressed;
      if (ratio > limits.maxCompressionRatio) {
        throw new ZipExtractionError(
          'ZIP_BOMB',
          `Entry "${entry.filename}" exceeds max compression ratio (${ratio.toFixed(1)}x > ${limits.maxCompressionRatio}x)`,
          { entryName: entry.filename }
        );
      }
    }
  }
}

function classifyZipLibraryError(err: unknown, entryName?: string, signal?: AbortSignal): ZipExtractionError {
  if (err instanceof ZipExtractionError) {
    return err;
  }

  if (signal?.aborted) {
    if (signal.reason === PAUSE_ABORT_REASON) {
      return new ZipExtractionError('PAUSED', 'Extraction paused by caller', { entryName, cause: err });
    }
    if (signal.reason === CANCEL_ABORT_REASON) {
      return new ZipExtractionError('CANCELLED', 'Extraction cancelled by caller', { entryName, cause: err });
    }
  }

  const msg = err instanceof Error ? err.message : String(err || 'Unknown ZIP error');
  const lower = msg.toLowerCase();

  if (lower.includes('unsafe filename')) {
    return new ZipExtractionError('PATH_TRAVERSAL', `Unsafe archive entry path rejected: ${msg}`, {
      entryName,
      cause: err,
    });
  }
  if (lower.includes('crc32') || lower.includes('invalid crc')) {
    return new ZipExtractionError('CRC_MISMATCH', `CRC32 verification failed${entryName ? ` for ${entryName}` : ''}: ${msg}`, {
      entryName,
      cause: err,
    });
  }
  if (lower.includes('encrypt') || lower.includes('password')) {
    return new ZipExtractionError('ENCRYPTED_UNSUPPORTED', `Encrypted ZIP archive is not supported: ${msg}`, {
      entryName,
      cause: err,
    });
  }
  if (lower.includes('compression method') || lower.includes('unsupported compression')) {
    return new ZipExtractionError('UNSUPPORTED_COMPRESSION', msg, { entryName, cause: err });
  }
  if (
    lower.includes('end of central directory') ||
    lower.includes('invalid signature') ||
    lower.includes('central directory') ||
    lower.includes('overlapping') ||
    lower.includes('split zip') ||
    lower.includes('file size') ||
    lower.includes('uncompressed size') ||
    lower.includes('zstandard') ||
    lower.includes('zstd') ||
    lower.includes('unexpected eof') ||
    lower.includes('invalid block') ||
    lower.includes('window size') ||
    lower.includes('distance too far') ||
    lower.includes('fse accuracy')
  ) {
    return new ZipExtractionError('INVALID_ARCHIVE', `Invalid or corrupted ZIP archive: ${msg}`, {
      entryName,
      cause: err,
    });
  }
  if (lower.includes('abort')) {
    if (signal?.reason === PAUSE_ABORT_REASON) {
      return new ZipExtractionError('PAUSED', 'Extraction paused by caller', { entryName, cause: err });
    }
    return new ZipExtractionError('CANCELLED', 'Extraction cancelled', { entryName, cause: err });
  }

  return new ZipExtractionError('INVALID_ARCHIVE', msg, { entryName, cause: err });
}

function parseContentRangeHeader(headerValue: string | string[] | undefined): ContentRangeInfo | null {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(raw.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
    return null;
  }
  if (total !== null && (!Number.isSafeInteger(total) || end >= total)) {
    return null;
  }
  return { start, end, total };
}

function getHeaderSingle(headers: http.IncomingHttpHeaders, name: string): string | undefined {
  const val = headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0];
  return val;
}

interface HttpRequestOutcome {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  finalUrl: string;
  response: http.IncomingMessage;
}

function safeDestroyHttpStream(stream: http.IncomingMessage | null | undefined): void {
  if (!stream) return;
  try {
    if (stream.listenerCount('error') === 0) {
      stream.on('error', () => undefined);
    }
    if (!stream.destroyed) {
      stream.destroy();
    }
  } catch {
    // Best-effort cleanup during teardown
  }
}

function httpGetWithRedirects(
  targetUrl: string,
  extraHeaders: Record<string, string>,
  signal: AbortSignal,
  timeoutMs: number,
  maxRedirects: number
): Promise<HttpRequestOutcome> {
  return new Promise((resolve, reject) => {
    let redirects = 0;

    const dispatch = (currentUrl: string) => {
      if (signal.aborted) {
        reject(classifyZipLibraryError(new Error('Aborted'), undefined, signal));
        return;
      }

      let parsed: URL;
      try {
        parsed = new URL(currentUrl);
      } catch (err) {
        reject(new ZipExtractionError('HTTP_ERROR', `Invalid download URL: ${currentUrl}`, { cause: err }));
        return;
      }

      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        reject(new ZipExtractionError('HTTP_ERROR', `Unsupported URL protocol: ${parsed.protocol}`));
        return;
      }

      let reqSettled = false;
      const transport = parsed.protocol === 'https:' ? https : http;
      const req = transport.request(
        parsed,
        {
          method: 'GET',
          headers: {
            'Accept-Encoding': 'identity',
            ...extraHeaders,
          },
          timeout: timeoutMs,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            // Keep error handler attached while draining/redirecting
            res.on('error', () => undefined);
            res.resume();
            reqSettled = true;
            cleanupAbortAndTimeout();
            if (redirects >= maxRedirects) {
              reject(
                new ZipExtractionError('HTTP_ERROR', `Exceeded maximum HTTP redirects (${maxRedirects})`, {
                  httpStatus: status,
                })
              );
              return;
            }
            redirects += 1;
            let nextUrl: string;
            try {
              nextUrl = new URL(res.headers.location, currentUrl).toString();
            } catch (err) {
              reject(new ZipExtractionError('HTTP_ERROR', `Malformed redirect Location: ${res.headers.location}`, { cause: err }));
              return;
            }
            dispatch(nextUrl);
            return;
          }

          reqSettled = true;
          cleanupAbortAndTimeout();
          resolve({
            statusCode: status,
            headers: res.headers,
            finalUrl: currentUrl,
            response: res,
          });
        }
      );

      const onAbort = () => {
        if (reqSettled) return;
        reqSettled = true;
        cleanupAbortAndTimeout();
        try {
          req.destroy();
        } catch {
          // ignore
        }
        reject(classifyZipLibraryError(new Error('Aborted'), undefined, signal));
      };

      const onTimeout = () => {
        if (reqSettled) return;
        try {
          req.destroy(new ZipExtractionError('HTTP_ERROR', `HTTP request timed out after ${timeoutMs}ms`));
        } catch {
          // ignore
        }
      };

      // NOTE: Intentionally NEVER remove 'error' listener from `req` before socket closes.
      // Calling req.destroy() or res.destroy() on an in-flight TLS/HTTP request emits async
      // `socket hang up` / `ECONNRESET` from TLSSocket.socketCloseListener on the next tick.
      const onError = (err: Error) => {
        if (reqSettled) return;
        reqSettled = true;
        cleanupAbortAndTimeout();
        if (signal.aborted) {
          reject(classifyZipLibraryError(err, undefined, signal));
          return;
        }
        reject(
          err instanceof ZipExtractionError
            ? err
            : new ZipExtractionError('HTTP_ERROR', `HTTP request failed: ${err.message}`, { cause: err })
        );
      };

      const cleanupAbortAndTimeout = () => {
        signal.removeEventListener('abort', onAbort);
        req.removeListener('timeout', onTimeout);
      };

      signal.addEventListener('abort', onAbort, { once: true });
      req.on('timeout', onTimeout);
      req.on('error', onError);
      req.end();
    };

    dispatch(targetUrl);
  });
}

function collectStreamLimited(
  res: http.IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
  onChunkBytes?: (bytes: number) => void
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      res.removeListener('data', onData);
      res.removeListener('end', onEnd);
      res.removeListener('close', onClose);
      // Keep a safe error handler attached when destroying so late ECONNRESET/socket hang up never throws unhandled
      res.removeListener('error', onError);
      res.on('error', () => undefined);
      if (err) {
        safeDestroyHttpStream(res);
        reject(err);
      } else {
        resolve(Buffer.concat(chunks, total));
      }
    };

    const onAbort = () => finish(classifyZipLibraryError(new Error('Aborted'), undefined, signal));
    const onError = (err: Error) => {
      if (signal.aborted) {
        finish(classifyZipLibraryError(err, undefined, signal));
        return;
      }
      finish(new ZipExtractionError('HTTP_ERROR', err.message, { cause: err }));
    };
    const onClose = () => {
      if (!settled && !res.complete) {
        if (signal.aborted) {
          finish(classifyZipLibraryError(new Error('Aborted'), undefined, signal));
        } else {
          finish(new ZipExtractionError('HTTP_ERROR', 'HTTP stream closed before completing response'));
        }
      }
    };
    const onData = (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        finish(
          new ZipExtractionError(
            'RANGE_MISMATCH',
            `Range response exceeded expected byte limit (${total} > ${maxBytes})`
          )
        );
        return;
      }
      chunks.push(chunk);
      onChunkBytes?.(chunk.length);
    };
    const onEnd = () => finish();

    if (signal.aborted) {
      onAbort();
      return;
    }

    signal.addEventListener('abort', onAbort, { once: true });
    res.on('data', onData);
    res.on('end', onEnd);
    res.on('error', onError);
    res.on('close', onClose);
  });
}

async function probeRemoteZip(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  timeoutMs: number,
  maxRedirects: number
): Promise<ProbeResult> {
  const probeOutcome = await httpGetWithRedirects(
    url,
    { ...headers, Range: 'bytes=0-0' },
    signal,
    timeoutMs,
    maxRedirects
  );

  const etag = getHeaderSingle(probeOutcome.headers, 'etag');
  const lastModified = getHeaderSingle(probeOutcome.headers, 'last-modified');

  if (probeOutcome.statusCode === 200) {
    const contentLengthHeader = getHeaderSingle(probeOutcome.headers, 'content-length');
    const totalBytes = contentLengthHeader && /^\d+$/.test(contentLengthHeader) ? Number(contentLengthHeader) : 0;
    return {
      supportsRange: false,
      resolvedUrl: probeOutcome.finalUrl,
      totalBytes,
      etag,
      lastModified,
      responseStream: probeOutcome.response,
    };
  }

  if (probeOutcome.statusCode === 206) {
    const cr = parseContentRangeHeader(probeOutcome.headers['content-range']);
    if (!cr || cr.start !== 0 || cr.end !== 0 || cr.total === null) {
      safeDestroyHttpStream(probeOutcome.response);
      return {
        supportsRange: false,
        resolvedUrl: probeOutcome.finalUrl,
        totalBytes: 0,
        etag,
        lastModified,
      };
    }

    if (cr.total < 22) {
      safeDestroyHttpStream(probeOutcome.response);
      throw new ZipExtractionError(
        'INVALID_ARCHIVE',
        `Remote file (${cr.total} bytes) is too small to be a valid ZIP archive`
      );
    }

    try {
      const probeData = await collectStreamLimited(probeOutcome.response, 1, signal);
      if (probeData.length !== 1) {
        return {
          supportsRange: false,
          resolvedUrl: probeOutcome.finalUrl,
          totalBytes: cr.total,
          etag,
          lastModified,
        };
      }
    } catch (err) {
      if (err instanceof ZipExtractionError && err.code === 'RANGE_MISMATCH') {
        return {
          supportsRange: false,
          resolvedUrl: probeOutcome.finalUrl,
          totalBytes: cr.total,
          etag,
          lastModified,
        };
      }
      throw err;
    }

    return {
      supportsRange: true,
      resolvedUrl: probeOutcome.finalUrl,
      totalBytes: cr.total,
      etag,
      lastModified,
    };
  }

  if (probeOutcome.statusCode === 416) {
    probeOutcome.response.resume();
    throw new ZipExtractionError('INVALID_ARCHIVE', 'Server returned 416 for byte 0-0 (empty or invalid archive)', {
      httpStatus: 416,
    });
  }

  probeOutcome.response.resume();
  throw new ZipExtractionError('HTTP_ERROR', `Unexpected HTTP status ${probeOutcome.statusCode} while probing ZIP archive`, {
    httpStatus: probeOutcome.statusCode,
  });
}

class RangeDegradedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RangeDegradedError';
  }
}

/**
 * Seekable @zip.js/zip.js Reader backed by validated HTTP Range requests.
 * Maintains a small 64 KiB page LRU cache (4 MiB cap) for EOCD / Central Directory / local headers
 * without buffering the archive in memory.
 */
class RequestSemaphore {
  private active = 0;
  private peakActive = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly maxPermits: number,
    private readonly onSample?: (active: number, peakActive: number) => void
  ) {}

  get activeCount(): number {
    return this.active;
  }

  get peakCount(): number {
    return this.peakActive;
  }

  async acquire(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) {
      throw classifyZipLibraryError(new Error('Aborted'), undefined, signal);
    }

    if (this.active < this.maxPermits) {
      this.active += 1;
      if (this.active > this.peakActive) this.peakActive = this.active;
      this.onSample?.(this.active, this.peakActive);
      return this.makeReleaser();
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        const idx = this.waiters.indexOf(wake);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(classifyZipLibraryError(new Error('Aborted'), undefined, signal));
      };
      const wake = () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(wake);
    });

    if (signal.aborted) {
      throw classifyZipLibraryError(new Error('Aborted'), undefined, signal);
    }

    this.active += 1;
    if (this.active > this.peakActive) this.peakActive = this.active;
    this.onSample?.(this.active, this.peakActive);
    return this.makeReleaser();
  }

  private makeReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      this.onSample?.(this.active, this.peakActive);
      const next = this.waiters.shift();
      if (next) next();
    };
  }
}

class SharedBufferBudget {
  private used = 0;
  private peakUsed = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly maxBytes: number,
    private readonly onSample?: (usedBytes: number, peakUsedBytes: number) => void
  ) {}

  get currentBytes(): number {
    return this.used;
  }

  get peakBytes(): number {
    return this.peakUsed;
  }

  async acquire(bytes: number, forceHeadOfLine: boolean, signal: AbortSignal): Promise<() => void> {
    if (!forceHeadOfLine) {
      while (this.used + bytes > this.maxBytes && this.used > 0) {
        if (signal.aborted) {
          throw classifyZipLibraryError(new Error('Aborted'), undefined, signal);
        }
        await new Promise<void>((resolve) => {
          const onAbort = () => {
            const idx = this.waiters.indexOf(wake);
            if (idx !== -1) this.waiters.splice(idx, 1);
            resolve();
          };
          const wake = () => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          };
          signal.addEventListener('abort', onAbort, { once: true });
          this.waiters.push(wake);
        });
      }
      if (signal.aborted) {
        throw classifyZipLibraryError(new Error('Aborted'), undefined, signal);
      }
    }

    this.used += bytes;
    if (this.used > this.peakUsed) this.peakUsed = this.used;
    this.onSample?.(this.used, this.peakUsed);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.used = Math.max(0, this.used - bytes);
      this.onSample?.(this.used, this.peakUsed);
      const pending = this.waiters.splice(0, this.waiters.length);
      for (const wake of pending) wake();
    };
  }
}

async function fetchValidatedRangeChunk(options: {
  url: string;
  headers: Record<string, string>;
  probe: ProbeResult;
  start: number;
  end: number;
  signal: AbortSignal;
  timeoutMs: number;
  maxRedirects: number;
  semaphore?: RequestSemaphore;
  entryName?: string;
  treatDegradedAsRangeMismatch?: boolean;
  onChunkBytes?: (bytes: number) => void;
}): Promise<Buffer> {
  const {
    url,
    headers,
    probe,
    start,
    end,
    signal,
    timeoutMs,
    maxRedirects,
    semaphore,
    entryName,
    treatDegradedAsRangeMismatch = false,
    onChunkBytes,
  } = options;
  const expectedLength = end - start + 1;
  const releasePermit = semaphore ? await semaphore.acquire(signal) : () => undefined;
  try {
    const outcome = await httpGetWithRedirects(
      url,
      { ...headers, Range: `bytes=${start}-${end}` },
      signal,
      timeoutMs,
      maxRedirects
    );

    if (outcome.statusCode === 200) {
      safeDestroyHttpStream(outcome.response);
      const message = `Server returned HTTP 200 instead of 206 for Range bytes=${start}-${end}`;
      if (treatDegradedAsRangeMismatch) {
        throw new ZipExtractionError('RANGE_MISMATCH', message, { entryName, httpStatus: 200 });
      }
      throw new RangeDegradedError(message);
    }

    if (outcome.statusCode === 416) {
      safeDestroyHttpStream(outcome.response);
      throw new ZipExtractionError(
        'RANGE_MISMATCH',
        `Range request rejected with HTTP 416 for bytes=${start}-${end}`,
        { entryName, httpStatus: 416 }
      );
    }

    if (outcome.statusCode !== 206) {
      outcome.response.on('error', () => undefined);
      outcome.response.resume();
      throw new ZipExtractionError('HTTP_ERROR', `Range request failed with HTTP ${outcome.statusCode}`, {
        entryName,
        httpStatus: outcome.statusCode,
      });
    }

    const cr = parseContentRangeHeader(outcome.headers['content-range']);
    if (!cr || cr.start !== start || cr.end !== end || (cr.total !== null && cr.total !== probe.totalBytes)) {
      safeDestroyHttpStream(outcome.response);
      const message = `Invalid Content-Range "${outcome.headers['content-range']}" for requested bytes=${start}-${end}/${probe.totalBytes}`;
      if (treatDegradedAsRangeMismatch) {
        throw new ZipExtractionError('RANGE_MISMATCH', message, { entryName, httpStatus: 206 });
      }
      throw new RangeDegradedError(message);
    }

    const currentEtag = getHeaderSingle(outcome.headers, 'etag');
    const currentLastMod = getHeaderSingle(outcome.headers, 'last-modified');
    if (probe.etag && currentEtag && currentEtag !== probe.etag) {
      safeDestroyHttpStream(outcome.response);
      throw new ZipExtractionError('RANGE_MISMATCH', 'Remote archive ETag changed during Range extraction', { entryName });
    }
    if (!probe.etag && probe.lastModified && currentLastMod && currentLastMod !== probe.lastModified) {
      safeDestroyHttpStream(outcome.response);
      throw new ZipExtractionError('RANGE_MISMATCH', 'Remote archive Last-Modified changed during Range extraction', { entryName });
    }

    const data = await collectStreamLimited(outcome.response, expectedLength, signal, onChunkBytes);
    if (data.length !== expectedLength) {
      throw new ZipExtractionError(
        'RANGE_MISMATCH',
        `Truncated HTTP 206 range response: expected ${expectedLength} bytes, got ${data.length}`,
        { entryName }
      );
    }
    return data;
  } finally {
    releasePermit();
  }
}

interface OrderedParallelChunk {
  index: number;
  start: number;
  data: Buffer;
  release: () => void;
}

/**
 * Fetches a contiguous remote byte range [rangeStart..rangeEnd] concurrently across multiple
 * HTTP 206 Range connections using a sliding window with bounded RAM buffering and strict ordering.
 */
class OrderedParallelRangeFetcher {
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly probe: ProbeResult;
  private readonly rangeStart: number;
  private readonly rangeEnd: number;
  private readonly chunkBytes: number;
  private readonly totalChunks: number;
  private readonly windowChunks: number;
  private readonly outerSignal: AbortSignal;
  private readonly localController = new AbortController();
  private readonly semaphore: RequestSemaphore;
  private readonly bufferBudget: SharedBufferBudget;
  private readonly timeoutMs: number;
  private readonly maxRedirects: number;
  private readonly entryName: string;
  private readonly treatDegradedAsRangeMismatch: boolean;
  private readonly onBytesDownloaded?: (delta: number) => void;

  private nextDispatchIndex = 0;
  private nextFlushIndex = 0;
  private windowBaseIndex = 0;
  private disposed = false;
  private started = false;
  private failure: unknown = null;
  private workersDonePromise: Promise<void> | null = null;
  private readonly completed = new Map<number, { data: Buffer; releaseBudget: () => void }>();
  private readonly windowWaiters: Array<() => void> = [];
  private readonly flushWaiters: Array<() => void> = [];
  private readonly onOuterAbort: () => void;

  constructor(options: {
    probe: ProbeResult;
    headers: Record<string, string>;
    rangeStart: number;
    rangeEnd: number;
    concurrency: number;
    parallelConfig: ResolvedParallelRangeConfig;
    semaphore: RequestSemaphore;
    bufferBudget: SharedBufferBudget;
    signal: AbortSignal;
    timeoutMs: number;
    maxRedirects: number;
    entryName: string;
    treatDegradedAsRangeMismatch?: boolean;
    onBytesDownloaded?: (delta: number) => void;
  }) {
    this.url = options.probe.resolvedUrl;
    this.headers = options.headers;
    this.probe = options.probe;
    this.rangeStart = options.rangeStart;
    this.rangeEnd = options.rangeEnd;
    this.chunkBytes = options.parallelConfig.chunkBytes;
    const spanLen = this.rangeEnd - this.rangeStart + 1;
    this.totalChunks = Math.max(1, Math.ceil(spanLen / this.chunkBytes));
    const maxEntryChunks = Math.max(2, Math.floor(options.parallelConfig.maxEntryBufferBytes / this.chunkBytes));
    this.windowChunks = Math.max(2, Math.min(options.concurrency, maxEntryChunks));
    this.outerSignal = options.signal;
    this.semaphore = options.semaphore;
    this.bufferBudget = options.bufferBudget;
    this.timeoutMs = options.timeoutMs;
    this.maxRedirects = options.maxRedirects;
    this.entryName = options.entryName;
    this.treatDegradedAsRangeMismatch = Boolean(options.treatDegradedAsRangeMismatch);
    this.onBytesDownloaded = options.onBytesDownloaded;
    setSignalMaxListeners(this.localController.signal, Math.max(64, options.concurrency * 4));

    this.onOuterAbort = () => {
      this.localController.abort(this.outerSignal.reason);
      this.wakeAll();
    };
    if (this.outerSignal.aborted) {
      this.localController.abort(this.outerSignal.reason);
    } else {
      this.outerSignal.addEventListener('abort', this.onOuterAbort, { once: true });
    }
  }

  public start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    const workerCount = Math.max(1, Math.min(this.windowChunks, this.totalChunks));
    this.workersDonePromise = Promise.all(Array.from({ length: workerCount }, () => this.workerLoop())).then(() => undefined);
  }

  private wakeAll(): void {
    const ww = this.windowWaiters.splice(0, this.windowWaiters.length);
    for (const w of ww) w();
    const fw = this.flushWaiters.splice(0, this.flushWaiters.length);
    for (const w of fw) w();
  }

  private fail(err: unknown): void {
    if (!this.failure) {
      this.failure = err;
    }
    if (!this.localController.signal.aborted) {
      this.localController.abort();
    }
    this.wakeAll();
  }

  private async claimChunkIndex(): Promise<number | null> {
    while (!this.disposed && !this.failure && !this.localController.signal.aborted) {
      if (this.nextDispatchIndex >= this.totalChunks) {
        return null;
      }
      if (this.nextDispatchIndex < this.windowBaseIndex + this.windowChunks) {
        return this.nextDispatchIndex++;
      }
      await new Promise<void>((resolve) => {
        this.windowWaiters.push(resolve);
      });
    }
    return null;
  }

  private async workerLoop(): Promise<void> {
    while (!this.disposed && !this.failure && !this.localController.signal.aborted) {
      const chunkIdx = await this.claimChunkIndex();
      if (chunkIdx === null) break;

      const chunkStart = this.rangeStart + chunkIdx * this.chunkBytes;
      const chunkEnd = Math.min(this.rangeEnd, chunkStart + this.chunkBytes - 1);
      const chunkLen = chunkEnd - chunkStart + 1;

      let releaseBudget: () => void = () => undefined;
      try {
        releaseBudget = await this.bufferBudget.acquire(
          chunkLen,
          chunkIdx === this.nextFlushIndex,
          this.localController.signal
        );
        const data = await fetchValidatedRangeChunk({
          url: this.url,
          headers: this.headers,
          probe: this.probe,
          start: chunkStart,
          end: chunkEnd,
          signal: this.localController.signal,
          timeoutMs: this.timeoutMs,
          maxRedirects: this.maxRedirects,
          semaphore: this.semaphore,
          entryName: this.entryName,
          treatDegradedAsRangeMismatch: this.treatDegradedAsRangeMismatch,
          onChunkBytes: this.onBytesDownloaded,
        });
        if (this.disposed || this.failure || this.localController.signal.aborted) {
          releaseBudget();
          break;
        }
        this.completed.set(chunkIdx, { data, releaseBudget });
        const fw = this.flushWaiters.splice(0, this.flushWaiters.length);
        for (const w of fw) w();
      } catch (err) {
        releaseBudget();
        if (!this.disposed && !this.outerSignal.aborted) {
          this.fail(err);
        } else {
          this.wakeAll();
        }
        break;
      }
    }
  }

  public async nextOrderedChunk(): Promise<OrderedParallelChunk | null> {
    if (!this.started) this.start();

    while (true) {
      if (this.failure) {
        throw this.failure;
      }
      if (this.outerSignal.aborted || this.disposed) {
        throw classifyZipLibraryError(new Error('Aborted'), this.entryName, this.outerSignal);
      }
      if (this.nextFlushIndex >= this.totalChunks) {
        return null;
      }

      const ready = this.completed.get(this.nextFlushIndex);
      if (ready) {
        const idx = this.nextFlushIndex++;
        this.completed.delete(idx);
        const start = this.rangeStart + idx * this.chunkBytes;
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          ready.releaseBudget();
          if (this.windowBaseIndex <= idx) {
            this.windowBaseIndex = idx + 1;
          }
          const ww = this.windowWaiters.splice(0, this.windowWaiters.length);
          for (const w of ww) w();
        };
        return { index: idx, start, data: ready.data, release };
      }

      await new Promise<void>((resolve) => {
        this.flushWaiters.push(resolve);
      });
    }
  }

  public async dispose(): Promise<void> {
    if (this.disposed) {
      if (this.workersDonePromise) await this.workersDonePromise.catch(() => undefined);
      return;
    }
    this.disposed = true;
    this.outerSignal.removeEventListener('abort', this.onOuterAbort);
    if (!this.localController.signal.aborted) {
      this.localController.abort(this.outerSignal.reason);
    }
    this.wakeAll();
    if (this.workersDonePromise) {
      await this.workersDonePromise.catch(() => undefined);
    }
    for (const item of this.completed.values()) {
      item.releaseBudget();
    }
    this.completed.clear();
  }
}

class BoundedSpanPrefetcher {
  public readonly spanStart: number;
  public readonly spanEnd: number;
  private readonly fetcher: OrderedParallelRangeFetcher;
  private cursor: number;
  private currentChunk: OrderedParallelChunk | null = null;
  private currentOffset = 0;

  constructor(options: {
    probe: ProbeResult;
    headers: Record<string, string>;
    spanStart: number;
    spanEnd: number;
    concurrency: number;
    parallelConfig: ResolvedParallelRangeConfig;
    semaphore: RequestSemaphore;
    bufferBudget: SharedBufferBudget;
    signal: AbortSignal;
    timeoutMs: number;
    maxRedirects: number;
    entryName: string;
    onBytesDownloaded?: (delta: number) => void;
  }) {
    this.spanStart = options.spanStart;
    this.spanEnd = options.spanEnd;
    this.cursor = options.spanStart;
    this.fetcher = new OrderedParallelRangeFetcher({
      probe: options.probe,
      headers: options.headers,
      rangeStart: options.spanStart,
      rangeEnd: options.spanEnd,
      concurrency: options.concurrency,
      parallelConfig: options.parallelConfig,
      semaphore: options.semaphore,
      bufferBudget: options.bufferBudget,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      maxRedirects: options.maxRedirects,
      entryName: options.entryName,
      onBytesDownloaded: options.onBytesDownloaded,
    });
    this.fetcher.start();
  }

  public covers(index: number, clampedEnd: number): boolean {
    return index === this.cursor && index >= this.spanStart && clampedEnd <= this.spanEnd;
  }

  public async readSequential(index: number, length: number): Promise<Uint8Array | null> {
    if (!this.covers(index, index + length - 1)) {
      return null;
    }

    const out = Buffer.allocUnsafe(length);
    let written = 0;
    while (written < length) {
      if (!this.currentChunk) {
        const next = await this.fetcher.nextOrderedChunk();
        if (!next) break;
        this.currentChunk = next;
        this.currentOffset = 0;
      }

      const avail = this.currentChunk.data.length - this.currentOffset;
      const take = Math.min(avail, length - written);
      this.currentChunk.data.copy(out, written, this.currentOffset, this.currentOffset + take);
      written += take;
      this.currentOffset += take;
      this.cursor += take;

      if (this.currentOffset >= this.currentChunk.data.length) {
        this.currentChunk.release();
        this.currentChunk = null;
        this.currentOffset = 0;
      }
    }

    return written === length ? new Uint8Array(out) : new Uint8Array(out.subarray(0, written));
  }

  public async dispose(): Promise<void> {
    if (this.currentChunk) {
      this.currentChunk.release();
      this.currentChunk = null;
    }
    await this.fetcher.dispose();
  }
}

/**
 * Seekable @zip.js/zip.js Reader backed by validated HTTP Range requests.
 * Maintains a small 64 KiB page LRU cache (4 MiB cap) for EOCD / Central Directory / local headers
 * without buffering the archive in memory, plus optional bounded-RAM intra-entry span prefetchers.
 */
class HttpRangeZipReader extends zip.Reader<string> {
  private readonly probe: ProbeResult;
  private readonly headers: Record<string, string>;
  private readonly signal: AbortSignal;
  private readonly timeoutMs: number;
  private readonly maxRedirects: number;
  private readonly onBytesDownloaded: (delta: number) => void;
  private readonly semaphore?: RequestSemaphore;
  private readonly pageCache = new Map<number, Buffer>();
  private readonly inflightPages = new Map<number, Promise<Buffer>>();
  private readonly activePrefetchers = new Set<BoundedSpanPrefetcher>();
  public readingDirectory = true;

  constructor(options: {
    probe: ProbeResult;
    headers: Record<string, string>;
    signal: AbortSignal;
    timeoutMs: number;
    maxRedirects: number;
    onBytesDownloaded: (delta: number) => void;
    semaphore?: RequestSemaphore;
  }) {
    super(options.probe.resolvedUrl);
    this.probe = options.probe;
    this.headers = options.headers;
    this.signal = options.signal;
    this.timeoutMs = options.timeoutMs;
    this.maxRedirects = options.maxRedirects;
    this.onBytesDownloaded = options.onBytesDownloaded;
    this.semaphore = options.semaphore;
  }

  async init(): Promise<void> {
    this.size = this.probe.totalBytes;
  }

  public registerPrefetcher(prefetcher: BoundedSpanPrefetcher): void {
    this.activePrefetchers.add(prefetcher);
  }

  public async unregisterPrefetcher(prefetcher: BoundedSpanPrefetcher): Promise<void> {
    this.activePrefetchers.delete(prefetcher);
    await prefetcher.dispose();
  }

  private cachePut(pageIndex: number, data: Buffer): void {
    if (this.pageCache.has(pageIndex)) {
      this.pageCache.delete(pageIndex);
    } else if (this.pageCache.size >= MAX_CACHED_PAGES) {
      const oldestKey = this.pageCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.pageCache.delete(oldestKey);
      }
    }
    this.pageCache.set(pageIndex, data);
  }

  private async fetchRangeStrict(start: number, end: number): Promise<Buffer> {
    return fetchValidatedRangeChunk({
      url: this.probe.resolvedUrl,
      headers: this.headers,
      probe: this.probe,
      start,
      end,
      signal: this.signal,
      timeoutMs: this.timeoutMs,
      maxRedirects: this.maxRedirects,
      semaphore: this.semaphore,
      onChunkBytes: this.onBytesDownloaded,
    });
  }

  private async getPage(pageIndex: number): Promise<Buffer> {
    const cached = this.pageCache.get(pageIndex);
    if (cached) {
      // Refresh LRU position
      this.pageCache.delete(pageIndex);
      this.pageCache.set(pageIndex, cached);
      return cached;
    }

    const existingFlight = this.inflightPages.get(pageIndex);
    if (existingFlight) {
      return existingFlight;
    }

    const pageStart = pageIndex * PAGE_BLOCK_SIZE;
    const pageEnd = Math.min(this.size - 1, pageStart + PAGE_BLOCK_SIZE - 1);
    const promise = this.fetchRangeStrict(pageStart, pageEnd)
      .then((buf) => {
        this.cachePut(pageIndex, buf);
        return buf;
      })
      .finally(() => {
        this.inflightPages.delete(pageIndex);
      });

    this.inflightPages.set(pageIndex, promise);
    return promise;
  }

  async readUint8Array(index: number, length: number): Promise<Uint8Array> {
    if (length <= 0 || index >= this.size || index < 0) {
      return new Uint8Array(0);
    }

    const clampedEnd = Math.min(index + length - 1, this.size - 1);
    const clampedLength = clampedEnd - index + 1;

    for (const prefetcher of this.activePrefetchers) {
      if (prefetcher.covers(index, clampedEnd)) {
        const prefetched = await prefetcher.readSequential(index, clampedLength);
        if (prefetched) {
          return prefetched;
        }
      }
    }

    // Small reads (EOCD, Central Directory, Local File Headers) coalesce cleanly into cached 64 KiB pages
    if (clampedLength <= PAGE_BLOCK_SIZE) {
      const startPage = Math.floor(index / PAGE_BLOCK_SIZE);
      const endPage = Math.floor(clampedEnd / PAGE_BLOCK_SIZE);

      if (startPage === endPage) {
        const page = await this.getPage(startPage);
        const relStart = index - startPage * PAGE_BLOCK_SIZE;
        return new Uint8Array(page.subarray(relStart, relStart + clampedLength));
      }

      const out = Buffer.allocUnsafe(clampedLength);
      let written = 0;
      let cursor = index;
      for (let p = startPage; p <= endPage; p++) {
        const page = await this.getPage(p);
        const pageStart = p * PAGE_BLOCK_SIZE;
        const sliceStart = cursor - pageStart;
        const take = Math.min(page.length - sliceStart, clampedLength - written);
        page.copy(out, written, sliceStart, sliceStart + take);
        written += take;
        cursor += take;
      }
      return new Uint8Array(out);
    }

    const direct = await this.fetchRangeStrict(index, clampedEnd);
    return new Uint8Array(direct);
  }
}

interface GuardedSinkHandle {
  writable: NodeWebWritableStream<Uint8Array>;
  getBytesWritten: () => number;
  cleanupOnAbort: () => Promise<void>;
}

function createBombGuardedDiskSink(options: {
  tempPath: string;
  entryName: string;
  compressedSize: number;
  hasDataDescriptor: boolean;
  limits: ResolvedLimits;
  runtimeTracker: RuntimeByteTracker;
  onBytesFlushed: (delta: number) => void;
}): GuardedSinkHandle {
  const { tempPath, entryName, compressedSize, hasDataDescriptor, limits, runtimeTracker, onBytesFlushed } = options;
  const nodeStream = fs.createWriteStream(tempPath, { flags: 'wx' });
  let entryActualBytes = 0;
  let streamError: Error | null = null;
  let closed = false;

  let streamClosed = false;
  let closedWaiters: Array<() => void> = [];
  const notifyClosed = () => {
    streamClosed = true;
    const waiters = closedWaiters;
    closedWaiters = [];
    for (const resolve of waiters) resolve();
  };

  nodeStream.once('close', notifyClosed);
  nodeStream.on('error', (err) => {
    streamError = new ZipExtractionError('IO_ERROR', `Disk write failed for ${entryName}: ${err.message}`, {
      entryName,
      cause: err,
    });
  });

  const waitForStreamClose = (): Promise<void> => {
    if (streamClosed || nodeStream.closed) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      closedWaiters.push(resolve);
    });
  };

  const nodeWebWritable = Writable.toWeb(nodeStream);
  const writer = nodeWebWritable.getWriter();

  const guardedWritable = new WritableStream<Uint8Array>({
    async write(chunk) {
      if (streamError) {
        throw streamError;
      }
      const len = chunk.byteLength;
      entryActualBytes += len;
      runtimeTracker.totalActualBytes += len;

      if (entryActualBytes > limits.maxEntryUncompressedBytes) {
        throw new ZipExtractionError(
          'ZIP_BOMB',
          `Actual uncompressed stream size for "${entryName}" exceeded limit (${limits.maxEntryUncompressedBytes} bytes)`,
          { entryName }
        );
      }

      if (runtimeTracker.totalActualBytes > limits.maxTotalUncompressedBytes) {
        throw new ZipExtractionError(
          'ZIP_BOMB',
          `Cumulative actual uncompressed bytes exceeded limit (${limits.maxTotalUncompressedBytes} bytes)`,
          { entryName }
        );
      }

      if (entryActualBytes >= limits.minCompressionRatioCheckBytes) {
        if (compressedSize === 0 && !hasDataDescriptor) {
          throw new ZipExtractionError(
            'ZIP_BOMB',
            `Streamed entry "${entryName}" expanded from 0 compressed bytes`,
            { entryName }
          );
        }
        if (compressedSize > 0 && entryActualBytes / compressedSize > limits.maxCompressionRatio) {
          const actualRatio = (entryActualBytes / compressedSize).toFixed(1);
          throw new ZipExtractionError(
            'ZIP_BOMB',
            `Runtime compression ratio (${actualRatio}x) for "${entryName}" exceeded limit (${limits.maxCompressionRatio}x)`,
            { entryName }
          );
        }
      }

      await writer.ready;
      await writer.write(chunk);
      onBytesFlushed(len);
    },
    async close() {
      if (streamError) {
        throw streamError;
      }
      closed = true;
      await writer.close();
      await waitForStreamClose();
    },
    async abort(reason) {
      closed = true;
      try {
        await writer.abort(reason);
      } catch {
        // ignore
      } finally {
        nodeStream.destroy();
        await waitForStreamClose();
      }
    },
  });

  return {
    writable: guardedWritable as unknown as NodeWebWritableStream<Uint8Array>,
    getBytesWritten: () => entryActualBytes,
    cleanupOnAbort: async () => {
      if (!closed) {
        closed = true;
      }
      try {
        nodeStream.destroy();
      } catch {
        // ignore
      }
      await waitForStreamClose();
      await removeFileQuietly(tempPath);
    },
  };
}

async function removeFileQuietly(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      // Best-effort cleanup
    }
  }
}

async function ensureDirectorySafely(destRoot: string, dirPath: string, entryName: string): Promise<void> {
  await assertNoSymlinkInHierarchy(destRoot, dirPath, entryName);
  try {
    const existing = await fs.promises.lstat(dirPath);
    if (existing.isSymbolicLink()) {
      throw new ZipExtractionError('SYMLINK_FORBIDDEN', `Target directory is a symbolic link: ${dirPath}`, {
        entryName,
      });
    }
    if (!existing.isDirectory()) {
      throw new ZipExtractionError('OVERWRITE_CONFLICT', `Expected directory but found file at: ${dirPath}`, {
        entryName,
      });
    }
    return;
  } catch (err: any) {
    if (err instanceof ZipExtractionError) {
      throw err;
    }
    if (err?.code !== 'ENOENT') {
      throw new ZipExtractionError('IO_ERROR', `Failed to check directory ${dirPath}: ${err?.message || err}`, {
        entryName,
        cause: err,
      });
    }
  }
  await fs.promises.mkdir(dirPath, { recursive: true });
}

async function atomicPromoteTempFile(
  tempPath: string,
  targetPath: string,
  policy: OverwritePolicy,
  entryName: string
): Promise<boolean> {
  if (policy === 'error') {
    try {
      await fs.promises.lstat(targetPath);
      throw new ZipExtractionError(
        'OVERWRITE_CONFLICT',
        `Destination file appeared during extraction and overwritePolicy is 'error': ${targetPath}`,
        { entryName }
      );
    } catch (err: any) {
      if (err instanceof ZipExtractionError) throw err;
    }
  } else if (policy === 'skip') {
    try {
      await fs.promises.lstat(targetPath);
      return false;
    } catch {
      // File still does not exist; promote cleanly
    }
  }

  await fs.promises.rename(tempPath, targetPath);
  return true;
}

function crc32Update(prevCrc: number, data: Uint8Array): number {
  const nativeCrc = (zlib as any).crc32;
  if (typeof nativeCrc === 'function') {
    return nativeCrc(data, prevCrc >>> 0) >>> 0;
  }
  let crc = (prevCrc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function computeFilePrefixCrc32(filePath: string, expectedMaxBytes: number): Promise<{ size: number; crc32: number }> {
  const stream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
  let size = 0;
  let crc = 0;
  try {
    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      size += chunk.length;
      if (size > expectedMaxBytes) {
        return { size, crc32: 0 };
      }
      crc = crc32Update(crc, chunk);
    }
  } finally {
    stream.destroy();
  }
  return { size, crc32: crc >>> 0 };
}

async function readZipEntryDataOffset(
  zipReaderSource: zip.Reader<string>,
  entry: zip.FileEntry,
  probeTotalBytes: number,
  expectedSpanBytes: number,
  expectedMethod?: number
): Promise<number> {
  const offset = (entry as any).offset;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    throw new ZipExtractionError('INVALID_ARCHIVE', `Missing Local File Header offset for entry: ${entry.filename}`, {
      entryName: entry.filename,
    });
  }
  if (offset + 30 > probeTotalBytes) {
    throw new ZipExtractionError('INVALID_ARCHIVE', `Truncated Local File Header for entry: ${entry.filename}`, {
      entryName: entry.filename,
    });
  }
  const lfh = await zipReaderSource.readUint8Array(offset, 30);
  if (lfh.length < 30) {
    throw new ZipExtractionError('INVALID_ARCHIVE', `Truncated Local File Header for entry: ${entry.filename}`, {
      entryName: entry.filename,
    });
  }
  const view = new DataView(lfh.buffer, lfh.byteOffset, lfh.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50) {
    throw new ZipExtractionError('INVALID_ARCHIVE', `Invalid Local File Header signature for entry: ${entry.filename}`, {
      entryName: entry.filename,
    });
  }
  const flags = view.getUint16(6, true);
  const method = view.getUint16(8, true);
  if ((flags & 1) !== 0) {
    throw new ZipExtractionError('ENCRYPTED_UNSUPPORTED', `Encrypted ZIP entries are not supported: ${entry.filename}`, {
      entryName: entry.filename,
    });
  }
  if (expectedMethod !== undefined && method !== expectedMethod) {
    throw new ZipExtractionError('INVALID_ARCHIVE', `Mismatched compression method in local header for: ${entry.filename}`, {
      entryName: entry.filename,
    });
  }
  const fnameLen = view.getUint16(26, true);
  const extraLen = view.getUint16(28, true);
  const dataOffset = offset + 30 + fnameLen + extraLen;
  if (dataOffset + expectedSpanBytes > probeTotalBytes) {
    throw new ZipExtractionError('INVALID_ARCHIVE', `ZIP entry extends beyond archive bounds: ${entry.filename}`, {
      entryName: entry.filename,
    });
  }
  return dataOffset;
}

function streamRangeToStoreFile(options: {
  url: string;
  headers: Record<string, string>;
  probe: ProbeResult;
  rangeStart: number;
  rangeEnd: number;
  tempPath: string;
  append: boolean;
  entryName: string;
  expectedEntrySize: number;
  initialBytesWritten: number;
  initialCrc32: number;
  limits: ResolvedLimits;
  runtimeTracker: RuntimeByteTracker;
  signal: AbortSignal;
  timeoutMs: number;
  maxRedirects: number;
  semaphore?: RequestSemaphore;
  onChunkFlushed: (delta: number, totalEntryBytes: number, currentCrc32: number) => void;
}): Promise<{ bytesWritten: number; crc32: number }> {
  return new Promise((resolve, reject) => {
    const {
      url, headers, probe, rangeStart, rangeEnd, tempPath, append,
      entryName, expectedEntrySize, initialBytesWritten, initialCrc32,
      limits, runtimeTracker, signal, timeoutMs, maxRedirects, semaphore, onChunkFlushed,
    } = options;

    if (signal.aborted) {
      reject(classifyZipLibraryError(new Error('Aborted'), entryName, signal));
      return;
    }

    let releasePermit: () => void = () => undefined;
    const acquirePromise = semaphore ? semaphore.acquire(signal) : Promise.resolve(() => undefined);

    acquirePromise
      .then((rel) => {
        releasePermit = rel;
        return httpGetWithRedirects(
          url,
          { ...headers, Range: `bytes=${rangeStart}-${rangeEnd}` },
          signal,
          timeoutMs,
          maxRedirects
        );
      })
      .then((outcome) => {
        if (signal.aborted) {
          safeDestroyHttpStream(outcome.response);
          releasePermit();
          reject(classifyZipLibraryError(new Error('Aborted'), entryName, signal));
          return;
        }

        if (outcome.statusCode === 200) {
          safeDestroyHttpStream(outcome.response);
          releasePermit();
          const msg = `Server returned HTTP 200 instead of 206 for Store entry Range bytes=${rangeStart}-${rangeEnd}`;
          reject(
            append
              ? new ZipExtractionError('RANGE_MISMATCH', msg, { entryName, httpStatus: 200 })
              : new RangeDegradedError(msg)
          );
          return;
        }

        if (outcome.statusCode === 416) {
          safeDestroyHttpStream(outcome.response);
          releasePermit();
          reject(
            new ZipExtractionError(
              'RANGE_MISMATCH',
              `Server rejected Range request with HTTP 416 for Store entry ${entryName}`,
              { entryName, httpStatus: 416 }
            )
          );
          return;
        }

        if (outcome.statusCode !== 206) {
          outcome.response.on('error', () => undefined);
          outcome.response.resume();
          releasePermit();
          reject(
            new ZipExtractionError(
              'HTTP_ERROR',
              `Store entry range request failed with HTTP ${outcome.statusCode}`,
              { entryName, httpStatus: outcome.statusCode }
            )
          );
          return;
        }

        const cr = parseContentRangeHeader(outcome.headers['content-range']);
        if (!cr || cr.start !== rangeStart || cr.end !== rangeEnd || (cr.total !== null && cr.total !== probe.totalBytes)) {
          safeDestroyHttpStream(outcome.response);
          releasePermit();
          const msg = `Invalid Content-Range "${outcome.headers['content-range']}" for requested bytes=${rangeStart}-${rangeEnd}/${probe.totalBytes}`;
          reject(
            append
              ? new ZipExtractionError('RANGE_MISMATCH', msg, { entryName, httpStatus: 206 })
              : new RangeDegradedError(msg)
          );
          return;
        }

        const currentEtag = getHeaderSingle(outcome.headers, 'etag');
        const currentLastMod = getHeaderSingle(outcome.headers, 'last-modified');
        if (probe.etag && currentEtag && currentEtag !== probe.etag) {
          safeDestroyHttpStream(outcome.response);
          releasePermit();
          reject(new ZipExtractionError('RANGE_MISMATCH', 'Remote archive ETag changed during Store range extraction', { entryName }));
          return;
        }
        if (!probe.etag && probe.lastModified && currentLastMod && currentLastMod !== probe.lastModified) {
          safeDestroyHttpStream(outcome.response);
          releasePermit();
          reject(new ZipExtractionError('RANGE_MISMATCH', 'Remote archive Last-Modified changed during Store range extraction', { entryName }));
          return;
        }

        const res = outcome.response;
        const ws = fs.createWriteStream(tempPath, { flags: append ? 'a' : 'w' });
        let bytesWritten = initialBytesWritten;
        let runningCrc = initialCrc32 >>> 0;
        let settled = false;
        let finishing = false;

        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          releasePermit();
          signal.removeEventListener('abort', onAbort);
          res.removeListener('data', onData);
          res.removeListener('end', onEnd);
          res.removeListener('close', onClose);
          res.removeListener('error', onResError);
          res.on('error', () => undefined);

          if (err) {
            safeDestroyHttpStream(res);
            if (ws.closed) {
              reject(err);
            } else {
              ws.once('close', () => reject(err));
              try {
                ws.end();
              } catch {
                ws.destroy();
              }
            }
          } else {
            resolve({ bytesWritten, crc32: runningCrc >>> 0 });
          }
        };

        const onAbort = () => {
          finish(classifyZipLibraryError(new Error('Aborted'), entryName, signal));
        };

        const onResError = (err: Error) => {
          if (signal.aborted) {
            finish(classifyZipLibraryError(err, entryName, signal));
          } else {
            finish(new ZipExtractionError('HTTP_ERROR', `Store stream error for ${entryName}: ${err.message}`, { entryName, cause: err }));
          }
        };

        const onClose = () => {
          if (!settled && !finishing && !res.complete) {
            if (signal.aborted) {
              finish(classifyZipLibraryError(new Error('Aborted'), entryName, signal));
            } else {
              finish(new ZipExtractionError('HTTP_ERROR', `Store HTTP stream closed prematurely for ${entryName}`, { entryName }));
            }
          }
        };

        ws.on('error', (err) => {
          finish(new ZipExtractionError('IO_ERROR', `Disk write failed for ${entryName}: ${err.message}`, { entryName, cause: err }));
        });

        const onData = (raw: Buffer) => {
          if (settled || finishing) return;
          const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
          const remainingAllowed = expectedEntrySize - bytesWritten;
          if (chunk.length > remainingAllowed) {
            finish(
              new ZipExtractionError(
                'INVALID_ARCHIVE',
                `Store entry "${entryName}" exceeded declared size (${expectedEntrySize} bytes)`,
                { entryName }
              )
            );
            return;
          }

          bytesWritten += chunk.length;
          runtimeTracker.totalActualBytes += chunk.length;
          if (bytesWritten > limits.maxEntryUncompressedBytes) {
            finish(
              new ZipExtractionError(
                'ZIP_BOMB',
                `Store entry "${entryName}" exceeded max entry limit (${limits.maxEntryUncompressedBytes} bytes)`,
                { entryName }
              )
            );
            return;
          }
          if (runtimeTracker.totalActualBytes > limits.maxTotalUncompressedBytes) {
            finish(
              new ZipExtractionError(
                'ZIP_BOMB',
                `Cumulative actual uncompressed bytes exceeded limit (${limits.maxTotalUncompressedBytes} bytes)`,
                { entryName }
              )
            );
            return;
          }

          runningCrc = crc32Update(runningCrc, chunk);
          const ok = ws.write(chunk, (writeErr) => {
            if (!writeErr && !settled) {
              onChunkFlushed(chunk.length, bytesWritten, runningCrc >>> 0);
            }
          });
          if (!ok && !res.destroyed) {
            res.pause();
            ws.once('drain', () => {
              if (!settled && !res.destroyed) res.resume();
            });
          }
        };

        const onEnd = () => {
          if (settled) return;
          finishing = true;
          if (bytesWritten !== expectedEntrySize) {
            finish(
              new ZipExtractionError(
                'HTTP_ERROR',
                `Truncated Store response for ${entryName}: got ${bytesWritten}/${expectedEntrySize} bytes`,
                { entryName }
              )
            );
            return;
          }
          ws.once('close', () => finish());
          ws.end();
        };

        signal.addEventListener('abort', onAbort, { once: true });
        res.on('data', onData);
        res.on('end', onEnd);
        res.on('close', onClose);
        res.on('error', onResError);
      })
      .catch((err) => {
        releasePermit();
        reject(err);
      });
  });
}

async function writeChunkToStreamWithBackpressure(
  ws: fs.WriteStream,
  chunk: Buffer,
  signal: AbortSignal,
  entryName: string
): Promise<void> {
  if (signal.aborted) {
    throw classifyZipLibraryError(new Error('Aborted'), entryName, signal);
  }
  await new Promise<void>((resolve, reject) => {
    let done = false;
    const cleanup = () => {
      ws.removeListener('error', onErr);
      ws.removeListener('close', onClose);
      ws.removeListener('drain', onDrain);
      signal.removeEventListener('abort', onAbort);
    };
    const onErr = (err: Error) => {
      if (done) return;
      done = true;
      cleanup();
      reject(new ZipExtractionError('IO_ERROR', `Disk write failed for ${entryName}: ${err.message}`, { entryName, cause: err }));
    };
    const onClose = () => {
      if (done) return;
      done = true;
      cleanup();
      reject(new ZipExtractionError('IO_ERROR', `Disk write stream closed unexpectedly for ${entryName}`, { entryName }));
    };
    const onAbort = () => {
      if (done) return;
      done = true;
      cleanup();
      reject(classifyZipLibraryError(new Error('Aborted'), entryName, signal));
    };
    const onDrain = () => {
      if (done) return;
      done = true;
      cleanup();
      resolve();
    };

    ws.on('error', onErr);
    ws.on('close', onClose);
    signal.addEventListener('abort', onAbort, { once: true });

    const canContinue = ws.write(chunk, (writeErr) => {
      if (writeErr) {
        onErr(writeErr);
      } else if (canContinue && !done) {
        done = true;
        cleanup();
        resolve();
      }
    });
    if (!canContinue && !done) {
      ws.on('drain', onDrain);
    }
  });
}

async function closeWriteStreamSafely(ws: fs.WriteStream): Promise<void> {
  if (ws.closed) return;
  await new Promise<void>((resolve) => {
    ws.once('close', () => resolve());
    ws.once('error', () => resolve());
    try {
      ws.end();
    } catch {
      try {
        ws.destroy();
      } catch {
        // ignore
      }
      resolve();
    }
  });
}

async function streamParallelRangesToStoreFile(options: {
  headers: Record<string, string>;
  probe: ProbeResult;
  rangeStart: number;
  rangeEnd: number;
  tempPath: string;
  append: boolean;
  entryName: string;
  expectedEntrySize: number;
  initialBytesWritten: number;
  initialCrc32: number;
  limits: ResolvedLimits;
  runtimeTracker: RuntimeByteTracker;
  signal: AbortSignal;
  timeoutMs: number;
  maxRedirects: number;
  concurrency: number;
  parallelConfig: ResolvedParallelRangeConfig;
  semaphore: RequestSemaphore;
  bufferBudget: SharedBufferBudget;
  onBytesDownloaded?: (delta: number) => void;
  onChunkFlushed: (delta: number, totalEntryBytes: number, currentCrc32: number) => void;
}): Promise<{ bytesWritten: number; crc32: number }> {
  const {
    headers,
    probe,
    rangeStart,
    rangeEnd,
    tempPath,
    append,
    entryName,
    expectedEntrySize,
    initialBytesWritten,
    initialCrc32,
    limits,
    runtimeTracker,
    signal,
    timeoutMs,
    maxRedirects,
    concurrency,
    parallelConfig,
    semaphore,
    bufferBudget,
    onBytesDownloaded,
    onChunkFlushed,
  } = options;

  if (signal.aborted) {
    throw classifyZipLibraryError(new Error('Aborted'), entryName, signal);
  }

  const fetcher = new OrderedParallelRangeFetcher({
    probe,
    headers,
    rangeStart,
    rangeEnd,
    concurrency,
    parallelConfig,
    semaphore,
    bufferBudget,
    signal,
    timeoutMs,
    maxRedirects,
    entryName,
    treatDegradedAsRangeMismatch: append,
    onBytesDownloaded,
  });

  const ws = fs.createWriteStream(tempPath, { flags: append ? 'a' : 'w' });
  ws.on('error', () => undefined);

  let bytesWritten = initialBytesWritten;
  let runningCrc = initialCrc32 >>> 0;

  try {
    fetcher.start();
    while (true) {
      const chunk = await fetcher.nextOrderedChunk();
      if (!chunk) break;

      try {
        if (signal.aborted) {
          throw classifyZipLibraryError(new Error('Aborted'), entryName, signal);
        }

        const remainingAllowed = expectedEntrySize - bytesWritten;
        if (chunk.data.length > remainingAllowed) {
          throw new ZipExtractionError(
            'INVALID_ARCHIVE',
            `Store entry "${entryName}" exceeded declared size (${expectedEntrySize} bytes)`,
            { entryName }
          );
        }

        bytesWritten += chunk.data.length;
        runtimeTracker.totalActualBytes += chunk.data.length;
        if (bytesWritten > limits.maxEntryUncompressedBytes) {
          throw new ZipExtractionError(
            'ZIP_BOMB',
            `Store entry "${entryName}" exceeded max entry limit (${limits.maxEntryUncompressedBytes} bytes)`,
            { entryName }
          );
        }
        if (runtimeTracker.totalActualBytes > limits.maxTotalUncompressedBytes) {
          throw new ZipExtractionError(
            'ZIP_BOMB',
            `Cumulative actual uncompressed bytes exceeded limit (${limits.maxTotalUncompressedBytes} bytes)`,
            { entryName }
          );
        }

        runningCrc = crc32Update(runningCrc, chunk.data);
        await writeChunkToStreamWithBackpressure(ws, chunk.data, signal, entryName);
        onChunkFlushed(chunk.data.length, bytesWritten, runningCrc >>> 0);
      } finally {
        chunk.release();
      }
    }

    if (bytesWritten !== expectedEntrySize) {
      throw new ZipExtractionError(
        'HTTP_ERROR',
        `Truncated parallel Store response for ${entryName}: got ${bytesWritten}/${expectedEntrySize} bytes`,
        { entryName }
      );
    }

    await closeWriteStreamSafely(ws);
    return { bytesWritten, crc32: runningCrc >>> 0 };
  } catch (err) {
    await fetcher.dispose();
    await closeWriteStreamSafely(ws);
    throw err;
  } finally {
    await fetcher.dispose();
  }
}

function collectPreservedTempPathsFromStateFile(resumeStateFile?: string): Set<string> {
  const keep = new Set<string>();
  if (!resumeStateFile) return keep;
  try {
    if (!fs.existsSync(resumeStateFile)) return keep;
    const parsed = JSON.parse(fs.readFileSync(resumeStateFile, 'utf8')) as ZipResumeState;
    for (const p of parsed?.partialStoreEntries ?? []) {
      if (p?.tempPath && typeof p.tempPath === 'string') {
        keep.add(normalizePathForCompare(p.tempPath));
      }
    }
  } catch {
    // Ignore unreadable state file here; full validation handles it
  }
  return keep;
}

async function loadValidatedResumeState(
  resumeStateFile: string | undefined,
  probe: ProbeResult,
  url: string,
  destDir: string,
  warnings: string[]
): Promise<{
  completedByName: Map<string, CompletedResumeEntry>;
  partialStoreByName: Map<string, PartialStoreResumeEntry>;
  resumedBytes: number;
}> {
  const empty = {
    completedByName: new Map<string, CompletedResumeEntry>(),
    partialStoreByName: new Map<string, PartialStoreResumeEntry>(),
    resumedBytes: 0,
  };
  if (!resumeStateFile) {
    return empty;
  }

  let raw: string;
  try {
    raw = await fs.promises.readFile(resumeStateFile, 'utf8');
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      return empty;
    }
    warnings.push(`Ignoring unreadable resume state file (${err?.message || err}); starting fresh.`);
    return empty;
  }

  let parsed: ZipResumeState;
  try {
    parsed = JSON.parse(raw);
  } catch {
    warnings.push('Ignoring corrupted resume state JSON; starting fresh.');
    return empty;
  }

  const cleanupInvalidatedPartials = async () => {
    for (const item of Array.isArray(parsed?.partialStoreEntries) ? parsed.partialStoreEntries : []) {
      if (item?.tempPath && isWithinDestDir(destDir, item.tempPath)) {
        await removeFileQuietly(item.tempPath);
      }
    }
    await removeFileQuietly(resumeStateFile);
  };

  if (parsed?.version !== 1 || parsed.mode !== 'range') {
    warnings.push('Ignoring incompatible resume state format; starting fresh.');
    await cleanupInvalidatedPartials();
    return empty;
  }

  if (normalizePathForCompare(parsed.destDir) !== normalizePathForCompare(destDir) || parsed.url !== url) {
    warnings.push('Resume state target URL or destination directory changed; invalidating checkpoint.');
    await cleanupInvalidatedPartials();
    return empty;
  }

  // Require at least one server validator (ETag or Last-Modified) matching across sessions
  if (!probe.etag && !probe.lastModified) {
    warnings.push('Resume state invalidated: server lacks ETag and Last-Modified validators for safe resume.');
    await cleanupInvalidatedPartials();
    return empty;
  }

  if (parsed.etag || probe.etag) {
    if (parsed.etag !== probe.etag) {
      warnings.push(`Resume state invalidated: server ETag changed (${parsed.etag} -> ${probe.etag}).`);
      await cleanupInvalidatedPartials();
      return empty;
    }
  } else if (parsed.lastModified !== probe.lastModified) {
    warnings.push(
      `Resume state invalidated: server Last-Modified changed (${parsed.lastModified} -> ${probe.lastModified}).`
    );
    await cleanupInvalidatedPartials();
    return empty;
  }

  if (parsed.totalArchiveBytes !== probe.totalBytes) {
    warnings.push(
      `Resume state invalidated: archive byte size changed (${parsed.totalArchiveBytes} -> ${probe.totalBytes}).`
    );
    await cleanupInvalidatedPartials();
    return empty;
  }

  const verifiedMap = new Map<string, CompletedResumeEntry>();
  let resumedBytes = 0;

  for (const item of Array.isArray(parsed.completedEntries) ? parsed.completedEntries : []) {
    if (!item?.filename) continue;
    try {
      const sanitized = sanitizeArchiveEntryPath(item.filename, false, destDir);
      if (!sanitized) continue;
      const stat = await fs.promises.lstat(sanitized.targetPath);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size === item.diskSize) {
        verifiedMap.set(sanitized.relativePosixPath, item);
        resumedBytes += item.diskSize;
      }
    } catch {
      // Missing or modified file on disk; re-extract this entry
    }
  }

  const partialStoreByName = new Map<string, PartialStoreResumeEntry>();
  for (const partial of Array.isArray(parsed.partialStoreEntries) ? parsed.partialStoreEntries : []) {
    if (!partial?.filename || !partial.tempPath) continue;
    try {
      const sanitized = sanitizeArchiveEntryPath(partial.filename, false, destDir);
      if (!sanitized || verifiedMap.has(sanitized.relativePosixPath)) {
        if (isWithinDestDir(destDir, partial.tempPath)) {
          await removeFileQuietly(partial.tempPath);
        }
        continue;
      }
      if (!isWithinDestDir(destDir, partial.tempPath) || !path.basename(partial.tempPath).includes('.zippart-')) {
        continue;
      }
      const stat = await fs.promises.lstat(partial.tempPath);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= partial.uncompressedSize) {
        partialStoreByName.set(sanitized.relativePosixPath, partial);
      } else {
        await removeFileQuietly(partial.tempPath);
      }
    } catch {
      // Missing partial file on disk; entry will start fresh
    }
  }

  return { completedByName: verifiedMap, partialStoreByName, resumedBytes };
}

async function persistResumeState(resumeStateFile: string | undefined, state: ZipResumeState): Promise<void> {
  if (!resumeStateFile) return;
  await fs.promises.mkdir(path.dirname(resumeStateFile), { recursive: true });
  const tmpFile = `${resumeStateFile}.${crypto.randomUUID()}.tmp`;
  await fs.promises.writeFile(tmpFile, JSON.stringify(state, null, 2), 'utf8');
  await fs.promises.rename(tmpFile, resumeStateFile);
}

/**
 * Independent streaming ZIP / ZIP64 extractor supporting HTTP Range parallel extraction
 * with automatic sequential stream fallback, strict security validation, CRC32 checking,
 * and state-validated pause/resume/cancel.
 */
export class ZipStreamExtractor {
  private readonly options: ExtractRemoteZipOptions;
  private readonly limits: ResolvedLimits;
  private readonly concurrency: number;
  private readonly parallelConfig: ResolvedParallelRangeConfig;
  private readonly policy: OverwritePolicy;
  private readonly checkCrc32: boolean;
  private readonly timeoutMs: number;
  private readonly maxRedirects: number;

  private abortController: AbortController | null = null;
  private runPromise: Promise<ZipExtractionResult> | null = null;
  private readonly activeTempFiles = new Set<string>();
  private readonly preservedTempFiles = new Set<string>();
  private readonly sessionCreatedFiles = new Set<string>();
  private pauseRequested = false;
  private cancelRequested = false;
  private speedTracker = new RollingSpeedTracker();
  private lastCommittedState: {
    committedBytes: number;
    activeBytes: number;
    totalBytes: number;
    completedEntries: number;
    totalEntries: number;
  } = { committedBytes: 0, activeBytes: 0, totalBytes: 0, completedEntries: 0, totalEntries: 0 };

  constructor(options: ExtractRemoteZipOptions) {
    if (!options?.url) {
      throw new ZipExtractionError('HTTP_ERROR', 'Missing archive URL');
    }
    if (!options?.destDir) {
      throw new ZipExtractionError('IO_ERROR', 'Missing destination directory');
    }
    this.options = options;
    this.limits = resolveLimits(options.limits);
    this.concurrency = clampConcurrency(options.concurrency, options.maxConcurrency);
    this.parallelConfig = resolveParallelRangeConfig(options.parallelRange);
    this.policy = options.overwritePolicy ?? 'error';
    this.checkCrc32 = options.checkCrc32 ?? true;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  }

  public start(): Promise<ZipExtractionResult> {
    if (this.runPromise) {
      return this.runPromise;
    }
    this.pauseRequested = false;
    this.cancelRequested = false;
    this.abortController = new AbortController();
    setSignalMaxListeners(this.abortController.signal, Math.max(64, this.concurrency * 4));
    this.runPromise = this.execute().finally(() => {
      this.runPromise = null;
    });
    return this.runPromise;
  }

  public resume(): Promise<ZipExtractionResult> {
    return this.start();
  }

  public async pause(): Promise<void> {
    if (!this.abortController) return;
    this.pauseRequested = true;
    this.abortController.abort(PAUSE_ABORT_REASON);
    if (this.runPromise) {
      await this.runPromise.catch(() => undefined);
    }
  }

  public async cancel(): Promise<void> {
    this.cancelRequested = true;
    if (this.abortController) {
      this.abortController.abort(CANCEL_ABORT_REASON);
    }
    if (this.runPromise) {
      await this.runPromise.catch(() => undefined);
    }
    await this.cleanupSessionArtifacts(true);
  }

  private async cleanupSessionArtifacts(removeCreatedFiles: boolean, dropPreservedPartials = false): Promise<void> {
    const temps = Array.from(this.activeTempFiles);
    this.activeTempFiles.clear();
    const dropAllTemps = removeCreatedFiles || dropPreservedPartials;
    const toDelete = dropAllTemps
      ? temps
      : temps.filter((t) => !this.preservedTempFiles.has(t));
    if (dropAllTemps) {
      const preserved = Array.from(this.preservedTempFiles);
      this.preservedTempFiles.clear();
      await Promise.all(preserved.map((t) => removeFileQuietly(t)));
    }
    await Promise.all(toDelete.map((t) => removeFileQuietly(t)));

    if (removeCreatedFiles) {
      const created = Array.from(this.sessionCreatedFiles);
      this.sessionCreatedFiles.clear();
      await Promise.all(created.map((f) => removeFileQuietly(f)));
    }
    if (dropAllTemps && this.options.resumeStateFile) {
      await removeFileQuietly(this.options.resumeStateFile);
    }
  }

  private createTempPath(targetPath: string): string {
    const tempPath = path.join(path.dirname(targetPath), `.${path.basename(targetPath)}.zippart-${crypto.randomUUID()}`);
    this.activeTempFiles.add(tempPath);
    return tempPath;
  }

  private makeProgressEmitter(modeRef: { mode: 'range' | 'stream' }) {
    this.speedTracker.reset();
    let lastEmitAt = 0;
    let lastState = '';
    let lastCompleted = -1;

    return (patch: Partial<ZipExtractionProgress>) => {
      const now = Date.now();
      const downloadedBytes = patch.downloadedBytes ?? 0;
      const state = patch.state ?? 'extracting';
      if (state === 'extracting' || state === 'reading_directory') {
        this.speedTracker.record(downloadedBytes, now);
      }

      if (!this.options.onProgress) return;

      const completedEntries = patch.completedEntries ?? 0;
      const importantEvent =
        state !== lastState ||
        completedEntries !== lastCompleted ||
        Boolean(patch.warning) ||
        state !== 'extracting';

      if (!importantEvent && now - lastEmitAt < 80) {
        return;
      }
      lastState = state;
      lastCompleted = completedEntries;
      lastEmitAt = now;

      const isStopped =
        state === 'paused' || state === 'cancelled' || state === 'error' || state === 'completed';
      const speedBps = isStopped ? 0 : this.speedTracker.getSpeedBps(now);
      const remainingNetworkBytes = patch.remainingNetworkBytes;
      const canComputeEta =
        !isStopped &&
        speedBps > 0 &&
        typeof remainingNetworkBytes === 'number' &&
        remainingNetworkBytes > 0;
      const etaSeconds = canComputeEta ? Math.max(1, Math.ceil(remainingNetworkBytes! / speedBps)) : undefined;

      this.options.onProgress({
        mode: patch.mode ?? modeRef.mode,
        state,
        totalEntries: patch.totalEntries ?? 0,
        completedEntries,
        totalBytes: patch.totalBytes ?? 0,
        extractedBytes: patch.extractedBytes ?? 0,
        downloadedBytes,
        verifiedBytes: patch.verifiedBytes,
        activeBytes: patch.activeBytes,
        networkTotalBytes: patch.networkTotalBytes,
        remainingNetworkBytes,
        etaSeconds,
        etaReliable: canComputeEta,
        currentEntry: patch.currentEntry,
        speedBps,
        resumedBytes: patch.resumedBytes,
        resumedFromEntries: patch.resumedFromEntries,
        warning: patch.warning,
      });
    };
  }

  private async execute(): Promise<ZipExtractionResult> {
    const signal = this.abortController!.signal;
    const warnings: string[] = [];
    const modeRef: { mode: 'range' | 'stream' } = { mode: 'range' };
    this.preservedTempFiles.clear();
    this.lastCommittedState = { committedBytes: 0, activeBytes: 0, totalBytes: 0, completedEntries: 0, totalEntries: 0 };
    const emit = this.makeProgressEmitter(modeRef);
    const destRoot = path.resolve(this.options.destDir);

    try {
      await fs.promises.mkdir(destRoot, { recursive: true });
      cleanupOrphanedZipParts(destRoot, collectPreservedTempPathsFromStateFile(this.options.resumeStateFile));
      emit({ state: 'probing' });

      const probe = await probeRemoteZip(
        this.options.url,
        this.options.headers ?? {},
        signal,
        this.timeoutMs,
        this.maxRedirects
      );

      const completedOnRangeFallback = new Set<string>();
      if (probe.supportsRange) {
        modeRef.mode = 'range';
        try {
          return await this.runRangeExtraction(probe, destRoot, signal, warnings, emit, completedOnRangeFallback);
        } catch (err) {
          if (err instanceof RangeDegradedError) {
            await this.cleanupSessionArtifacts(false, true);
            const msg = `Range access degraded (${err.message}); falling back to sequential stream.`;
            warnings.push(msg);
            emit({ state: 'reading_directory', warning: msg });
          } else {
            throw err;
          }
        }
      }

      // Sequential streaming fallback (reusing probe's live 200 OK stream if available!)
      modeRef.mode = 'stream';
      return await this.runSequentialExtraction(probe, destRoot, signal, warnings, emit, completedOnRangeFallback);
    } catch (err) {
      const classified = classifyZipLibraryError(err, undefined, signal);
      if (this.pauseRequested || classified.code === 'PAUSED') {
        await this.cleanupSessionArtifacts(false);
        emit({
          state: 'paused',
          totalEntries: this.lastCommittedState.totalEntries,
          completedEntries: this.lastCommittedState.completedEntries,
          totalBytes: this.lastCommittedState.totalBytes,
          extractedBytes: this.lastCommittedState.committedBytes + this.lastCommittedState.activeBytes,
          verifiedBytes: this.lastCommittedState.committedBytes,
          activeBytes: this.lastCommittedState.activeBytes,
          resumedBytes: this.lastCommittedState.committedBytes,
        });
        throw new ZipExtractionError('PAUSED', 'ZIP extraction paused cleanly', { cause: err });
      }
      if (this.cancelRequested || classified.code === 'CANCELLED') {
        await this.cleanupSessionArtifacts(true);
        emit({ state: 'cancelled', verifiedBytes: 0, activeBytes: 0 });
        throw new ZipExtractionError('CANCELLED', 'ZIP extraction cancelled', { cause: err });
      }
      await this.cleanupSessionArtifacts(false);
      emit({ state: 'error' });
      throw classified;
    }
  }

  private async runRangeExtraction(
    probe: ProbeResult,
    destRoot: string,
    signal: AbortSignal,
    warnings: string[],
    emit: (patch: Partial<ZipExtractionProgress>) => void,
    completedRelPaths?: Set<string>
  ): Promise<ZipExtractionResult> {
    let downloadedBytes = 0;
    let semaphoreRef: RequestSemaphore | null = null;
    let budgetRef: SharedBufferBudget | null = null;
    const emitSample = () => {
      if (!this.options.onConcurrencySample || !semaphoreRef || !budgetRef) return;
      this.options.onConcurrencySample({
        activeRequests: semaphoreRef.activeCount,
        peakActiveRequests: semaphoreRef.peakCount,
        bufferedBytes: budgetRef.currentBytes,
        peakBufferedBytes: budgetRef.peakBytes,
      });
    };

    const requestSemaphore = new RequestSemaphore(this.concurrency, () => emitSample());
    const bufferBudget = new SharedBufferBudget(this.parallelConfig.maxGlobalBufferBytes, () => emitSample());
    semaphoreRef = requestSemaphore;
    budgetRef = bufferBudget;

    const rangeReader = new HttpRangeZipReader({
      probe,
      headers: this.options.headers ?? {},
      signal,
      timeoutMs: this.timeoutMs,
      maxRedirects: this.maxRedirects,
      onBytesDownloaded: (delta) => {
        downloadedBytes += delta;
      },
      semaphore: requestSemaphore,
    });

    return extractFromRandomAccessReader({
      zipReaderSource: rangeReader,
      probe,
      url: this.options.url,
      headers: this.options.headers ?? {},
      destRoot,
      signal,
      limits: this.limits,
      concurrency: this.concurrency,
      parallelConfig: this.parallelConfig,
      requestSemaphore,
      bufferBudget,
      policy: this.policy,
      checkCrc32: this.checkCrc32,
      timeoutMs: this.timeoutMs,
      maxRedirects: this.maxRedirects,
      resumeStateFile: this.options.resumeStateFile,
      warnings,
      activeTempFiles: this.activeTempFiles,
      preservedTempFiles: this.preservedTempFiles,
      sessionCreatedFiles: this.sessionCreatedFiles,
      emit,
      getDownloadedBytes: () => downloadedBytes,
      addDownloadedBytes: (delta) => {
        downloadedBytes += delta;
      },
      onCommittedProgress: (committedBytes, activeBytes, totalBytes, completedEntries, totalEntries) => {
        this.lastCommittedState = { committedBytes, activeBytes, totalBytes, completedEntries, totalEntries };
      },
      onEntryCommitted: (relPath) => {
        completedRelPaths?.add(relPath);
      },
      onAfterDirectoryRead: () => {
        rangeReader.readingDirectory = false;
      },
    });
  }

  private async runSequentialExtraction(
    probe: ProbeResult,
    destRoot: string,
    signal: AbortSignal,
    warnings: string[],
    emit: (patch: Partial<ZipExtractionProgress>) => void,
    skipRelativePaths?: Set<string>
  ): Promise<ZipExtractionResult> {
    if (this.options.resumeStateFile) {
      const seqWarn = 'Server does not support reliable HTTP Range requests; sequential stream mode restarts from byte 0 on resume.';
      warnings.push(seqWarn);
      emit({ mode: 'stream', state: 'reading_directory', warning: seqWarn });
    }

    let responseStream = probe.responseStream;
    let totalBytesHint = probe.totalBytes;

    if (!responseStream) {
      // Open fresh GET request without Range header (e.g. Range probe failed Content-Range validation)
      const outcome = await httpGetWithRedirects(
        this.options.url,
        this.options.headers ?? {},
        signal,
        this.timeoutMs,
        this.maxRedirects
      );
      if (outcome.statusCode < 200 || outcome.statusCode >= 300) {
        outcome.response.resume();
        throw new ZipExtractionError(
          'HTTP_ERROR',
          `Sequential download failed with HTTP ${outcome.statusCode}`,
          { httpStatus: outcome.statusCode }
        );
      }
      const lenHeader = getHeaderSingle(outcome.headers, 'content-length');
      if (lenHeader && /^\d+$/.test(lenHeader)) {
        totalBytesHint = Number(lenHeader);
      }
      responseStream = outcome.response;
    }

    let downloadedBytes = 0;
    let extractedBytes = 0;
    let verifiedBytes = 0;
    let currentEntryActiveBytes = 0;
    let totalEntriesSeen = 0;
    let completedEntries = 0;

    responseStream.on('data', (chunk: Buffer) => {
      downloadedBytes += chunk.length;
      emit({
        mode: 'stream',
        state: 'extracting',
        totalEntries: totalEntriesSeen,
        completedEntries,
        totalBytes: totalBytesHint,
        extractedBytes,
        downloadedBytes,
        verifiedBytes,
        activeBytes: currentEntryActiveBytes,
        networkTotalBytes: totalBytesHint > 0 ? totalBytesHint : undefined,
        remainingNetworkBytes: totalBytesHint > 0 ? Math.max(0, totalBytesHint - downloadedBytes) : undefined,
      });
    });

    const zipStream = new zip.ZipReaderStream({
      useWebWorkers: false,
      checkCrc32: this.checkCrc32,
    });

    // Keep an error guard on responseStream during teardown so intentional abort never leaves unhandled socket errors
    const onResponseError = () => undefined;
    responseStream.on('error', onResponseError);

    const onAbortStream = () => {
      if (responseStream) {
        try {
          if (signal.reason === PAUSE_ABORT_REASON || signal.reason === CANCEL_ABORT_REASON) {
            safeDestroyHttpStream(responseStream);
          } else {
            responseStream.destroy(new Error('Aborted'));
          }
        } catch {
          // ignore
        }
      }
    };
    signal.addEventListener('abort', onAbortStream, { once: true });

    const runtimeTracker: RuntimeByteTracker = {
      totalActualBytes: 0,
      declaredTotalBytes: 0,
      entryCount: 0,
    };

    const extractedFiles: string[] = [];
    const skippedFiles: string[] = [];
    const directoriesCreated: string[] = [];

    const sourceWebStream = Readable.toWeb(responseStream);
    const pipePromise = (sourceWebStream as unknown as ReadableStream).pipeTo(
      zipStream.writable as unknown as WritableStream
    );

    const consumePromise = (async () => {
      const reader = zipStream.readable.getReader();
      try {
        while (true) {
          if (signal.aborted) {
            throw classifyZipLibraryError(new Error('Aborted'), undefined, signal);
          }

          const { done, value: entry } = await reader.read();
          if (done) break;

          validateEntrySecurityAndLimits(
            {
              filename: entry.filename,
              directory: entry.directory,
              symlink: Boolean(entry.symlink),
              encrypted: Boolean(entry.encrypted),
              compressionMethod: entry.compressionMethod,
              compressedSize: entry.compressedSize,
              uncompressedSize: entry.uncompressedSize,
              hasDataDescriptor: Boolean(entry.bitFlag?.dataDescriptor),
            },
            this.limits,
            runtimeTracker
          );

          const sanitized = sanitizeArchiveEntryPath(entry.filename, entry.directory, destRoot);
          if (!sanitized) {
            if (entry.readable) await entry.readable.cancel().catch(() => undefined);
            continue;
          }

          if (entry.directory) {
            await ensureDirectorySafely(destRoot, sanitized.targetPath, entry.filename);
            directoriesCreated.push(sanitized.targetPath);
            if (entry.readable) {
              await entry.readable.cancel().catch(() => undefined);
            }
            continue;
          }

          totalEntriesSeen += 1;
          if (skipRelativePaths?.has(sanitized.relativePosixPath)) {
            if (entry.readable) {
              await entry.readable.cancel().catch(() => undefined);
            }
            extractedFiles.push(sanitized.targetPath);
            completedEntries += 1;
            continue;
          }
          await assertNoSymlinkInHierarchy(destRoot, path.dirname(sanitized.targetPath), entry.filename);
          const action = await checkFileOverwritePolicy(sanitized.targetPath, this.policy, entry.filename);

          if (action === 'skip') {
            if (entry.readable) {
              await entry.readable.cancel().catch(() => undefined);
            }
            skippedFiles.push(sanitized.targetPath);
            completedEntries += 1;
            continue;
          }

          await ensureDirectorySafely(destRoot, path.dirname(sanitized.targetPath), entry.filename);
          await assertNoSymlinkInHierarchy(destRoot, sanitized.targetPath, entry.filename);

          const tempPath = this.createTempPath(sanitized.targetPath);
          currentEntryActiveBytes = 0;
          const sink = createBombGuardedDiskSink({
            tempPath,
            entryName: entry.filename,
            compressedSize: entry.compressedSize,
            hasDataDescriptor: Boolean(entry.bitFlag?.dataDescriptor),
            limits: this.limits,
            runtimeTracker,
            onBytesFlushed: (delta) => {
              extractedBytes += delta;
              currentEntryActiveBytes += delta;
              emit({
                mode: 'stream',
                state: 'extracting',
                totalEntries: totalEntriesSeen,
                completedEntries,
                totalBytes: totalBytesHint,
                extractedBytes,
                downloadedBytes,
                verifiedBytes,
                activeBytes: currentEntryActiveBytes,
                networkTotalBytes: totalBytesHint > 0 ? totalBytesHint : undefined,
                remainingNetworkBytes: totalBytesHint > 0 ? Math.max(0, totalBytesHint - downloadedBytes) : undefined,
                currentEntry: entry.filename,
              });
            },
          });

          try {
            if (entry.readable) {
              await (entry.readable as unknown as ReadableStream).pipeTo(sink.writable as unknown as WritableStream, {
                signal,
              });
            } else {
              await sink.writable.getWriter().close();
            }

            if (signal.aborted) {
              throw classifyZipLibraryError(new Error('Aborted'), entry.filename, signal);
            }

            const existedBefore = await fs.promises
              .lstat(sanitized.targetPath)
              .then(() => true)
              .catch(() => false);

            const promoted = await atomicPromoteTempFile(tempPath, sanitized.targetPath, this.policy, entry.filename);
            this.activeTempFiles.delete(tempPath);

            if (promoted) {
              if (!existedBefore) {
                this.sessionCreatedFiles.add(sanitized.targetPath);
              }
              extractedFiles.push(sanitized.targetPath);
              verifiedBytes += sink.getBytesWritten();
            } else {
              await removeFileQuietly(tempPath);
              skippedFiles.push(sanitized.targetPath);
            }
            currentEntryActiveBytes = 0;

            completedEntries += 1;
            emit({
              mode: 'stream',
              state: 'extracting',
              totalEntries: totalEntriesSeen,
              completedEntries,
              totalBytes: totalBytesHint,
              extractedBytes,
              downloadedBytes,
              verifiedBytes,
              activeBytes: 0,
              networkTotalBytes: totalBytesHint > 0 ? totalBytesHint : undefined,
              remainingNetworkBytes: totalBytesHint > 0 ? Math.max(0, totalBytesHint - downloadedBytes) : undefined,
              currentEntry: entry.filename,
            });
          } catch (err) {
            currentEntryActiveBytes = 0;
            await sink.cleanupOnAbort();
            this.activeTempFiles.delete(tempPath);
            throw classifyZipLibraryError(err, entry.filename, signal);
          }
        }
      } finally {
        reader.releaseLock();
      }
    })();

    try {
      await Promise.all([
        consumePromise.catch((err) => {
          safeDestroyHttpStream(responseStream);
          throw err;
        }),
        pipePromise.catch((err) => {
          throw classifyZipLibraryError(err, undefined, signal);
        }),
      ]);
    } finally {
      signal.removeEventListener('abort', onAbortStream);
      safeDestroyHttpStream(responseStream);
    }

    emit({
      mode: 'stream',
      state: 'completed',
      totalEntries: totalEntriesSeen,
      completedEntries,
      totalBytes: totalBytesHint,
      extractedBytes,
      downloadedBytes,
      verifiedBytes: verifiedBytes || extractedBytes,
      activeBytes: 0,
      networkTotalBytes: totalBytesHint > 0 ? totalBytesHint : downloadedBytes,
      remainingNetworkBytes: 0,
    });

    return {
      mode: 'stream',
      totalEntries: totalEntriesSeen,
      extractedFiles,
      skippedFiles,
      directoriesCreated,
      totalExtractedBytes: extractedBytes,
      totalDownloadedBytes: downloadedBytes,
      resumedFromEntries: 0,
      warnings,
    };
  }
}

export function extractRemoteZip(options: ExtractRemoteZipOptions): Promise<ZipExtractionResult> {
  return new ZipStreamExtractor(options).start();
}

interface RandomAccessExtractParams {
  zipReaderSource: zip.Reader<string>;
  probe: ProbeResult | null;
  url: string;
  headers?: Record<string, string>;
  destRoot: string;
  signal: AbortSignal;
  limits: ResolvedLimits;
  concurrency: number;
  parallelConfig?: ResolvedParallelRangeConfig;
  requestSemaphore?: RequestSemaphore;
  bufferBudget?: SharedBufferBudget;
  policy: OverwritePolicy;
  checkCrc32: boolean;
  timeoutMs?: number;
  maxRedirects?: number;
  resumeStateFile?: string;
  warnings: string[];
  activeTempFiles: Set<string>;
  preservedTempFiles?: Set<string>;
  sessionCreatedFiles: Set<string>;
  emit: (patch: Partial<ZipExtractionProgress>) => void;
  getDownloadedBytes: () => number;
  addDownloadedBytes?: (delta: number) => void;
  onCommittedProgress?: (
    committedBytes: number,
    activeBytes: number,
    totalBytes: number,
    completedEntries: number,
    totalEntries: number
  ) => void;
  onEntryCommitted?: (relativePosixPath: string) => void;
  onAfterDirectoryRead?: () => void;
}

async function extractFromRandomAccessReader(params: RandomAccessExtractParams): Promise<ZipExtractionResult> {
  const {
    zipReaderSource,
    probe,
    url,
    headers = {},
    destRoot,
    signal,
    limits,
    concurrency,
    parallelConfig = resolveParallelRangeConfig(),
    requestSemaphore = new RequestSemaphore(concurrency),
    bufferBudget = new SharedBufferBudget(parallelConfig.maxGlobalBufferBytes),
    policy,
    checkCrc32,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    resumeStateFile,
    warnings,
    activeTempFiles,
    preservedTempFiles = new Set<string>(),
    sessionCreatedFiles,
    emit,
    getDownloadedBytes,
    addDownloadedBytes,
    onCommittedProgress,
    onEntryCommitted,
    onAfterDirectoryRead,
  } = params;

  const zipReader = new zip.ZipReader(zipReaderSource, {
    useWebWorkers: false,
    checkCrc32,
  });

  const runtimeTracker: RuntimeByteTracker = {
    totalActualBytes: 0,
    declaredTotalBytes: 0,
    entryCount: 0,
  };

  try {
    emit({ mode: 'range', state: 'reading_directory' });

    let entries: zip.Entry[];
    try {
      entries = await zipReader.getEntries({ signal });
    } catch (err) {
      if (err instanceof RangeDegradedError) {
        throw err;
      }
      throw classifyZipLibraryError(err, undefined, signal);
    }
    onAfterDirectoryRead?.();

    if (entries.length > limits.maxEntryCount) {
      throw new ZipExtractionError(
        'ZIP_BOMB',
        `Archive contains ${entries.length} entries which exceeds limit (${limits.maxEntryCount})`
      );
    }

    const resumeCheck = probe
      ? await loadValidatedResumeState(resumeStateFile, probe, url, destRoot, warnings)
      : {
          completedByName: new Map<string, CompletedResumeEntry>(),
          partialStoreByName: new Map<string, PartialStoreResumeEntry>(),
          resumedBytes: 0,
        };

    interface PlannedFileEntry {
      entry: zip.FileEntry;
      targetPath: string;
      relativePosixPath: string;
    }
    const plannedDirs: { targetPath: string; entryName: string }[] = [];
    const plannedFiles: PlannedFileEntry[] = [];

    for (const entry of entries) {
      validateEntrySecurityAndLimits(
        {
          filename: entry.filename,
          directory: entry.directory,
          symlink: Boolean(entry.symlink),
          encrypted: Boolean(entry.encrypted),
          compressionMethod: entry.compressionMethod,
          compressedSize: entry.compressedSize,
          uncompressedSize: entry.uncompressedSize,
          hasDataDescriptor: Boolean(entry.bitFlag?.dataDescriptor),
        },
        limits,
        runtimeTracker
      );

      const sanitized = sanitizeArchiveEntryPath(entry.filename, entry.directory, destRoot);
      if (!sanitized) {
        continue;
      }

      if (entry.directory) {
        plannedDirs.push({ targetPath: sanitized.targetPath, entryName: entry.filename });
      } else {
        plannedFiles.push({
          entry: entry as zip.FileEntry,
          targetPath: sanitized.targetPath,
          relativePosixPath: sanitized.relativePosixPath,
        });
      }
    }

    const extractedFiles: string[] = [];
    const skippedFiles: string[] = [];
    const directoriesCreated: string[] = [];
    let completedEntries = 0;
    let committedExtractedBytes = resumeCheck.resumedBytes;
    let extractedBytes = resumeCheck.resumedBytes;
    let resumedFromEntries = 0;
    const resumeCompletedEntries: CompletedResumeEntry[] = [];
    const partialStoreMap = new Map<string, PartialStoreResumeEntry>(resumeCheck.partialStoreByName);

    for (const dir of plannedDirs) {
      if (signal.aborted) {
        throw classifyZipLibraryError(new Error('Aborted'), dir.entryName, signal);
      }
      await ensureDirectorySafely(destRoot, dir.targetPath, dir.entryName);
      directoriesCreated.push(dir.targetPath);
    }

    const workQueue: PlannedFileEntry[] = [];
    for (const item of plannedFiles) {
      if (resumeCheck.completedByName.has(item.relativePosixPath)) {
        const prev = resumeCheck.completedByName.get(item.relativePosixPath)!;
        extractedFiles.push(item.targetPath);
        resumeCompletedEntries.push(prev);
        onEntryCommitted?.(item.relativePosixPath);
        completedEntries += 1;
        resumedFromEntries += 1;
        runtimeTracker.totalActualBytes += prev.diskSize;
        continue;
      }

      await assertNoSymlinkInHierarchy(destRoot, path.dirname(item.targetPath), item.entry.filename);
      const action = await checkFileOverwritePolicy(item.targetPath, policy, item.entry.filename);
      if (action === 'skip') {
        skippedFiles.push(item.targetPath);
        completedEntries += 1;
        continue;
      }
      workQueue.push(item);
    }

    // Complete smallest files first so completed files checkpoint rapidly and minimize discarded work if paused early
    if (workQueue.length > 1) {
      workQueue.sort((a, b) => (a.entry.uncompressedSize || 0) - (b.entry.uncompressedSize || 0));
    }

    const totalDeclaredBytes = runtimeTracker.declaredTotalBytes;
    const partialStoreInitialBytes = Array.from(partialStoreMap.values()).reduce(
      (sum, p) => sum + (typeof p.bytesWritten === 'number' && p.bytesWritten > 0 ? p.bytesWritten : 0),
      0
    );
    let totalRemainingCompressedBytes = Math.max(
      0,
      workQueue.reduce((sum, w) => sum + Math.max(0, w.entry.compressedSize || 0), 0) - partialStoreInitialBytes
    );
    const networkBytesAtExtractionStart = getDownloadedBytes();
    const activeEntryTempBytes = new Map<string, number>();
    for (const [k, v] of partialStoreMap.entries()) {
      if (v.bytesWritten > 0) {
        activeEntryTempBytes.set(k, v.bytesWritten);
      }
    }

    const computeActiveBytes = (includeRamBuffer = true): number => {
      let unpromotedDisk = 0;
      for (const v of activeEntryTempBytes.values()) {
        unpromotedDisk += v;
      }
      const ramBuffered = includeRamBuffer ? bufferBudget.currentBytes : 0;
      const raw = Math.max(0, unpromotedDisk + ramBuffered);
      return totalDeclaredBytes > 0
        ? Math.min(raw, Math.max(0, totalDeclaredBytes - committedExtractedBytes))
        : raw;
    };

    const computeRemainingNetworkBytes = (): number | undefined => {
      if (!probe) return undefined;
      const sessionPayloadNet = Math.max(0, getDownloadedBytes() - networkBytesAtExtractionStart);
      return Math.max(0, totalRemainingCompressedBytes - sessionPayloadNet);
    };

    const emitRangeProgress = (patch: Partial<ZipExtractionProgress>) => {
      const activeBytes = patch.activeBytes ?? computeActiveBytes(true);
      emit({
        mode: 'range',
        state: 'extracting',
        totalEntries: plannedFiles.length,
        completedEntries,
        totalBytes: totalDeclaredBytes,
        extractedBytes,
        downloadedBytes: getDownloadedBytes(),
        verifiedBytes: committedExtractedBytes,
        activeBytes,
        networkTotalBytes: probe ? probe.totalBytes : undefined,
        remainingNetworkBytes: computeRemainingNetworkBytes(),
        ...patch,
      });
    };

    onCommittedProgress?.(
      committedExtractedBytes,
      computeActiveBytes(false),
      totalDeclaredBytes,
      completedEntries,
      plannedFiles.length
    );
    emitRangeProgress({
      resumedBytes: resumeCheck.resumedBytes,
      resumedFromEntries,
      warning: warnings.length > 0 ? warnings[warnings.length - 1] : undefined,
    });

    let resumeSaveChain = Promise.resolve();
    const queueSnapshotPersist = () => {
      if (!resumeStateFile || !probe) return;
      const snapshot: ZipResumeState = {
        version: 1,
        url,
        destDir: destRoot,
        totalArchiveBytes: probe.totalBytes,
        etag: probe.etag,
        lastModified: probe.lastModified,
        mode: 'range',
        completedEntries: [...resumeCompletedEntries],
        partialStoreEntries: Array.from(partialStoreMap.values()),
      };
      resumeSaveChain = resumeSaveChain
        .then(() => persistResumeState(resumeStateFile, snapshot))
        .catch(() => undefined);
    };

    const recordCheckpoint = (record: CompletedResumeEntry) => {
      activeEntryTempBytes.delete(record.filename);
      committedExtractedBytes += record.diskSize;
      partialStoreMap.delete(record.filename);
      resumeCompletedEntries.push(record);
      onEntryCommitted?.(record.filename);
      onCommittedProgress?.(
        committedExtractedBytes,
        computeActiveBytes(false),
        totalDeclaredBytes,
        completedEntries + 1,
        plannedFiles.length
      );
      queueSnapshotPersist();
    };

    const recordPartialStoreCheckpoint = (record: PartialStoreResumeEntry) => {
      partialStoreMap.set(record.filename, record);
      activeEntryTempBytes.set(record.filename, record.bytesWritten);
      onCommittedProgress?.(
        committedExtractedBytes,
        computeActiveBytes(false),
        totalDeclaredBytes,
        completedEntries,
        plannedFiles.length
      );
      queueSnapshotPersist();
    };

    const clearPartialStoreCheckpoint = (relName: string) => {
      activeEntryTempBytes.delete(relName);
      if (partialStoreMap.delete(relName)) {
        queueSnapshotPersist();
      }
    };

    let queueIdx = 0;
    let firstError: unknown = null;

    const worker = async () => {
      while (!firstError && !signal.aborted) {
        const currentIndex = queueIdx++;
        if (currentIndex >= workQueue.length) break;

        const item = workQueue[currentIndex];
        const entry = item.entry;
        await ensureDirectorySafely(destRoot, path.dirname(item.targetPath), entry.filename);
        await assertNoSymlinkInHierarchy(destRoot, item.targetPath, entry.filename);

        const expectedCrc32 = typeof entry.crc32 === 'number' ? (entry.crc32 >>> 0) : undefined;
        const canUseDirectStore =
          Boolean(probe?.supportsRange) &&
          entry.compressionMethod === 0 &&
          entry.uncompressedSize > 0 &&
          entry.compressedSize === entry.uncompressedSize &&
          typeof (entry as any).offset === 'number' &&
          (!checkCrc32 || expectedCrc32 !== undefined) &&
          (Boolean(resumeStateFile) || (concurrency > 1 && entry.uncompressedSize >= parallelConfig.minEntryBytes));

        if (canUseDirectStore && probe) {
          let storeTempPath = path.join(
            path.dirname(item.targetPath),
            `.${path.basename(item.targetPath)}.zippart-${crypto.randomUUID()}`
          );
          let resolvedDataOffset = -1;
          let appendMode = false;
          let existingBytes = 0;
          let existingCrc = 0;

          try {
            const dataOffset = await readZipEntryDataOffset(
              zipReaderSource,
              entry,
              probe.totalBytes,
              entry.uncompressedSize,
              0
            );
            resolvedDataOffset = dataOffset;

            // Security check: ensure this Store entry span does not overlap any other entry's local span
            for (const other of plannedFiles) {
              if (other === item) continue;
              const otherOff = (other.entry as any).offset;
              if (typeof otherOff === 'number' && otherOff > (entry as any).offset && otherOff < dataOffset + entry.uncompressedSize) {
                throw new ZipExtractionError('INVALID_ARCHIVE', `Overlapping ZIP entry detected near Store entry: ${entry.filename}`, {
                  entryName: entry.filename,
                });
              }
            }

            const savedPartial = partialStoreMap.get(item.relativePosixPath);

            if (
              savedPartial &&
              savedPartial.uncompressedSize === entry.uncompressedSize &&
              savedPartial.compressedSize === entry.compressedSize &&
              savedPartial.crc32 === (expectedCrc32 ?? 0) &&
              savedPartial.dataOffset === dataOffset &&
              fs.existsSync(savedPartial.tempPath)
            ) {
              const verified = await computeFilePrefixCrc32(savedPartial.tempPath, entry.uncompressedSize);
              const matchesRecordedSize = verified.size === savedPartial.bytesWritten;
              const matchesRecordedCrc =
                typeof savedPartial.partialCrc32 !== 'number' || verified.crc32 === (savedPartial.partialCrc32 >>> 0);

              if (verified.size > 0 && verified.size <= entry.uncompressedSize && matchesRecordedSize && matchesRecordedCrc) {
                storeTempPath = savedPartial.tempPath;
                appendMode = true;
                existingBytes = verified.size;
                existingCrc = verified.crc32;

                runtimeTracker.totalActualBytes += existingBytes;
                if (runtimeTracker.totalActualBytes > limits.maxTotalUncompressedBytes) {
                  throw new ZipExtractionError(
                    'ZIP_BOMB',
                    `Cumulative actual uncompressed bytes exceeded limit (${limits.maxTotalUncompressedBytes} bytes)`,
                    { entryName: entry.filename }
                  );
                }

                extractedBytes += existingBytes;
                activeEntryTempBytes.set(item.relativePosixPath, existingBytes);
                const resumeMsg = `Resumed Store entry "${entry.filename}" from ${existingBytes}/${entry.uncompressedSize} verified bytes on disk.`;
                warnings.push(resumeMsg);
                emitRangeProgress({
                  currentEntry: entry.filename,
                  warning: resumeMsg,
                });
              } else {
                await removeFileQuietly(savedPartial.tempPath);
                clearPartialStoreCheckpoint(item.relativePosixPath);
                const corruptMsg = `Partial Store file for "${entry.filename}" failed CRC/size check; restarting entry from byte 0.`;
                warnings.push(corruptMsg);
                emitRangeProgress({
                  currentEntry: entry.filename,
                  warning: corruptMsg,
                });
              }
            } else if (savedPartial) {
              await removeFileQuietly(savedPartial.tempPath);
              clearPartialStoreCheckpoint(item.relativePosixPath);
            }

            activeTempFiles.add(storeTempPath);

            let finalCrc = existingCrc;
            let finalBytes = existingBytes;

            if (existingBytes < entry.uncompressedSize) {
              const rangeEnd = dataOffset + entry.uncompressedSize - 1;
              const emitStoreFlush = (delta: number, totalEntryBytesWritten: number) => {
                extractedBytes += delta;
                activeEntryTempBytes.set(item.relativePosixPath, totalEntryBytesWritten);
                emitRangeProgress({
                  currentEntry: entry.filename,
                });
              };
              const runStoreTransfer = async (transferRangeStart: number, isAppend: boolean, initBytes: number, initCrc: number) => {
                const remainingSpan = rangeEnd - transferRangeStart + 1;
                if (concurrency > 1 && remainingSpan >= parallelConfig.minEntryBytes) {
                  return streamParallelRangesToStoreFile({
                    headers,
                    probe,
                    rangeStart: transferRangeStart,
                    rangeEnd,
                    tempPath: storeTempPath,
                    append: isAppend,
                    entryName: entry.filename,
                    expectedEntrySize: entry.uncompressedSize,
                    initialBytesWritten: initBytes,
                    initialCrc32: initCrc,
                    limits,
                    runtimeTracker,
                    signal,
                    timeoutMs,
                    maxRedirects,
                    concurrency,
                    parallelConfig,
                    semaphore: requestSemaphore,
                    bufferBudget,
                    onBytesDownloaded: addDownloadedBytes,
                    onChunkFlushed: emitStoreFlush,
                  });
                }
                return streamRangeToStoreFile({
                  url: probe.resolvedUrl,
                  headers,
                  probe,
                  rangeStart: transferRangeStart,
                  rangeEnd,
                  tempPath: storeTempPath,
                  append: isAppend,
                  entryName: entry.filename,
                  expectedEntrySize: entry.uncompressedSize,
                  initialBytesWritten: initBytes,
                  initialCrc32: initCrc,
                  limits,
                  runtimeTracker,
                  signal,
                  timeoutMs,
                  maxRedirects,
                  semaphore: requestSemaphore,
                  onChunkFlushed: (delta, totalEntryBytes) => {
                    addDownloadedBytes?.(delta);
                    emitStoreFlush(delta, totalEntryBytes);
                  },
                });
              };

              try {
                const streamRes = await runStoreTransfer(dataOffset + existingBytes, appendMode, existingBytes, existingCrc);
                finalCrc = streamRes.crc32;
                finalBytes = streamRes.bytesWritten;
              } catch (rangeErr: any) {
                if (appendMode && rangeErr instanceof ZipExtractionError && rangeErr.code === 'RANGE_MISMATCH' && !signal.aborted) {
                  // Server rejected our partial offset Range: discard partial file safely and restart this Store entry from 0
                  await removeFileQuietly(storeTempPath);
                  activeTempFiles.delete(storeTempPath);
                  preservedTempFiles.delete(storeTempPath);
                  clearPartialStoreCheckpoint(item.relativePosixPath);
                  extractedBytes = Math.max(0, extractedBytes - existingBytes);
                  totalRemainingCompressedBytes += existingBytes;

                  const restartWarn = `Server rejected partial Range for Store entry "${entry.filename}" (${rangeErr.message}); restarting entry from byte 0.`;
                  warnings.push(restartWarn);
                  emitRangeProgress({
                    currentEntry: entry.filename,
                    warning: restartWarn,
                  });

                  storeTempPath = path.join(
                    path.dirname(item.targetPath),
                    `.${path.basename(item.targetPath)}.zippart-${crypto.randomUUID()}`
                  );
                  activeTempFiles.add(storeTempPath);
                  existingBytes = 0;

                  const fullRes = await runStoreTransfer(dataOffset, false, 0, 0);
                  finalCrc = fullRes.crc32;
                  finalBytes = fullRes.bytesWritten;
                } else {
                  throw rangeErr;
                }
              }
            }

            if (signal.aborted) {
              throw classifyZipLibraryError(new Error('Aborted'), entry.filename, signal);
            }

            if (finalBytes !== entry.uncompressedSize) {
              throw new ZipExtractionError(
                'INVALID_ARCHIVE',
                `Store entry "${entry.filename}" size mismatch: expected ${entry.uncompressedSize} bytes, got ${finalBytes}`,
                { entryName: entry.filename }
              );
            }

            if (checkCrc32 && expectedCrc32 !== undefined && (finalCrc >>> 0) !== expectedCrc32) {
              await removeFileQuietly(storeTempPath);
              clearPartialStoreCheckpoint(item.relativePosixPath);
              throw new ZipExtractionError(
                'CRC_MISMATCH',
                `CRC32 verification failed for ${entry.filename} (expected ${expectedCrc32.toString(16)}, got ${(finalCrc >>> 0).toString(16)})`,
                { entryName: entry.filename }
              );
            }

            const existedBefore = await fs.promises
              .lstat(item.targetPath)
              .then(() => true)
              .catch(() => false);

            const promoted = await atomicPromoteTempFile(storeTempPath, item.targetPath, policy, entry.filename);
            activeTempFiles.delete(storeTempPath);
            preservedTempFiles.delete(storeTempPath);

            if (promoted) {
              if (!existedBefore) {
                sessionCreatedFiles.add(item.targetPath);
              }
              extractedFiles.push(item.targetPath);
              recordCheckpoint({
                filename: item.relativePosixPath,
                uncompressedSize: entry.uncompressedSize,
                crc32: entry.crc32,
                diskSize: finalBytes,
              });
            } else {
              await removeFileQuietly(storeTempPath);
              clearPartialStoreCheckpoint(item.relativePosixPath);
              skippedFiles.push(item.targetPath);
            }

            completedEntries += 1;
            emitRangeProgress({
              currentEntry: entry.filename,
            });
            continue;
          } catch (storeErr) {
            if (storeErr instanceof RangeDegradedError) {
              activeEntryTempBytes.delete(item.relativePosixPath);
              await removeFileQuietly(storeTempPath);
              activeTempFiles.delete(storeTempPath);
              preservedTempFiles.delete(storeTempPath);
              if (!firstError) {
                firstError = storeErr;
              }
              return;
            }
            const classifiedStore = classifyZipLibraryError(storeErr, entry.filename, signal);
            const isRecoverableInterrupt =
              Boolean(resumeStateFile) &&
              (classifiedStore.code === 'PAUSED' || classifiedStore.code === 'HTTP_ERROR') &&
              signal.reason !== CANCEL_ABORT_REASON;

            if (isRecoverableInterrupt && resolvedDataOffset >= 0 && fs.existsSync(storeTempPath)) {
              // Re-hash actual bytes on disk to record exact verified prefix CRC32 (never trust stale in-memory counters)
              const verifiedOnDisk = await computeFilePrefixCrc32(storeTempPath, entry.uncompressedSize);
              if (verifiedOnDisk.size > 0 && verifiedOnDisk.size <= entry.uncompressedSize) {
                preservedTempFiles.add(storeTempPath);
                recordPartialStoreCheckpoint({
                  filename: item.relativePosixPath,
                  tempPath: storeTempPath,
                  uncompressedSize: entry.uncompressedSize,
                  compressedSize: entry.compressedSize,
                  crc32: expectedCrc32 ?? 0,
                  offset: (entry as any).offset,
                  dataOffset: resolvedDataOffset,
                  bytesWritten: verifiedOnDisk.size,
                  partialCrc32: verifiedOnDisk.crc32,
                });
              } else {
                activeEntryTempBytes.delete(item.relativePosixPath);
                await removeFileQuietly(storeTempPath);
                activeTempFiles.delete(storeTempPath);
              }
            } else {
              await removeFileQuietly(storeTempPath);
              activeTempFiles.delete(storeTempPath);
              preservedTempFiles.delete(storeTempPath);
              clearPartialStoreCheckpoint(item.relativePosixPath);
              onCommittedProgress?.(
                committedExtractedBytes,
                computeActiveBytes(false),
                totalDeclaredBytes,
                completedEntries,
                plannedFiles.length
              );
            }

            if (!firstError) {
              firstError = classifiedStore;
            }
            return;
          }
        }

        const tempPath = path.join(
          path.dirname(item.targetPath),
          `.${path.basename(item.targetPath)}.zippart-${crypto.randomUUID()}`
        );
        activeTempFiles.add(tempPath);
        let compressedEntryFlushedBytes = 0;

        const sink = createBombGuardedDiskSink({
          tempPath,
          entryName: entry.filename,
          compressedSize: entry.compressedSize,
          hasDataDescriptor: Boolean(entry.bitFlag?.dataDescriptor),
          limits,
          runtimeTracker,
          onBytesFlushed: (delta) => {
            extractedBytes += delta;
            compressedEntryFlushedBytes += delta;
            activeEntryTempBytes.set(item.relativePosixPath, compressedEntryFlushedBytes);
            emitRangeProgress({
              currentEntry: entry.filename,
            });
          },
        });

        let entryPrefetcher: BoundedSpanPrefetcher | null = null;
        try {
          if (
            probe?.supportsRange &&
            concurrency > 1 &&
            zipReaderSource instanceof HttpRangeZipReader &&
            entry.compressedSize >= parallelConfig.minEntryBytes &&
            typeof (entry as any).offset === 'number'
          ) {
            try {
              const compDataOffset = await readZipEntryDataOffset(
                zipReaderSource,
                entry,
                probe.totalBytes,
                entry.compressedSize,
                entry.compressionMethod
              );
              entryPrefetcher = new BoundedSpanPrefetcher({
                probe,
                headers,
                spanStart: compDataOffset,
                spanEnd: compDataOffset + entry.compressedSize - 1,
                concurrency,
                parallelConfig,
                semaphore: requestSemaphore,
                bufferBudget,
                signal,
                timeoutMs,
                maxRedirects,
                entryName: entry.filename,
                onBytesDownloaded: addDownloadedBytes,
              });
              zipReaderSource.registerPrefetcher(entryPrefetcher);
            } catch (prefetchErr) {
              if (
                prefetchErr instanceof ZipExtractionError &&
                (prefetchErr.code === 'INVALID_ARCHIVE' || prefetchErr.code === 'ENCRYPTED_UNSUPPORTED')
              ) {
                throw prefetchErr;
              }
              entryPrefetcher = null;
            }
          }

          await entry.getData(sink.writable, {
            checkCrc32,
            checkOverlappingEntry: true,
            strictness: 'balanced',
            useWebWorkers: false,
            signal,
          });

          if (signal.aborted) {
            throw classifyZipLibraryError(new Error('Aborted'), entry.filename, signal);
          }

          const existedBefore = await fs.promises
            .lstat(item.targetPath)
            .then(() => true)
            .catch(() => false);

          const promoted = await atomicPromoteTempFile(tempPath, item.targetPath, policy, entry.filename);
          activeTempFiles.delete(tempPath);

          if (promoted) {
            if (!existedBefore) {
              sessionCreatedFiles.add(item.targetPath);
            }
            extractedFiles.push(item.targetPath);
            recordCheckpoint({
              filename: item.relativePosixPath,
              uncompressedSize: entry.uncompressedSize,
              crc32: entry.crc32,
              diskSize: sink.getBytesWritten(),
            });
          } else {
            await removeFileQuietly(tempPath);
            skippedFiles.push(item.targetPath);
          }

          completedEntries += 1;
          emitRangeProgress({
            currentEntry: entry.filename,
          });
        } catch (err) {
          activeEntryTempBytes.delete(item.relativePosixPath);
          await sink.cleanupOnAbort();
          activeTempFiles.delete(tempPath);
          onCommittedProgress?.(
            committedExtractedBytes,
            computeActiveBytes(false),
            totalDeclaredBytes,
            completedEntries,
            plannedFiles.length
          );
          if (err instanceof RangeDegradedError) {
            if (!firstError) {
              firstError = err;
            }
            return;
          }
          if (!firstError) {
            firstError = classifyZipLibraryError(err, entry.filename, signal);
          }
          return;
        } finally {
          if (entryPrefetcher && zipReaderSource instanceof HttpRangeZipReader) {
            await zipReaderSource.unregisterPrefetcher(entryPrefetcher);
          }
        }
      }
    };

    const workerCount = Math.min(concurrency, Math.max(1, workQueue.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    await resumeSaveChain;

    if (firstError) {
      throw firstError;
    }

    if (signal.aborted) {
      throw classifyZipLibraryError(new Error('Aborted'), undefined, signal);
    }

    if (resumeStateFile) {
      await removeFileQuietly(resumeStateFile);
    }

    emit({
      mode: 'range',
      state: 'completed',
      totalEntries: plannedFiles.length,
      completedEntries,
      totalBytes: totalDeclaredBytes,
      extractedBytes,
      downloadedBytes: getDownloadedBytes(),
      verifiedBytes: committedExtractedBytes,
      activeBytes: 0,
      networkTotalBytes: probe ? probe.totalBytes : undefined,
      remainingNetworkBytes: 0,
    });

    return {
      mode: 'range',
      totalEntries: plannedFiles.length,
      extractedFiles,
      skippedFiles,
      directoriesCreated,
      totalExtractedBytes: extractedBytes,
      totalDownloadedBytes: getDownloadedBytes(),
      resumedFromEntries,
      warnings,
    };
  } finally {
    await zipReader.close().catch(() => undefined);
  }
}

class LocalFileZipReader extends zip.Reader<string> {
  private readonly filePath: string;
  private handle: fs.promises.FileHandle | null = null;

  constructor(filePath: string) {
    super(filePath);
    this.filePath = filePath;
  }

  async init(): Promise<void> {
    this.handle = await fs.promises.open(this.filePath, 'r');
    const stat = await this.handle.stat();
    this.size = stat.size;
  }

  async readUint8Array(index: number, length: number): Promise<Uint8Array> {
    if (!this.handle || length <= 0 || index < 0 || index >= this.size) {
      return new Uint8Array(0);
    }
    const clampedLen = Math.min(length, this.size - index);
    const buf = Buffer.allocUnsafe(clampedLen);
    const { bytesRead } = await this.handle.read(buf, 0, clampedLen, index);
    return new Uint8Array(bytesRead < clampedLen ? buf.subarray(0, bytesRead) : buf);
  }

  async close(): Promise<void> {
    if (this.handle) {
      const h = this.handle;
      this.handle = null;
      await h.close().catch(() => undefined);
    }
  }
}

/**
 * Extracts a local ZIP/ZIP64 file using the exact same @zip.js/zip.js security, CRC32,
 * symlink, path-traversal, and ZIP-bomb guards as remote streaming extraction.
 */
export async function extractLocalZipFile(
  zipPath: string,
  destDir: string,
  options?: {
    overwritePolicy?: OverwritePolicy;
    limits?: ZipBombLimits;
    checkCrc32?: boolean;
    concurrency?: number;
    signal?: AbortSignal;
    onProgress?: (progress: ZipExtractionProgress) => void;
  }
): Promise<ZipExtractionResult> {
  const destRoot = path.resolve(destDir);
  await fs.promises.mkdir(destRoot, { recursive: true });

  const localReader = new LocalFileZipReader(zipPath);
  const controller = new AbortController();
  const signal = options?.signal ?? controller.signal;
  const activeTempFiles = new Set<string>();
  const sessionCreatedFiles = new Set<string>();
  const warnings: string[] = [];

  try {
    return await extractFromRandomAccessReader({
      zipReaderSource: localReader,
      probe: null,
      url: zipPath,
      destRoot,
      signal,
      limits: resolveLimits(options?.limits),
      concurrency: clampConcurrency(options?.concurrency),
      policy: options?.overwritePolicy ?? 'error',
      checkCrc32: options?.checkCrc32 ?? true,
      warnings,
      activeTempFiles,
      sessionCreatedFiles,
      emit: (patch) => {
        options?.onProgress?.({
          mode: 'range',
          state: patch.state ?? 'extracting',
          totalEntries: patch.totalEntries ?? 0,
          completedEntries: patch.completedEntries ?? 0,
          totalBytes: patch.totalBytes ?? 0,
          extractedBytes: patch.extractedBytes ?? 0,
          downloadedBytes: patch.downloadedBytes ?? 0,
          currentEntry: patch.currentEntry,
          speedBps: 0,
        });
      },
      getDownloadedBytes: () => localReader.size,
    });
  } catch (err) {
    for (const tmp of activeTempFiles) {
      await removeFileQuietly(tmp);
    }
    throw classifyZipLibraryError(err, undefined, signal);
  } finally {
    await localReader.close();
  }
}

function cleanupOrphanedZipParts(destDir: string, preservePaths?: Set<string>): void {
  try {
    if (!destDir || !fs.existsSync(destDir)) return;
    const walk = (dir: string, depth: number) => {
      if (depth > 64) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory() && !ent.isSymbolicLink()) {
          walk(full, depth + 1);
        } else if (ent.isFile() && ent.name.includes('.zippart-')) {
          if (preservePaths && preservePaths.has(normalizePathForCompare(full))) {
            continue;
          }
          try { fs.unlinkSync(full); } catch {}
        }
      }
    };
    walk(destDir, 0);
  } catch {
    // Best effort
  }
}

/**
 * Best-effort cleanup of orphaned `.zippart-*` temporary files and `.zadl_zip_state*.json`
 * checkpoints inside a destination folder on cancellation or restart-from-scratch.
 */
export function cleanupZipTempFiles(destDir: string, jobId?: string): void {
  try {
    if (!destDir || !fs.existsSync(destDir)) return;
    if (jobId) {
      const specific = path.join(destDir, `.zadl_zip_state_${jobId}.json`);
      if (fs.existsSync(specific)) {
        try { fs.unlinkSync(specific); } catch {}
      }
    }

    const walk = (dir: string, depth: number) => {
      if (depth > 64) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory() && !ent.isSymbolicLink()) {
          walk(full, depth + 1);
        } else if (ent.isFile()) {
          const isOrphanZipPart = ent.name.includes('.zippart-');
          const isMatchingState = jobId
            ? ent.name === `.zadl_zip_state_${jobId}.json` || ent.name.startsWith(`.zadl_zip_state_${jobId}.json.`)
            : ent.name.startsWith('.zadl_zip_state_');
          if (isOrphanZipPart || isMatchingState) {
            try { fs.unlinkSync(full); } catch {}
          }
        }
      }
    };
    walk(destDir, 0);
  } catch {
    // Best effort
  }
}
