import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const docsDir = path.join(rootDir, "docs");

globalThis.self = globalThis;
globalThis.window = globalThis;
globalThis.JSZip = require(path.join(docsDir, "vendor/jszip.min.js"));
const initSqlJs = require(path.join(docsDir, "vendor/sql-wasm.js"));
globalThis.SQL = await initSqlJs({
  locateFile: (file) => path.join(docsDir, "vendor", file)
});

for (const file of ["sqlite.js", "archive.js", "merge-engine.js"]) {
  vm.runInThisContext(fs.readFileSync(path.join(docsDir, "js", file), "utf8"), { filename: file });
}

const Archive = globalThis.BackupUniteArchive;
const Engine = globalThis.BackupUniteEngine;
let passed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("PASS", name);
  } catch (error) {
    console.error("FAIL", name);
    throw error;
  }
}

function fixture(name) {
  return {
    name,
    buffer: new Uint8Array(fs.readFileSync(path.join(docsDir, "fixtures", name)))
  };
}

async function baseDatabaseBytes() {
  const backup = await Archive.extract(fixture("left.jwlibrary").buffer);
  return backup.database;
}

async function makeBackup({
  name = "synthetic.jwlibrary",
  sql = "",
  assets = {},
  date = "2026-08-01T10:00:00Z",
  manifestPatch = {},
  databaseName = "userData.db",
  hashTransform = (hash) => hash
} = {}) {
  const db = new SQL.Database(await baseDatabaseBytes());
  try {
    if (sql) db.run(sql);
    const database = db.export();
    const { userDataBackup: userDataPatch, ...topLevelPatch } = manifestPatch;
    const manifest = {
      version: 1,
      name,
      type: 0,
      userDataBackup: {
        lastModifiedDate: date,
        hash: hashTransform(await Archive.sha256Hex(database)),
        schemaVersion: 16,
        deviceName: "Test sintetico",
        databaseName,
        ...(userDataPatch || {})
      },
      creationDate: date,
      ...topLevelPatch
    };
    const files = { ...assets };
    files[databaseName] = database;
    files["manifest.json"] = new TextEncoder().encode(JSON.stringify(manifest));
    return { name, buffer: await Archive.createArchive(files) };
  } finally {
    db.close();
  }
}

async function rowsFromArchive(bytes, table) {
  const backup = await Archive.extract(bytes);
  const db = new SQL.Database(backup.database);
  try {
    const result = db.exec(`SELECT * FROM "${table}"`);
    if (!result.length) return [];
    return result[0].values.map((values) =>
      Object.fromEntries(result[0].columns.map((column, index) => [column, values[index]]))
    );
  } finally {
    db.close();
  }
}

async function expectItalianError(promise, pattern) {
  await assert.rejects(promise, (error) => {
    assert.match(error.message, pattern);
    assert.doesNotMatch(error.message, /Corrupted zip|End of data|is not an integer|missingMapping/i);
    return true;
  });
}

const left = fixture("left.jwlibrary");
const right = fixture("right.jwlibrary");

await test("analisi fixture: note, segnalibri e campi in conflitto", async () => {
  const analysis = await Engine.analyze(left, right, "both");
  assert.equal(analysis.conflicts.length, 3);
  assert.deepEqual(analysis.conflicts.map((item) => item.kind).sort(), ["bookmark", "inputField", "note"]);
});

await test("merge fixture: conserva entrambe le note ed esporta .jwlibrary verificato", async () => {
  const summary = await Engine.merge(left, right, {
    "note:bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb": "both"
  }, "both");
  assert.match(summary.filename, /^UserdataBackup_.*_Merged\.jwlibrary$/);
  assert.equal(summary.notes, 2);
  assert.equal(summary.highlights, 1);
  const extracted = await Archive.extract(summary.bytes);
  assert.equal(extracted.manifest.userDataBackup.schemaVersion, 16);
  assert.equal(extracted.manifest.name, summary.filename);
  assert.equal(extracted.manifest.userDataBackup.hash, await Archive.sha256Hex(extracted.database));
  const notes = await rowsFromArchive(summary.bytes, "Note");
  assert.equal(new Set(notes.map((note) => note.Guid)).size, 2);
});

