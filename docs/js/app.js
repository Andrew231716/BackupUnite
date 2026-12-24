const APP_VERSION = "2026-12-24c";
const THEME_KEY = "backup-unite-theme-v1";

const KIND_META = {
  bookmark: { title: "Segnalibri", singular: "Conflitto segnalibro" },
  marking: { title: "Evidenziazioni", singular: "Conflitto evidenziazione" },
  note: { title: "Note", singular: "Conflitto nota" },
  inputField: { title: "Campi compilati", singular: "Conflitto campo compilato" }
};

const HIGHLIGHT_COPY = {
  both: "Unisce le sottolineature dei due backup e ti mostra le eventuali collisioni.",
  leftOnly: "Usa soltanto le sottolineature del primo backup selezionato.",
  rightOnly: "Usa soltanto le sottolineature del secondo backup selezionato."
};

const HIGHLIGHT_OPTIONS = [
  { mode: "both", kicker: "Consigliato", title: "Entrambi i backup", copy: HIGHLIGHT_COPY.both },
  { mode: "leftOnly", kicker: "Solo 1°", title: "Primo backup", copy: HIGHLIGHT_COPY.leftOnly },
  { mode: "rightOnly", kicker: "Solo 2°", title: "Secondo backup", copy: HIGHLIGHT_COPY.rightOnly }
];

const THEME_OPTIONS = [
  { mode: "auto", label: "Automatico" },
  { mode: "light", label: "Chiaro" },
  { mode: "dark", label: "Scuro" }
];

function storedTheme() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return THEME_OPTIONS.some(function (item) { return item.mode === value; }) ? value : "auto";
  } catch (error) {
    return "auto";
  }
}

const state = {
  files: [],
  highlightMode: "both",
  theme: storedTheme(),
  busy: false,
  status: "",
  analysis: null,
  resolutions: {},
  summary: null,
  error: "",
  warnings: [],
  selectionMessage: "",
  storageMessage: "",
  downloadMessage: "",
  saved: [],
  savedLoading: true,
  showAllSaved: false,
  resolverOpen: false,
  resolverIndex: 0,
  bulkOpen: false,
  updateAvailable: false,
  hashMismatchPending: false,
  allowHashMismatch: false
};

let worker = null;
let requestId = 0;
const pending = new Map();
let lastResolverFocus = null;

function failAllPending(message) {
  const error = new Error(message);
  pending.forEach(function (deferred) { deferred.reject(error); });
  pending.clear();
  if (worker) {
    try { worker.terminate(); } catch (ignored) {}
    worker = null;
  }
}

function callWorker(payload, transfer) {
  if (!worker) {
    try {
      worker = new Worker("js/merge-worker.js");
    } catch (error) {
      return Promise.reject(new Error("Il motore di unione non è disponibile in questo browser. Ricarica la pagina e riprova."));
    }
    worker.onmessage = function (event) {
      const message = event.data || {};
      const deferred = pending.get(message.id);
      if (!deferred) return;
      pending.delete(message.id);
      if (message.ok) deferred.resolve(message);
      else {
        const workerError = new Error(message.error || "Operazione non riuscita. Riprova.");
        workerError.code = message.code || "";
        deferred.reject(workerError);
      }
    };
    worker.onerror = function () {
      failAllPending("Il motore di unione si è interrotto. Tocca di nuovo il pulsante per riprovare; i backup originali non sono stati modificati.");
    };
    worker.onmessageerror = function () {
      failAllPending("Il motore di unione ha restituito una risposta non leggibile. Tocca di nuovo il pulsante per riprovare.");
    };
  }
  const id = ++requestId;
  return new Promise(function (resolve, reject) {
    pending.set(id, { resolve: resolve, reject: reject });
    try {
      worker.postMessage(Object.assign({ id: id }, payload), transfer || []);
    } catch (error) {
      pending.delete(id);
      reject(new Error("Non riesco a inviare i backup al motore di unione. Ricarica la pagina e riprova."));
    }
  });
}

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDate(ms) {
  const date = new Date(Number(ms));
  if (Number.isNaN(date.getTime())) return "data sconosciuta";
  return date.toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short" });
}

