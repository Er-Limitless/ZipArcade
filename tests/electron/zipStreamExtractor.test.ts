import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import * as zip from '@zip.js/zip.js';
import {
  ZipExtractionError,
  ZipStreamExtractor,
  extractRemoteZip,
  sanitizeArchiveEntryPath,
} from '../../electron/engine/zipStreamExtractor';

zip.configure({ useWebWorkers: false });

interface FixtureEntrySpec {
  name: string;
  content?: Buffer | string;
  directory?: boolean;
  level?: number;
  dataDescriptor?: boolean;
  unixMode?: number;
  password?: string;
}

async function createZipFixture(
  entries: FixtureEntrySpec[],
  options?: { zip64?: boolean; level?: number; dataDescriptor?: boolean; password?: string }
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const ws = new WritableStream<Uint8Array>({
    write(chunk) {
      chunks.push(Buffer.from(chunk));
    },
  });

  const writer = new zip.ZipWriter(ws, {
    zip64: options?.zip64,
    level: options?.level,
    dataDescriptor: options?.dataDescriptor,
    password: options?.password,
  });

  for (const spec of entries) {
    if (spec.directory) {
      await writer.add(spec.name, undefined, {
        directory: true,
        zip64: options?.zip64,
        unixMode: spec.unixMode,
      });
    } else {
      const buf = typeof spec.content === 'string' ? Buffer.from(spec.content, 'utf8') : (spec.content ?? Buffer.alloc(0));
      await writer.add(spec.name, new zip.Uint8ArrayReader(buf), {
        level: spec.level ?? options?.level,
        dataDescriptor: spec.dataDescriptor ?? options?.dataDescriptor,
        unixMode: spec.unixMode,
        password: spec.password ?? options?.password,
        zip64: options?.zip64,
      });
    }
  }

  await writer.close();
  return Buffer.concat(chunks);
}