await test("sottolineature: entrambi, solo primo e solo secondo", async () => {
  const rightDistinct = await makeBackup({
    name: "right-distinct.jwlibrary",
    date: "2026-08-17T10:00:00Z",
    sql: `
      UPDATE UserMark SET UserMarkGuid='cccccccc-cccc-cccc-cccc-cccccccccccc', ColorIndex=2;
      UPDATE Note SET Title='Nota A', Content='Testo primo backup';
      UPDATE Bookmark SET Title='Segnalibro A';
      UPDATE InputField SET Value='valore-a';
    `
  });
  const both = await Engine.merge(left, rightDistinct, {}, "both");
  const leftOnly = await Engine.merge(left, rightDistinct, {}, "leftOnly");
  const rightOnly = await Engine.merge(left, rightDistinct, {}, "rightOnly");
  assert.equal(both.highlights, 2);
  assert.equal(leftOnly.highlights, 1);
  assert.equal(rightOnly.highlights, 1);
  assert.equal((await rowsFromArchive(leftOnly.bytes, "UserMark"))[0].ColorIndex, 1);
  assert.equal((await rowsFromArchive(rightOnly.bytes, "UserMark"))[0].ColorIndex, 2);
  assert.equal((await rowsFromArchive(both.bytes, "BlockRange")).length, 2);
});

await test("conflitto evidenziazione: la scelta del secondo backup vince", async () => {
  const rightMark = await makeBackup({
    name: "right-mark.jwlibrary",
    date: "2026-08-17T10:00:00Z",
    sql: `
      UPDATE UserMark SET ColorIndex=4, Version=2;
      UPDATE BlockRange SET EndToken=12;
      UPDATE Note SET Title='Nota A', Content='Testo primo backup';
      UPDATE Bookmark SET Title='Segnalibro A';
      UPDATE InputField SET Value='valore-a';
    `
  });
  const analysis = await Engine.analyze(left, rightMark, "both");
  const conflict = analysis.conflicts.find((item) => item.kind === "marking");
  assert.ok(conflict);
  assert.equal(conflict.recommended, "right");
  const summary = await Engine.merge(left, rightMark, { [conflict.id]: "right" }, "both");
  assert.equal((await rowsFromArchive(summary.bytes, "UserMark"))[0].ColorIndex, 4);
  assert.equal((await rowsFromArchive(summary.bytes, "BlockRange"))[0].EndToken, 12);
});

await test("nota spostata con stesso testo: conflitto visibile, non perdita silenziosa", async () => {
  const moved = await makeBackup({
    name: "moved.jwlibrary",
    sql: `
      UPDATE Note SET Title='Nota A', Content='Testo primo backup', LocationId=2, UserMarkId=NULL;
      UPDATE Bookmark SET Title='Segnalibro A';
      UPDATE InputField SET Value='valore-a';
    `
  });
  const analysis = await Engine.analyze(left, moved, "both");
  assert.equal(analysis.conflicts.filter((item) => item.kind === "note").length, 1);
});

await test("posizioni con documento diverso non vengono fuse", async () => {
  const distinct = await makeBackup({
    name: "distinct-location.jwlibrary",
    sql: `
      INSERT INTO Location VALUES (3,'Genesi documento','nwtsty',1,1,999,NULL,0,1,0,NULL,NULL);
      INSERT INTO InputField VALUES (3,'tag-documento','valore-documento');
      UPDATE Note SET Title='Nota A', Content='Testo primo backup';
      UPDATE Bookmark SET Title='Segnalibro A';
      UPDATE InputField SET Value='valore-a' WHERE TextTag='tag-1';
    `
  });
  const summary = await Engine.merge(left, distinct, {}, "both");
  assert.equal((await rowsFromArchive(summary.bytes, "Location")).length, 3);
  assert.equal(summary.inputFields, 2);
});