function newRecordId() {
  if (window.crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return "backup-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
}

function applyTheme() {
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolved = state.theme === "dark" || (state.theme === "auto" && prefersDark) ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", resolved);
  document.documentElement.setAttribute("data-theme-choice", state.theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", resolved === "dark" ? "#0b1d33" : "#1f6fd4");
}

async function refreshSaved() {
  state.saved = await BackupUniteStorage.list();
  state.savedLoading = false;
}

function isJwLibraryName(name) {
  return /\.jwlibrary$/i.test(name || "");
}

function savedBytes(item) {
  if (!item || !item.bytes) return null;
  if (item.bytes instanceof Uint8Array) return item.bytes;
  if (item.bytes instanceof ArrayBuffer) return new Uint8Array(item.bytes);
  if (ArrayBuffer.isView(item.bytes)) {
    return new Uint8Array(item.bytes.buffer, item.bytes.byteOffset, item.bytes.byteLength);
  }
  return null;
}

function selectedNames() {
  if (!state.files.length) {
    return '<div class="file-box">Nessun backup selezionato<br><span class="caption">Puoi sceglierli insieme oppure uno alla volta.</span></div>';
  }
  return '<div class="file-box">' + state.files.map(function (file, index) {
    return '<div class="file-item">' +
      '<strong aria-hidden="true">' + (index + 1) + "</strong>" +
      '<span class="file-name" title="' + escapeHtml(file.name) + '">' + escapeHtml(file.name) +
        '<span class="caption file-size">' + BackupUniteStorage.formatSize(file.size) + "</span></span>" +
      '<span class="ok" aria-label="selezionato">✓</span>' +
      '<button type="button" class="secondary compact" data-action="remove-file" data-index="' + index + '" ' +
        (state.busy ? "disabled" : "") + ' aria-label="Rimuovi ' + escapeHtml(file.name) + '">Rimuovi</button>' +
    "</div>";
  }).join("") + "</div>";
}

function pickButtonLabel() {
  if (!state.files.length) return "Scegli i backup";
  if (state.files.length === 1) return "Aggiungi il secondo backup";
  return "Cambia selezione";
}

function primaryLabel() {
  if (!state.analysis) return "Analizza conflitti";
  const unresolved = state.analysis.conflicts.filter(function (item) { return !state.resolutions[item.id]; }).length;
  if (unresolved > 0) return "Risolvi " + unresolved + (unresolved === 1 ? " conflitto" : " conflitti");
  return "Crea e verifica il backup";
}

function conflictSummary() {
  if (!state.analysis || !state.analysis.conflicts.length) return "";
  const grouped = {};
  state.analysis.conflicts.forEach(function (item) {
    grouped[item.kind] = (grouped[item.kind] || 0) + 1;
  });
  const unresolved = state.analysis.conflicts.filter(function (item) { return !state.resolutions[item.id]; }).length;
  const rows = Object.keys(KIND_META).map(function (kind) {
    if (!grouped[kind]) return "";
    return '<div class="row space"><span>' + KIND_META[kind].title + '</span><strong>' + grouped[kind] + "</strong></div>";
  }).join("");
  return (
    '<section class="panel" aria-labelledby="conflicts-title">' +
      '<h2 id="conflicts-title">Collisioni trovate <span>' + state.analysis.conflicts.length + "</span></h2>" +
      rows +
      '<p class="' + (unresolved ? "error" : "ok-line") + '">' +
        (unresolved ? (unresolved === 1 ? "Manca 1 scelta" : "Mancano " + unresolved + " scelte") : "Tutte le scelte sono state confermate") +
      "</p>" +
      '<button type="button" class="secondary full" data-action="open-resolver" ' + (state.busy ? "disabled" : "") + ">" +
        (unresolved ? "Scegli cosa conservare" : "Rivedi le scelte") + "</button>" +
    "</section>"
  );
}

function resultCard() {
  const summary = state.summary;
  if (!summary) return "";
  const resolved = summary.bookmarkConflicts + summary.markingConflicts + summary.noteConflicts + summary.inputFieldConflicts;
  return (
    '<section class="panel" aria-labelledby="result-title">' +
      '<h2 id="result-title">Backup verificato <span>controllato</span></h2>' +
      '<p class="ok-line">Pronto per il ripristino in JW Library</p>' +
      '<div class="grid">' +
        stat("Note", summary.notes) +
        stat("Evidenziazioni", summary.highlights) +
        stat("Segnalibri", summary.bookmarks) +
        stat("Playlist", summary.playlists) +
        stat("Elementi playlist", summary.playlistItems) +
        stat("Media", summary.media) +
      "</div>" +
      '<p class="caption">Controllo interno superato · nessun collegamento rotto · media e miniature presenti</p>' +
      '<p class="caption">Sottolineature: ' + escapeHtml(highlightTitle(state.highlightMode).toLowerCase()) + "</p>" +
      (resolved ? '<p class="caption">Sono state applicate le tue scelte a ' + resolved + (resolved === 1 ? " conflitto: " : " conflitti: ") +
        summary.bookmarkConflicts + (summary.bookmarkConflicts === 1 ? " segnalibro, " : " segnalibri, ") +
        summary.markingConflicts + (summary.markingConflicts === 1 ? " evidenziazione, " : " evidenziazioni, ") +
        summary.noteConflicts + (summary.noteConflicts === 1 ? " nota e " : " note e ") +
        summary.inputFieldConflicts + (summary.inputFieldConflicts === 1 ? " campo." : " campi.") + "</p>" : "") +
      '<div class="stack tight" style="margin-top:12px">' +
        '<button type="button" class="success full" data-action="download-result" ' + (state.busy ? "disabled" : "") + ">Scarica / condividi .jwlibrary</button>" +
        '<p class="caption">Su iPhone, nella schermata di condivisione scegli «Salva su File» e poi la cartella che preferisci. Il nome finirà con .jwlibrary.</p>' +
        (state.downloadMessage ? '<p class="ok-line" role="status">' + escapeHtml(state.downloadMessage) + "</p>" : "") +
        (state.analysis && state.analysis.conflicts.length
          ? '<button type="button" class="secondary full" data-action="open-resolver" ' + (state.busy ? "disabled" : "") + ">Modifica le scelte e ricrea</button>"
          : "") +
        '<button type="button" class="secondary full" data-action="reset" ' + (state.busy ? "disabled" : "") + ">Unisci altri due backup</button>" +
        '<div class="mono">' + escapeHtml(ensureJwLibraryName(summary.filename)) + "</div>" +
      "</div>" +
    "</section>"
  );
}

function stat(label, value) {
  return '<div class="stat"><div><strong>' + escapeHtml(value) + '</strong><div class="caption">' + label + "</div></div></div>";
}

function savedCard() {
  const visible = state.showAllSaved ? state.saved : state.saved.slice(0, 8);
  const items = visible.map(function (item) {
    const readable = Boolean(item && (item.hasBytes || savedBytes(item)));
    const name = item && item.name ? String(item.name) : "Backup senza nome.jwlibrary";
    const id = item && item.id != null ? String(item.id) : "";
    const size = item && Number.isFinite(Number(item.size)) ? Number(item.size) : NaN;
    return (
      '<div class="backup-item">' +
        '<div class="backup-main">' +
          '<strong class="backup-name" title="' + escapeHtml(name) + '">' + escapeHtml(name) + "</strong>" +
          '<div class="caption">' + formatDate(item && item.modified) + " · " + BackupUniteStorage.formatSize(size) +
            (readable ? "" : " · copia non leggibile in questo browser") + "</div>" +
        "</div>" +
        '<div class="backup-actions">' +
          '<button type="button" class="secondary" data-action="download-saved" data-id="' + escapeHtml(id) + '" ' +
            (state.busy || !readable ? "disabled" : "") + ">Scarica</button>" +
          '<button type="button" class="secondary" data-action="rename-saved" data-id="' + escapeHtml(id) + '" ' +
            (state.busy ? "disabled" : "") + ">Rinomina</button>" +
          '<button type="button" class="secondary danger" data-action="delete-saved" data-id="' + escapeHtml(id) + '" ' +
            (state.busy ? "disabled" : "") + ">Elimina</button>" +
        "</div>" +
      "</div>"
    );
  }).join("");
  return (
    '<section class="panel" aria-labelledby="saved-title">' +
      '<h2 id="saved-title">I tuoi backup uniti <span>' + state.saved.length + "</span></h2>" +
      '<p class="muted">Restano in questo browser, sul dispositivo. Si scaricano come file .jwlibrary, pronti per JW Library.</p>' +
      (state.savedLoading
        ? '<div class="file-box" role="status">Carico i backup conservati…</div>'
        : (items || '<div class="file-box">Non hai ancora creato backup</div>')) +
      (state.saved.length > 8
        ? '<button type="button" class="secondary full" style="margin-top:10px" data-action="toggle-saved" aria-expanded="' +
          state.showAllSaved + '">' + (state.showAllSaved ? "Mostra solo gli ultimi 8" : "Mostra tutti i " + state.saved.length + " backup") + "</button>"
        : "") +
      (state.storageMessage ? '<p class="ok-line" role="status">' + escapeHtml(state.storageMessage) + "</p>" : "") +
    "</section>"
  );
}

function highlightTitle(mode) {
  return mode === "leftOnly" ? "1° backup" : mode === "rightOnly" ? "2° backup" : "Entrambi";
}

function highlightPanel() {
  const options = HIGHLIGHT_OPTIONS.map(function (item) {
    const active = state.highlightMode === item.mode;
    return (
      '<button type="button" class="option' + (active ? " active" : "") + '" data-action="highlight" data-mode="' + item.mode +
        '" aria-pressed="' + active + '" ' + (state.busy ? "disabled" : "") + ">" +
        '<span class="option-kicker">' + item.kicker + "</span>" +
        '<span class="option-title">' + item.title + "</span>" +
        '<span class="option-copy">' + item.copy + "</span>" +
      "</button>"
    );
  }).join("");
  return (
    '<section class="panel emphasis" id="highlight-panel" aria-labelledby="highlight-title">' +
      '<h2 id="highlight-title">Sottolineature da mantenere</h2>' +
      '<p class="muted">Decidi quali evidenziazioni tenere nel file unito. Puoi usare entrambi i backup oppure solo uno dei due.</p>' +
      '<div class="option-grid">' + options + "</div>" +
      '<p class="caption">Scelta attuale: <strong>' + escapeHtml(highlightTitle(state.highlightMode)) + "</strong></p>" +
      '<button type="button" class="primary full" style="margin-top:14px" data-action="primary" ' +
        (state.files.length !== 2 || state.busy || state.summary ? "disabled" : "") + ">" + primaryLabel() + "</button>" +
      (state.files.length !== 2 && !state.busy
        ? '<p class="caption">Seleziona due backup per attivare l’analisi.</p>' : "") +
      (state.busy
        ? '<div class="busy" style="margin-top:12px" role="status" aria-live="polite"><div class="spinner" aria-hidden="true"></div><div><strong>' +
          escapeHtml(state.status) + '</strong><div class="caption">Non chiudere la pagina; il controllo finale può richiedere qualche minuto.</div></div></div>'
        : "") +
      (state.error
        ? '<div class="error-box" role="alert"><p class="error">' + escapeHtml(state.error) + "</p>" +
          (state.hashMismatchPending && state.files.length === 2 && !state.busy
            ? '<button type="button" class="primary" data-action="use-anyway">Ho creato io questo backup: usalo comunque</button>' : "") +
          (state.files.length === 2 && !state.busy
            ? '<button type="button" class="secondary" data-action="primary">Riprova</button>' : "") +
          "</div>"
        : "") +
      (state.warnings && state.warnings.length
        ? state.warnings.map(function (warning) {
            return '<div class="file-box" role="status" style="margin-top:12px"><p>' + escapeHtml(warning) + "</p></div>";
          }).join("")
        : "") +
    "</section>"
  );
}

function resolverSheet() {
  if (!state.resolverOpen || !state.analysis) return "";
  const conflicts = state.analysis.conflicts;
  const conflict = conflicts[state.resolverIndex];
  if (!conflict) return "";
  const resolvedCount = conflicts.filter(function (item) { return state.resolutions[item.id]; }).length;
  const selected = state.resolutions[conflict.id];
  const percent = conflicts.length ? Math.round((resolvedCount / conflicts.length) * 100) : 0;
  function choice(side, version, filename) {
    const isSelected = selected === side;
    const recommended = conflict.recommended === side;
    return (
      '<button type="button" class="choice ' + (isSelected ? "selected" : "") + '" data-action="choose" data-side="' + side +
        '" aria-pressed="' + isSelected + '">' +
        '<span class="row space choice-head">' +
          '<span><span class="caption">' + (side === "left" ? "PRIMO BACKUP" : "SECONDO BACKUP") +
            '</span><span class="small choice-file">' + escapeHtml(filename) + "</span></span>" +
          (recommended ? '<span class="badge">CONSIGLIATO</span>' : "") +
        "</span>" +
        '<span class="choice-title">' + escapeHtml(version.title) + "</span>" +
        (version.preview ? '<span class="choice-preview">' + escapeHtml(version.preview) + "</span>" : "") +
        version.details.map(function (detail) { return '<span class="caption choice-detail">' + escapeHtml(detail) + "</span>"; }).join("") +
      "</button>"
    );
  }
  return (
    '<div class="overlay" data-action-overlay="close-resolver"><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="resolver-title">' +
      '<div class="sheet-head"><div class="row space"><strong id="resolver-title">' + KIND_META[conflict.kind].singular + '</strong>' +
        '<button type="button" class="secondary" data-action="close-resolver">Chiudi</button></div>' +
      '<div class="progress" style="margin:12px 0" role="progressbar" aria-label="Conflitti risolti" aria-valuemin="0" aria-valuemax="' +
        conflicts.length + '" aria-valuenow="' + resolvedCount + '"><span style="width:' + percent + '%"></span></div>' +
      '<p class="caption">' + (state.resolverIndex + 1) + " di " + conflicts.length + " · " + resolvedCount +
        (resolvedCount === 1 ? " risolto" : " risolti") + "</p></div>" +
      '<div class="sheet-body">' +
      '<div class="context"><div class="caption">Dove si trova</div><div>' + escapeHtml(conflict.context) + "</div></div>" +
      choice("left", conflict.left, state.analysis.leftName) +
      choice("right", conflict.right, state.analysis.rightName) +
      (conflict.kind === "note"
        ? '<button type="button" class="choice ' + (selected === "both" ? "selected" : "") + '" data-action="choose" data-side="both" aria-pressed="' +
          (selected === "both") + '"><span class="caption">CONSERVA ENTRAMBE</span>' +
          '<span class="choice-title">Mantieni tutti e due i testi</span>' +
          '<span class="choice-preview">La seconda nota riceve un nuovo identificatore e conserva contenuto, posizione e collegamenti.</span></button>'
        : "") +
      '<button type="button" class="secondary full" data-action="toggle-bulk" aria-expanded="' + state.bulkOpen + '">Applica la stessa scelta a più conflitti</button>' +
      (state.bulkOpen ? bulkMenu(conflict) : "") +
      "</div>" +
      '<div class="actions sheet-actions">' +
        '<button type="button" class="secondary" data-action="prev-conflict" ' + (state.resolverIndex === 0 ? "disabled" : "") + ">Indietro</button>" +
        '<button type="button" class="primary" data-action="continue-conflict" ' + (!selected ? "disabled" : "") + ">" +
          (resolvedCount === conflicts.length ? "Conferma e crea" : "Continua") +
        "</button>" +
      "</div>" +
    "</div></div>"
  );
}

function bulkMenu(conflict) {
  return (
    '<div class="menu">' +
      '<button type="button" class="secondary" data-action="bulk" data-scope="kind" data-side="left">Usa sempre il primo backup per ' + KIND_META[conflict.kind].title.toLowerCase() + "</button>" +
      '<button type="button" class="secondary" data-action="bulk" data-scope="kind" data-side="right">Usa sempre il secondo backup per ' + KIND_META[conflict.kind].title.toLowerCase() + "</button>" +
      (conflict.kind === "note" ? '<button type="button" class="secondary" data-action="bulk" data-scope="kind" data-side="both">Conserva entrambe le note</button>' : "") +
      '<button type="button" class="secondary" data-action="bulk" data-scope="kind" data-side="recommended">Usa sempre la scelta consigliata per ' + KIND_META[conflict.kind].title.toLowerCase() + "</button>" +
      '<button type="button" class="secondary" data-action="bulk" data-scope="all" data-side="left">Usa il primo backup per tutti</button>' +
      '<button type="button" class="secondary" data-action="bulk" data-scope="all" data-side="right">Usa il secondo backup per tutti</button>' +
      '<button type="button" class="secondary" data-action="bulk" data-scope="all" data-side="recommended">Usa tutte le scelte consigliate</button>' +
    "</div>"
  );
}

function brandMark() {
  return '<div class="brand-mark" aria-hidden="true"><img src="icon.svg" alt="" width="48" height="48"></div>';
}

function themeControl() {
  return '<div class="theme-control" role="group" aria-label="Aspetto">' +
    THEME_OPTIONS.map(function (item) {
      const active = state.theme === item.mode;
      return '<button type="button" class="' + (active ? "active" : "") + '" data-action="theme" data-mode="' + item.mode +
        '" aria-pressed="' + active + '">' + item.label + "</button>";
    }).join("") +
  "</div>";
}

function focusWithoutScrolling(element) {
  if (!element) return;
  try {
    element.focus({ preventScroll: true });
  } catch (ignored) {
    element.focus();
  }
}

function render() {
  // Never leave a dark veil or a locked page behind: the resolver can stay
  // open only while it has a real conflict to show.
  if (state.resolverOpen) {
    const conflicts = state.analysis && state.analysis.conflicts;
    if (!conflicts || !conflicts.length) {
      state.resolverOpen = false;
      state.bulkOpen = false;
    } else if (state.resolverIndex < 0 || state.resolverIndex >= conflicts.length) {
      state.resolverIndex = 0;
    }
  }
  const app = $("app");
  const active = document.activeElement;
  let focusSelector = null;
  if (active && app.contains(active) && active.getAttribute && active.getAttribute("data-action")) {
    focusSelector = '[data-action="' + active.getAttribute("data-action") + '"]';
    ["data-mode", "data-side", "data-id", "data-index", "data-scope"].forEach(function (attr) {
      const value = active.getAttribute(attr);
      if (value != null) focusSelector += "[" + attr + '="' + String(value).replace(/"/g, '\\"') + '"]';
    });
  }

  app.setAttribute("aria-busy", state.busy ? "true" : "false");
  const sheetHtml = resolverSheet();
  app.innerHTML =
    '<header class="hero">' +
      brandMark() +
      '<h1 class="brand">Backup Unite</h1>' +
      '<p class="lede">Unisci due backup .jwlibrary, scegli cosa conservare e scarica un file pronto per JW Library.</p>' +
      themeControl() +
    "</header>" +
    '<div class="stack">' +
      (state.updateAvailable
        ? '<section class="panel update-panel" role="status"><h2>È pronta una versione nuova</h2>' +
          '<p class="muted">I backup conservati restano sul dispositivo. Ricarica quando non stai creando un backup.</p>' +
          '<button type="button" class="secondary full" data-action="reload-update" ' + (state.busy ? "disabled" : "") + ">Ricarica ora</button></section>"
        : "") +
      '<section class="panel" aria-labelledby="new-merge-title">' +
        '<h2 id="new-merge-title">Nuova unione</h2>' +
        '<p class="muted">Scegli due file .jwlibrary. Su iPhone, se i file sembrano non selezionabili, apri «Sfoglia» e sceglili uno alla volta: il filtro del sistema non riconosce sempre l’estensione.</p>' +
        selectedNames() +
        (state.selectionMessage ? '<p class="ok-line" role="status">' + escapeHtml(state.selectionMessage) + "</p>" : "") +
        '<button type="button" class="secondary full" data-action="pick" ' + (state.busy ? "disabled" : "") + ">" +
          pickButtonLabel() +
        "</button>" +
        (state.files.length === 2
          ? '<button type="button" class="secondary full" style="margin-top:8px" data-action="swap-files" ' + (state.busy ? "disabled" : "") + ">Scambia 1° e 2° backup</button>"
          : "") +
        (state.files.length
          ? '<button type="button" class="secondary full" style="margin-top:8px" data-action="clear-files" ' + (state.busy ? "disabled" : "") + ">Rimuovi selezione</button>"
          : "") +
      "</section>" +
      highlightPanel() +
      conflictSummary() +
      resultCard() +
      savedCard() +
      '<p class="note">Prima di eliminare gli originali, controlla in JW Library alcune note, evidenziazioni, segnalibri e ogni playlist.</p>' +
      '<footer class="footer">Versione ' + APP_VERSION + " · I file vengono uniti sul dispositivo, senza inviarli a un server.</footer>" +
    "</div>" +
    sheetHtml;

  document.body.classList.toggle("modal-open", Boolean(sheetHtml));
  if (sheetHtml) {
    const selectedChoice = app.querySelector('.choice[aria-pressed="true"]');
    const close = app.querySelector('[data-action="close-resolver"]');
    const target = selectedChoice || close;
    if (target && (!active || !app.contains(active) || active === document.body)) focusWithoutScrolling(target);
    else if (focusSelector) {
      const restored = app.querySelector(focusSelector);
      if (restored && !restored.disabled) focusWithoutScrolling(restored);
    }
  } else if (focusSelector) {
    const restored = app.querySelector(focusSelector);
    if (restored && !restored.disabled) focusWithoutScrolling(restored);
  }
}

function clearMergeState() {
  state.analysis = null;
  state.resolutions = {};
  state.summary = null;
  state.resolverOpen = false;
  state.bulkOpen = false;
  state.downloadMessage = "";
  state.warnings = [];
}

function receiveFiles(fileList) {
  const incoming = Array.from(fileList || []);
  if (!incoming.length) return;
  if (state.busy) return;

  if (incoming.length > 2) {
    state.error = "Hai selezionato " + incoming.length + " file: Backup Unite ne unisce due alla volta. Seleziona solo i due backup da unire.";
    render();
    return;
  }
  const invalid = incoming.filter(function (file) { return !isJwLibraryName(file.name); });
  if (invalid.length) {
    state.error = "Questi file non sono backup .jwlibrary: " + invalid.map(function (file) { return "«" + file.name + "»"; }).join(", ") +
      ". Seleziona solo file con quella estensione.";
    render();
    return;
  }
  const empty = incoming.find(function (file) { return !file.size; });
  if (empty) {
    state.error = "Il file «" + empty.name + "» è vuoto. Seleziona un backup .jwlibrary valido.";
    render();
    return;
  }

  let next = [];
  if (incoming.length === 2) {
    next = incoming.slice();
  } else if (state.files.length === 1 && incoming.length === 1) {
    next = [state.files[0], incoming[0]];
  } else {
    next = incoming.slice(0, 1);
  }

  if (next.length === 2) {
    const a = next[0];
    const b = next[1];
    if (a === b || (a.name === b.name && a.size === b.size && a.lastModified === b.lastModified)) {
      state.error = "Hai selezionato due volte lo stesso file («" + a.name + "»). Scegli il secondo backup, diverso dal primo.";
      render();
      return;
    }
  }

  state.files = next;
  state.allowHashMismatch = false; state.hashMismatchPending = false;
  clearMergeState();
  state.error = "";
  state.storageMessage = "";
  state.selectionMessage = next.length === 1
    ? "Primo backup pronto. Tocca di nuovo per aggiungere il secondo."
    : "Due backup pronti. Controlla l’ordine: 1° e 2° contano per le sottolineature e per le scelte consigliate.";
  render();
}

function openFilePicker() {
  const input = $("file-input");
  input.value = "";
  input.click();
}

async function buffersFromFiles() {
  async function read(file, label) {
    try {
      return { name: file.name, buffer: new Uint8Array(await file.arrayBuffer()) };
    } catch (error) {
      throw new Error("Non riesco a leggere il " + label + " («" + file.name + "»). Se è su iCloud, scaricalo prima in File e riprova.");
    }
  }
  return {
    left: await read(state.files[0], "primo backup"),
    right: await read(state.files[1], "secondo backup")
  };
}

async function startAnalysis() {
  if (state.busy || state.files.length !== 2) return;
  state.busy = true;
  state.status = "Analisi delle collisioni…";
  clearMergeState();
  state.error = "";
  render();
  try {
    const files = await buffersFromFiles();
    const result = await callWorker({
      type: "analyze",
      left: files.left,
      right: files.right,
      highlightMode: state.highlightMode,
      allowHashMismatch: state.allowHashMismatch
    }, [files.left.buffer.buffer, files.right.buffer.buffer]);
    state.analysis = result.analysis;
    state.warnings = result.analysis.warnings || [];
    state.busy = false;
    if (!state.analysis.conflicts.length) {
      await startFinalMerge();
    } else {
      lastResolverFocus = document.activeElement;
      state.resolverOpen = true;
      state.resolverIndex = 0;
      render();
    }
  } catch (error) {
    state.busy = false;
    state.error = error.message || "Analisi non riuscita. Riprova.";
    state.hashMismatchPending = Boolean(error && error.code === "hashMismatch");
    render();
  }
}

async function startFinalMerge() {
  if (state.busy || state.files.length !== 2) return;
  if (state.analysis && state.analysis.conflicts.some(function (item) { return !state.resolutions[item.id]; })) {
    lastResolverFocus = document.activeElement;
    state.resolverOpen = true;
    render();
    return;
  }
  state.busy = true;
  state.status = "Creazione e verifica del backup…";
  state.summary = null;
  state.error = "";
  state.downloadMessage = "";
  state.resolverOpen = false;
  render();
  try {
    const files = await buffersFromFiles();
    const result = await callWorker({
      type: "merge",
      left: files.left,
      right: files.right,
      resolutions: state.resolutions,
      highlightMode: state.highlightMode,
      allowHashMismatch: state.allowHashMismatch
    }, [files.left.buffer.buffer, files.right.buffer.buffer]);
    const summary = result.summary;
    state.warnings = summary.warnings || state.warnings;
    const bytes = summary.bytes instanceof Uint8Array ? summary.bytes : new Uint8Array(summary.bytes);
    const filename = ensureJwLibraryName(summary.filename);
    const record = {
      id: newRecordId(),
      name: filename,
      modified: Date.now(),
      size: bytes.byteLength,
      bytes: bytes
    };
    state.summary = Object.assign({}, summary, { id: record.id, bytes: bytes, filename: filename });
    try {
      await BackupUniteStorage.save(record);
      await refreshSaved();
      state.storageMessage = "Backup conservato nell’archivio del browser.";
      if (navigator.storage && typeof navigator.storage.persist === "function") {
        navigator.storage.persist().catch(function () {});
      }
    } catch (storageError) {
      state.storageMessage = "";
      state.error = "Il backup unito è stato creato e verificato, ma non è stato conservato nell’elenco: " +
        (storageError.message || "archivio non disponibile.") + " Scaricalo ora con il pulsante verde.";
    }
    state.busy = false;
    render();
    const resultTitle = $("result-title");
    if (resultTitle) resultTitle.scrollIntoView({ block: "start", behavior: "smooth" });
  } catch (error) {
    state.busy = false;
    state.error = error.message || "Creazione non riuscita. Riprova.";
    state.hashMismatchPending = Boolean(error && error.code === "hashMismatch");
    render();
  }
}

function ensureJwLibraryName(name) {
  let cleaned = String(name || "Backup-Unito")
    .replace(/\.zip$/i, "")
    .replace(/\.jwlibrary$/i, "")
    .replace(/[/\\:\0-\x1f\x7f]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
  if (cleaned.length > 120) cleaned = cleaned.slice(0, 120).trim().replace(/[. ]+$/g, "");
  return (cleaned || "Backup-Unito") + ".jwlibrary";
}

async function downloadBytes(name, bytes) {
  const filename = ensureJwLibraryName(name);
  const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const file = new File([payload], filename, { type: "application/octet-stream" });

  // On mobile, the share sheet keeps the .jwlibrary name better than a raw download.
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return "share";
    } catch (error) {
      if (error && error.name === "AbortError") return "cancelled";
    }
  }

  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{
          description: "JW Library Backup",
          accept: { "application/octet-stream": [".jwlibrary"] }
        }]
      });
      const writable = await handle.createWritable();
      await writable.write(payload);
      await writable.close();
      return "saved";
    } catch (error) {
      if (error && error.name === "AbortError") return "cancelled";
    }
  }

  // Avoid application/zip: many browsers rename the file to .zip.
  const blob = new Blob([payload], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.download = filename;
  link.href = url;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  return "download";
}