/**
 * Minimal single-entry raw ZIP builder for testing malformed filenames, spoofed sizes,
 * CRC mismatches, and unsupported compression methods that zip.js's safe writer refuses to emit.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ZstdCodec } = require('zstd-codec');

let zstdSimplePromise: Promise<{ compress(data: Uint8Array): Uint8Array }> | null = null;
function compressWithZstd(input: Buffer): Promise<Buffer> {
  if (!zstdSimplePromise) {
    zstdSimplePromise = new Promise((resolve) => {
      ZstdCodec.run((zstd: any) => {
        resolve(new zstd.Simple());
      });
    });
  }
  return zstdSimplePromise.then((simple) => Buffer.from(simple.compress(input)));
}

function buildDeflate64StoredBlock(plain: Buffer): Buffer {
  // Valid single final DEFLATE/Deflate64 uncompressed block (BTYPE=00) for <= 65535 bytes
  const len = plain.length;
  const nlen = (~len) & 0xffff;
  const header = Buffer.from([0x01, len & 0xff, (len >> 8) & 0xff, nlen & 0xff, (nlen >> 8) & 0xff]);
  return Buffer.concat([header, plain]);
}

async function buildCustomMethodZipArchive(
  entries: Array<{
    name: string;
    content?: Buffer | string;
    directory?: boolean;
    method?: 0 | 8 | 9 | 93;
    storedOverride?: Buffer;
    crc32Override?: number;
    declaredUncompressedOverride?: number;
  }>,
  options?: { zip64?: boolean }
): Promise<Buffer> {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const spec of entries) {
    const fnameBuf = Buffer.from(spec.name, 'utf8');
    const isDir = Boolean(spec.directory);
    const plain = isDir
      ? Buffer.alloc(0)
      : typeof spec.content === 'string'
        ? Buffer.from(spec.content, 'utf8')
        : (spec.content ?? Buffer.alloc(0));
    const method = isDir ? 0 : (spec.method ?? 93);

    let compressedPayload: Buffer;
    if (spec.storedOverride !== undefined) {
      compressedPayload = spec.storedOverride;
    } else if (isDir) {
      compressedPayload = Buffer.alloc(0);
    } else if (method === 93) {
      compressedPayload = await compressWithZstd(plain);
    } else if (method === 8) {
      compressedPayload = zlib.deflateRawSync(plain);
    } else if (method === 9) {
      compressedPayload = buildDeflate64StoredBlock(plain);
    } else {
      compressedPayload = plain;
    }

    const realCrc = (zlib as any).crc32 ? (zlib as any).crc32(plain) : computeCrc32(plain);
    const crc = spec.crc32Override !== undefined ? (spec.crc32Override >>> 0) : (realCrc >>> 0);
    const declUncomp = spec.declaredUncompressedOverride ?? plain.length;
    const declComp = compressedPayload.length;
    const useZip64 = Boolean(options?.zip64);

    const versionNeeded = useZip64 ? 45 : method === 93 ? 63 : 20;
    const lfhExtra = useZip64 ? Buffer.alloc(20) : Buffer.alloc(0);
    if (useZip64) {
      lfhExtra.writeUInt16LE(0x0001, 0);
      lfhExtra.writeUInt16LE(16, 2);
      lfhExtra.writeBigUInt64LE(BigInt(declUncomp), 4);
      lfhExtra.writeBigUInt64LE(BigInt(declComp), 12);
    }

    const lfh = Buffer.alloc(30 + fnameBuf.length + lfhExtra.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(versionNeeded, 4);
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0x5421, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(useZip64 ? 0xffffffff : (declComp >>> 0), 18);
    lfh.writeUInt32LE(useZip64 ? 0xffffffff : (declUncomp >>> 0), 22);
    lfh.writeUInt16LE(fnameBuf.length, 26);
    lfh.writeUInt16LE(lfhExtra.length, 28);
    fnameBuf.copy(lfh, 30);
    lfhExtra.copy(lfh, 30 + fnameBuf.length);

    const cdExtra = useZip64 ? Buffer.alloc(28) : Buffer.alloc(0);
    if (useZip64) {
      cdExtra.writeUInt16LE(0x0001, 0);
      cdExtra.writeUInt16LE(24, 2);
      cdExtra.writeBigUInt64LE(BigInt(declUncomp), 4);
      cdExtra.writeBigUInt64LE(BigInt(declComp), 12);
      cdExtra.writeBigUInt64LE(BigInt(offset), 20);
    }

    const cdh = Buffer.alloc(46 + fnameBuf.length + cdExtra.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(0x031e, 4);
    cdh.writeUInt16LE(versionNeeded, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0x5421, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(useZip64 ? 0xffffffff : (declComp >>> 0), 20);
    cdh.writeUInt32LE(useZip64 ? 0xffffffff : (declUncomp >>> 0), 24);
    cdh.writeUInt16LE(fnameBuf.length, 28);
    cdh.writeUInt16LE(cdExtra.length, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(isDir ? ((0o040755 << 16) >>> 0) : ((0o100644 << 16) >>> 0), 38);
    cdh.writeUInt32LE(useZip64 ? 0xffffffff : (offset >>> 0), 42);
    fnameBuf.copy(cdh, 46);
    cdExtra.copy(cdh, 46 + fnameBuf.length);

    localParts.push(lfh, compressedPayload);
    cdParts.push(cdh);
    offset += lfh.length + compressedPayload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const cdOffset = offset;

  if (options?.zip64) {
    const eocd64 = Buffer.alloc(56);
    eocd64.writeUInt32LE(0x06064b50, 0);
    eocd64.writeBigUInt64LE(BigInt(44), 4);
    eocd64.writeUInt16LE(0x031e, 12);
    eocd64.writeUInt16LE(45, 14);
    eocd64.writeUInt32LE(0, 16);
    eocd64.writeUInt32LE(0, 20);
    eocd64.writeBigUInt64LE(BigInt(entries.length), 24);
    eocd64.writeBigUInt64LE(BigInt(entries.length), 32);
    eocd64.writeBigUInt64LE(BigInt(cdBuf.length), 40);
    eocd64.writeBigUInt64LE(BigInt(cdOffset), 48);

    const loc64 = Buffer.alloc(20);
    loc64.writeUInt32LE(0x07064b50, 0);
    loc64.writeUInt32LE(0, 4);
    loc64.writeBigUInt64LE(BigInt(cdOffset + cdBuf.length), 8);
    loc64.writeUInt32LE(1, 16);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(0xffff, 8);
    eocd.writeUInt16LE(0xffff, 10);
    eocd.writeUInt32LE(0xffffffff, 12);
    eocd.writeUInt32LE(0xffffffff, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, cdBuf, eocd64, loc64, eocd]);
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildRawSingleEntryZip(params: {
  filename: string | Buffer;
  uncompressedData?: Buffer;
  storedData?: Buffer;
  compressionMethod?: number;
  crc32Override?: number;
  declaredUncompressedSizeOverride?: number;
  declaredCompressedSizeOverride?: number;
}): Buffer {
  const fnameBuf = typeof params.filename === 'string' ? Buffer.from(params.filename, 'utf8') : params.filename;
  const plain = params.uncompressedData ?? Buffer.from('test payload data');
  const method = params.compressionMethod ?? 0;
  const payload = params.storedData ?? (method === 8 ? zlib.deflateRawSync(plain) : plain);
  const realCrc = (zlib as any).crc32 ? (zlib as any).crc32(plain) : computeCrc32(plain);
  const crc = params.crc32Override !== undefined ? (params.crc32Override >>> 0) : (realCrc >>> 0);
  const declUncomp = params.declaredUncompressedSizeOverride ?? plain.length;
  const declComp = params.declaredCompressedSizeOverride ?? payload.length;

  // Local File Header (30 bytes + filename)
  const lfh = Buffer.alloc(30 + fnameBuf.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);        // version needed
  lfh.writeUInt16LE(0x0800, 6);    // UTF-8 filename flag
  lfh.writeUInt16LE(method, 8);    // compression method
  lfh.writeUInt16LE(0, 10);        // time
  lfh.writeUInt16LE(0x5421, 12);   // date
  lfh.writeUInt32LE(crc, 14);
  lfh.writeUInt32LE(declComp >>> 0, 18);
  lfh.writeUInt32LE(declUncomp >>> 0, 22);
  lfh.writeUInt16LE(fnameBuf.length, 26);
  lfh.writeUInt16LE(0, 28);
  fnameBuf.copy(lfh, 30);

  const cdOffset = lfh.length + payload.length;

  // Central Directory Header (46 bytes + filename)
  const cdh = Buffer.alloc(46 + fnameBuf.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(0x031e, 4);    // version made by (Unix)
  cdh.writeUInt16LE(20, 6);        // version needed
  cdh.writeUInt16LE(0x0800, 8);    // UTF-8 flag
  cdh.writeUInt16LE(method, 10);
  cdh.writeUInt16LE(0, 12);
  cdh.writeUInt16LE(0x5421, 14);
  cdh.writeUInt32LE(crc, 16);
  cdh.writeUInt32LE(declComp >>> 0, 20);
  cdh.writeUInt32LE(declUncomp >>> 0, 24);
  cdh.writeUInt16LE(fnameBuf.length, 28);
  cdh.writeUInt16LE(0, 30);        // extra
  cdh.writeUInt16LE(0, 32);        // comment
  cdh.writeUInt16LE(0, 34);        // disk
  cdh.writeUInt16LE(0, 36);        // internal attrs
  cdh.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file external attrs
  cdh.writeUInt32LE(0, 42);        // relative LFH offset
  fnameBuf.copy(cdh, 46);

  // End of Central Directory (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([lfh, payload, cdh, eocd]);
}

function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

type ServerBehavior =
  | 'range'
  | 'no-range'
  | 'degraded-after-probe'
  | 'bad-content-range'
  | 'not-found';

interface TestServerController {
  url: string;
  redirectUrl: string;
  setBuffer: (newBuf: Buffer, newEtag?: string) => void;
  setBehavior: (b: ServerBehavior) => void;
  setChunkDelayMs: (ms: number) => void;
  stats: { rangeRequests: number; fullGetRequests: number; totalRequests: number };
  close: () => Promise<void>;
}

async function startTestZipServer(
  initialBuf: Buffer,
  options?: {
    behavior?: ServerBehavior;
    etag?: string;
    lastModified?: string;
    chunkDelayMs?: number;
  }
): Promise<TestServerController> {
  let currentBuf = initialBuf;
  let etag = options?.etag ?? '"zip-v1"';
  const lastModified = options?.lastModified ?? 'Wed, 01 Jan 2025 00:00:00 GMT';
  let behavior: ServerBehavior = options?.behavior ?? 'range';
  let chunkDelayMs = options?.chunkDelayMs ?? 0;
  let probeCount = 0;

  const stats = { rangeRequests: 0, fullGetRequests: 0, totalRequests: 0 };

  const server = http.createServer(async (req, res) => {
    stats.totalRequests += 1;

    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/archive.zip' });
      res.end();
      return;
    }

    if (behavior === 'not-found') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    const rangeHeader = req.headers.range;
    const isRangeReq = typeof rangeHeader === 'string' && /^bytes=\d+-\d*$/i.test(rangeHeader);

    const serveFull = async () => {
      stats.fullGetRequests += 1;
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(currentBuf.length),
        ETag: etag,
        'Last-Modified': lastModified,
      });
      if (chunkDelayMs <= 0) {
        res.end(currentBuf);
        return;
      }
      const step = Math.max(1024, Math.floor(currentBuf.length / 8));
      for (let off = 0; off < currentBuf.length; off += step) {
        if (res.destroyed || req.destroyed) return;
        res.write(currentBuf.subarray(off, Math.min(off + step, currentBuf.length)));
        await new Promise((r) => setTimeout(r, chunkDelayMs));
      }
      if (!res.destroyed) res.end();
    };

    if (!isRangeReq || behavior === 'no-range') {
      await serveFull();
      return;
    }

    if (behavior === 'degraded-after-probe') {
      probeCount += 1;
      if (probeCount > 1) {
        await serveFull();
        return;
      }
    }

    const m = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader)!;
    const start = Number(m[1]);
    const requestedEnd = m[2] ? Number(m[2]) : currentBuf.length - 1;
    const end = Math.min(requestedEnd, currentBuf.length - 1);

    if (start >= currentBuf.length || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${currentBuf.length}` });
      res.end();
      return;
    }

    stats.rangeRequests += 1;
    const slice = currentBuf.subarray(start, end + 1);

    const contentRange =
      behavior === 'bad-content-range'
        ? `bytes 99999-100000/${currentBuf.length}`
        : `bytes ${start}-${end}/${currentBuf.length}`;

    res.writeHead(206, {
      'Accept-Ranges': 'bytes',
      'Content-Type': 'application/zip',
      'Content-Range': contentRange,
      'Content-Length': String(slice.length),
      ETag: etag,
      'Last-Modified': lastModified,
    });

    if (chunkDelayMs > 0 && slice.length > 1) {
      const mid = Math.floor(slice.length / 2);
      res.write(slice.subarray(0, mid));
      await new Promise((r) => setTimeout(r, chunkDelayMs));
      if (!res.destroyed) res.end(slice.subarray(mid));
    } else {
      res.end(slice);
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    url: `${baseUrl}/archive.zip`,
    redirectUrl: `${baseUrl}/redirect`,
    setBuffer: (newBuf, newEtag) => {
      currentBuf = newBuf;
      if (newEtag !== undefined) etag = newEtag;
    },
    setBehavior: (b) => {
      behavior = b;
      probeCount = 0;
    },
    setChunkDelayMs: (ms) => {
      chunkDelayMs = ms;
    },
    stats,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

describe('ZipStreamExtractor — Independent ZIP / ZIP64 Streaming Engine', () => {
  let tmpRoot: string;
  const activeServers: TestServerController[] = [];

  beforeEach(async () => {
    tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'zip-engine-test-'));
  });

  afterEach(async () => {
    while (activeServers.length > 0) {
      const srv = activeServers.pop()!
      await srv.close()
    }
    http.globalAgent.destroy()
    await fs.promises.rm(tmpRoot, { recursive: true, force: true })
  })

  async function hostZip(buf: Buffer, opts?: Parameters<typeof startTestZipServer>[1]): Promise<TestServerController> {
    const srv = await startTestZipServer(buf, opts);
    activeServers.push(srv);
    return srv;
  }

  test('extracts Store and Deflate entries cleanly via HTTP 206 Range requests', async () => {
    const archive = await createZipFixture([
      { name: 'stored.txt', content: 'Stored uncompressed data!'.repeat(20), level: 0 },
      { name: 'nested/deflated.txt', content: 'Deflated game asset payload! '.repeat(120), level: 6 },
    ]);
    const srv = await hostZip(archive, { behavior: 'range' });
    const dest = path.join(tmpRoot, 'out-range');

    const progressStates: string[] = [];
    const result = await extractRemoteZip({
      url: srv.url,
      destDir: dest,
      concurrency: 2,
      onProgress: (p) => progressStates.push(p.state),
    });

    expect(result.mode).toBe('range');
    expect(result.totalEntries).toBe(2);
    expect(srv.stats.rangeRequests).toBeGreaterThan(1);
    expect(srv.stats.fullGetRequests).toBe(0);
    expect(progressStates).toContain('probing');
    expect(progressStates).toContain('reading_directory');
    expect(progressStates).toContain('completed');

    expect(await fs.promises.readFile(path.join(dest, 'stored.txt'), 'utf8')).toBe('Stored uncompressed data!'.repeat(20));
    expect(await fs.promises.readFile(path.join(dest, 'nested/deflated.txt'), 'utf8')).toBe(
      'Deflated game asset payload! '.repeat(120)
    );
  });

  test('falls back seamlessly to sequential ZipReaderStream when server ignores Range (returns 200)', async () => {
    const archive = await createZipFixture([
      { name: 'bin/game.ini', content: '[Game]\nWidth=1920\nHeight=1080\n' },
      { name: 'bin/save.dat', content: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 0]) },
    ]);
    const srv = await hostZip(archive, { behavior: 'no-range' });
    const dest = path.join(tmpRoot, 'out-stream');

    const result = await extractRemoteZip({ url: srv.url, destDir: dest });

    expect(result.mode).toBe('stream');
    expect(result.totalEntries).toBe(2);
    expect(srv.stats.fullGetRequests).toBe(1);
    expect(await fs.promises.readFile(path.join(dest, 'bin/game.ini'), 'utf8')).toContain('Width=1920');
    expect(await fs.promises.readFile(path.join(dest, 'bin/save.dat'))).toEqual(
      Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 0])
    );
  });

  test('falls back to sequential stream when Range degrades after probe or Content-Range mismatches', async () => {
    const archive = await createZipFixture([{ name: 'hello.txt', content: 'fallback works!' }]);

    // Case 1: 206 on 0-0 probe, then 200 on EOCD read
    const srv1 = await hostZip(archive, { behavior: 'degraded-after-probe' });
    const dest1 = path.join(tmpRoot, 'degraded-out');
    const res1 = await extractRemoteZip({ url: srv1.url, destDir: dest1 });
    expect(res1.mode).toBe('stream');
    expect(res1.warnings.some((w) => w.includes('falling back'))).toBe(true);
    expect(await fs.promises.readFile(path.join(dest1, 'hello.txt'), 'utf8')).toBe('fallback works!');

    // Case 2: 206 probe has bogus Content-Range header
    const srv2 = await hostZip(archive, { behavior: 'bad-content-range' });
    const dest2 = path.join(tmpRoot, 'bad-cr-out');
    const res2 = await extractRemoteZip({ url: srv2.url, destDir: dest2 });
    expect(res2.mode).toBe('stream');
    expect(await fs.promises.readFile(path.join(dest2, 'hello.txt'), 'utf8')).toBe('fallback works!');
  });

  test('follows HTTP 302 redirects cleanly', async () => {
    const archive = await createZipFixture([{ name: 'redirected.txt', content: 'Redirected OK' }]);
    const srv = await hostZip(archive, { behavior: 'range' });
    const dest = path.join(tmpRoot, 'out-redirect');

    const res = await extractRemoteZip({ url: srv.redirectUrl, destDir: dest });
    expect(res.mode).toBe('range');
    expect(await fs.promises.readFile(path.join(dest, 'redirected.txt'), 'utf8')).toBe('Redirected OK');
  });

  test('handles ZIP64, Data Descriptors, empty directories, and Unicode filenames in BOTH Range & Stream modes', async () => {
    const archive = await createZipFixture(
      [
        { name: 'empty_folder/', directory: true },
        { name: 'ゲーム/日本語/', directory: true },
        { name: 'ゲーム/日本語/セーブデータ 🎮.txt', content: 'セーブ完了!', dataDescriptor: true },
        { name: 'über/café-readme.md', content: '# Café Notice', dataDescriptor: true },
      ],
      { zip64: true, dataDescriptor: true }
    );

    for (const mode of ['range', 'no-range'] as const) {
      const srv = await hostZip(archive, { behavior: mode });
      const dest = path.join(tmpRoot, `zip64-${mode}`);
      const res = await extractRemoteZip({ url: srv.url, destDir: dest });

      expect(res.mode).toBe(mode === 'range' ? 'range' : 'stream');
      expect((await fs.promises.stat(path.join(dest, 'empty_folder'))).isDirectory()).toBe(true);
      expect((await fs.promises.stat(path.join(dest, 'ゲーム/日本語'))).isDirectory()).toBe(true);
      expect(await fs.promises.readFile(path.join(dest, 'ゲーム/日本語/セーブデータ 🎮.txt'), 'utf8')).toBe(
        'セーブ完了!'
      );
      expect(await fs.promises.readFile(path.join(dest, 'über/café-readme.md'), 'utf8')).toBe('# Café Notice');
    }
  });

  test('extracts genuine >4 GiB offset ZIP64 archive over HTTP 206 Range without full buffering', async () => {
    const virtualOffset = 0x100001000n; // > 4 GiB (4,294,971,392 bytes)
    const plain = Buffer.from('Hello from beyond 4 GiB ZIP64 boundary!');
    const compressed = zlib.deflateRawSync(plain);
    const crc = computeCrc32(plain);
    const fname = Buffer.from('beyond4gb/zip64-payload.txt', 'utf8');

    const lfh = Buffer.alloc(30 + fname.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(45, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(plain.length, 22);
    lfh.writeUInt16LE(fname.length, 26);
    fname.copy(lfh, 30);

    const cdOffset = virtualOffset + BigInt(lfh.length + compressed.length);

    const extra = Buffer.alloc(12);
    extra.writeUInt16LE(0x0001, 0);
    extra.writeUInt16LE(8, 2);
    extra.writeBigUInt64LE(virtualOffset, 4);

    const cdh = Buffer.alloc(46 + fname.length + extra.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(45, 4);
    cdh.writeUInt16LE(45, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(plain.length, 24);
    cdh.writeUInt16LE(fname.length, 28);
    cdh.writeUInt16LE(extra.length, 30);
    cdh.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    cdh.writeUInt32LE(0xffffffff, 42);
    fname.copy(cdh, 46);
    extra.copy(cdh, 46 + fname.length);

    const zip64EocdOffset = cdOffset + BigInt(cdh.length);
    const zip64Eocd = Buffer.alloc(56);
    zip64Eocd.writeUInt32LE(0x06064b50, 0);
    zip64Eocd.writeBigUInt64LE(44n, 4);
    zip64Eocd.writeUInt16LE(45, 12);
    zip64Eocd.writeUInt16LE(45, 14);
    zip64Eocd.writeBigUInt64LE(1n, 24);
    zip64Eocd.writeBigUInt64LE(1n, 32);
    zip64Eocd.writeBigUInt64LE(BigInt(cdh.length), 40);
    zip64Eocd.writeBigUInt64LE(cdOffset, 48);

    const zip64Loc = Buffer.alloc(20);
    zip64Loc.writeUInt32LE(0x07064b50, 0);
    zip64Loc.writeBigUInt64LE(zip64EocdOffset, 8);
    zip64Loc.writeUInt32LE(1, 16);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0xffff, 8);
    eocd.writeUInt16LE(0xffff, 10);
    eocd.writeUInt32LE(0xffffffff, 12);
    eocd.writeUInt32LE(0xffffffff, 16);

    const tailBlock = Buffer.concat([lfh, compressed, cdh, zip64Eocd, zip64Loc, eocd]);
    const vStart = Number(virtualOffset);
    const totalArchiveSize = vStart + tailBlock.length;

    const sparseServer = http.createServer((req, res) => {
      const m = /^bytes=(\d+)-(\d*)$/i.exec(String(req.headers.range || ''));
      if (!m) {
        res.writeHead(416);
        res.end();
        return;
      }
      const start = Number(m[1]);
      const end = Math.min(m[2] ? Number(m[2]) : totalArchiveSize - 1, totalArchiveSize - 1);
      const len = end - start + 1;
      const slice = Buffer.alloc(len, 0);
      const copyStart = Math.max(start, vStart);
      const copyEnd = Math.min(end + 1, totalArchiveSize);
      if (copyEnd > copyStart) {
        tailBlock.copy(slice, copyStart - start, copyStart - vStart, copyEnd - vStart);
      }
      res.writeHead(206, {
        'Accept-Ranges': 'bytes',
        'Content-Type': 'application/zip',
        'Content-Range': `bytes ${start}-${end}/${totalArchiveSize}`,
        'Content-Length': String(slice.length),
        ETag: '"zip64-4gb"',
      });
      res.end(slice);
    });

    await new Promise<void>((resolve) => sparseServer.listen(0, '127.0.0.1', resolve));
    activeServers.push({
      url: '',
      redirectUrl: '',
      setBuffer: () => undefined,
      setBehavior: () => undefined,
      setChunkDelayMs: () => undefined,
      stats: { rangeRequests: 0, fullGetRequests: 0, totalRequests: 0 },
      close: () =>
        new Promise<void>((resolve) => {
          sparseServer.closeAllConnections?.();
          sparseServer.close(() => resolve());
        }),
    });

    const port = (sparseServer.address() as { port: number }).port;
    const dest = path.join(tmpRoot, 'out-zip64-4gb');
    const res = await extractRemoteZip({
      url: `http://127.0.0.1:${port}/giant.zip`,
      destDir: dest,
    });

    expect(res.mode).toBe('range');
    expect(res.totalDownloadedBytes).toBeLessThan(1024 * 1024); // Sparse ranges only — NOT 4.29 GiB!
    expect(await fs.promises.readFile(path.join(dest, 'beyond4gb/zip64-payload.txt'), 'utf8')).toBe(
      'Hello from beyond 4 GiB ZIP64 boundary!'
    );
  });

  test('streams multi-megabyte archives accurately in both Range and sequential modes', async () => {
    // 6 MiB high-entropy deterministic payload
    const largePayload = crypto
      .createCipheriv('aes-256-ctr', Buffer.alloc(32, 0x11), Buffer.alloc(16, 0x22))
      .update(Buffer.alloc(6 * 1024 * 1024));
    const expectedHash = crypto.createHash('sha256').update(largePayload).digest('hex');

    const archive = await createZipFixture([{ name: 'assets/pak01.pak', content: largePayload, level: 6 }], {
      zip64: true,
    });

    for (const behavior of ['range', 'no-range'] as const) {
      const srv = await hostZip(archive, { behavior });
      const dest = path.join(tmpRoot, `large-${behavior}`);
      const res = await extractRemoteZip({ url: srv.url, destDir: dest });

      expect(res.totalExtractedBytes).toBe(largePayload.length);
      const extracted = await fs.promises.readFile(path.join(dest, 'assets/pak01.pak'));
      const actualHash = crypto.createHash('sha256').update(extracted).digest('hex');
      expect(actualHash).toBe(expectedHash);
    }
  });

  test('detects CRC32 mismatches and does NOT leave corrupted output on disk', async () => {
    const badZip = buildRawSingleEntryZip({
      filename: 'corrupt.bin',
      uncompressedData: Buffer.from('0123456789ABCDEF'.repeat(10)),
      compressionMethod: 8,
      crc32Override: 0xdeadbeef,
    });

    for (const behavior of ['range', 'no-range'] as const) {
      const srv = await hostZip(badZip, { behavior });
      const dest = path.join(tmpRoot, `crc-fail-${behavior}`);

      await expect(extractRemoteZip({ url: srv.url, destDir: dest })).rejects.toMatchObject({
        name: 'ZipExtractionError',
        code: 'CRC_MISMATCH',
      });

      expect(fs.existsSync(path.join(dest, 'corrupt.bin'))).toBe(false);
      // Verify no orphan .zippart files remain either
      const remaining = fs.existsSync(dest) ? await fs.promises.readdir(dest) : [];
      expect(remaining.filter((f) => f.includes('.zippart-'))).toEqual([]);
    }
  });

  test('rejects corrupted, truncated, or HTML non-ZIP archives with INVALID_ARCHIVE and maps HTTP 404 to HTTP_ERROR', async () => {
    const htmlJunk = Buffer.from('<!doctype html><html><body>502 Bad Gateway</body></html>');
    const validZip = await createZipFixture([{ name: 'ok.txt', content: 'A'.repeat(200) }]);
    const truncated = validZip.subarray(0, validZip.length - 12);

    for (const payload of [htmlJunk, truncated]) {
      for (const behavior of ['range', 'no-range'] as const) {
        const srv = await hostZip(payload, { behavior });
        const dest = path.join(tmpRoot, `invalid-${Math.random()}`);
        await expect(extractRemoteZip({ url: srv.url, destDir: dest })).rejects.toMatchObject({
          code: 'INVALID_ARCHIVE',
        });
      }
    }

    const srv404 = await hostZip(validZip, { behavior: 'not-found' });
    await expect(
      extractRemoteZip({ url: srv404.url, destDir: path.join(tmpRoot, 'http-404') })
    ).rejects.toMatchObject({
      code: 'HTTP_ERROR',
      httpStatus: 404,
    });
  });

  test('blocks ZIP path traversal, Windows drive letters, UNC paths, NUL bytes, and reserved names', async () => {
    const dest = path.join(tmpRoot, 'safe-jail');
    const dangerousNames = [
      '../outside.txt',
      'foo/../../outside.txt',
      '..\\windows-escape.txt',
      '/etc/passwd',
      '\\root.txt',
      'C:\\Users\\victim\\evil.exe',
      '\\\\server\\share\\file.dll',
      'sub/CON.txt',
      'NUL',
      'bad\0name.txt',
    ];

    // Direct unit check on sanitizer
    for (const bad of dangerousNames) {
      expect(() => sanitizeArchiveEntryPath(bad, false, dest)).toThrow(ZipExtractionError);
    }

    // End-to-end check inside Range & Stream ZIP archives
    for (const badName of ['../evil.txt', 'C:\\Windows\\system.ini', 'sub/NUL.dat']) {
      const evilZip = buildRawSingleEntryZip({ filename: badName });
      for (const behavior of ['range', 'no-range'] as const) {
        const srv = await hostZip(evilZip, { behavior });
        await expect(extractRemoteZip({ url: srv.url, destDir: dest })).rejects.toMatchObject({
          code: 'PATH_TRAVERSAL',
        });
      }
    }

    expect(fs.existsSync(path.join(tmpRoot, 'evil.txt'))).toBe(false);
  });

  test('forbids symlink entries inside archives', async () => {
    const symZip = await createZipFixture([
      { name: 'normal.txt', content: 'safe' },
      { name: 'link_to_secret', content: '../../etc/passwd', unixMode: 0o120777 },
    ]);

    const srv = await hostZip(symZip, { behavior: 'range' });
    const dest = path.join(tmpRoot, 'out-symlink');

    await expect(extractRemoteZip({ url: srv.url, destDir: dest })).rejects.toMatchObject({
      code: 'SYMLINK_FORBIDDEN',
    });
    expect(fs.existsSync(path.join(dest, 'normal.txt'))).toBe(false);
    expect(fs.existsSync(path.join(dest, 'link_to_secret'))).toBe(false);
  });

  test('enforces ZIP bomb limits (entry count, declared size, high ratio, and spoofed stream inflation)', async () => {
    // 1. Real highly compressible payload (2 MiB of zero bytes compressed into ~2 KiB -> ratio ~1000x!)
    const zeroBomb = Buffer.alloc(2 * 1024 * 1024, 0);
    const ratioBombZip = await createZipFixture([{ name: 'bomb.bin', content: zeroBomb, level: 9 }]);

    for (const behavior of ['range', 'no-range'] as const) {
      const srv = await hostZip(ratioBombZip, { behavior });
      await expect(
        extractRemoteZip({
          url: srv.url,
          destDir: path.join(tmpRoot, `bomb-ratio-${behavior}`),
          limits: {
            maxCompressionRatio: 50,
            minCompressionRatioCheckBytes: 256 * 1024,
          },
        })
      ).rejects.toMatchObject({
        code: 'ZIP_BOMB',
      });
    }

    // 2. Data Descriptor stream (LFH size = 0) expanding beyond maxEntryUncompressedBytes
    const ddPayload = Buffer.alloc(64 * 1024, 0x41);
    const ddBombZip = await createZipFixture(
      [{ name: 'dd-bomb.bin', content: ddPayload, dataDescriptor: true, level: 8 }],
      { dataDescriptor: true }
    );

    for (const behavior of ['range', 'no-range'] as const) {
      const srv = await hostZip(ddBombZip, { behavior });
      await expect(
        extractRemoteZip({
          url: srv.url,
          destDir: path.join(tmpRoot, `bomb-dd-${behavior}`),
          limits: {
            maxEntryUncompressedBytes: 16 * 1024,
          },
        })
      ).rejects.toMatchObject({
        code: 'ZIP_BOMB',
      });
    }

    // 3. Spoofed LFH/CDH declared size (claims 10 bytes, actually inflates 64 KiB)
    const spoofedZip = buildRawSingleEntryZip({
      filename: 'spoof.bin',
      uncompressedData: ddPayload,
      compressionMethod: 8,
      declaredUncompressedSizeOverride: 10,
    });
    for (const behavior of ['range', 'no-range'] as const) {
      const srv = await hostZip(spoofedZip, { behavior });
      const spoofDest = path.join(tmpRoot, `bomb-spoof-${behavior}`);
      await expect(
        extractRemoteZip({
          url: srv.url,
          destDir: spoofDest,
          limits: {
            maxEntryUncompressedBytes: 16 * 1024,
          },
        })
      ).rejects.toThrow(ZipExtractionError);
      expect(fs.existsSync(path.join(spoofDest, 'spoof.bin'))).toBe(false);
    }

    // 3. Entry count bomb
    const manyEntriesZip = await createZipFixture([
      { name: '1.txt', content: 'a' },
      { name: '2.txt', content: 'b' },
      { name: '3.txt', content: 'c' },
    ]);
    const srvMany = await hostZip(manyEntriesZip, { behavior: 'range' });
    await expect(
      extractRemoteZip({
        url: srvMany.url,
        destDir: path.join(tmpRoot, 'bomb-count'),
        limits: { maxEntryCount: 2 },
      })
    ).rejects.toMatchObject({
      code: 'ZIP_BOMB',
    });
  });

  test('rejects encrypted archives clearly in both Range and Stream modes', async () => {
    const encZip = await createZipFixture([{ name: 'secret.txt', content: 'hidden!' }], {
      password: 'password123',
    });

    for (const behavior of ['range', 'no-range'] as const) {
      const srv = await hostZip(encZip, { behavior });
      await expect(
        extractRemoteZip({ url: srv.url, destDir: path.join(tmpRoot, `enc-${behavior}`) })
      ).rejects.toMatchObject({
        code: 'ENCRYPTED_UNSUPPORTED',
      });
    }
  });

  test('rejects unsupported compression methods (e.g. LZMA method 14) clearly in both Range and Stream modes', async () => {
    const lzmaStubZip = buildRawSingleEntryZip({
      filename: 'model.lzma',
      uncompressedData: Buffer.from('fake uncompressed'),
      storedData: Buffer.from([0x5d, 0x00, 0x00, 0x80, 0x00, 0x01, 0x02]),
      compressionMethod: 14,
    });

    for (const behavior of ['range', 'no-range'] as const) {
      const srv = await hostZip(lzmaStubZip, { behavior });
      await expect(
        extractRemoteZip({ url: srv.url, destDir: path.join(tmpRoot, `lzma-${behavior}`) })
      ).rejects.toMatchObject({
        code: 'UNSUPPORTED_COMPRESSION',
      });
    }
  });

  test('respects explicit overwrite policies (error, skip, overwrite) and protects unrelated existing files', async () => {
    const archive = await createZipFixture([
      { name: 'existing.txt', content: 'NEW_CONTENT' },
      { name: 'fresh.txt', content: 'FRESH_CONTENT' },
    ]);
    const srv = await hostZip(archive, { behavior: 'range' });

    // Policy: 'error' (default) refuses to clobber existing.txt
    const destErr = path.join(tmpRoot, 'policy-error');
    await fs.promises.mkdir(destErr, { recursive: true });
    await fs.promises.writeFile(path.join(destErr, 'existing.txt'), 'ORIGINAL_DO_NOT_CLOBBER');
    await fs.promises.writeFile(path.join(destErr, 'unrelated.txt'), 'UNRELATED_SAFE');

    await expect(
      extractRemoteZip({ url: srv.url, destDir: destErr, overwritePolicy: 'error' })
    ).rejects.toMatchObject({
      code: 'OVERWRITE_CONFLICT',
    });
    expect(await fs.promises.readFile(path.join(destErr, 'existing.txt'), 'utf8')).toBe('ORIGINAL_DO_NOT_CLOBBER');
    expect(await fs.promises.readFile(path.join(destErr, 'unrelated.txt'), 'utf8')).toBe('UNRELATED_SAFE');

    // Policy: 'skip' preserves existing.txt and extracts fresh.txt
    const destSkip = path.join(tmpRoot, 'policy-skip');
    await fs.promises.mkdir(destSkip, { recursive: true });
    await fs.promises.writeFile(path.join(destSkip, 'existing.txt'), 'ORIGINAL_KEPT');
    const skipRes = await extractRemoteZip({ url: srv.url, destDir: destSkip, overwritePolicy: 'skip' });
    expect(skipRes.skippedFiles).toContain(path.join(destSkip, 'existing.txt'));
    expect(await fs.promises.readFile(path.join(destSkip, 'existing.txt'), 'utf8')).toBe('ORIGINAL_KEPT');
    expect(await fs.promises.readFile(path.join(destSkip, 'fresh.txt'), 'utf8')).toBe('FRESH_CONTENT');

    // Policy: 'overwrite' replaces existing.txt cleanly while keeping unrelated.txt
    const destOver = path.join(tmpRoot, 'policy-overwrite');
    await fs.promises.mkdir(destOver, { recursive: true });
    await fs.promises.writeFile(path.join(destOver, 'existing.txt'), 'OLD_CONTENT');
    await fs.promises.writeFile(path.join(destOver, 'unrelated.txt'), 'UNRELATED_SAFE');
    const overRes = await extractRemoteZip({ url: srv.url, destDir: destOver, overwritePolicy: 'overwrite' });
    expect(overRes.extractedFiles).toContain(path.join(destOver, 'existing.txt'));
    expect(await fs.promises.readFile(path.join(destOver, 'existing.txt'), 'utf8')).toBe('NEW_CONTENT');
    expect(await fs.promises.readFile(path.join(destOver, 'unrelated.txt'), 'utf8')).toBe('UNRELATED_SAFE');
  });

  test('supports pause and validated resume on Range servers and invalidates state if server ETag changes', async () => {
    const big1 = Buffer.alloc(128 * 1024, 0x31);
    const big2 = Buffer.alloc(128 * 1024, 0x32);
    const big3 = Buffer.alloc(128 * 1024, 0x33);
    const archiveV1 = await createZipFixture(
      [
        { name: 'part1.bin', content: big1, level: 0 },
        { name: 'part2.bin', content: big2, level: 0 },
        { name: 'part3.bin', content: big3, level: 0 },
      ],
      { level: 0 }
    );

    const srv = await hostZip(archiveV1, { behavior: 'range', etag: '"v1-etag"', chunkDelayMs: 60 });
    const dest = path.join(tmpRoot, 'pause-resume-out');
    const stateFile = path.join(tmpRoot, 'resume-state.json');

    let pausedOnce = false;
    const extractor1 = new ZipStreamExtractor({
      url: srv.url,
      destDir: dest,
      concurrency: 1,
      resumeStateFile: stateFile,
      onProgress: (p) => {
        if (!pausedOnce && p.completedEntries >= 1 && p.state === 'extracting') {
          pausedOnce = true;
          void extractor1.pause();
        }
      },
    });

    await expect(extractor1.start()).rejects.toMatchObject({ code: 'PAUSED' });

    // Resume state should exist and no leftover .zippart files should linger
    expect(fs.existsSync(stateFile)).toBe(true);
    const filesAfterPause = await fs.promises.readdir(dest);
    expect(filesAfterPause.filter((f) => f.includes('.zippart-'))).toEqual([]);
    expect(filesAfterPause).toContain('part1.bin');

    // Resume fast without delay -> should skip already-completed part1.bin cleanly
    srv.setChunkDelayMs(0);
    const extractor2 = new ZipStreamExtractor({
      url: srv.url,
      destDir: dest,
      concurrency: 2,
      resumeStateFile: stateFile,
    });
    const resumedResult = await extractor2.resume();

    expect(resumedResult.resumedFromEntries).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(stateFile)).toBe(false); // Cleaned up on completion
    expect(await fs.promises.readFile(path.join(dest, 'part1.bin'))).toEqual(big1);
    expect(await fs.promises.readFile(path.join(dest, 'part2.bin'))).toEqual(big2);
    expect(await fs.promises.readFile(path.join(dest, 'part3.bin'))).toEqual(big3);

    // Verify stale resume state invalidation when ETag changes on server!
    const destMismatch = path.join(tmpRoot, 'pause-mismatch');
    const stateFileMismatch = path.join(tmpRoot, 'mismatch-state.json');
    srv.setChunkDelayMs(60);
    let paused2 = false;
    const exA = new ZipStreamExtractor({
      url: srv.url,
      destDir: destMismatch,
      concurrency: 1,
      resumeStateFile: stateFileMismatch,
      onProgress: (p) => {
        if (!paused2 && p.completedEntries >= 1 && p.state === 'extracting') {
          paused2 = true;
          void exA.pause();
        }
      },
    });
    await expect(exA.start()).rejects.toMatchObject({ code: 'PAUSED' });

    // Mutate archive and ETag on server before resuming
    const archiveV2 = await createZipFixture(
      [
        { name: 'part1.bin', content: Buffer.from('V2_UPDATED_1'), level: 0 },
        { name: 'part2.bin', content: Buffer.from('V2_UPDATED_2'), level: 0 },
      ],
      { level: 0 }
    );
    srv.setBuffer(archiveV2, '"v2-etag"');
    srv.setChunkDelayMs(0);

    const exB = new ZipStreamExtractor({
      url: srv.url,
      destDir: destMismatch,
      overwritePolicy: 'overwrite',
      resumeStateFile: stateFileMismatch,
    });
    const invalidatedRes = await exB.resume();
    expect(invalidatedRes.resumedFromEntries).toBe(0);
    expect(invalidatedRes.warnings.some((w) => w.includes('ETag changed'))).toBe(true);
    expect(await fs.promises.readFile(path.join(destMismatch, 'part1.bin'), 'utf8')).toBe('V2_UPDATED_1');
  }, 15000);

  test('cancels cleanly, deletes partial temps and session files, and leaves unrelated files untouched', async () => {
    const big = Buffer.alloc(128 * 1024, 0x5a);
    const archive = await createZipFixture(
      [
        { name: 'session1.bin', content: big, level: 0 },
        { name: 'session2.bin', content: big, level: 0 },
      ],
      { level: 0 }
    );
    const srv = await hostZip(archive, { behavior: 'range', chunkDelayMs: 60 });
    const dest = path.join(tmpRoot, 'cancel-out');
    const stateFile = path.join(tmpRoot, 'cancel-state.json');

    await fs.promises.mkdir(dest, { recursive: true });
    await fs.promises.writeFile(path.join(dest, 'preexisting-save.txt'), 'KEEP_ME');

    let cancelTriggered = false;
    const extractor = new ZipStreamExtractor({
      url: srv.url,
      destDir: dest,
      concurrency: 1,
      resumeStateFile: stateFile,
      onProgress: (p) => {
        if (!cancelTriggered && p.downloadedBytes > 100) {
          cancelTriggered = true;
          void extractor.cancel();
        }
      },
    });

    await expect(extractor.start()).rejects.toMatchObject({ code: 'CANCELLED' });

    const remaining = await fs.promises.readdir(dest);
    expect(remaining).toEqual(['preexisting-save.txt']);
    expect(fs.existsSync(stateFile)).toBe(false);
    expect(await fs.promises.readFile(path.join(dest, 'preexisting-save.txt'), 'utf8')).toBe('KEEP_ME');
  });

  test('extracts genuine method 93 (Zstandard) archives (nested dirs, multi-file, Unicode, empty file, URL shortcut) in Range and Stream modes', async () => {
    const urlShortcut = '[InternetShortcut]\nURL=https://ankergames.net/\n';
    const unicodePayload = Buffer.from('유니코드 Zstandard 게임 데이터 🎮 '.repeat(40), 'utf8');
    const largeBinary = crypto.randomBytes(96 * 1024);

    const archive = await buildCustomMethodZipArchive([
      { name: 'GameRoot/empty-dir/', directory: true },
      { name: 'GameRoot/AnkerGames - Free Pre-installed PC Games.url', content: urlShortcut, method: 93 },
      { name: 'GameRoot/data/empty.sav', content: Buffer.alloc(0), method: 93 },
      { name: 'GameRoot/locales/데이터_🎮.txt', content: unicodePayload, method: 93 },
      { name: 'GameRoot/bin/payload.bin', content: largeBinary, method: 93 },
    ]);

    for (const behavior of ['range', 'no-range'] as const) {
      const srv = await hostZip(archive, { behavior });
      const dest = path.join(tmpRoot, `zstd-multi-${behavior}`);

      const res = await extractRemoteZip({ url: srv.url, destDir: dest });
      expect(res.mode).toBe(behavior === 'range' ? 'range' : 'stream');
      expect(res.extractedFiles).toHaveLength(4);
      expect(fs.existsSync(path.join(dest, 'GameRoot/empty-dir'))).toBe(true);
      expect(await fs.promises.readFile(path.join(dest, 'GameRoot/AnkerGames - Free Pre-installed PC Games.url'), 'utf8')).toBe(
        urlShortcut
      );
      expect((await fs.promises.stat(path.join(dest, 'GameRoot/data/empty.sav'))).size).toBe(0);
      expect(await fs.promises.readFile(path.join(dest, 'GameRoot/locales/데이터_🎮.txt'))).toEqual(unicodePayload);
      expect(await fs.promises.readFile(path.join(dest, 'GameRoot/bin/payload.bin'))).toEqual(largeBinary);
    }
  });

  test('preserves Store (0), Deflate (8), and Deflate64 (9) regression alongside method 93', async () => {
    const storeData = Buffer.from('Stored plain chunk '.repeat(25));
    const deflateData = Buffer.from('Deflated content '.repeat(35));
    const deflate64Data = Buffer.from('Deflate64 regression check '.repeat(15));
    const zstdData = Buffer.from('Zstd method 93 check '.repeat(40));

    const archive = await buildCustomMethodZipArchive([
      { name: 'mixed/store.txt', content: storeData, method: 0 },
      { name: 'mixed/deflate.txt', content: deflateData, method: 8 },
      { name: 'mixed/deflate64.txt', content: deflate64Data, method: 9 },
      { name: 'mixed/zstd.txt', content: zstdData, method: 93 },
    ]);

    const srv = await hostZip(archive, { behavior: 'range' });
    const dest = path.join(tmpRoot, 'mixed-methods-out');
    const res = await extractRemoteZip({ url: srv.url, destDir: dest });

    expect(res.extractedFiles).toHaveLength(4);
    expect(await fs.promises.readFile(path.join(dest, 'mixed/store.txt'))).toEqual(storeData);
    expect(await fs.promises.readFile(path.join(dest, 'mixed/deflate.txt'))).toEqual(deflateData);
    expect(await fs.promises.readFile(path.join(dest, 'mixed/deflate64.txt'))).toEqual(deflate64Data);
    expect(await fs.promises.readFile(path.join(dest, 'mixed/zstd.txt'))).toEqual(zstdData);
  });

  test('supports ZIP64 combined with Zstandard method 93', async () => {
    const content = Buffer.from('ZIP64 + Zstandard verification payload '.repeat(60));
    const archive = await buildCustomMethodZipArchive(
      [{ name: 'zip64/zstd-entry.dat', content, method: 93 }],
      { zip64: true }
    );

    const srv = await hostZip(archive, { behavior: 'range' });
    const dest = path.join(tmpRoot, 'zstd-zip64-out');
    const res = await extractRemoteZip({ url: srv.url, destDir: dest });

    expect(res.extractedFiles).toHaveLength(1);
    expect(await fs.promises.readFile(path.join(dest, 'zip64/zstd-entry.dat'))).toEqual(content);
  });

  test('rejects CRC32 mismatch on Zstandard method 93 entry without leaving partial files', async () => {
    const content = Buffer.from('Valid Zstd compressed payload whose CRC header is wrong '.repeat(10));
    const realCrc = computeCrc32(content);
    const archive = await buildCustomMethodZipArchive([
      {
        name: 'bad-crc-zstd.txt',
        content,
        method: 93,
        crc32Override: (realCrc ^ 0x12345678) >>> 0,
      },
    ]);

    const srv = await hostZip(archive, { behavior: 'range' });
    const dest = path.join(tmpRoot, 'zstd-bad-crc');

    await expect(extractRemoteZip({ url: srv.url, destDir: dest })).rejects.toMatchObject({
      code: 'CRC_MISMATCH',
    });
    expect(fs.existsSync(path.join(dest, 'bad-crc-zstd.txt'))).toBe(false);
  });

  test('rejects truncated or corrupted Zstandard bitstream clearly with INVALID_ARCHIVE', async () => {
    const plain = Buffer.from('Truncated Zstd stream test '.repeat(25));
    const validZstd = await compressWithZstd(plain);

    const truncatedZstd = validZstd.subarray(0, Math.max(4, validZstd.length - 8));
    const truncatedArchive = await buildCustomMethodZipArchive([
      { name: 'truncated.zst.bin', content: plain, method: 93, storedOverride: truncatedZstd },
    ]);

    const corruptMagic = Buffer.from(validZstd);
    corruptMagic[0] ^= 0xff;
    const corruptArchive = await buildCustomMethodZipArchive([
      { name: 'corrupt.zst.bin', content: plain, method: 93, storedOverride: corruptMagic },
    ]);

    for (const badArchive of [truncatedArchive, corruptArchive]) {
      const srv = await hostZip(badArchive, { behavior: 'range' });
      const dest = path.join(tmpRoot, `zstd-corrupt-${crypto.randomUUID()}`);
      await expect(extractRemoteZip({ url: srv.url, destDir: dest })).rejects.toMatchObject({
        code: 'INVALID_ARCHIVE',
      });
    }
  });

  test('rejects Zstandard method 93 archive when declared uncompressedSize mismatches decoded length', async () => {
    const plain = Buffer.from('Exact Zstd uncompressed length validation! '.repeat(8));
    const archive = await buildCustomMethodZipArchive([
      {
        name: 'wrong-size-zstd.txt',
        content: plain,
        method: 93,
        declaredUncompressedOverride: plain.length + 123,
      },
    ]);

    const srv = await hostZip(archive, { behavior: 'range' });
    const dest = path.join(tmpRoot, 'zstd-wrong-size');
    await expect(extractRemoteZip({ url: srv.url, destDir: dest })).rejects.toMatchObject({
      code: 'INVALID_ARCHIVE',
    });
  });

  test('enforces path traversal and runtime ZIP bomb limits on Zstandard method 93 entries', async () => {
    const traversalArchive = await buildCustomMethodZipArchive([
      { name: '../../escape.txt', content: 'malicious', method: 93 },
    ]);
    const srvTrav = await hostZip(traversalArchive, { behavior: 'range' });
    await expect(
      extractRemoteZip({ url: srvTrav.url, destDir: path.join(tmpRoot, 'zstd-trav') })
    ).rejects.toMatchObject({ code: 'PATH_TRAVERSAL' });

    const bombPayload = Buffer.alloc(600 * 1024, 0x42);
    const bombArchive = await buildCustomMethodZipArchive([
      { name: 'bomb-zstd.bin', content: bombPayload, method: 93 },
    ]);
    const srvBomb = await hostZip(bombArchive, { behavior: 'range' });
    await expect(
      extractRemoteZip({
        url: srvBomb.url,
        destDir: path.join(tmpRoot, 'zstd-bomb'),
        limits: {
          maxEntryUncompressedBytes: 256 * 1024,
        },
      })
    ).rejects.toMatchObject({ code: 'ZIP_BOMB' });
  });
});