await test("media, playlist, miniature e marker allo stesso istante", async () => {
  const shared = new TextEncoder().encode("media condivisa sintetica");
  const thumb = new TextEncoder().encode("miniatura sintetica");
  const leftUnique = new TextEncoder().encode("media unica sinistra");
  const rightUnique = new TextEncoder().encode("media unica destra diversa");
  const sharedHash = await Archive.jwMediaHash(shared);
  const thumbHash = await Archive.jwMediaHash(thumb);
  const leftHash = await Archive.jwMediaHash(leftUnique);
  const rightHash = await Archive.jwMediaHash(rightUnique);
  const playlistSql = `
    INSERT INTO PlaylistItem VALUES (1,1,'media/thumb.jpg','Elemento sintetico',0,0,0);
    INSERT INTO PlaylistItemIndependentMediaMap VALUES (1,1,1000);
    INSERT INTO PlaylistItemLocationMap VALUES (1,1,1,1000);
    INSERT INTO PlaylistItemMarker VALUES (1,1,0,'Inizio',100,0);
    INSERT INTO PlaylistItemMarker VALUES (2,1,0,'Altro inizio',200,0);
    INSERT INTO PlaylistItemMarkerBibleVerseMap VALUES (1,100);
    INSERT INTO PlaylistItemMarkerBibleVerseMap VALUES (2,200);
    INSERT INTO Tag VALUES (2,2,'Playlist sintetica');
    INSERT INTO TagMap VALUES (2,1,NULL,NULL,2,0);
    UPDATE Note SET Title='Nota A', Content='Testo primo backup';
    UPDATE Bookmark SET Title='Segnalibro A';
    UPDATE InputField SET Value='valore-a';
  `;
  const leftMedia = await makeBackup({
    name: "left-media.jwlibrary",
    sql: `
      INSERT INTO IndependentMedia VALUES (1,'${sharedHash}','media/shared.jpg');
      INSERT INTO IndependentMedia VALUES (2,'${thumbHash}','media/thumb.jpg');
      INSERT INTO IndependentMedia VALUES (3,'${leftHash}','media/unique.jpg');
      ${playlistSql}
    `,
    assets: {
      "media/shared.jpg": shared,
      "media/thumb.jpg": thumb,
      "media/unique.jpg": leftUnique
    }
  });
  const rightMedia = await makeBackup({
    name: "right-media.jwlibrary",
    date: "2026-08-17T10:00:00Z",
    sql: `
      INSERT INTO IndependentMedia VALUES (1,'${sharedHash.toUpperCase()}','other/shared-copy.jpg');
      INSERT INTO IndependentMedia VALUES (2,'${thumbHash}','media/thumb.jpg');
      INSERT INTO IndependentMedia VALUES (3,'${rightHash}','media/unique.jpg');
      ${playlistSql}
    `,
    assets: {
      "other/shared-copy.jpg": shared,
      "media/thumb.jpg": thumb,
      "media/unique.jpg": rightUnique
    }
  });
  const summary = await Engine.merge(leftMedia, rightMedia, {}, "both");
  assert.equal(summary.media, 4);
  assert.equal(summary.playlists, 1);
  assert.equal(summary.playlistItems, 1);
  assert.equal((await rowsFromArchive(summary.bytes, "PlaylistItemMarker")).length, 2);
  const extracted = await Archive.extract(summary.bytes);
  assert.ok(extracted.files["media/unique.jpg"]);
  assert.ok(extracted.files["media/unique-merged-right-3.jpg"]);
  assert.deepEqual(extracted.files["media/unique.jpg"], leftUnique);
  assert.deepEqual(extracted.files["media/unique-merged-right-3.jpg"], rightUnique);
});

await test("miniatura presente come file ma non come media", async () => {
  const thumb = new TextEncoder().encode("solo miniatura");
  const withThumb = await makeBackup({
    name: "thumb-only.jwlibrary",
    sql: `
      INSERT INTO PlaylistItem VALUES (1,1,'media/only-thumb.jpg','Elemento',0,0,0);
      UPDATE Note SET Title='Nota A', Content='Testo primo backup';
      UPDATE Bookmark SET Title='Segnalibro A';
      UPDATE InputField SET Value='valore-a';
    `,
    assets: { "media/only-thumb.jpg": thumb }
  });
  const cleanRight = await makeBackup({
    name: "clean-right.jwlibrary",
    sql: `
      UPDATE Note SET Title='Nota A', Content='Testo primo backup';
      UPDATE Bookmark SET Title='Segnalibro A';
      UPDATE InputField SET Value='valore-a';
    `
  });
  const summary = await Engine.merge(withThumb, cleanRight, {}, "both");
  const extracted = await Archive.extract(summary.bytes);
  assert.deepEqual(extracted.files["media/only-thumb.jpg"], thumb);
});