function downloadMessageFor(result, filename) {
  if (result === "cancelled") return "Condivisione annullata: «" + filename + "» è ancora qui, puoi riprovare quando vuoi.";
  if (result === "saved") return "Copia salvata come «" + filename + "».";
  if (result === "share") return "Se hai scelto «Salva su File», trovi «" + filename + "» nella cartella selezionata.";
  return "Scaricamento avviato: cerca «" + filename + "» tra gli scaricamenti del browser o nell’app File.";
}

function applyBulk(scope, side) {
  const currentKind = state.analysis.conflicts[state.resolverIndex].kind;
  state.analysis.conflicts.forEach(function (item) {
    if (scope === "kind" && item.kind !== currentKind) return;
    state.resolutions[item.id] = side === "recommended" ? item.recommended : side;
  });
}

function closeResolver() {
  state.resolverOpen = false;
  state.bulkOpen = false;
  render();
  if (lastResolverFocus && document.contains(lastResolverFocus) && !lastResolverFocus.disabled) {
    lastResolverFocus.focus();
  }
}

function uniqueSavedName(requested, excludeId) {
  const base = ensureJwLibraryName(requested).replace(/\.jwlibrary$/i, "");
  const used = {};
  state.saved.forEach(function (item) {
    if (String(item.id) !== String(excludeId)) used[String(item.name || "").toLowerCase()] = true;
  });
  let candidate = base + ".jwlibrary";
  let suffix = 2;
  while (used[candidate.toLowerCase()]) {
    candidate = base + "-" + suffix + ".jwlibrary";
    suffix += 1;
  }
  return candidate;
}

