# Assistent

Ein Chat, der Fragen über alle Daten beantwortet (Finanzen, Dokumente,
Fotos, Zähler, Reisen), nur über bestehende Service-Funktionen als der
fragende Nutzer und nur mit dessen Rechten. Schreibaktionen sind
Vorschläge, die erst nach Bestätigung laufen. Hintergrund:
`documentation/plans/ki-assistent.md` und `assistent-wegfindung.md`.

**Modulrecht:** `module.assistant` (Rolle „Assistent User“) schaltet den
Menüpunkt und das Chat-Symbol in der Kopfzeile frei. Was der Assistent
sehen darf, folgt aus den Modulrechten des Nutzers; der Systemprompt
nennt ihm die Bereiche mit und ohne Berechtigung.

**Begriffe:**

- **Unterhaltung** ist ein Gesprächsfaden mit Verlauf; der Titel entsteht
  aus der ersten Frage.
- **Arbeitskontext** sind Objekte (Fotos, Dokumente, Buchungen), die aus
  einer Auswahlleiste oder einer Detailseite mitgebracht wurden und auf
  die sich die Fragen beziehen.
- **Vorschlag** ist eine Karte für eine Schreibaktion (Tags an Buchungen
  oder Dokumenten setzen, Sammelmappe anlegen, Brief rendern, Collage,
  Fotobuch) mit den
  Zuständen Wartet auf Bestätigung, Läuft, Ausgeführt, Verworfen.
- **Nachgesehen** ist die Liste der Werkzeuge, die der Assistent für eine
  Antwort aufgerufen hat.

## Seiten

| Kürzel | Seite | Pfad | Recht |
|---|---|---|---|
| `CHT` | Assistent | `/assistent` (mit `?context=…` aus anderen Modulen) | `module.assistant` |

---

## CHT: Assistent (`/assistent`)

Links (ab `lg`) die Liste der Unterhaltungen, sonst als Drawer über den
Knopf „Unterhaltungen“. In der Mitte der Verlauf, unten die Eingabe
(„Was möchtest du wissen?“) mit Kontextanzeige. Über dem leeren Verlauf
stehen Vorschläge für erste Fragen.

### ASS-CHT-01 Neue Unterhaltung

- **Wo:** Knopf „Neue Unterhaltung“ (Kopf und Liste)
- **Recht:** `module.assistant`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Leerer Verlauf mit Vorschlägen; die Unterhaltung erscheint
  in der Liste, sobald die erste Frage gestellt ist.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### ASS-CHT-02 Frage stellen

- **Wo:** Eingabefeld, Knopf „Frage senden“ (Enter; Umschalt+Enter macht
  eine neue Zeile); Vorschlag-Chips
- **Recht:** `module.assistant`
- **Vorbedingung:** llm-service erreichbar
- **Schritte:**
  1. Frage eingeben, zum Beispiel `Was habe ich 2025 für Strom bezahlt?`,
     senden.
  2. Während der Antwort zeigt der Verlauf „Nachgesehen“ mit den
     laufenden Werkzeugen; „Antwort abbrechen“ stoppt.
- **Ergebnis:** Antwort als Text mit Blöcken (Tabellen, Fotos,
  Dokumente, Summen), darunter Daumen hoch/runter; der Titel der
  Unterhaltung erscheint nach kurzer Zeit.
- **Fehler und Grenzfälle:** Ist der Dienst belegt oder nicht erreichbar,
  steht eine Fehlermeldung im Verlauf, die Frage bleibt im Feld. Eine
  Angabe, die der Prüfer nicht belegen konnte, trägt den Hinweis „konnte
  ich nicht in den gelesenen Daten belegen“.
- **Test:** –

### ASS-CHT-03 Rückfrage auf eine frühere Antwort

- **Wo:** Eingabefeld
- **Recht:** `module.assistant`
- **Vorbedingung:** frühere Antwort mit Ergebnissen
- **Schritte:**
  1. Rückfrage stellen („davon nur die über 100 €“).
- **Ergebnis:** Der Assistent arbeitet auf dem früheren Ergebnis weiter,
  ohne neu zu laden.