await test("file allegati con stesso nome e contenuto diverso: conservati entrambi", async () => {
  const cleanSql = `
    UPDATE Note SET Title='Nota A', Content='Testo primo backup';
    UPDATE Bookmark SET Title='Segnalibro A';
    UPDATE InputField SET Value='valore-a';
  `;
  const a = await makeBackup({
    name: "a.jwlibrary",
    sql: cleanSql,
    assets: { "notes.txt": new TextEncoder().encode("sinistra") }
  });
  const b = await makeBackup({
    name: "b.jwlibrary",
    sql: cleanSql,
    assets: { "notes.txt": new TextEncoder().encode("destra") }
  });
  const summary = await Engine.merge(a, b, {}, "both");
  const extracted = await Archive.extract(summary.bytes);
  assert.equal(new TextDecoder().decode(extracted.files["notes.txt"]), "sinistra");
  assert.equal(new TextDecoder().decode(extracted.files["notes-merged-right.txt"]), "destra");
});

await test("duplicati interni bloccati con messaggio italiano", async () => {
  const duplicate = await makeBackup({
    name: "duplicate.jwlibrary",
    sql: `INSERT INTO Note VALUES (2,'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',1,1,'Copia','Testo','2026-08-01T10:00:00Z','2026-08-01T10:00:00Z');`
  });
  await expectItalianError(Engine.analyze(duplicate, right, "both"), /note duplicati/);
});

await test("file vuoto o non ZIP: errore italiano semplice", async () => {
  await expectItalianError(
    Engine.analyze({ name: "vuoto.jwlibrary", buffer: new Uint8Array() }, right, "both"),
    /Primo backup.*vuoto/
  );
  await expectItalianError(
    Engine.analyze({ name: "testo.jwlibrary", buffer: new TextEncoder().encode("non zip") }, right, "both"),
    /Primo backup.*non è un backup/
  );
});

await test("manifest mancante, schema diverso e hash errato", async () => {
  const noManifest = {
    name: "no-manifest.jwlibrary",
    buffer: await Archive.createArchive({ "userData.db": await baseDatabaseBytes() })
  };
  await expectItalianError(Engine.analyze(noManifest, right, "both"), /manca il file di descrizione/);

  const schema15 = await makeBackup({
    name: "schema15.jwlibrary",
    manifestPatch: { userDataBackup: { schemaVersion: 15 } }
  });
  await expectItalianError(Engine.analyze(schema15, right, "both"), /Schema 15 non supportato/);

  const schemaText = await makeBackup({
    name: "schema-text.jwlibrary",
    manifestPatch: { userDataBackup: { schemaVersion: "16" } }
  });
  await expectItalianError(Engine.analyze(schemaText, right, "both"), /Schema 16 non supportato/);

  const badHash = await makeBackup({
    name: "bad-hash.jwlibrary",
    hashTransform: () => "0".repeat(64)
  });
  await expectItalianError(Engine.analyze(badHash, right, "both"), /codice di controllo.*non corrisponde/);
});

await test("hash manifest maiuscolo accettato", async () => {
  const upper = await makeBackup({
    name: "upper-hash.jwlibrary",
    hashTransform: (hash) => hash.toUpperCase(),
    sql: `
      UPDATE Note SET Title='Nota A', Content='Testo primo backup';
      UPDATE Bookmark SET Title='Segnalibro A';
      UPDATE InputField SET Value='valore-a';
    `
  });
  const analysis = await Engine.analyze(left, upper, "both");
  assert.equal(analysis.conflicts.length, 0);
});