document.addEventListener("click", async function (event) {
  const overlay = event.target.classList && event.target.classList.contains("overlay") ? event.target : null;
  if (overlay && state.resolverOpen) {
    closeResolver();
    return;
  }
  const button = event.target.closest("[data-action]");
  if (!button || button.disabled) return;
  const action = button.getAttribute("data-action");
  try {
    if (action === "theme") {
      state.theme = button.getAttribute("data-mode");
      try { localStorage.setItem(THEME_KEY, state.theme); } catch (ignored) {}
      applyTheme();
      render();
    }
    if (action === "reload-update") {
      if (state.files.length && !confirm("Ricaricando perderai la selezione dei due backup, ma non i backup conservati. Vuoi ricaricare ora?")) return;
      window.location.reload();
    }
    if (action === "pick") openFilePicker();
    if (action === "remove-file") {
      const index = Number(button.getAttribute("data-index"));
      state.files = state.files.filter(function (_, i) { return i !== index; });
      state.allowHashMismatch = false; state.hashMismatchPending = false;
      clearMergeState();
      state.error = "";
      state.selectionMessage = state.files.length === 1
        ? "Resta un backup selezionato. Aggiungi il secondo oppure rimuovilo."
        : "";
      render();
    }
    if (action === "swap-files" && state.files.length === 2) {
      state.files = [state.files[1], state.files[0]];
      state.allowHashMismatch = false; state.hashMismatchPending = false;
      clearMergeState();
      state.error = "";
      state.selectionMessage = "Ordine scambiato: controlla quale backup è ora il 1° e quale il 2°.";
      render();
    }
    if (action === "clear-files") {
      state.files = [];
      state.allowHashMismatch = false; state.hashMismatchPending = false;
      clearMergeState();
      state.error = "";
      state.selectionMessage = "";
      state.storageMessage = "";
      $("file-input").value = "";
      render();
    }
    if (action === "highlight") {
      state.highlightMode = button.getAttribute("data-mode");
      state.allowHashMismatch = false; state.hashMismatchPending = false;
      clearMergeState();
      state.error = "";
      render();
    }
    if (action === "use-anyway") {
      state.allowHashMismatch = true;
      state.hashMismatchPending = false;
      state.error = "";
      if (!state.analysis) await startAnalysis();
      else await startFinalMerge();
    }
    if (action === "primary") {
      if (!state.analysis) await startAnalysis();
      else if (state.analysis.conflicts.some(function (item) { return !state.resolutions[item.id]; })) {
        lastResolverFocus = button;
        state.resolverOpen = true;
        render();
      } else await startFinalMerge();
    }
    if (action === "open-resolver") {
      lastResolverFocus = button;
      state.resolverOpen = true;
      render();
    }
    if (action === "close-resolver") closeResolver();
    if (action === "choose") {
      state.resolutions[state.analysis.conflicts[state.resolverIndex].id] = button.getAttribute("data-side");
      render();
    }
    if (action === "toggle-bulk") { state.bulkOpen = !state.bulkOpen; render(); }
    if (action === "bulk") {
      applyBulk(button.getAttribute("data-scope"), button.getAttribute("data-side"));
      state.bulkOpen = false;
      render();
    }
    if (action === "prev-conflict") {
      state.resolverIndex = Math.max(0, state.resolverIndex - 1);
      state.bulkOpen = false;
      render();
    }
    if (action === "continue-conflict") {
      const conflicts = state.analysis.conflicts;
      const resolvedCount = conflicts.filter(function (item) { return state.resolutions[item.id]; }).length;
      if (resolvedCount === conflicts.length) {
        await startFinalMerge();
        return;
      }
      const next = conflicts.findIndex(function (item, index) {
        return index > state.resolverIndex && !state.resolutions[item.id];
      });
      const first = conflicts.findIndex(function (item) { return !state.resolutions[item.id]; });
      state.resolverIndex = next >= 0 ? next : first;
      state.bulkOpen = false;
      render();
    }
    if (action === "download-result" && state.summary) {
      const result = await downloadBytes(state.summary.filename, state.summary.bytes);
      state.downloadMessage = downloadMessageFor(result, ensureJwLibraryName(state.summary.filename));
      state.error = "";
      render();
    }
    if (action === "reset") {
      state.files = [];
      state.allowHashMismatch = false; state.hashMismatchPending = false;
      clearMergeState();
      state.highlightMode = "both";
      state.error = "";
      state.selectionMessage = "";
      state.storageMessage = "";
      $("file-input").value = "";
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    if (action === "toggle-saved") {
      state.showAllSaved = !state.showAllSaved;
      render();
    }
    if (action === "download-saved") {
      const meta = state.saved.find(function (entry) { return String(entry.id) === button.getAttribute("data-id"); });
      const item = meta ? await BackupUniteStorage.get(meta.id) : null;
      const bytes = savedBytes(item);
      if (!item || !bytes) throw new Error("Questa copia conservata non è leggibile in questo browser. Non è stata eliminata.");
      const result = await downloadBytes(item.name, bytes);
      state.storageMessage = downloadMessageFor(result, ensureJwLibraryName(item.name));
      state.error = "";
      render();
    }
    if (action === "rename-saved") {
      const item = state.saved.find(function (entry) { return String(entry.id) === button.getAttribute("data-id"); });
      if (!item) return;
      const next = prompt("Nome del backup", String(item.name || "").replace(/\.jwlibrary$/i, "").replace(/\.zip$/i, ""));
      if (next == null) return;
      if (!next.trim()) throw new Error("Inserisci un nome valido per il backup.");
      const renamed = await BackupUniteStorage.rename(item.id, uniqueSavedName(next, item.id));
      if (state.summary && String(state.summary.id) === String(item.id)) state.summary.filename = renamed.name;
      state.storageMessage = "Backup rinominato in «" + renamed.name + "».";
      state.error = "";
      await refreshSaved();
      render();
    }
    if (action === "delete-saved") {
      const item = state.saved.find(function (entry) { return String(entry.id) === button.getAttribute("data-id"); });
      if (!item) return;
      if (!confirm("Eliminare «" + item.name + "» dai backup conservati in questo browser? I backup originali non vengono toccati.")) return;
      await BackupUniteStorage.remove(item.id);
      state.storageMessage = "Backup eliminato dall’elenco di questo browser.";
      state.error = "";
      await refreshSaved();
      render();
    }
  } catch (error) {
    state.error = error && error.message ? error.message : "Operazione non riuscita. Riprova.";
    render();
  }
});

document.addEventListener("keydown", function (event) {
  if (!state.resolverOpen) return;
  if (event.key === "Escape") {
    closeResolver();
    return;
  }
  if (event.key !== "Tab") return;
  const sheet = document.querySelector(".sheet");
  if (!sheet) return;
  const focusable = Array.from(sheet.querySelectorAll("button:not(:disabled)"));
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    focusWithoutScrolling(last);
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    focusWithoutScrolling(first);
  } else if (!sheet.contains(document.activeElement)) {
    event.preventDefault();
    focusWithoutScrolling(first);
  }
});

