(function () {
  "use strict";
  const out = document.getElementById("out");
  const worker = new Worker("js/merge-worker.js");
  let left = null;
  let right = null;

  function fail(message) {
    out.textContent = "ERRORE: " + message;
    document.body.setAttribute("data-self-test", "error");
  }

  function load(name) {
    return fetch("fixtures/" + name).then(function (res) {
      if (!res.ok) throw new Error("Fixture " + name + " non trovata (" + res.status + ").");
      return res.arrayBuffer();
    }).then(function (buf) {
      return { name: name, buffer: new Uint8Array(buf) };
    });
  }

  worker.onerror = function () {
    fail("Il motore di merge non si è avviato.");
  };
  worker.onmessage = function (event) {
    const data = event.data || {};
    if (!data.ok) {
      fail(data.error || "Operazione non riuscita.");
      return;
    }
    if (data.analysis) {
      const resolutions = {};
      data.analysis.conflicts.forEach(function (item) {
        resolutions[item.id] = item.kind === "note" ? "both" : "right";
      });
      out.textContent = "Analisi ok, conflitti: " + data.analysis.conflicts.length + "\n" +
        JSON.stringify(data.analysis.conflicts.map(function (c) { return c.kind + " " + c.id; }), null, 2);
      worker.postMessage({
        id: 2,
        type: "merge",
        left: left,
        right: right,
        resolutions: resolutions,
        highlightMode: "both"
      });
      return;
    }
    if (data.summary) {
      document.body.setAttribute("data-self-test", "ok");
      out.textContent = JSON.stringify({
        status: "ok",
        notes: data.summary.notes,
        highlights: data.summary.highlights,
        bookmarks: data.summary.bookmarks,
        tags: data.summary.tags,
        inputFields: data.summary.inputFields,
        playlists: data.summary.playlists,
        playlistItems: data.summary.playlistItems,
        media: data.summary.media,
        filename: data.summary.filename,
        bytes: data.summary.bytes.byteLength,
        bookmarkConflicts: data.summary.bookmarkConflicts,
        markingConflicts: data.summary.markingConflicts,
        noteConflicts: data.summary.noteConflicts,
        inputFieldConflicts: data.summary.inputFieldConflicts
      }, null, 2);
    }
  };

  Promise.all([load("left.jwlibrary"), load("right.jwlibrary")]).then(function (files) {
    left = files[0];
    right = files[1];
    worker.postMessage({ id: 1, type: "analyze", left: left, right: right, highlightMode: "both" });
  }).catch(function (error) {
    fail(error && error.message ? error.message : String(error));
  });
})();