await test("backup senza hash (formato iPad recente) accettato con avviso se database integro", async () => {
  const noHash = await makeBackup({
    name: "UserdataBackup_2026-12-24_iPad.jwlibrary",
    manifestPatch: { userDataBackup: { hash: undefined } },
    sql: `
      UPDATE Note SET Title='Nota A', Content='Testo primo backup';
      UPDATE Bookmark SET Title='Segnalibro A';
      UPDATE InputField SET Value='valore-a';
    `
  });
  const extracted = await Archive.extract(noHash.buffer);
  assert.equal(extracted.hashVerified, false);
  assert.match(extracted.warnings[0], /non contiene il controllo di integrità/);
  const analysis = await Engine.analyze(noHash, right, "both");
  assert.match(analysis.warnings[0], /Primo backup.*iPad.*non contiene il controllo di integrità/);
  const summary = await Engine.merge(noHash, right, {}, "both");
  assert.match(summary.warnings[0], /non contiene il controllo di integrità/);
  const merged = await Archive.extract(summary.bytes);
  assert.equal(merged.hashVerified, true);
});

await test("hash senza zeri iniziali accettato, hash sbagliato rifiutato", async () => {
  const unpadded = await makeBackup({
    name: "unpadded-hash.jwlibrary",
    hashTransform: (hash) => hash.replace(/(..)/g, (pair) => parseInt(pair, 16).toString(16)),
    sql: `
      UPDATE Note SET Title='Nota A', Content='Testo primo backup';
      UPDATE Bookmark SET Title='Segnalibro A';
      UPDATE InputField SET Value='valore-a';
    `
  });
  const analysis = await Engine.analyze(left, unpadded, "both");
  assert.equal(analysis.conflicts.length, 0);
  assert.deepEqual(analysis.warnings, []);
});

await test("backup senza hash ma database corrotto rifiutato", async () => {
  const corrupt = await makeBackup({
    name: "corrupt-no-hash.jwlibrary",
    manifestPatch: { userDataBackup: { hash: undefined } }
  });
  const extracted = await Archive.extract(corrupt.buffer);
  const broken = new Uint8Array(extracted.database);
  broken.fill(0, 100, 400);
  const files = { "userData.db": broken, "manifest.json": extracted.files["manifest.json"] };
  const brokenBackup = { name: corrupt.name, buffer: await Archive.createArchive(files) };
  await expectItalianError(Engine.analyze(brokenBackup, right, "both"), /danneggiato|non leggibile|incompleto|collegamenti/);
});

await test("hash diverso (backup iPhone vero 2026-12-24): conferma esplicita, mai in silenzio", async () => {
  const mismatch = await makeBackup({
    name: "UserdataBackup_2026-12-24_iPhone.jwlibrary",
    hashTransform: () => "a".repeat(64),
    sql: `
      UPDATE Note SET Title='Nota A', Content='Testo primo backup';
      UPDATE Bookmark SET Title='Segnalibro A';
      UPDATE InputField SET Value='valore-a';
    `
  });
  // Senza conferma: rifiuto con codice dedicato per il pulsante in app.
  const refused = await Engine.analyze(mismatch, right, "both").catch((error) => error);
  assert.equal(refused.code, "hashMismatch");
  assert.match(refused.message, /Primo backup.*iPhone.*codice di controllo.*non corrisponde/);
  // Con conferma esplicita e database integro: analisi e merge con avviso.
  const analysis = await Engine.analyze(mismatch, right, "both", { allowHashMismatch: true });
  assert.match(analysis.warnings[0], /Hai confermato di usare questo backup/);
  const summary = await Engine.merge(mismatch, right, {}, "both", { allowHashMismatch: true });
  assert.match(summary.warnings[0], /Hai confermato/);
  const merged = await Archive.extract(summary.bytes);
  assert.equal(merged.hashVerified, true);
});

