'use strict';

/**
 * Real SQLite Migration Verification Suite
 * Executed with Electron's Node runtime (ELECTRON_RUN_AS_NODE=1) against the
 * genuine native better-sqlite3 addon (SQLite 3.46.1) and real electron/db/schema.ts.
 */

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');
const ts = require('typescript');
const Database = require('better-sqlite3');

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ziparcade-real-sqlite-'));
let currentUserData = path.join(tmpBase, 'userData-Zip Arcade');
let currentAppData = path.join(tmpBase, 'appData');

// Intercept `electron` import when loading real electron/db/schema.ts
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: {
        getPath(name) {
          if (name === 'userData') return currentUserData;
          if (name === 'appData') return currentAppData;
          return tmpBase;
        },
      },
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

function loadSchemaModule() {
  const schemaPath = path.resolve(__dirname, '../../electron/db/schema.ts');
  const source = fs.readFileSync(schemaPath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', compiled.outputText);
  const localRequire = Module.createRequire(schemaPath);
  fn(mod.exports, localRequire, mod, schemaPath, path.dirname(schemaPath));
  return mod.exports;
}

function createRealLegacyDb(dbPath, opts) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS downloads (
      id TEXT PRIMARY KEY, url TEXT NOT NULL, destination TEXT NOT NULL,
      name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Queued',
      message TEXT DEFAULT '',
      queue_position INTEGER DEFAULT 0,
      created_at REAL NOT NULL, updated_at REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS library (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, last_played REAL, added_at REAL NOT NULL, updated_at REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS history (
      id TEXT PRIMARY KEY, event_type TEXT NOT NULL, title TEXT NOT NULL, created_at REAL NOT NULL
    );
  `);

  const tag = opts.tag || '1';
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('downloadDir', JSON.stringify('D:\\Games'));
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('anticompressPath', JSON.stringify('C:\\legacy\\ac.exe'));
  db.prepare('INSERT INTO downloads (id, url, destination, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(`dl-${tag}`, `https://example.com/game-${tag}.zip`, 'D:\\Games', `Game ${tag}`, 'Completed', 100, 100);
  db.prepare('INSERT INTO library (id, title, added_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(`lib-${tag}`, `Game ${tag}`, 100, 100);
  db.prepare('INSERT INTO history (id, event_type, title, created_at) VALUES (?, ?, ?, ?)')
    .run(`hist-${tag}`, 'completed', `Game ${tag}`, 100);

  if (opts.leaveWalUncheckpointed) {
    // Force an uncheckpointed WAL write and copy DB+WAL+SHM before closing!
    db.pragma('wal_autocheckpoint = 0');
    db.prepare('INSERT INTO downloads (id, url, destination, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(`dl-${tag}-wal`, `https://example.com/wal-${tag}.zip`, 'D:\\Games', `WAL Game ${tag}`, 'Paused', 101, 101);
    const walPath = `${dbPath}-wal`;
    assert(fs.existsSync(walPath) && fs.statSync(walPath).size > 0, 'Expected active -wal sidecar');
    if (opts.snapshotToDir) {
      fs.mkdirSync(opts.snapshotToDir, { recursive: true });
      const snapDest = path.join(opts.snapshotToDir, path.basename(dbPath));
      fs.copyFileSync(dbPath, snapDest);
      fs.copyFileSync(walPath, `${snapDest}-wal`);
      if (fs.existsSync(`${dbPath}-shm`)) fs.copyFileSync(`${dbPath}-shm`, `${snapDest}-shm`);
    }
  }

  db.close();
}

function run() {
  const schema = loadSchemaModule();
  console.log('SQLite runtime:', new Database(':memory:').prepare('SELECT sqlite_version() AS v').get().v);

  // Test 1: Uncheckpointed WAL + crash .migrating.tmp recovery -> ziparcade.db
  {
    const caseDir = path.join(tmpBase, 'case1');
    const liveWalSrc = path.join(caseDir, 'src_open', 'nightfall.db');
    const legacyDir = path.join(caseDir, 'appData', 'nightfall');
    const legacyDb = path.join(legacyDir, 'nightfall.db');
    const targetUserData = path.join(caseDir, 'userData');
    const targetDb = path.join(targetUserData, 'ziparcade.db');
    fs.mkdirSync(targetUserData, { recursive: true });

    createRealLegacyDb(liveWalSrc, { tag: 'c1', leaveWalUncheckpointed: true, snapshotToDir: legacyDir });
    fs.writeFileSync(`${targetDb}.migrating.tmp`, 'BROKEN_TEMP_FROM_CRASH');

    const found = schema.prepareDatabaseFile(targetDb, [legacyDb]);
    assert.strictEqual(found.length, 1);
    assert.strictEqual(fs.existsSync(targetDb), true);
    assert.strictEqual(fs.existsSync(`${targetDb}.migrating.tmp`), false);
    assert.strictEqual(fs.existsSync(legacyDb), true, 'Original legacy DB must NOT be deleted');

    const migrated = new Database(targetDb, { readonly: true });
    assert.strictEqual(migrated.pragma('quick_check', { simple: true }), 'ok');
    assert.strictEqual(migrated.prepare('SELECT COUNT(*) AS c FROM downloads').get().c, 2);
    assert.ok(migrated.prepare('SELECT id FROM downloads WHERE id = ?').get('dl-c1-wal'), 'WAL-only record must survive migration');
    assert.strictEqual(migrated.prepare('SELECT COUNT(*) AS c FROM library').get().c, 1);
    assert.strictEqual(migrated.prepare('SELECT COUNT(*) AS c FROM history').get().c, 1);
    migrated.close();
    console.log('PASS Case 1: WAL sidecar + crash staging recovery -> ziparcade.db');
  }

  // Test 2: Corrupt or 0-byte target DB replaced cleanly by nightfall.db
  {
    const caseDir = path.join(tmpBase, 'case2');
    const legacyDb = path.join(caseDir, 'nightfall.db');
    const targetDb = path.join(caseDir, 'ziparcade.db');
    createRealLegacyDb(legacyDb, { tag: 'c2' });
    fs.writeFileSync(targetDb, 'NOT_A_VALID_SQLITE_HEADER');

    schema.prepareDatabaseFile(targetDb, [legacyDb]);
    const migrated = new Database(targetDb, { readonly: true });
    assert.strictEqual(migrated.pragma('quick_check', { simple: true }), 'ok');
    assert.strictEqual(migrated.prepare('SELECT id FROM downloads').get().id, 'dl-c2');
    migrated.close();
    console.log('PASS Case 2: Corrupt destination DB safely replaced');
  }

  // Test 3: Both old and new DBs contain user data -> never overwrites new DB, idempotently merges missing rows
  {
    const caseDir = path.join(tmpBase, 'case3');
    currentUserData = path.join(caseDir, 'userData', 'Zip Arcade');
    currentAppData = path.join(caseDir, 'appData');
    fs.mkdirSync(currentUserData, { recursive: true });
    fs.mkdirSync(path.join(currentAppData, 'nightfall'), { recursive: true });

    const legacyDb = path.join(currentAppData, 'nightfall', 'nightfall.db');
    const targetDb = path.join(currentUserData, 'ziparcade.db');

    createRealLegacyDb(legacyDb, { tag: 'old' });
    createRealLegacyDb(targetDb, { tag: 'new' });
    // Remove anticompressPath from targetDb to confirm legacy anticompressPath is skipped during merge
    const cleanTarget = new Database(targetDb);
    cleanTarget.prepare("DELETE FROM settings WHERE key = 'anticompressPath'").run();
    cleanTarget.close();

    schema.initDB();
    // Run a second time via mergeMissingLegacyRecords to assert idempotency
    schema.mergeMissingLegacyRecords(schema.getDB(), [legacyDb]);

    const db = schema.getDB();
    const dls = db.prepare('SELECT id FROM downloads ORDER BY id').all().map((r) => r.id);
    assert.deepStrictEqual(dls, ['dl-new', 'dl-old']);
    const libs = db.prepare('SELECT id FROM library ORDER BY id').all().map((r) => r.id);
    assert.deepStrictEqual(libs, ['lib-new', 'lib-old']);
    const hists = db.prepare('SELECT id FROM history ORDER BY id').all().map((r) => r.id);
    assert.deepStrictEqual(hists, ['hist-new', 'hist-old']);
    const ac = db.prepare("SELECT value FROM settings WHERE key = 'anticompressPath'").get();
    assert.strictEqual(ac, undefined, 'Legacy anticompressPath must not be merged into new DB');
    assert.strictEqual(fs.existsSync(legacyDb), true, 'Original nightfall.db preserved');
    db.close();
    console.log('PASS Case 3: Dual populated DB merge + idempotency + full schema initDB()');
  }
}

try {
  run();
  console.log('ALL REAL SQLITE MIGRATION CHECKS PASSED.');
} finally {
  try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
}
