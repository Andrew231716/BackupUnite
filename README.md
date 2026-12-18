# Backup Unite

App personale per unire due backup JW Library schema 16. Esiste in due forme:

- **App web** (cartella `docs/`): funziona nel browser, unisce i file sul dispositivo e può essere pubblicata su Vercel o GitHub Pages.
- **App iOS** (progetto Xcode): stesso flusso su iPhone.

Il motore ricostruisce note, evidenziazioni, intervalli, segnalibri, tag, campi di testo, playlist, ordine, marker, media e miniature; rimappa gli ID e valida schema, hash del database, integrità SQLite, collegamenti interni e file collegati prima dell’esportazione.

Prima di creare il file vengono individuate le collisioni di note, evidenziazioni, segnalibri e campi compilati. Per ogni collisione puoi scegliere il primo o il secondo backup. Per le note è disponibile anche **Conserva entrambe**. Una nota spostata in un’altra posizione viene mostrata come conflitto anche se il testo non cambia.

Prima dell’analisi puoi decidere quali sottolineature usare: **Entrambi**, **1° backup** o **2° backup**. Puoi scegliere i due file insieme o uno alla volta, rimuoverli singolarmente e scambiare l’ordine 1°/2°.

I backup restano sul dispositivo: l’app web non li invia a un server e non carica font o altri contenuti esterni. Nel browser i backup uniti vengono conservati in IndexedDB (database `backup-unite`, archivio `merged`); su iPhone nell’archivio dell’app. Dall’elenco web puoi scaricare, rinominare, eliminare e mostrare tutte le copie conservate.

L’app web offre aspetto **Automatico / Chiaro / Scuro** e, dopo la prima apertura online, una copia offline dell’interfaccia e del motore. Gli aggiornamenti vengono cercati prima in rete: non rimuovere e riaggiungere la web app per aggiornare, perché su iPhone così si può perdere l’archivio locale; chiudila e riaprila.

## App web

Apri `docs/index.html` da un server locale (non da `file://`, perché il motore SQLite e il worker lo richiedono):

```bash
python3 -m http.server 8080 --directory docs
```

Poi vai su [http://localhost:8080](http://localhost:8080). Scegli due file `.jwlibrary`, tocca **Analizza conflitti**, decidi cosa conservare e scarica il backup verificato come file `.jwlibrary` (non `.zip`). Su iPhone, nella schermata di condivisione scegli **Salva su File** e la cartella desiderata.

La pubblicazione su GitHub Pages usa la cartella `docs/` e il workflow in `.github/workflows/pages.yml`.

Versione online su Vercel: [https://backupunite.vercel.app](https://backupunite.vercel.app).

## Test

I test usano solo fixture sintetiche, senza dati personali, e non richiedono dipendenze da installare:

```bash
npm run check
```

Controllano sintassi, analisi dei conflitti, sottolineature, media/playlist/marker/miniature, file invalidi, schema diverso, hash, percorsi interni non sicuri, struttura PWA/header e compatibilità dell’archivio IndexedDB. La CI è pronta in `tests/ci-workflow-proposto.yml`: va copiata una volta in `.github/workflows/ci.yml` da chi ha il permesso Workflows sulla repository (l’app GitHub di Cusco riceve 403 su quel percorso). Da quel momento eseguirà lo stesso comando a ogni pull request e push su `main`.

La pagina `docs/self-test.html` prova nel browser le due fixture incluse in `docs/fixtures/`.

## App iOS

Aprire `BackupUnite.xcodeproj`, selezionare il proprio iPhone e premere Run. Il progetto richiede iOS 17 o successivo e usa ZIPFoundation, CryptoKit e SQLite di sistema.

Il backup già unito eventualmente incluso localmente in `Resources/` non è nel repository: se la risorsa manca, la relativa scheda non viene mostrata.