await test("hash diverso e database corrotto: rifiutato anche con conferma", async () => {
  const mismatch = await makeBackup({
    name: "mismatch-corrupt.jwlibrary",
    hashTransform: () => "b".repeat(64)
  });
  const extracted = await Archive.extract(mismatch.buffer, { allowHashMismatch: true });
  const broken = new Uint8Array(extracted.database);
  broken.fill(0, 100, 400);
  const brokenBackup = {
    name: mismatch.name,
    buffer: await Archive.createArchive({ "userData.db": broken, "manifest.json": extracted.files["manifest.json"] })
  };
  await expectItalianError(
    Engine.analyze(brokenBackup, right, "both", { allowHashMismatch: true }),
    /danneggiato|non leggibile|incompleto|collegamenti/
  );
});

await test("modale conflitti iPhone: 1 segnalibro, avvisi hash, velo ancorato alla viewport", async () => {
  // Same shape as Andrea's 2026-12-24 screenshot: both backups confirmed
  // despite a different hash, exactly one bookmark collision.
  const sameExceptBookmark = `
    UPDATE Note SET Title='Nota A', Content='Testo primo backup';
    UPDATE InputField SET Value='valore-a';
  `;
  const leftMismatch = await makeBackup({
    name: "UserdataBackup_2026-12-24_iPhone.jwlibrary",
    hashTransform: () => "a".repeat(64),
    sql: sameExceptBookmark + "UPDATE Bookmark SET Title='Segnalibro A';"
  });
  const rightMismatch = await makeBackup({
    name: "UserdataBackup_2026-12-24_iPad.jwlibrary",
    hashTransform: () => "b".repeat(64),
    sql: sameExceptBookmark + "UPDATE Bookmark SET Title='Segnalibro B';"
  });
  const analysis = await Engine.analyze(leftMismatch, rightMismatch, "both", { allowHashMismatch: true });
  assert.equal(analysis.conflicts.length, 1);
  assert.equal(analysis.conflicts[0].kind, "bookmark");
  assert.equal(analysis.warnings.length, 2);

  const app = fs.readFileSync(path.join(docsDir, "js/app.js"), "utf8");
  const styles = fs.readFileSync(path.join(docsDir, "styles.css"), "utf8");
  // Root cause of the blocked screen: a transform kept on the tall .app
  // container becomes the containing block for the fixed overlay, so the
  // sheet lands at the bottom of the whole page and only the veil shows.
  const appBlock = styles.match(/\.app \{([\s\S]*?)\n\}/)[1].replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(appBlock, /transform/);
  const riseIn = styles.match(/@keyframes rise-in \{([\s\S]*?)\n\}/)[1];
  assert.doesNotMatch(riseIn, /transform/);
  // Overlay pinned to the viewport, sheet centered with its own scroll area
  // and always-visible head/actions.
  assert.match(styles, /\.overlay \{[^}]*position: fixed;[^}]*inset: 0;[^}]*height: 100dvh;[^}]*place-items: center;/);
  assert.match(styles, /\.sheet \{[^}]*max-height: calc\(100dvh/);
  assert.match(styles, /\.sheet-body \{[^}]*overflow-y: auto;[^}]*-webkit-overflow-scrolling: touch;/);
  assert.match(styles, /\.sheet-head, \.sheet-actions \{ flex: 0 0 auto; \}/);
  assert.match(app, /class="sheet-head"/);
  assert.match(app, /class="sheet-body"/);
  assert.match(app, /class="actions sheet-actions"/);
  // No residual veil/lock when there is no conflict to show, and the
  // singular grammar Andrea saw wrong in the screenshot.
  assert.match(app, /document\.body\.classList\.toggle\("modal-open", Boolean\(sheetHtml\)\)/);
  assert.match(app, /state\.resolverOpen = false;\s+state\.bulkOpen = false;/);
  assert.match(app, /unresolved === 1 \? " conflitto" : " conflitti"/);
  assert.match(app, /"Manca 1 scelta"/);
});