- **Fehler und Grenzfälle:** Ältere Runden sind im Verlauf
  zusammengefasst; die Zeilen bleiben erreichbar.
- **Test:** –

### ASS-CHT-04 Ergebnisblöcke nutzen

- **Wo:** Blöcke in der Antwort: Liste ein-/ausklappen, Foto öffnen,
  „Alle n Treffer“ / „Nur die Auswahl“, „Alle n Gruppen“ / „Weniger
  zeigen“, Links auf Dokumente und Buchungen
- **Recht:** `module.assistant` und das Modulrecht des Objekts
- **Vorbedingung:** Antwort mit Block
- **Schritte:**
  1. Element anklicken.
- **Ergebnis:** Ziel öffnet sich im Modul (Galerie mit „Antwort des
  Assistenten“-Chip, Dokumentseite, Buchung).
- **Fehler und Grenzfälle:** keine
- **Test:** –

### ASS-CHT-13 Mit den Fotos oder Dokumenten einer Antwort weitermachen

- **Wo:** Foto- oder Dokumentliste der Antwort und ihre Aktionszeile
  („20 Fotos: Album · Ablegen · Diashow · Herunterladen · ⋮ Teilen,
  In der Galerie, Fotobuch gestalten, Collage erstellen, Als Favorit
  markieren, Ausblenden“; bei Dokumenten „Ablegen“)
- **Recht:** `module.assistant`; „Album“ nur mit `photos.upload`, Favorit
  und Ausblenden nur mit `photos.delete`
- **Vorbedingung:** Antwort mit Foto- oder Dokumentliste. Fotolisten stehen
  offen als Kacheln, 60 je Seite, „Weitere 60 zeigen“ lädt die nächsten.
  Nennt die Antwort Fotos, die keine Liste hat (ein Programm ging sie
  durch), lädt sie diese als Kacheln nach.
- **Schritte:**
  1. Kachel antippen: das Foto steht im Vollbild, Pfeile und Wischen gehen
     durch die Fotos der Liste; dort auch Favorit, Ausblenden, Teilen und
     „In der Galerie öffnen“.
  2. Häkchen auf einer Kachel nimmt das Foto aus den Aktionen,
     „Alle wieder mitnehmen“ setzt zurück.
  3. Aktion wählen, im Dialog Album, Basket oder Sammelmappe wählen.
- **Ergebnis:** Die Aktion gilt für die Fotos, die die Antwort nennt, sonst
  für alle Treffer der Liste (bis 2000), ohne die abgewählten. „Diashow“
  spielt sie im Vollbild ab, „Herunterladen“ gibt eine ZIP-Datei der
  Originale (bis 500), „In der Galerie“ öffnet bis 500 als Raster.
- **Fehler und Grenzfälle:** Collage nur mit 2 bis 9 Fotos, Teilen mit
  höchstens 30. Favorit und Ausblenden laufen Foto für Foto und halten beim
  ersten Fehler an; die Zeile sagt, wie viele durch sind.
- **In der iOS-App:** dieselben Kacheln, Häkchen und Seiten; Antippen öffnet
  den Vollbild-Viewer der Foto-App über die Fotos der Antwort. Die
  Aktionszeile hat „Album“ (auch neues Album), „Ablegen“ und „Mehr“ mit
  Diashow, ZIP herunterladen (über das Teilen-Menü, z. B. „In Dateien
  sichern“), Teilen, Favorit und Ausblenden. Fotobuch, Collage und „In der
  Galerie“ gibt es dort nicht; „Liste“ öffnet die Treffer. Als genannte
  Fotos zählen auf dem Telefon nur Links der Antwort (`foto:123`).
- **Test:** –

### ASS-CHT-05 Antwort kopieren oder als Textdokument speichern

- **Wo:** „Beitrag kopieren“, „Als Textdokument speichern“ unter der
  Antwort
- **Recht:** `module.assistant`; speichern `documents.upload`
- **Vorbedingung:** Antwort
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Text in der Zwischenablage bzw. neues Textdokument in den
  Dokumenten mit Link im Toast.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### ASS-CHT-06 Feedback geben

- **Wo:** „Antwort war hilfreich“ / „Antwort war nicht hilfreich“, Feld
  „Was war falsch? (optional)“, „Senden“
