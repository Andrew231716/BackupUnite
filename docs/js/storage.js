(function (root) {
  "use strict";

  // Same database, store and version as before: existing merged backups stay readable.
  const DB_NAME = "backup-unite";
  const STORE = "merged";

  function storageError(error) {
    const name = error && error.name;
    let message = "Non riesco ad accedere ai backup conservati in questo browser. Chiudi le altre schede di Backup Unite e riprova.";
    if (name === "QuotaExceededError") {
      message = "Lo spazio del browser per i backup uniti è pieno. Scarica i backup che ti servono, elimina qualche copia dall’elenco e riprova.";
    } else if (name === "InvalidStateError" || name === "VersionError") {
      message = "L’archivio dei backup nel browser non è disponibile in questa versione. Non rimuovere l’app: chiudila e riaprila, poi riprova.";
    } else if (name === "AbortError") {
      message = "Salvataggio interrotto. Riprova; se il problema continua, scarica subito il backup creato.";
    }
    const friendly = new Error(message);
    friendly.code = "storage";
    friendly.causeName = name || "";
    return friendly;
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!root.indexedDB) {
        reject(storageError({ name: "InvalidStateError" }));
        return;
      }
      let request;
      try {
        request = indexedDB.open(DB_NAME, 1);
      } catch (error) {
        reject(storageError(error));
        return;
      }
      request.onupgradeneeded = function () {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: "id" });
        }
      };
      request.onsuccess = function () {
        const db = request.result;
        db.onversionchange = function () { db.close(); };
        resolve(db);
      };
      request.onerror = function () { reject(storageError(request.error)); };
      request.onblocked = function () {
        reject(new Error("L’archivio dei backup è occupato da un’altra scheda di Backup Unite. Chiudi le altre schede e riprova."));
      };
    });
  }

  async function withStore(mode, fn) {
    const db = await openDb();
    return new Promise(function (resolve, reject) {
      let settled = false;
      let result;
      let tx;
      function fail(error) {
        if (settled) return;
        settled = true;
        try { db.close(); } catch (ignored) {}
        reject(error && error.code === "storage" ? error : storageError(error));
      }
      try {
        tx = db.transaction(STORE, mode);
      } catch (error) {
        fail(error);
        return;
      }
      tx.oncomplete = function () {
        if (settled) return;
        settled = true;
        db.close();
        resolve(result);
      };
      tx.onerror = function () { fail(tx.error); };
      tx.onabort = function () { fail(tx.error || { name: "AbortError" }); };
      try {
        Promise.resolve(fn(tx.objectStore(STORE))).then(function (value) {
          result = value;
        }).catch(fail);
      } catch (error) {
        fail(error);
      }
    });
  }

  function requestPromise(request) {
    return new Promise(function (resolve, reject) {
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(storageError(request.error)); };
    });
  }

  function list() {
    return withStore("readonly", function (store) {
      return requestPromise(store.getAll()).then(function (items) {
        return (items || []).slice().sort(function (a, b) {
          return (Number(b && b.modified) || 0) - (Number(a && a.modified) || 0);
        });
      });
    });
  }

  function save(record) {
    return withStore("readwrite", function (store) {
      return requestPromise(store.put(record)).then(function () { return record; });
    });
  }

  function remove(id) {
    return withStore("readwrite", function (store) {
      return requestPromise(store.delete(id));
    });
  }

  function formatSize(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value < 0) return "dimensione sconosciuta";
    if (value < 1024) return Math.round(value) + " byte";
    if (value < 1024 * 1024) return (value / 1024).toFixed(1).replace(".", ",") + " KB";
    return (value / (1024 * 1024)).toFixed(1).replace(".", ",") + " MB";
  }

  root.BackupUniteStorage = {
    list: list,
    save: save,
    remove: remove,
    formatSize: formatSize
  };
})(typeof self !== "undefined" ? self : window);