await test("tutti i tipi di conflitto insieme e risoluzione completa", async () => {
  const allKinds = await makeBackup({
    name: "all-kinds.jwlibrary",
    date: "2026-08-17T10:00:00Z",
    sql: `
      UPDATE UserMark SET ColorIndex=4, Version=2;
      UPDATE BlockRange SET EndToken=12;
      UPDATE Note SET Title='Nota B', Content='Testo secondo backup';
      UPDATE Bookmark SET Title='Segnalibro B';
      UPDATE InputField SET Value='valore-b';
    `
  });
  const analysis = await Engine.analyze(left, allKinds, "both");
  assert.deepEqual(
    analysis.conflicts.map((item) => item.kind).sort(),
    ["bookmark", "inputField", "marking", "note"]
  );
  const resolutions = Object.fromEntries(analysis.conflicts.map((item) => [
    item.id,
    item.kind === "note" ? "both" : item.recommended
  ]));
  const summary = await Engine.merge(left, allKinds, resolutions, "both");
  assert.equal(summary.bookmarkConflicts, 1);
  assert.equal(summary.markingConflicts, 1);
  assert.equal(summary.noteConflicts, 1);
  assert.equal(summary.inputFieldConflicts, 1);
  const extracted = await Archive.extract(summary.bytes);
  assert.equal(extracted.hashVerified, true);
});