- **Recht:** `module.assistant`
- **Vorbedingung:** gespeicherte Antwort
- **Schritte:**
  1. Daumen drücken, optional Text, „Senden“.
- **Ergebnis:** Eintrag mit Frage, Werkzeugspur (ohne Zeileninhalt) und
  Antwort; sichtbar für `data.manage` auf der KI-Benchmark-Seite.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### ASS-CHT-07 Vorschlag ausführen oder verwerfen

- **Wo:** Karte „Vorschlag“ mit „Ausführen“ (nach Fehler „Erneut
  ausführen“) und „Verwerfen“
- **Recht:** das Recht der Aktion (zum Beispiel `write` auf dem Konto)
- **Vorbedingung:** Vorschlag im Zustand „Wartet auf Bestätigung“
- **Schritte:**
  1. Karte lesen; bei einem Brief Lücken `[[…]]` füllen („Zur Lücke“),
     Anlagen über „Dokument als Anlage hinzufügen …“.
  2. „Ausführen“.
- **Ergebnis:** Zustand „Läuft“, dann „Ausgeführt“ mit Link zum Ergebnis
  (Sammelmappe, Dokument, Album); ein Brief bietet „Ansehen“, „PDF
  herunterladen“, „Als E-Mail-Entwurf“.
- **Fehler und Grenzfälle:** Ein Fehler steht auf der Karte, „Erneut
  ausführen“ versucht es noch einmal; „Verwerfen“ ist endgültig.
- **Test:** –

### ASS-CHT-11 Notiz anlegen, ergänzen, rückgängig machen

- **Wo:** im Chat („Notiere: …“, „Schreib Milch und Eier auf meine
  Einkaufsliste“, „Streich die Eier aus der Einkaufsliste“); Karte
  „Erledigt“ mit „Ansehen“ und „Rückgängig“
- **Recht:** `documents.upload` zum Anlegen, `documents.edit` zum Ergänzen
  und Umschreiben, `documents.delete` zum Rückgängigmachen einer neuen
  Notiz
- **Vorbedingung:** zum Ergänzen eine Notiz (Textdokument) mit dem Titel
- **Schritte:**
  1. Frage stellen.
  2. Bei Bedarf „Rückgängig“ auf der Karte.
- **Ergebnis:** Anlegen und Ergänzen laufen sofort, ohne „Ausführen“; die
  Karte „Erledigt“ verlinkt die Notiz. Ergänzt wird nur am Ende, eine Liste
  geht weiter. „Rückgängig“ löscht die neue Notiz bzw. stellt den Text von
  vorher wieder her (Zustand „Rückgängig gemacht“). Umschreiben, Kürzen oder
  Streichen ist ein Vorschlag mit dem neuen Text und „Ausführen“.
- **Fehler und Grenzfälle:** Passt der Titel auf keine oder mehrere
  Notizen, nennt der Assistent die vorhandenen und fragt nach, statt zu
  raten. Wurde die Notiz seitdem geändert, verweigert „Rückgängig“ und die
  Karte sagt warum.
- **Test:** –

### ASS-CHT-08 Collage aus dem Vorschlag

- **Wo:** Karte „Collage“ mit Layout-Vorschau, Textposition,
  „Herunterladen“
- **Recht:** `photos.view`
- **Vorbedingung:** Vorschlag mit Fotos
- **Schritte:**
  1. Layout und Text wählen, „Herunterladen“ oder ausführen.
- **Ergebnis:** Bilddatei.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### ASS-CHT-09 Arbeitskontext verwalten

- **Wo:** Leiste „Arbeitskontext“ über der Eingabe; Einstieg über „An den
  Assistenten“ in Auswahlleisten und „Antwort entwerfen“ auf
  Dokumentseiten
- **Recht:** `module.assistant`
- **Vorbedingung:** keine
- **Schritte:**
  1. Objekte mitbringen; Kreuz „… aus dem Kontext entfernen“.
- **Ergebnis:** Fragen beziehen sich auf die Objekte („fasse das
  zusammen“, „antworte darauf“); der Kontext hängt an der Unterhaltung.