window.addEventListener("beforeunload", function (event) {
  if (!state.busy) return;
  event.preventDefault();
  event.returnValue = "";
});

if (window.matchMedia) {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const onThemeChange = function () {
    if (state.theme === "auto") {
      applyTheme();
      render();
    }
  };
  if (typeof media.addEventListener === "function") media.addEventListener("change", onThemeChange);
  else if (typeof media.addListener === "function") media.addListener(onThemeChange);
}

$("file-input").addEventListener("change", function (event) {
  receiveFiles(event.target.files);
  event.target.value = "";
});

applyTheme();
render();
refreshSaved().then(render).catch(function (error) {
  state.savedLoading = false;
  state.error = error && error.message ? error.message : "Non riesco a leggere i backup conservati in questo browser.";
  render();
});

if ("serviceWorker" in navigator && (window.isSecureContext || location.hostname === "localhost")) {
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("sw.js").then(function (registration) {
      function watchInstalling(worker) {
        if (!worker) return;
        worker.addEventListener("statechange", function () {
          if (worker.state === "installed" && navigator.serviceWorker.controller) {
            state.updateAvailable = true;
            render();
          }
        });
      }
      if (registration.waiting && navigator.serviceWorker.controller) {
        state.updateAvailable = true;
        render();
      }
      registration.addEventListener("updatefound", function () {
        watchInstalling(registration.installing);
      });
    }).catch(function () {
      // Offline support is an extra: the merge itself must keep working without it.
    });
  });
}