await test("elenco salvati: metadati senza caricare tutte le copie in memoria", async () => {
  vm.runInThisContext(fs.readFileSync(path.join(docsDir, "js/storage.js"), "utf8"), { filename: "storage.js" });
  const storage = globalThis.BackupUniteStorage;
  const big = new Uint8Array(20 * 1024 * 1024);
  const meta = storage.metadataOf({
    id: "x", name: "copia.jwlibrary", modified: 1, size: big.byteLength, bytes: big
  });
  assert.equal(meta.hasBytes, true);
  assert.equal(meta.size, big.byteLength);
  assert.equal("bytes" in meta, false);
  const source = fs.readFileSync(path.join(docsDir, "js/storage.js"), "utf8");
  assert.match(source, /openCursor\(\)/);
  assert.doesNotMatch(source, /store\.getAll\(\)/);
  assert.match(source, /function rename\(id, name\)/);
  const app = fs.readFileSync(path.join(docsDir, "js/app.js"), "utf8");
  assert.match(app, /BackupUniteStorage\.get\(meta\.id\)/);
  assert.match(app, /BackupUniteStorage\.rename\(item\.id/);
  assert.doesNotMatch(app, /BackupUniteStorage\.save\(renamed\)/);
});

await test("backup grandi: analisi e unione con file multimediali pesanti", async () => {
  const chunk = new Uint8Array(1024 * 1024);
  for (let i = 0; i < chunk.length; i += 1) chunk[i] = (i * 31) % 251;
  const asset = new Uint8Array(10 * 1024 * 1024);
  for (let offset = 0; offset < asset.length; offset += chunk.length) asset.set(chunk, offset);
  const same = `
    UPDATE Note SET Title='Nota A', Content='Testo primo backup';
    UPDATE Bookmark SET Title='Segnalibro A';
    UPDATE InputField SET Value='valore-a';
  `;
  const bigLeft = await makeBackup({ name: "big-left.jwlibrary", sql: same, assets: { "media/big-left.bin": asset } });
  const bigRight = await makeBackup({ name: "big-right.jwlibrary", sql: same, assets: { "media/big-right.bin": asset } });
  const started = Date.now();
  const analysis = await Engine.analyze(bigLeft, bigRight, "both");
  assert.equal(analysis.conflicts.length, 0);
  const summary = await Engine.merge(bigLeft, bigRight, {}, "both");
  assert.ok(Date.now() - started < 30000, "analisi+unione grandi troppo lente");
  const extracted = await Archive.extract(summary.bytes);
  assert.equal(extracted.hashVerified, true);
  assert.equal(extracted.files["media/big-left.bin"].byteLength, asset.byteLength);
  assert.equal(extracted.files["media/big-right.bin"].byteLength, asset.byteLength);
});

await test("percorsi interni non sicuri rifiutati", async () => {
  const traversalDb = await makeBackup({
    name: "traversal.jwlibrary",
    databaseName: "../userData.db"
  }).catch((error) => error);
  // createArchive itself refuses unsafe names before a file can even be built.
  assert.match(traversalDb.message, /non sicuro/);

  const zip = new JSZip();
  const database = await baseDatabaseBytes();
  zip.file("userData.db", database);
  zip.file("manifest.json", JSON.stringify({
    version: 1,
    name: "evil.jwlibrary",
    type: 0,
    userDataBackup: {
      lastModifiedDate: "2026-08-01T10:00:00Z",
      hash: await Archive.sha256Hex(database),
      schemaVersion: 16,
      deviceName: "Test",
      databaseName: "userData.db"
    },
    creationDate: "2026-08-01T10:00:00Z"
  }));
  zip.file("/evil.txt", "evil");
  const evil = { name: "evil.jwlibrary", buffer: await zip.generateAsync({ type: "uint8array" }) };
  await expectItalianError(Engine.analyze(evil, right, "both"), /percorso file non sicuro/);

  const traversalManifest = await makeBackup({
    name: "traversal-manifest.jwlibrary",
    manifestPatch: { userDataBackup: { databaseName: "../userData.db" } }
  });
  await expectItalianError(Engine.analyze(traversalManifest, right, "both"), /nome del database interno non è sicuro/);
});

await test("struttura web, tema, PWA, header e storage compatibile", async () => {
  const index = fs.readFileSync(path.join(docsDir, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(docsDir, "js/app.js"), "utf8");
  const styles = fs.readFileSync(path.join(docsDir, "styles.css"), "utf8");
  const storage = fs.readFileSync(path.join(docsDir, "js/storage.js"), "utf8");
  const sw = fs.readFileSync(path.join(docsDir, "sw.js"), "utf8");
  const manifest = JSON.parse(fs.readFileSync(path.join(docsDir, "manifest.json"), "utf8"));
  const vercel = JSON.parse(fs.readFileSync(path.join(rootDir, "vercel.json"), "utf8"));
  const packageJson = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));

  assert.match(index, /lang="it"/);
  assert.match(index, /viewport-fit=cover/);
  assert.doesNotMatch(index, /<input[^>]*accept=/);
  assert.doesNotMatch(styles, /fonts\.googleapis|@import/);
  assert.match(styles, /html\[data-theme="dark"\]/);
  assert.match(styles, /prefers-reduced-motion/);
  assert.match(styles, /min-height: 44px/);
  assert.match(app, /Automatico/);
  assert.match(app, /Nuova unione/);
  assert.doesNotMatch(app, /Nuovo merge|motore di merge|Download avviato/);
  assert.match(app, /files\.left\.buffer\.buffer, files\.right\.buffer\.buffer/);
  assert.match(app, /event\.key !== "Tab"/);
  assert.match(app, /state\.warnings = \[\];/);
  assert.match(styles, /\.choice-head > span:first-child \{ min-width: 0; \}/);
  assert.match(styles, /\.error-box button \{ display: block; width: 100%;/);
  assert.match(app, /delete-saved/);
  assert.match(app, /toggle-saved/);
  assert.match(app, /swap-files/);
  assert.match(storage, /const DB_NAME = "backup-unite"/);
  assert.match(storage, /const STORE = "merged"/);
  assert.match(storage, /indexedDB\.open\(DB_NAME, 1\)/);
  assert.equal(manifest.lang, "it");
  assert.ok(manifest.icons.length >= 3);
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(docsDir, icon.src)), icon.src);
  }
  const csp = vercel.headers.flatMap((entry) => entry.headers)
    .find((header) => header.key === "Content-Security-Policy").value;
  assert.match(csp, /worker-src 'self'/);
  assert.match(csp, /wasm-unsafe-eval/);
  assert.doesNotMatch(JSON.stringify(vercel), /immutable/);
  const version = app.match(/APP_VERSION = "([^"]+)"/)[1];
  assert.ok(sw.includes("backup-unite-" + version));
  assert.equal(packageJson.version, "1.5.0");
  const shellBlock = sw.match(/const APP_SHELL = \[([\s\S]*?)\];/)[1];
  for (const match of shellBlock.matchAll(/"\.\/([^"]*)"/g)) {
    const relative = match[1] || "index.html";
    assert.ok(fs.existsSync(path.join(docsDir, relative)), relative);
  }
});

console.log(`\n${passed} test superati`);