- **Fehler und Grenzfälle:** Die Kontextanzeige (`ContextMeter`) warnt,
  wenn das Kontextfenster knapp wird.
- **Test:** –

### ASS-CHT-10 Unterhaltung wechseln oder löschen

- **Wo:** Liste bzw. Drawer „Unterhaltungen“; Kreuz „Unterhaltung …
  löschen“
- **Recht:** `module.assistant`
- **Vorbedingung:** Unterhaltungen vorhanden
- **Schritte:**
  1. Eintrag wählen; zum Löschen Kreuz, Dialog „Unterhaltung löschen“
     bestätigen.
- **Ergebnis:** Verlauf wechselt; gelöschte Unterhaltung samt Vorschlägen
  ist weg.
- **Fehler und Grenzfälle:** Ausgeführte Vorschläge bleiben als
  Ergebnisse (Mappen, Dokumente) bestehen.
- **Test:** –

### ASS-CHT-12 Programme des Assistenten ansehen und ausführen

- **Wo:** Menü „⋮“ oben auf der Seite, Eintrag „Programme vor dem
  Ausführen zeigen“; Karte „Programm ausführen: …“ mit dem Programm
- **Recht:** `module.assistant`; das Programm liest nur, was der Nutzer
  selbst lesen darf
- **Vorbedingung:** Auf dem System läuft der Skript-Runner (sonst fehlt der
  Menüeintrag, und der Assistent schreibt keine Programme)
- **Schritte:**
  1. Für eine Aufgabe mit Schleife („aus jedem Album, in dem Lena ist, …“)
     schreibt der Assistent ein kurzes Programm über seine Lesewerkzeuge.
  2. Ist die Einstellung aus, läuft es sofort; ist sie an, zeigt eine Karte
     das Programm und wofür es gedacht ist. „Ausführen“ gibt es frei: der
     Assistent lässt es gleich darauf laufen und schlägt danach die Karte
     zum Schreiben vor. „Verwerfen“ beendet die Kette.
- **Ergebnis:** Das Programm legt höchstens Fotos beiseite; geschrieben wird
  erst mit der nächsten Karte (zum Beispiel „Album anlegen“ mit allen
  beiseitegelegten Fotos). Nach „Ausführen“ macht der Assistent mit dem
  Ergebnis weiter.
- **Fehler und Grenzfälle:** Ein Programm rechnet selbst höchstens
  20 Sekunden (das Warten auf die Werkzeuge zählt nicht), läuft insgesamt
  höchstens 10 Minuten (einstellbar bis 15) und macht höchstens 2000
  Werkzeugaufrufe. Ein Fehler steht mit Zeile auf der Karte bzw. geht an den
  Assistenten zurück, der es korrigiert. Findet ein Programm nichts, sagt der
  Assistent, was er gesucht hat, statt ein Album vorzuschlagen.
- **Test:** –

---

## Abdeckung

| ID | Aktion | Recht | Test |
|---|---|---|---|
| ASS-CHT-01 | Neue Unterhaltung | module.assistant | – |
| ASS-CHT-02 | Frage stellen | module.assistant | – |
| ASS-CHT-03 | Rückfrage auf frühere Antwort | module.assistant | – |
| ASS-CHT-04 | Ergebnisblöcke nutzen | module.assistant | – |
| ASS-CHT-05 | Kopieren, als Textdokument speichern | module.assistant | – |
| ASS-CHT-06 | Feedback geben | module.assistant | – |
| ASS-CHT-07 | Vorschlag ausführen oder verwerfen | Recht der Aktion | – |
| ASS-CHT-08 | Collage aus dem Vorschlag | photos.view | – |
| ASS-CHT-09 | Arbeitskontext verwalten | module.assistant | – |
| ASS-CHT-11 | Notiz anlegen, ergänzen, rückgängig | documents.upload / documents.edit | – |
| ASS-CHT-10 | Unterhaltung wechseln oder löschen | module.assistant | – |
| ASS-CHT-12 | Programme ansehen und ausführen | module.assistant | – |
| ASS-CHT-13 | Mit Fotos oder Dokumenten einer Antwort weitermachen | module.assistant, photos.upload für „Album“ | – |
