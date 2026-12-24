(function (root) {
  "use strict";

  const DATABASE_NAME = "userData.db";
  const MANIFEST_NAME = "manifest.json";
  const MAX_ENTRIES = 20000;
  const MAX_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024;

  function archiveError(message) {
    const error = new Error(message);
    error.code = "invalidArchive";
    return error;
  }

  function hexFromBuffer(buffer, pad) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    let out = "";
    for (let i = 0; i < bytes.length; i += 1) {
      const part = bytes[i].toString(16);
      out += pad ? part.padStart(2, "0") : part;
    }
    return out;
  }

  async function sha256Bytes(data) {
    if (!root.crypto || !root.crypto.subtle) {
      throw archiveError("Questo browser non può verificare il backup in modo sicuro. Aprilo da un indirizzo HTTPS aggiornato e riprova.");
    }
    return new Uint8Array(await root.crypto.subtle.digest("SHA-256", data));
  }

  async function sha256Hex(data) {
    return hexFromBuffer(await sha256Bytes(data), true);
  }

  async function jwMediaHash(data) {
    return hexFromBuffer(await sha256Bytes(data), false);
  }

  function parseDate(value) {
    if (!value) return new Date(-8640000000000000);
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
    return new Date(-8640000000000000);
  }

  function isoNow() {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function outputStamp(date) {
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
      "_" + pad(date.getHours()) + "-" + pad(date.getMinutes()) + "-" + pad(date.getSeconds());
  }

  function isSafeArchivePath(name) {
    if (!name || typeof name !== "string") return false;
    if (name.indexOf("\\") !== -1 || name.indexOf("\0") !== -1) return false;
    if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) return false;
    return name.split("/").every(function (part) {
      return part !== "" && part !== "." && part !== "..";
    });
  }

  function isIgnoredEntry(name) {
    return name === ".DS_Store" || name.startsWith("__MACOSX/") || name.endsWith("/.DS_Store");
  }

  async function extract(buffer, options) {
    if (!buffer || !buffer.byteLength) {
      throw archiveError("Il file è vuoto. Scegli un backup .jwlibrary valido e riprova.");
    }
    let zip;
    try {
      zip = await JSZip.loadAsync(buffer);
    } catch (error) {
      throw archiveError("Il file non è un backup .jwlibrary leggibile. Controlla di aver scelto il file giusto e riprova.");
    }

    const entries = Object.keys(zip.files).filter(function (name) {
      return !zip.files[name].dir && !isIgnoredEntry(name);
    });
    if (!entries.length) throw archiveError("Il backup è vuoto. Scegli un altro file .jwlibrary e riprova.");
    if (entries.length > MAX_ENTRIES) {
      throw archiveError("Il backup contiene troppi file e non può essere unito in sicurezza in questo browser.");
    }

    const seen = {};
    let declaredSize = 0;
    entries.forEach(function (name) {
      if (!isSafeArchivePath(name)) {
        throw archiveError("Il backup contiene un percorso file non sicuro e non può essere aperto.");
      }
      if (seen[name]) throw archiveError("Il backup contiene file duplicati e non può essere aperto in sicurezza.");
      seen[name] = true;
      const entry = zip.files[name];
      const size = entry && entry._data && Number(entry._data.uncompressedSize);
      if (Number.isFinite(size) && size > 0) declaredSize += size;
    });
    if (declaredSize > MAX_UNCOMPRESSED_BYTES) {
      throw archiveError("Il backup è troppo grande per essere unito in sicurezza in questo browser.");
    }

    const files = {};
    let actualSize = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const name = entries[i];
      try {
        files[name] = await zip.files[name].async("uint8array");
      } catch (error) {
        throw archiveError("Una parte del backup è danneggiata e non può essere letta. Scegli di nuovo il file e riprova.");
      }
      actualSize += files[name].byteLength;
      if (actualSize > MAX_UNCOMPRESSED_BYTES) {
        throw archiveError("Il backup è troppo grande per essere unito in sicurezza in questo browser.");
      }
    }

    const manifestEntry = files[MANIFEST_NAME];
    if (!manifestEntry) throw archiveError("Backup non valido: manca il file di descrizione interno (manifest.json).");
    let manifest;
    try {
      manifest = JSON.parse(new TextDecoder().decode(manifestEntry));
    } catch (error) {
      throw archiveError("Backup non valido: il file di descrizione interno non è leggibile.");
    }
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
        !manifest.userDataBackup || typeof manifest.userDataBackup !== "object" ||
        Array.isArray(manifest.userDataBackup)) {
      throw archiveError("Backup non valido: il file di descrizione interno è incompleto.");
    }

    const backup = manifest.userDataBackup;
    if (typeof backup.schemaVersion !== "number" || backup.schemaVersion !== 16) {
      const shown = backup.schemaVersion == null ? "sconosciuto" : String(backup.schemaVersion);
      const error = new Error("Schema " + shown + " non supportato; serve lo schema 16.");
      error.code = "unsupportedSchema";
      throw error;
    }

    const storedDatabaseName = backup.databaseName || DATABASE_NAME;
    if (typeof storedDatabaseName !== "string" || !isSafeArchivePath(storedDatabaseName) ||
        storedDatabaseName.indexOf("/") !== -1) {
      throw archiveError("Backup non valido: il nome del database interno non è sicuro.");
    }
    const database = files[storedDatabaseName];
    if (!database || !database.byteLength) {
      throw archiveError("Backup non valido: manca il database interno.");
    }

    // Alcuni backup JW Library recenti (visti da iPad) non scrivono
    // userDataBackup.hash, oppure lo scrivono senza gli zeri iniziali di
    // ogni byte, come già avviene per gli hash dei file multimediali.
    // Se manca, non rifiutiamo un backup vero: sarà il controllo completo
    // del database (integrità SQLite, collegamenti, schema 16) a decidere,
    // e l'utente vede un avviso chiaro.
    // Backup vero iPhone 2026-12-24: hash presente ma diverso dallo
    // SHA-256 del database interno, con zip (CRC) e database integri e
    // hash multimediali tutti corrispondenti: JW Library ha scritto
    // l'hash di una copia precedente del database. Perciò un hash diverso
    // non è più un rifiuto definitivo, ma non viene mai accettato in
    // silenzio: serve la conferma esplicita dell'utente
    // (options.allowHashMismatch) e restano obbligatori i controlli
    // completi del database prima dell’unione.
    const warnings = [];
    let hashVerified = false;
    const expectedHash = typeof backup.hash === "string" ? backup.hash.trim().toLowerCase() : "";
    if (/^[0-9a-f]+$/.test(expectedHash)) {
      const actualHash = await sha256Hex(database);
      const actualHashUnpadded = await jwMediaHash(database);
      if (actualHash !== expectedHash && actualHashUnpadded !== expectedHash) {
        if (!options || options.allowHashMismatch !== true) {
          const mismatch = archiveError("Il codice di controllo scritto da JW Library non corrisponde al database interno. " +
            "Può succedere con backup veri appena creati, ma anche se il file è stato modificato. " +
            "Se hai appena creato tu questo backup in JW Library, puoi usarlo comunque: il database verrà controllato per intero prima dell’unione.");
          mismatch.code = "hashMismatch";
          throw mismatch;
        }
        warnings.push("Hai confermato di usare questo backup anche se il codice di controllo di JW Library non corrisponde. " +
          "Il database interno ha superato i controlli completi; tieni comunque una copia dell'originale.");
      } else {
        hashVerified = true;
      }
    } else {
      warnings.push("Questo backup non contiene il controllo di integrità scritto da JW Library. " +
        "Lo accetto solo perché il database interno supera i controlli completi; tieni comunque una copia dell'originale.");
    }

    const assetNames = Object.keys(files).filter(function (name) {
      return name !== MANIFEST_NAME && name !== storedDatabaseName;
    }).sort();
    return {
      files: files,
      database: database,
      databaseName: storedDatabaseName,
      manifest: manifest,
      assetNames: assetNames,
      hashVerified: hashVerified,
      warnings: warnings
    };
  }

  async function writeManifest(source, outputName, databaseBytes) {
    const now = isoNow();
    const manifest = {
      version: source && typeof source.version === "number" ? source.version : 1,
      name: outputName,
      type: source && typeof source.type === "number" ? source.type : 0,
      userDataBackup: {
        lastModifiedDate: now,
        hash: await sha256Hex(databaseBytes),
        schemaVersion: 16,
        deviceName: "Backup Unite",
        databaseName: DATABASE_NAME
      },
      creationDate: now
    };
    return new TextEncoder().encode(JSON.stringify(manifest));
  }

  async function createArchive(files) {
    const zip = new JSZip();
    const preferred = [DATABASE_NAME, MANIFEST_NAME];
    const names = Object.keys(files).sort(function (a, b) {
      const ai = preferred.indexOf(a);
      const bi = preferred.indexOf(b);
      if (ai !== -1 || bi !== -1) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
      return a.localeCompare(b);
    });
    names.forEach(function (name) {
      if (!isSafeArchivePath(name)) throw archiveError("Nome file interno non sicuro: impossibile creare il backup.");
      zip.file(name, files[name]);
    });
    return zip.generateAsync({
      type: "uint8array",
      compression: "DEFLATE",
      compressionOptions: { level: 6 }
    });
  }

  root.BackupUniteArchive = {
    DATABASE_NAME: DATABASE_NAME,
    MANIFEST_NAME: MANIFEST_NAME,
    sha256Hex: sha256Hex,
    jwMediaHash: jwMediaHash,
    parseDate: parseDate,
    isoNow: isoNow,
    outputStamp: outputStamp,
    isSafeArchivePath: isSafeArchivePath,
    extract: extract,
    writeManifest: writeManifest,
    createArchive: createArchive
  };
})(typeof self !== "undefined" ? self : window);
