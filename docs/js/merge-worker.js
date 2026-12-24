importScripts("../vendor/sql-wasm.js", "../vendor/jszip.min.js", "./sqlite.js", "./archive.js", "./merge-engine.js");

let sqlReady = null;

async function ensureSql() {
  if (!sqlReady) {
    sqlReady = initSqlJs({
      locateFile: function (file) {
        return "../vendor/" + file;
      }
    }).then(function (SQLModule) {
      self.SQL = SQLModule;
      return SQLModule;
    }).catch(function (error) {
      // Do not cache a failed start forever: the next tap must be able to retry.
      sqlReady = null;
      throw new Error("Il motore di unione non si è avviato. Controlla la connessione, ricarica la pagina e riprova.");
    });
  }
  return sqlReady;
}

self.onmessage = async function (event) {
  const data = event.data || {};
  try {
    if (!data.left || !data.right || !data.left.buffer || !data.right.buffer) {
      throw new Error("Scegli due backup .jwlibrary e riprova.");
    }
    await ensureSql();
    if (data.type === "analyze") {
      const analysis = await BackupUniteEngine.analyze(data.left, data.right, data.highlightMode, { allowHashMismatch: data.allowHashMismatch === true });
      self.postMessage({ id: data.id, ok: true, analysis: analysis });
    } else if (data.type === "merge") {
      const summary = await BackupUniteEngine.merge(data.left, data.right, data.resolutions, data.highlightMode, { allowHashMismatch: data.allowHashMismatch === true });
      const transfer = summary && summary.bytes && summary.bytes.buffer ? [summary.bytes.buffer] : [];
      self.postMessage({ id: data.id, ok: true, summary: summary }, transfer);
    } else {
      throw new Error("Operazione non riconosciuta. Ricarica la pagina e riprova.");
    }
  } catch (error) {
    self.postMessage({
      id: data.id,
      ok: false,
      error: error && error.message ? error.message : "Operazione non riuscita. Riprova.",
      code: error && error.code ? error.code : ""
    });
  }
};
