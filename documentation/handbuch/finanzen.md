# Finanzen

Das Modul führt Konten und Depots, holt Buchungen per FinTS von der Bank,
nimmt Bargeldbuchungen von Hand entgegen, verschlagwortet Buchungen (von
Hand und per KI), verknüpft Belege aus den Dokumenten, wertet Depots mit
Tageskursen aus, rechnet eine Prognose bis ins Alter, sammelt steuerrelevante
Belege und führt Betriebe (EÜR). Pläne und Hintergrund:
`documentation/plans/kurse.md`, `portfolio-*`, `betriebe-euer.md`,
`steuer-ausfuellhilfe.md`, `wertpapier-stamm.md`.

**Modulrecht:** `module.finance` schaltet den Menüpunkt „Finanzen“ frei.
Darunter gelten:

| Schlüssel | erlaubt |
|---|---|
| `finance.view` | Konten, Buchungen, Depots, Kurse, Prognose, Zahlungen, Anomalien, Steuer, Betriebe und Belegabgleich sehen und bearbeiten, soweit das Konto es erlaubt |
| `finance.accounts.manage` | Bankkontakte anlegen, synchronisieren, Sync-Zeiten, Konten importieren; Konten anlegen und Stammdaten bearbeiten |
| `finance.admin` | Konto-Zugriff anderer Nutzer vergeben |
| `data.manage` | KI-Tagging-Warteschlange |
| `documents.view` | zusätzlich nötig für die Seite Steuer |

Zusätzlich gilt je Konto ein **Konto-Zugriff** (`read` oder `write`), den
ein Admin unter Einstellungen › Konto-Zugriff vergibt. Ohne `write` lassen
sich Tags, Notizen, Belege, Aufteilung und Steuer-Markierung einer Buchung
nicht ändern; die Knöpfe sind dann ausgeblendet oder deaktiviert.

**Begriffe:**

- **Konto** ist ein Giro-, Tagesgeld-, Festgeld-, Kredit-, Bauspar-,
  Kreditkarten-, Bargeld- oder sonstiges Konto oder ein Depot. Es hängt
  optional an einem **Bankkontakt**, über den die Bank per FinTS
  abgefragt wird. Ein Bargeldkonto hat keinen Bankkontakt; seine Buchungen
  kommen von Hand.
- **Buchung** (Transaktion) ist ein Umsatz eines Kontos mit Datum, Betrag,
  Gegenseite und Verwendungszweck. Tags, Notiz, Steuer-Markierung,
  Aufteilung und verknüpfte Belege gehören dem Nutzer, nicht der Bank.
- **Tag** ist ein Schlagwort an einer Buchung. Die KI schlägt Tags vor,
  übernommen wird nur, was der Nutzer bestätigt (oder in der Stapelaktion
  erlaubt).
- **Sektion** ist eine Gruppe von Konten in der Übersicht (zum Beispiel
  „Girokonten“, „Depots“). Die Zuordnung konfiguriert der Nutzer.
- **Position** ist ein Wertpapier über alle Depots hinweg, erkannt am
  Schlüssel (ISIN oder WKN).
- **Basket** und **Sammelmappe** gelten modulübergreifend, siehe
  `sammelmappen.md`. Buchungen und Wertpapiere lassen sich ablegen.

## Seiten

| Kürzel | Seite | Pfad | Recht |
|---|---|---|---|
| `UEB` | Übersicht | `/finanzen` | `finance.view` |
| `KON` | Konten | `/finanzen/konten` | `finance.view` |
| `BUC` | Buchungen eines Kontos, einer Sektion oder einer Sammelmappe | `/finanzen/uebersicht/konto/:id`, `/finanzen/uebersicht/sektion/:name`, `/finanzen/sammelmappe/:collectionId` | `finance.view` |
| `BNE` | Bargeldbuchung erfassen | `/finanzen/umsaetze/neu` | `finance.view` |
| `BDT` | Buchungsdetails | `/finanzen/umsaetze/:id` | `finance.view` |
| `BKL` | Bankkontakte | `/finanzen/bankkontakte` | `finance.accounts.manage` |
| `BKD` | Bankkontakt | `/finanzen/bankkontakte/:id`, `/finanzen/bankkontakte/neu` | `finance.accounts.manage` |
| `SYN` | Sync-Zeiten | `/finanzen/bankkontakte/:id/zeiten` | `finance.accounts.manage` |
| `POR` | Portfolio | `/finanzen/portfolio` | `finance.view` |
| `POS` | Position | `/finanzen/portfolio/:key` | `finance.view` |
| `KUR` | Kurse | `/finanzen/kurse` | `finance.view` |
| `PRG` | Prognose | `/finanzen/prognose` | `finance.view` |
| `ZAH` | Erwartete Zahlungen | `/finanzen/zahlungen` | `finance.view` |
| `ANO` | Anomalien | `/finanzen/anomalien` | `finance.view` |
| `STR` | Steuer: Belege nach Anlage | `/finanzen/steuer` | `finance.view` und `documents.view` |
| `BET` | Betriebe | `/finanzen/betriebe` | `finance.view` |
| `BTD` | Betrieb | `/finanzen/betriebe/:id` | `finance.view` |
| `FSA` | Steuer: Freistellungsaufträge | `/finanzen/freistellungsauftraege` | `finance.view` |
| `BAB` | Belegabgleich | `/finanzen/belegabgleich` | `finance.view` |
| `ZUG` | Einstellungen: Konto-Zugriff | `/finanzen/admin/zugriff` | `finance.admin` |
| `KIT` | Einstellungen: KI-Tagging | `/finanzen/ki-tagging` | `data.manage` |
| `HLF` | Hilfe: Bankkontakte | `/finanzen/bankkontakte/hilfe` | `finance.accounts.manage` |

Das Untermenü zeigt „Übersicht“, „Erwartete Zahlungen“, „Anomalien“,
„Portfolio“, „Kurse“, „Bankkontakte“, „Prognose“, „Steuer“ (mit „Belege
nach Anlage“, „Betriebe“ und „Freistellungsaufträge“), „Belegabgleich“, „Einstellungen“ (mit
„Konto-Zugriff“, „KI-Tagging“ und darunter „Mein Profil“) und „Konten“.
Die alten Pfade `/finanzen/umsaetze`, `/finanzen/analyse` und
`/finanzen/lastschriften` leiten auf Übersicht bzw. Erwartete Zahlungen um.

---

## UEB: Übersicht (`/finanzen`)

Die Seite zeigt die Konten nach Sektionen gruppiert, je Konto Name, Bank,
Saldo und Datum des letzten Standes, je Sektion die Summe. Darüber
steht eine Kachel mit der Zahl der offenen Anomalien. Ein Konto ohne
Zuordnung steht in „Weitere Konten“.

### FIN-UEB-01 Buchungen eines Kontos öffnen

- **Wo:** Zeile eines Kontos
- **Recht:** `finance.view`
- **Vorbedingung:** mindestens ein sichtbares Konto
- **Schritte:**
  1. Zeile anklicken oder mit Enter öffnen.
- **Ergebnis:** Seite `BUC` für dieses Konto (`/finanzen/uebersicht/konto/:id`).
- **Fehler und Grenzfälle:** Ein geschlossenes Konto wird nur gezeigt,
  wenn es in der Konfiguration eingeblendet ist.
- **Test:** –

### FIN-UEB-02 Buchungen einer Sektion öffnen

- **Wo:** Überschrift einer Sektion
- **Recht:** `finance.view`
- **Vorbedingung:** Sektion mit mindestens einem Konto
- **Schritte:**
  1. Überschrift anklicken.
- **Ergebnis:** Seite `BUC` mit den Buchungen aller Konten der Sektion
  (`/finanzen/uebersicht/sektion/:name`).
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-UEB-03 Anomalien öffnen

- **Wo:** Kachel „Anomalien“ über den Sektionen
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Kachel anklicken.
- **Ergebnis:** Seite `ANO`.
- **Fehler und Grenzfälle:** Ohne offene Anomalien zeigt die Kachel „0“ und
  führt trotzdem auf die Seite.
- **Test:** –

### FIN-UEB-04 Übersicht konfigurieren

- **Wo:** Knopf „Übersicht konfigurieren“ in `#actions`
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken; Dialog öffnet sich mit den Sektionen und darunter den
     Konten.
  2. Sektionen umbenennen, neu anlegen, löschen oder mit den Pfeilen
     umsortieren.
  3. Konten einer Sektion zuordnen und innerhalb der Sektion sortieren;
     geschlossene Konten ein- oder ausblenden.
  4. „Speichern“.
- **Ergebnis:** Übersicht zeigt die neue Anordnung; sie ist je Nutzer
  gespeichert und bleibt nach Neuladen.
- **Fehler und Grenzfälle:** Eine Sektion mit Konten lässt sich nicht
  löschen, ohne die Konten vorher zu verschieben. „Abbrechen“ verwirft.
- **Test:** –

---

## KON: Konten (`/finanzen/konten`)

Tabelle aller sichtbaren Konten mit Bezeichnung, Typ, Währung, IBAN oder
Kontonummer, Bankkontakt, Status (offen oder geschlossen) und Saldo.

### FIN-KON-01 Konto anlegen

- **Wo:** Knopf „Neues Konto“
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken; Dialog „Neues Konto“.
  2. Label eingeben (zum Beispiel `Haushaltskasse`).
  3. Kontotyp wählen: Giro, Tagesgeld, Festgeld, Kredit, Depot, Bausparen,
     Kreditkarte, Bargeld oder Sonstige.
  4. Währung (vorbelegt EUR), optional Kontonummer, IBAN und Bankzugang.
  5. „Speichern“.
- **Ergebnis:** Zeile erscheint in der Tabelle und in der Übersicht unter
  „Weitere Konten“, bis es einer Sektion zugeordnet ist.
- **Fehler und Grenzfälle:** Label ist Pflicht. Ein Bargeldkonto braucht
  keinen Bankzugang; alle anderen Typen bekommen ihre Buchungen nur über
  einen Bankkontakt oder bleiben leer.
- **Test:** –

### FIN-KON-02 Stammdaten bearbeiten

- **Wo:** Stift-Knopf in der Zeile
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** Konto vorhanden
- **Schritte:**
  1. Stift drücken; Dialog „Stammdaten bearbeiten“ mit denselben Feldern
     wie beim Anlegen.
  2. Felder ändern; zum Schließen „Geschlossen“ anhaken und das
     Schließdatum setzen.
  3. „Speichern“.
- **Ergebnis:** Tabelle und Übersicht zeigen die neuen Werte; ein
  geschlossenes Konto verschwindet aus der Übersicht, sofern geschlossene
  dort ausgeblendet sind.
- **Fehler und Grenzfälle:** Das Schließdatum ist Pflicht, sobald
  „Geschlossen“ gesetzt ist. Der Kontotyp eines Kontos mit Buchungen lässt
  sich ändern, die Buchungen bleiben.
- **Test:** –

### FIN-KON-03 Bargeldbuchung aus der Kontenliste

- **Wo:** Knopf „Manuelle Buchung“ in der Zeile eines Bargeldkontos
- **Recht:** `finance.view` und `write` auf dem Konto
- **Vorbedingung:** Konto vom Typ Bargeld
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Seite `BNE` mit diesem Konto vorausgewählt.
- **Fehler und Grenzfälle:** Bei anderen Kontotypen fehlt der Knopf.
- **Test:** –

### FIN-KON-04 Buchungen des Kontos öffnen

- **Wo:** Zeile
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Zeile anklicken.
- **Ergebnis:** Seite `BUC` des Kontos.
- **Fehler und Grenzfälle:** keine
- **Test:** –

---

## BUC: Buchungen (`/finanzen/uebersicht/konto/:id`, `…/sektion/:name`, `/finanzen/sammelmappe/:collectionId`)

Die Seite listet Buchungen nach Tagen gruppiert, je Karte Gegenseite,
Verwendungszweck, Tags, Betrag und Symbole für Beleg, Notiz, Steuer und
Aufteilung. Die Toolbar zeigt Suche, Filter, Sortierung, Ergebniszahl und
die Summe Σ der gefilterten Buchungen. Bei einem Depot steht über der
Liste der Bestand mit den Positionen, darunter realisierte Gewinne und
Verluste je Jahr. Die Seite zeigt höchstens eine feste Zahl Buchungen je
Ladevorgang und sagt am Ende, wenn der Filter enger sein muss.

### FIN-BUC-01 Suchen

- **Wo:** Suchfeld der Toolbar (`/` fokussiert es)
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Begriff eingeben, zum Beispiel `Strom`.
- **Ergebnis:** Nach kurzer Verzögerung zeigt die Liste nur Buchungen,
  deren Gegenseite, Verwendungszweck, Notiz oder Tag den Begriff enthält;
  `q` steht in der URL, Σ und Ergebniszahl passen sich an.
- **Fehler und Grenzfälle:** Escape im Feld leert es. Ein Reload mit `q`
  zeigt dieselbe Liste.
- **Test:** –

### FIN-BUC-02 Filtern

- **Wo:** Knopf „Filter“ der Toolbar; Panel bleibt offen (Schalter mit
  Zähler)
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Filter öffnen.
  2. Zeitraum über die Schnellwahl (Jahr, Monat oder Von/Bis), Tags,
     Steuer (nur steuerrelevant, nur nicht steuerrelevant), Betrag ab/bis,
     Richtung (Einnahmen, Ausgaben) und Sammelmappe setzen.
- **Ergebnis:** Liste, Σ und Ergebniszahl folgen; jeder Filter steht als
  Chip über der Liste und in der URL; ein Chip lässt sich einzeln
  entfernen.
- **Fehler und Grenzfälle:** „Betrag ab“ größer „Betrag bis“ liefert
  eine leere Liste, keinen Fehler. Die Zahl der Chips entspricht dem
  Zähler am Filter-Knopf.
- **Test:** –

### FIN-BUC-03 Sortieren

- **Wo:** Sortiermenü der Toolbar
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Feld (Datum, Betrag) und Richtung wählen.
- **Ergebnis:** Reihenfolge ändert sich, `sortBy`/`sortDir` stehen in der
  URL.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BUC-04 Buchung öffnen

- **Wo:** Karte einer Buchung
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Karte anklicken oder mit Enter öffnen.
- **Ergebnis:** Seite `BDT`. Zurück landet auf derselben Karte (Anker).
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BUC-05 Auswahlmodus und Mehrfachauswahl

- **Wo:** Knopf „Auswählen“ der Toolbar; Checkbox je Karte
- **Recht:** `finance.view`
- **Vorbedingung:** mindestens eine Buchung
- **Schritte:**
  1. „Auswählen“ drücken.
  2. Karten anhaken; Umschalt+Klick wählt den Bereich, Strg/Cmd+A alles.
- **Ergebnis:** `SelectionBar` erscheint mit Zähler und Summe der
  gewählten Buchungen; Escape beendet den Modus und leert die Auswahl.
  Sobald mindestens eine Buchung gewählt ist, erscheint in der Toolbar
  das Listen-Symbol „Ausgewählte Buchungen“, das die Auswahl als Liste
  zeigt; ohne Auswahl ist es nicht zu sehen.
- **Fehler und Grenzfälle:** Die Auswahl ist unabhängig vom Basket.
- **Test:** `finance.spec.ts` („Auswahl-Counter spiegelt Klick auf
  Selection-Checkbox“, „Pfeiltasten-Navigation in der DataTable bewegt
  den Fokus zeilenweise“)

### FIN-BUC-06 Tags im Stapel setzen

- **Wo:** Aktion „Tags“ in der `SelectionBar`
- **Recht:** `write` auf den Konten
- **Vorbedingung:** Auswahl nicht leer
- **Schritte:**
  1. Aktion drücken; Dialog mit Tag-Liste und Suchfeld.
  2. Tags anhaken (hinzufügen) oder abhaken (entfernen); Umgang mit
     KI-Tags wählen (behalten, übernehmen oder verwerfen).
  3. „Speichern“.
- **Ergebnis:** Alle gewählten Buchungen tragen die Tags; die Karten
  zeigen sie sofort.
- **Fehler und Grenzfälle:** Ohne Auswahl öffnet sich der Dialog nicht.
  Escape schließt ohne Änderung.
- **Test:** `finance.spec.ts` („Batch-Tag-Dialog öffnet sich erst nach
  Auswahl, schließt mit Escape“)

### FIN-BUC-07 Auswahl ablegen (Basket oder Sammelmappe)

- **Wo:** Aktion „Ablegen“ (grünes Import-Symbol) in der `SelectionBar`;
  dieselbe Aktion im Menü einer Karte
- **Recht:** `finance.view`
- **Vorbedingung:** Auswahl nicht leer
- **Schritte:**
  1. „Ablegen“; Dialog mit Basket oben, passenden Mappen und „Neue
     Sammelmappe“.
  2. Ziel wählen, bestätigen.
- **Ergebnis:** Buchungen liegen im Basket (Badge im Hauptmenü zählt
  hoch) oder in der Mappe. Details in `sammelmappen.md`.
- **Fehler und Grenzfälle:** Ein Ding, das schon im Ziel liegt, ist dort
  angehakt.
- **Test:** –

### FIN-BUC-08 Als Regel-Mappe speichern

- **Wo:** Knopf „Als Regel-Mappe“ der Toolbar
- **Recht:** `finance.view`
- **Vorbedingung:** mindestens ein Filter oder Suchbegriff gesetzt
- **Schritte:**
  1. Knopf drücken; Dialog „Als Regel-Sammelmappe speichern“.
  2. Name eingeben, optional Gruppierung der Zwischensummen (Tag, Monat,
     Quartal, Jahr).
  3. „Speichern“, danach „Mappe öffnen“ oder „Schließen“.
- **Ergebnis:** Neue Regel-Mappe, deren Inhalt der aktuelle Filter ist und
  die Zwischensummen zeigt.
- **Fehler und Grenzfälle:** Leerer Name deaktiviert „Speichern“.
- **Test:** –

### FIN-BUC-09 Bargeldbuchung anlegen

- **Wo:** Knopf „Bargeldbuchung“ der Toolbar
- **Recht:** `write` auf dem Konto
- **Vorbedingung:** Bargeldkonto geöffnet
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Seite `BNE` mit diesem Konto.
- **Fehler und Grenzfälle:** Bei einem Bankkonto fehlt der Knopf.
- **Test:** –

### FIN-BUC-10 Summe der gefilterten Buchungen lesen

- **Wo:** Σ in der Toolbar; Popover beim Anklicken
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Σ anklicken.
- **Ergebnis:** Popover mit Einnahmen, Ausgaben und Saldo der Liste; im
  Auswahlmodus zusätzlich die Summe der Auswahl.
- **Fehler und Grenzfälle:** Bei mehreren Währungen je Währung eine Zeile.
- **Test:** –

### FIN-BUC-11 Depotbestand lesen und Position öffnen

- **Wo:** Tabelle „Bestand“ über der Buchungsliste eines Depots
- **Recht:** `finance.view`
- **Vorbedingung:** Konto vom Typ Depot mit Bestand
- **Schritte:**
  1. Zeile einer Position aufklappen: Verlauf des Bestands und Fakten
     (Kaufkurs, Stück, Wert).
  2. Name anklicken.
- **Ergebnis:** Seite `POS` des Wertpapiers.
- **Fehler und Grenzfälle:** Ohne Tageskurs steht der letzte Bank-Snapshot.
- **Test:** –

### FIN-BUC-12 Depot-Transaktion von Hand anlegen oder löschen

- **Wo:** Knopf „Transaktion hinzufügen“ in der Bestandstabelle; Papierkorb
  an einer manuellen Transaktion
- **Recht:** `write` auf dem Depot
- **Vorbedingung:** Depot
- **Schritte:**
  1. Hinzufügen drücken; Datum, Art (Kauf, Verkauf, Ausschüttung), Stück,
     Kurs und Gebühren eintragen, speichern.
  2. Zum Löschen den Papierkorb drücken und bestätigen.
- **Ergebnis:** Bestand und realisierte Gewinne rechnen neu.
- **Fehler und Grenzfälle:** Transaktionen der Bank lassen sich nicht
  löschen; nur manuelle haben den Papierkorb.
- **Test:** –

### FIN-BUC-13 Sammelmappe mit Buchungen öffnen

- **Wo:** Pfad `/finanzen/sammelmappe/:collectionId` (aus den
  Sammelmappen, dem Basket-Drawer oder einem Filter-Chip)
- **Recht:** `finance.view` und Zugriff auf die Mappe
- **Vorbedingung:** Mappe mit Buchungen
- **Schritte:**
  1. Mappe öffnen.
- **Ergebnis:** Dieselbe Liste mit Chip „Sammelmappe: …“; bei einer
  Regel-Mappe mit Gruppierung darüber die Zwischensummen.
- **Fehler und Grenzfälle:** Eine fremde Mappe ohne Freigabe liefert
  „nicht gefunden“ im `#notice`.
- **Test:** –

### FIN-BUC-14 Weitere Buchungen laden

- **Wo:** Hinweis am Ende der Liste
- **Recht:** `finance.view`
- **Vorbedingung:** mehr Buchungen als das Seitenlimit
- **Schritte:**
  1. Bis ans Ende scrollen.
- **Ergebnis:** Hinweis nennt das Limit und bittet, den Zeitraum oder
  Filter einzugrenzen; Σ gilt für alle gefilterten Buchungen, nicht nur
  die gezeigten.
- **Fehler und Grenzfälle:** keine
- **Test:** –

---

## BNE: Bargeldbuchung erfassen (`/finanzen/umsaetze/neu`)

Formular für eine Buchung auf einem Bargeldkonto. Oben steht der
Kontoname, darunter die Richtung, der Betrag, das Datum, der Empfänger,
Tags, Notiz und „Dokumente verknüpfen“. Unten „Zuletzt verwendet“ mit den
letzten Empfängern.

### FIN-BNE-01 Buchung erfassen

- **Wo:** Formular
- **Recht:** `write` auf einem Bargeldkonto
- **Vorbedingung:** mindestens ein Bargeldkonto; sonst steht nur die
  Warnung „kein Bargeldkonto“
- **Schritte:**
  1. Richtung umschalten (Knopf „− Ausgabe“ / „+ Einnahme“, vorbelegt
     Ausgabe).
  2. Betrag eingeben (Platzhalter `0,00`).
  3. Datum setzen; „Heute“ und „Gestern“ als Schnellwahl.
  4. Empfänger eingeben; die Liste schlägt bekannte Namen vor, ein neuer
     Name erscheint als „+ Neu: …“.
  5. Optional Tags und Notiz.
  6. „Speichern“.
- **Ergebnis:** Buchung erscheint im Konto, die Seite kehrt zur
  Buchungsliste zurück; der Empfänger steht künftig unter „Zuletzt
  verwendet“.
- **Fehler und Grenzfälle:** Betrag 0 oder leer wird abgewiesen (rotes
  Banner oben). „Abbrechen“ verwirft. Ein Datum in der Zukunft ist
  erlaubt.
- **Test:** –

### FIN-BNE-02 Empfänger aus „Zuletzt verwendet“ übernehmen

- **Wo:** Chips unter dem Formular
- **Recht:** wie `FIN-BNE-01`
- **Vorbedingung:** frühere Bargeldbuchungen
- **Schritte:**
  1. Chip anklicken.
- **Ergebnis:** Empfänger und dessen letzte Tags stehen im Formular.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BNE-03 Beleg fotografieren

- **Wo:** Kamera-Knopf „Beleg fotografieren“ unter „Dokumente verknüpfen“
- **Recht:** wie `FIN-BNE-01`, zusätzlich `documents.upload`
- **Vorbedingung:** Gerät mit Kamera oder Dateiauswahl
- **Schritte:**
  1. Knopf drücken, Foto aufnehmen oder Datei wählen.
  2. Warten, bis der Status „Beleg wird verarbeitet …“ verschwindet.
- **Ergebnis:** Das Foto wird als Dokument hochgeladen, OCR liest Betrag
  und Datum und füllt leere Felder vor; das Dokument steht unter
  „Ausgewählte Dokumente“ und wird beim Speichern verknüpft.
- **Fehler und Grenzfälle:** Solange der Upload läuft, heißt der
  Speichern-Knopf „Beleg wird verarbeitet …“ und ist gesperrt. Ein
  Upload-Fehler steht unter dem Formular.
- **Test:** –

### FIN-BNE-04 Dokument suchen und verknüpfen

- **Wo:** Suchfeld „Dokument suchen …“ und Lupe
- **Recht:** wie `FIN-BNE-01`, zusätzlich `documents.view`
- **Vorbedingung:** Dokumente vorhanden
- **Schritte:**
  1. Begriff eingeben, Lupe drücken.
  2. In „Gefundene Dokumente“ bei einem Treffer „Auswählen“.
  3. Zum Entfernen in „Ausgewählte Dokumente“ das Kreuz drücken.
- **Ergebnis:** Nach dem Speichern sind die Dokumente mit der Buchung
  verknüpft (Panel „Verknüpfte Belege“ auf `BDT`).
- **Fehler und Grenzfälle:** Kein Treffer zeigt „Nichts gefunden“; ein
  Suchfehler steht rot unter dem Feld.
- **Test:** –

---

## BDT: Buchungsdetails (`/finanzen/umsaetze/:id`)

Detailseite mit Zurück-Pfeil, Blättern durch den Basket, „Ablegen“,
Teilen-Link und „Speichern“. Karten: Kopf mit Betrag, Datum, Gegenseite
und IBAN, „Verknüpfte Belege“, „Tags“, „Notiz“, „KI-Vorschläge“, „Steuer“,
„Aufteilung“, „Weitere Informationen“ und „Wiederkehrende Buchung“ mit
früheren Buchungen derselben Gegenseite.

### FIN-BDT-01 Zurück und Abbrechen

- **Wo:** Pfeil links vom Titel; „Abbrechen“ erscheint statt des Pfeils,
  sobald etwas geändert ist
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Pfeil oder „Abbrechen“ drücken.
- **Ergebnis:** Zurück zur Liste (History, wenn die vorige Seite im Modul
  lag, sonst die Übersicht); ungespeicherte Änderungen werden verworfen.
- **Fehler und Grenzfälle:** keine Rückfrage.
- **Test:** –

### FIN-BDT-02 Durch den Basket blättern

- **Wo:** Pfeile „Vorherige/Nächste Buchung im Basket“ neben dem Titel
- **Recht:** `finance.view`
- **Vorbedingung:** Buchung liegt im Basket mit weiteren Buchungen
- **Schritte:**
  1. Pfeil drücken.
- **Ergebnis:** Nächste Buchung des Baskets öffnet sich; Zähler
  „n von m“ läuft mit.
- **Fehler und Grenzfälle:** Außerhalb des Baskets fehlen die Pfeile.
- **Test:** –

### FIN-BDT-03 Ablegen

- **Wo:** `FileButton` in `#actions`
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken, Ziel wählen (siehe `FIN-BUC-07`).
- **Ergebnis:** Knopf wird grün, solange die Buchung im Basket liegt.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BDT-04 Link teilen

- **Wo:** `ShareLink` in `#actions`
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Link der Seite in der Zwischenablage oder im Teilen-Menü
  des Geräts.
- **Fehler und Grenzfälle:** Der Empfänger braucht selbst Zugriff auf das
  Konto.
- **Test:** –

### FIN-BDT-05 Felder einer Bargeldbuchung ändern

- **Wo:** Kopfkarte
- **Recht:** `write` auf dem Konto
- **Vorbedingung:** Buchung eines Bargeldkontos
- **Schritte:**
  1. Datum, Betrag oder Gegenseite ändern.
  2. „Speichern“.
- **Ergebnis:** Werte sind gespeichert, Liste zeigt sie.
- **Fehler und Grenzfälle:** Bei Bankbuchungen sind diese Felder nur
  lesbar.
- **Test:** –

### FIN-BDT-06 IBAN kopieren

- **Wo:** Kopier-Knopf neben der IBAN der Gegenseite
- **Recht:** `finance.view`
- **Vorbedingung:** Buchung mit IBAN
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** IBAN in der Zwischenablage, kurzer Toast.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BDT-07 Tag hinzufügen oder entfernen

- **Wo:** Karte „Tags“, Feld mit Autovervollständigung und Knopf „Tag
  hinzufügen“
- **Recht:** `write`
- **Vorbedingung:** keine
- **Schritte:**
  1. Tag eintippen, Vorschlag wählen oder Enter; Chip erscheint.
  2. Kreuz am Chip entfernt ihn.
  3. „Speichern“.
- **Ergebnis:** Tags gespeichert; neue Tags stehen künftig in der
  Autovervollständigung.
- **Fehler und Grenzfälle:** Ein Tag kann nur einmal je Buchung stehen.
- **Test:** `finance.spec.ts` („Tag-AutoComplete: Eingeben + Enter fügt
  Chip hinzu“)

### FIN-BDT-08 Notiz schreiben

- **Wo:** Karte „Notiz“
- **Recht:** `write`
- **Vorbedingung:** keine
- **Schritte:**
  1. Text eingeben, „Speichern“.
- **Ergebnis:** Notiz gespeichert; die Karte in der Liste zeigt das
  Notiz-Symbol und die Suche findet den Text.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BDT-09 KI-Vorschläge annehmen oder ablehnen

- **Wo:** Karte „KI-Vorschläge“ mit „Übernehmen“/„Ablehnen“ je Vorschlag
  und „Alle übernehmen“/„Alle ablehnen“
- **Recht:** `write`
- **Vorbedingung:** das KI-Tagging hat Vorschläge für diese Buchung
- **Schritte:**
  1. Je Vorschlag entscheiden oder alle auf einmal.
- **Ergebnis:** Übernommene Tags wandern in die Karte „Tags“, abgelehnte
  verschwinden; die Entscheidung wird sofort gespeichert und fließt in
  spätere Vorschläge ein.
- **Fehler und Grenzfälle:** Ohne Vorschläge fehlt die Karte.
- **Test:** –

### FIN-BDT-10 Steuerrelevanz setzen

- **Wo:** Karte „Steuer“, Checkbox „Buchung ist steuerrelevant“
- **Recht:** `write`
- **Vorbedingung:** keine
- **Schritte:**
  1. Haken setzen oder entfernen, „Speichern“.
- **Ergebnis:** Buchung zählt zu den steuerrelevanten Buchungen des
  Jahres und lässt sich in `BUC` nach Steuer filtern.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BDT-11 Buchung aufteilen

- **Wo:** Karte „Aufteilung“, Knopf „Buchung aufteilen“ bzw. „Aufteilung
  bearbeiten“
- **Recht:** `write`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken; Dialog „Buchung aufteilen“ mit Zeilen aus Teilbetrag,
     Tags und Notiz.
  2. „Teil hinzufügen“ für weitere Zeilen; der Knopf „Restbetrag
     eintragen“ füllt die Differenz in eine Zeile; Kreuz entfernt eine
     Zeile.
  3. „Speichern“.
- **Ergebnis:** Die Karte zeigt die Teile mit Betrag, Tags und Notiz;
  Auswertungen nach Tag rechnen mit den Teilen.
- **Fehler und Grenzfälle:** „Speichern“ bleibt gesperrt, solange die
  Teile nicht genau den Buchungsbetrag ergeben.
- **Test:** –

### FIN-BDT-12 Beleg fotografieren

- **Wo:** Kamera-Knopf in „Verknüpfte Belege“
- **Recht:** `write` und `documents.upload`
- **Vorbedingung:** keine
- **Schritte:**
  1. Foto aufnehmen oder Datei wählen.
- **Ergebnis:** Dokument wird hochgeladen und sofort verknüpft; die Zeile
  erscheint mit Titel und Datum.
- **Fehler und Grenzfälle:** Upload-Fehler als Banner in der Karte.
- **Test:** –

### FIN-BDT-13 Beleg suchen und verknüpfen

- **Wo:** Knopf „Beleg verknüpfen“ öffnet das Panel „Dokument suchen“
- **Recht:** `write` und `documents.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Begriff eingeben, „Suchen“; Treffer mit Vorschau der ersten Seite
     (Auge-Knopf blendet sie ein).
  2. „Verknüpfen“ an einem Treffer.
- **Ergebnis:** Dokument steht unter „Verknüpfte Belege“; auf der
  Dokumentseite erscheint die Buchung umgekehrt.
- **Fehler und Grenzfälle:** „Verknüpfen schließen“ klappt das Panel zu.
- **Test:** –

### FIN-BDT-14 Vorgeschlagene Belege annehmen oder verwerfen

- **Wo:** Abschnitt „Mögliche Treffer“ im Panel
- **Recht:** `write`
- **Vorbedingung:** der Belegabgleich hat Kandidaten (Betrag und Datum
  passen)
- **Schritte:**
  1. „Annehmen“ oder „Verwerfen“ je Treffer.
- **Ergebnis:** Angenommen = verknüpft; verworfen = taucht nicht wieder
  auf.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BDT-15 Beleg öffnen oder Verknüpfung trennen

- **Wo:** Titel des Belegs (öffnet) und Kreuz „Belegverknüpfung trennen“
- **Recht:** öffnen `documents.view`, trennen `write`
- **Vorbedingung:** verknüpfter Beleg
- **Schritte:**
  1. Titel drücken: Dokumentseite mit Rücksprung zur Buchung.
  2. Kreuz drücken, Rückfrage bestätigen.
- **Ergebnis:** Verknüpfung entfernt; das Dokument bleibt bestehen.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BDT-16 Wiederkehrende Buchung ansehen und Tags übernehmen

- **Wo:** Karte „Wiederkehrende Buchung“ mit früheren Buchungen derselben
  Gegenseite
- **Recht:** `finance.view`; übernehmen `write`
- **Vorbedingung:** frühere Buchungen mit gleicher Gegenseite
- **Schritte:**
  1. Zeile anklicken; Dialog „Wiederkehrende Buchung“ mit Datum,
     Wertstellung, Betrag, Gegenseite, IBAN, Verwendung und Tags.
  2. „Transaktion öffnen“ wechselt dorthin, „Tags übernehmen“ kopiert die
     Tags in die aktuelle Buchung.
- **Ergebnis:** Tags stehen (noch ungespeichert) in der Karte „Tags“.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BDT-17 Bargeldbuchung löschen

- **Wo:** Knopf „Löschen“ am Seitenende
- **Recht:** `write`
- **Vorbedingung:** Buchung eines Bargeldkontos
- **Schritte:**
  1. Knopf drücken, Rückfrage bestätigen.
- **Ergebnis:** Buchung ist weg, Seite kehrt zur Liste zurück.
- **Fehler und Grenzfälle:** Bankbuchungen haben den Knopf nicht.
- **Test:** –

---

## BKL: Bankkontakte (`/finanzen/bankkontakte`)

Tabelle der FinTS-Zugänge mit Name, Bank, letztem Sync, nächstem
geplanten Sync und Knopf „Sync jetzt“. Darüber Karten „TAN offen“ (ein
Sync wartet auf eine TAN) und „Nächster Sync“. Hintergrund in `HLF`. Wartet ein Bankkontakt auf
eine TAN, trägt das Gebäude-Symbol „Bankkontakte“ in der Untermenü-Zeile
der Finanzen eine gelbe Zahl (so viele wie auf der Karte „TAN offen“), auf
jeder Seite des Moduls.

### FIN-BKL-01 Bankkontakt anlegen

- **Wo:** Knopf „Neu anlegen“
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken: Seite `BKD` unter `/finanzen/bankkontakte/neu`.
  2. Name, Bankleitzahl, Anmeldename, Server-URL und PIN eintragen,
     „Speichern“.
  3. „Abrufen“ holt die TAN-Verfahren der Bank; eines wählen und speichern.
- **Ergebnis:** Kontakt steht in der Tabelle; unter „Nicht zugeordnete
  Bankkonten“ erscheinen die Konten der Bank.
- **Fehler und Grenzfälle:** Falsche PIN oder URL meldet die Bank beim
  Abrufen; die Meldung steht als Banner. Die PIN wird nie angezeigt.
- **Test:** –

### FIN-BKL-02 Sync jetzt

- **Wo:** Knopf „Sync jetzt“ in der Zeile
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** Kontakt mit TAN-Verfahren und zugeordneten Konten
- **Schritte:**
  1. Knopf drücken.
  2. Verlangt die Bank eine TAN, öffnet sich der TAN-Dialog
     (`FIN-BKL-03`).
- **Ergebnis:** Neue Buchungen stehen in den Konten, „Letzter Sync“ zeigt
  jetzt.
- **Fehler und Grenzfälle:** Ein laufender Sync sperrt den Knopf; ein
  Fehler der Bank steht in der Zeile.
- **Test:** –

### FIN-BKL-03 TAN eingeben

- **Wo:** Dialog „TAN erforderlich“ (öffnet sich bei Bedarf überall im
  Modul)
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** Bank hat eine TAN angefordert
- **Schritte:**
  1. Herausforderung lesen (Text; bei photoTAN das Bild scannen).
  2. TAN eintippen, „Bestätigen“.
- **Ergebnis:** Sync läuft weiter.
- **Fehler und Grenzfälle:** „Abbrechen“ bricht den Sync ab. Nach einem
  endgültigen Fehler heißt der Knopf „Schließen“ und zeigt die Meldung
  der Bank. Eine offene TAN steht als Karte „TAN offen“, von der aus sich
  der Dialog wieder öffnen lässt.
- **Test:** –

### FIN-BKL-04 Bankkontakt öffnen

- **Wo:** Zeile
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Zeile anklicken.
- **Ergebnis:** Seite `BKD`.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BKL-05 Hilfe öffnen

- **Wo:** Fragezeichen-Knopf in `#actions`
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Seite `HLF`.
- **Fehler und Grenzfälle:** keine
- **Test:** –

---

## BKD: Bankkontakt (`/finanzen/bankkontakte/:id`)

Detailseite mit Karten „Stammdaten“, „Sync“, „Nicht zugeordnete
Bankkonten“, „Konten“ und „Gefahrenzone“.

### FIN-BKD-01 Stammdaten ändern

- **Wo:** Karte „Stammdaten“
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Name, Bankleitzahl, Anmeldename, Server-URL oder PIN ändern.
  2. „Speichern“.
- **Ergebnis:** Werte gespeichert; eine neue PIN gilt ab dem nächsten
  Sync.
- **Fehler und Grenzfälle:** Das PIN-Feld ist leer und bleibt beim
  Speichern unverändert, wenn nichts eingegeben wird.
- **Test:** –

### FIN-BKD-02 TAN-Verfahren abrufen und wählen

- **Wo:** Karte „Stammdaten“, Knopf „Abrufen“ neben „TAN-Verfahren“
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** Zugangsdaten gespeichert
- **Schritte:**
  1. „Abrufen“; die Liste füllt sich mit den Verfahren der Bank.
  2. Verfahren wählen, „Speichern“.
- **Ergebnis:** Verfahren steht am Kontakt; Syncs nutzen es.
- **Fehler und Grenzfälle:** Bank nicht erreichbar oder Zugang abgelehnt:
  Banner mit der Meldung.
- **Test:** –

### FIN-BKD-03 Sync jetzt

- **Wo:** Karte „Sync“, Knopf „Sync jetzt“
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** wie `FIN-BKL-02`
- **Schritte:** wie `FIN-BKL-02`
- **Ergebnis:** wie `FIN-BKL-02`; die Karte zeigt den Verlauf des Laufs.
- **Fehler und Grenzfälle:** wie `FIN-BKL-02`
- **Test:** –

### FIN-BKD-04 Ab Datum abrufen

- **Wo:** Karte „Sync“, Knopf „Ab Datum abrufen …“
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken; Dialog mit Datumsfeld.
  2. Datum wählen; liegt es mehr als 90 Tage zurück, warnt der Dialog,
     dass die Bank eine TAN verlangen wird.
  3. Bestätigen.
- **Ergebnis:** Buchungen ab dem Datum werden geholt; schon vorhandene
  werden nicht doppelt angelegt.
- **Fehler und Grenzfälle:** Manche Banken liefern höchstens ein Jahr
  zurück; die Meldung der Bank erscheint im Verlauf.
- **Test:** –

### FIN-BKD-05 Sync-Zeiten bearbeiten

- **Wo:** Karte „Sync“, Knopf „Sync-Zeiten bearbeiten“
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Seite `SYN`.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BKD-06 Bankkonto importieren, verknüpfen oder ignorieren

- **Wo:** Karte „Nicht zugeordnete Bankkonten“
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** die Bank meldet Konten, die noch keinem Konto der App
  zugeordnet sind
- **Schritte:**
  1. „Importieren“ legt ein neues Konto mit Typ, Währung, IBAN und
     Bezeichnung der Bank an.
  2. „Verknüpfen“ wählt ein bestehendes Konto (zum Beispiel eines, das
     vorher von Hand angelegt war).
  3. „Ignorieren“ blendet das Bankkonto aus.
- **Ergebnis:** Zeile verschwindet aus der Karte; das Konto steht unter
  „Konten“ und wird beim nächsten Sync befüllt.
- **Fehler und Grenzfälle:** Ein ignoriertes Konto lässt sich über
  „Ignorierte anzeigen“ wieder einblenden.
- **Test:** –

### FIN-BKD-07 Konto des Kontakts öffnen

- **Wo:** Karte „Konten“
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** zugeordnete Konten
- **Schritte:**
  1. Zeile anklicken.
- **Ergebnis:** Seite `BUC` des Kontos.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BKD-08 Bankkontakt löschen

- **Wo:** Karte „Gefahrenzone“, Knopf „Löschen“
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken, Rückfrage mit dem Namen des Kontakts bestätigen.
- **Ergebnis:** Kontakt und Zugangsdaten sind weg; die Konten bleiben
  mit ihren Buchungen, aber ohne Bankzugang.
- **Fehler und Grenzfälle:** keine Wiederherstellung.
- **Test:** –

---

## SYN: Sync-Zeiten (`/finanzen/bankkontakte/:id/zeiten`)

### FIN-SYN-01 Zeitplan setzen

- **Wo:** Formular mit Zeitzone und Zeitfenstern
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Zeitzone wählen.
  2. Zeitfenster hinzufügen: Wochentage anhaken, Uhrzeit `HH:MM`
     eintragen; weitere Fenster mit „Hinzufügen“, Kreuz entfernt eines.
  3. „Speichern“.
- **Ergebnis:** „Nächster Sync“ auf `BKL` zeigt den nächsten Termin; der
  Server synchronisiert zu diesen Zeiten ohne Zutun, solange keine TAN
  nötig ist.
- **Fehler und Grenzfälle:** Ohne Fenster gibt es keinen automatischen
  Sync. Eine ungültige Uhrzeit wird im Feld markiert.
- **Test:** –

---

## POR: Portfolio (`/finanzen/portfolio`)

Übersicht aller Depots: Kennzahlen (Wert, Einstand, Gewinn, Rendite),
Performance, „Zu prüfen“ (Belegabgleich der Depots), Positionstabelle,
Analyse (Allokation, Erträge, Sparpläne), realisierte Gewinne „Pro Jahr“
und die Transaktionen.

### FIN-POR-01 Aktualisieren

- **Wo:** Knopf „Aktualisieren“
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Kurse werden vom Provider geholt, Werte rechnen neu.
- **Fehler und Grenzfälle:** Außerhalb der Handelszeiten bleiben die
  Kurse; ein Provider-Fehler steht als Banner.
- **Test:** –

### FIN-POR-02 Filtern

- **Wo:** Filter-Panel (Depots, geschlossene Depots, Wertpapier, Art,
  Jahr)
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Panel öffnen, Werte setzen.
- **Ergebnis:** Kennzahlen, Tabellen und Analyse folgen dem Filter; Chips
  und URL spiegeln ihn.
- **Fehler und Grenzfälle:** Ein Klick auf eine Zeile in „Pro Jahr“ setzt
  den Jahresfilter.
- **Test:** –

### FIN-POR-03 Belege einlesen

- **Wo:** Knöpfe „Belege einlesen“, „Belege neu einlesen“, „Aus Giro
  ableiten“
- **Recht:** `finance.view`
- **Vorbedingung:** Depot-Abrechnungen oder Depotauszüge in den Dokumenten
- **Schritte:**
  1. „Belege einlesen“ liest neue Abrechnungen; „neu einlesen“ auch schon
     gelesene; „Aus Giro ableiten“ erzeugt Depot-Transaktionen aus
     Wertpapier-Buchungen des Girokontos.
- **Ergebnis:** Neue Transaktionen und Bestandsstände; Unstimmiges
  landet unter „Zu prüfen“.
- **Fehler und Grenzfälle:** Der Lauf ist ein Job; der Knopf zeigt den
  Fortschritt.
- **Test:** –

### FIN-POR-04 Zeitraum der Performance wählen

- **Wo:** Abschnitt „Performance“, Umschalter 1M / YTD / 1J / 3J / Max und
  „Wert oder Rendite zeigen“
- **Recht:** `finance.view`
- **Vorbedingung:** Kurshistorie
- **Schritte:**
  1. Zeitraum wählen.
- **Ergebnis:** TWR, XIRR und Wertverlauf mit investiertem Kapital für
  den Zeitraum; `period` steht in der URL.
- **Fehler und Grenzfälle:** Tage ohne Kurs erscheinen als Lücke, nicht
  als Nullwert; bei mehreren Währungen je Währung eine Gruppe.
- **Test:** –

### FIN-POR-05 Zu prüfen: Abweichungen bearbeiten

- **Wo:** Abschnitt „Zu prüfen“ mit Gruppen „Beleg und Buchung weichen
  ab“, „Thesaurierung als Dividende gebucht“, „Bestand ohne passende
  Transaktion“, „Erkennung unsicher“, „Neue Wertpapiere“, „Abrechnungen
  ohne Depot“, „Depotauszüge ohne Depot“, „Weitere ignorierte Belege“
- **Recht:** `write` auf dem Depot
- **Vorbedingung:** der Belegabgleich hat etwas gefunden
- **Schritte:**
  1. Je Zeile „Übernehmen“ (Belegwert gilt), „Korrigieren“, „Aufnehmen“
     (neues Wertpapier ins Depot), „Ignorieren“ bzw. „Für Depots
     ignorieren“ oder „Wieder berücksichtigen“/„Wieder vorschlagen“.
- **Ergebnis:** Zeile verschwindet aus der Gruppe; Bestand und
  Transaktionen passen sich an.
- **Fehler und Grenzfälle:** Ein ignorierter Beleg steht unter „Weitere
  ignorierte Belege“ und lässt sich zurückholen.
- **Test:** –

### FIN-POR-06 Position öffnen

- **Wo:** Zeile der Positionstabelle; Balken der Allokation; Zeile der
  Sparpläne
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Zeile anklicken.
- **Ergebnis:** Seite `POS`.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-POR-07 Allokation und Erträge umschalten

- **Wo:** Abschnitt „Analyse“: „Aufteilen nach“ (Wertpapier, Art,
  Währung) und „Erträge je Monat oder Jahr“
- **Recht:** `finance.view`
- **Vorbedingung:** Bestand
- **Schritte:**
  1. Umschalter wählen.
- **Ergebnis:** Balken bzw. Reihen wechseln; über der Schwelle (Standard
  10 %, einstellbar) steht ein Hinweis am Balken.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-POR-08 Weitere Transaktionen laden

- **Wo:** Knopf „Mehr laden“ unter der Transaktionstabelle
- **Recht:** `finance.view`
- **Vorbedingung:** mehr Transaktionen als geladen
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Nächste Seite hängt sich an.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-POR-09 Depot erst ab einem Tag betrachten

- **Wo:** Mehr-Menü (⋮) › „Betrachten ab …“
- **Recht:** `finance.view` mit Schreibzugriff auf das Depot
- **Vorbedingung:** ein Depot mit alter Geschichte (etwa ein
  Jahresdepotauszug aus einer früheren Zeit)
- **Schritte:**
  1. Beim Depot einen Tag wählen und „Übernehmen“ drücken.
  2. Die Nachfrage bestätigen.
- **Ergebnis:** Bestände und aus Belegen oder Buchungen gelesene
  Transaktionen vor dem Tag werden gelöscht und nicht mehr eingelesen;
  Bestandsabgleich, Performance und Transaktionen beginnen an dem Tag.
  Die Belege bleiben im Dokumentmodul.
- **Fehler und Grenzfälle:** Von Hand erfasste Transaktionen bleiben,
  zählen aber nicht. Ein leeres Feld betrachtet wieder die ganze
  Geschichte; „Belege einlesen“ holt die älteren Stände dann zurück.
- **Test:** –

### FIN-POR-10 Steuersicht eines Jahres lesen

- **Wo:** Abschnitt „Steuersicht“, Auswahl des Steuerjahres rechts
- **Recht:** `finance.view`; die Gegenprobe mit der Jahressteuerbescheinigung
  zusätzlich `documents.view`
- **Vorbedingung:** ein Verkauf, eine Ausschüttung oder eine Steuer im Jahr
- **Schritte:**
  1. Jahr wählen.
- **Ergebnis:** Topf Aktien und Topf Sonstige mit Gewinnen und Verlusten
  (FIFO je Depot, vor Steuern), Verlustvortrag aus dem Vorjahr und ins
  nächste Jahr, Erträge vor Steuern, Kapitalerträge nach Verrechnung,
  einbehaltene Steuern nach Art, die Verkäufe des Jahres und — wenn eine
  Jahressteuerbescheinigung gelesen ist — die Gegenprobe Zeile für Zeile.
  Das Jahr steht in der Adresse (`taxYear`).
- **Fehler und Grenzfälle:** Ein Papier ohne bekannte Art zählt unter
  „Sonstige“ und trägt ein Fragezeichen. Steuern, deren Beleg die einzelnen
  Steuern nicht lesbar aufführt, stehen unter „Nicht aufgeteilt“. Ein
  Betrag in Fremdwährung ohne Wechselkurs für seinen Tag fehlt und wird
  genannt. Geschlossene Depots zählen immer mit.
- **Test:** –

---

## POS: Position (`/finanzen/portfolio/:key`)

Seite eines Wertpapiers über alle Depots: Kennzahlen, Performance,
Sparplan, Verlauf (Wert oder Kurs), Nachrichten, Depots und Zuordnung,
Bestandsabgleich, Verkäufe, Pro Jahr, Transaktionen.

### FIN-POS-01 Aktualisieren und Link teilen

- **Wo:** `#actions`
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. „Aktualisieren“ holt den Kurs; `ShareLink` kopiert den Link.
- **Ergebnis:** wie `FIN-POR-01` und `FIN-BDT-04`.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-POS-02 Verlauf lesen

- **Wo:** Abschnitt „Verlauf“ mit Umschalter Wert/Kurs und Zeitraum
- **Recht:** `finance.view`
- **Vorbedingung:** Kurshistorie
- **Schritte:**
  1. Umschalten.
- **Ergebnis:** Diagramm wechselt; Zeitraum in `period`.
- **Fehler und Grenzfälle:** wie `FIN-POR-04`
- **Test:** –

### FIN-POS-03 Nachrichten lesen

- **Wo:** Abschnitt „Nachrichten“
- **Recht:** `finance.view`
- **Vorbedingung:** Nachrichtenquelle für das Papier (EODHD oder Yahoo
  RSS)
- **Schritte:**
  1. Abschnitt öffnen; Zeile anklicken.
- **Ergebnis:** Nachricht öffnet sich in neuem Tab; sie gilt als gelesen,
  der Zähler auf der Kurs-Kachel sinkt.
- **Fehler und Grenzfälle:** Ohne Quelle steht „Keine Nachrichten“.
- **Test:** –

### FIN-POS-04 Zuordnung zu Depots ändern

- **Wo:** Abschnitt „Zuordnung zu Depots“ mit „Ablegen“ und „Aus Depot
  entfernen“
- **Recht:** `write` auf dem Depot
- **Vorbedingung:** keine
- **Schritte:**
  1. Depot wählen und bestätigen bzw. entfernen und Rückfrage bestätigen.
- **Ergebnis:** Papier zählt zum Bestand des Depots oder nicht mehr.
- **Fehler und Grenzfälle:** Ein Papier mit Bestand der Bank lässt sich
  nicht entfernen, solange die Bank es meldet.
- **Test:** –

### FIN-POS-05 Bestandsabgleich prüfen

- **Wo:** Abschnitt „Bestandsabgleich“; Zeile öffnet den Dialog zur
  Abrechnung
- **Recht:** `finance.view`
- **Vorbedingung:** Bestandsstände aus Depotauszügen
- **Schritte:**
  1. Zeile anklicken.
- **Ergebnis:** Dialog zeigt die gelesene Abrechnung mit den im Text
  verankerten Werten und den Beleg daneben.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-POS-06 Verkäufe, Pro Jahr und Transaktionen lesen

- **Wo:** untere Abschnitte
- **Recht:** `finance.view`
- **Vorbedingung:** Transaktionen
- **Schritte:**
  1. Lesen; eine Zeile in „Pro Jahr“ filtert die Transaktionen auf das
     Jahr.
- **Ergebnis:** realisierter Gewinn je Verkauf (FIFO) und je Jahr.
- **Fehler und Grenzfälle:** keine
- **Test:** –

---

## KUR: Kurse (`/finanzen/kurse`)

Kacheln aller gehaltenen Wertpapiere mit Kurs, Tagesänderung, Sparkline
und Zähler ungelesener Nachrichten; darüber die Gesamtsumme.

### FIN-KUR-01 Kurse abrufen

- **Wo:** Knopf „Kurse jetzt abrufen“
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Kacheln zeigen neue Kurse und Uhrzeit.
- **Fehler und Grenzfälle:** wie `FIN-POR-01`
- **Test:** –

### FIN-KUR-02 Depots eingrenzen und Zeitspanne wählen

- **Wo:** Filter „Depots eingrenzen“ und Umschalter der Zeitspanne
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Depots wählen, Zeitspanne wählen.
- **Ergebnis:** Kacheln und Sparklines folgen; Einstellungen in der URL.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-KUR-03 Kachel öffnen

- **Wo:** Kachel; Nachrichten-Badge
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Kachel anklicken, oder das Badge „n neue Nachrichten“.
- **Ergebnis:** Seite `POS`, beim Badge direkt beim Abschnitt
  „Nachrichten“.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-KUR-04 Zum Portfolio

- **Wo:** Knopf „Portfolio“
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Seite `POR`.
- **Fehler und Grenzfälle:** keine
- **Test:** –

---

## PRG: Prognose (`/finanzen/prognose`)

Langfristplanung des Haushalts: Personen mit Geburtsdatum und
Zeitpunkten (Ausstieg aus dem Beruf, Rentenbeginn), Einträge (Gehalt,
sonstige Einnahme, Rente/Pension, Kapitallebensversicherung,
Vermögen/Anlage, Lebenshaltung, Krankenversicherung, Ausgabe), Annahmen
und Szenarien. Karten: „Wann aufhören?“, Vergleich aller Kombinationen,
Robustheit, Zielalter, Zeitleiste, Jahr im Detail, „Plan und
Wirklichkeit“, „Haushalt“, „Annahmen und Szenario“ mit Stresstest,
Hinterbliebenen, Ausgaben im Alter und Ausgleich von Abschlägen. Eine
Prognose gehört ihrem Besitzer und kann mit Lese- oder Schreibrecht
geteilt werden; wer eine geteilte angeboten bekommt, kann „Zur geteilten
Prognose wechseln“.

### FIN-PRG-01 Person anlegen, bearbeiten, entfernen

- **Wo:** Knopf „Person“ in `#actions`, „Erste Person anlegen“ im leeren
  Zustand; Stift und Papierkorb in der Karte „Haushalt“
- **Recht:** `finance.view` und Schreibrecht an der Prognose
- **Vorbedingung:** keine
- **Schritte:**
  1. „Person“; Dialog „Neue Person“ mit Bezeichnung und Geburtsdatum.
  2. „Speichern“ (gesperrt, solange ein Feld leer ist).
  3. Entfernen fragt nach und löscht die Person mit ihren Einträgen und
     Zeitpunkten.
- **Ergebnis:** Person steht im Haushalt; die Karten rechnen.
- **Fehler und Grenzfälle:** Ohne Person sind „Eintrag“ und die
  Auswertungen gesperrt.
- **Test:** –

### FIN-PRG-02 Zeitpunkt anlegen oder ändern

- **Wo:** Link „Anlegen“ in „Wann aufhören?“, Zeitpunkte in der Karte
  „Haushalt“
- **Recht:** Schreibrecht
- **Vorbedingung:** Person
- **Schritte:**
  1. Dialog „Neuer Zeitpunkt“: Person, Art (zum Beispiel Ausstieg aus dem
     Beruf, Rentenbeginn), Bezeichnung, Alter oder Datum.
  2. „Speichern“; im Bearbeiten-Dialog gibt es „Löschen“ links.
- **Ergebnis:** Der Zeitpunkt steht an der Person und in der Zeitleiste;
  Einträge können sich darauf beziehen („bis Ausstieg der Person“).
- **Fehler und Grenzfälle:** Ein Zeitpunkt, auf den Einträge zeigen, lässt
  sich löschen; die Einträge laufen dann bis zum Ende.
- **Test:** –

### FIN-PRG-03 Eintrag anlegen, bearbeiten, löschen

- **Wo:** Knopf „Eintrag“ in `#actions` und je Gruppe im Haushalt; Zeile
  eines Eintrags
- **Recht:** Schreibrecht
- **Vorbedingung:** mindestens eine Person
- **Schritte:**
  1. Dialog: Art in Gruppen (Einnahmen, Renten und Versicherungen,
     Vermögen, Ausgaben), Bezeichnung, Person oder Haushalt, Betrag und
     Rhythmus, Beginn und Ende als Datum, Alter oder Zeitpunkt
     (`TimeRefPicker`); je nach Art weitere Felder (Topf, verknüpftes
     Konto, Beitragsende, Auszahlung als Einmalzahlung oder Rente,
     Rentenart, Krankenversicherung in Brücke und Rente).
  2. „Speichern“ (gesperrt, solange die Prüfung einen Fehler nennt);
     „Löschen“ links im Fuß.
- **Ergebnis:** Eintrag steht im Haushalt, Zeitleiste und Kennzahlen
  rechnen neu.
- **Fehler und Grenzfälle:** Persönliche Arten (Gehalt, Rente,
  Versicherung, Krankenversicherung) brauchen eine Person; die anderen
  dürfen dem Haushalt gehören.
- **Test:** –

### FIN-PRG-04 Konten übernehmen

- **Wo:** Link „Ansehen und übernehmen“ im Hinweis über der Seite
- **Recht:** Schreibrecht
- **Vorbedingung:** Konten, die noch keinem Eintrag zugeordnet sind
- **Schritte:**
  1. Dialog „Konten übernehmen“: Konten anhaken, je Konto die Person
     wählen.
  2. „n Konten übernehmen“.
- **Ergebnis:** Je Konto ein Vermögenseintrag mit dem Saldo als
  Startwert, an das Konto gebunden; „Plan und Wirklichkeit“ vergleicht
  später damit.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-PRG-05 Dokumente und Buchungen eines Eintrags prüfen

- **Wo:** Knopf „Dokumente und Buchungen suchen“ in `#actions`; Link am
  Eintrag
- **Recht:** `finance.view`, Dokumente nur mit `documents.view`
- **Vorbedingung:** Einträge
- **Schritte:**
  1. Dialog „Dokumente und Buchungen · Eintrag“: gefundene Dokumente
     (Rentenbescheid, Dynamik, Nachtrag) mit „Gehört dazu“ / „Nicht dazu“,
     Art je Dokument, „Neu lesen“, „Zuordnung lösen“; „Dokument von Hand
     zuordnen“ mit Suche; „Erhöhung ohne Dokument als abgelehnt
     vermerken“ mit Datum.
  2. Darunter die gefundenen Buchungen mit Zusammenfassung.
- **Ergebnis:** Bestätigte Dokumente liefern den aktuellen Wert des
  Eintrags; der Wert im Haushalt trägt ein Herkunfts-Badge.
- **Fehler und Grenzfälle:** Ein abgelehntes Dokument wird nicht wieder
  vorgeschlagen; der Zähler „n abgelehnte ausgeblendet“ zeigt es.
- **Test:** –

### FIN-PRG-06 Ausstiegsalter spielen

- **Wo:** Karte „Wann aufhören?“: Schieberegler je Person, „Zurücksetzen“
- **Recht:** `finance.view`
- **Vorbedingung:** Person mit Zeitpunkt „Ausstieg aus dem Beruf“
- **Schritte:**
  1. Regler ziehen.
- **Ergebnis:** Alle Karten rechnen mit dem überschriebenen Alter, ohne
  die Prognose zu ändern; „Zurücksetzen“ nimmt es zurück.
- **Fehler und Grenzfälle:** Die Überschreibung geht mit dem Verlassen der
  Seite verloren, es sei denn sie wird als Szenario gespeichert.
- **Test:** –

### FIN-PRG-07 Alle Kombinationen vergleichen

- **Wo:** Knopf „Alle Kombinationen vergleichen“
- **Recht:** `finance.view`
- **Vorbedingung:** zwei Personen
- **Schritte:**
  1. Knopf drücken; Person in Zeilen und Spalten sowie Alter von/bis
     (40–80) wählen.
- **Ergebnis:** Matrix mit dem Vermögen am Ende je Kombination; eine
  Zelle anklicken übernimmt die Alter als Überschreibung.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-PRG-08 Robustheit, Zielalter, Kaufkraft

- **Wo:** Knopf „Wie robust ist das?“, Feld „Alter“ unter Zielalter,
  Umschalter „Kaufkraft oder nominal“, Auswahl „Frühestmöglich für“
- **Recht:** `finance.view`
- **Vorbedingung:** Einträge
- **Schritte:**
  1. Umschalten bzw. Alter eingeben.
- **Ergebnis:** Robustheit zeigt, wie viel Rendite- oder
  Inflationsabweichung der Plan verträgt; Zielalter zeigt, was nötig ist,
  um mit diesem Alter auszusteigen; Kaufkraft rechnet alle Beträge in
  heutiges Geld.
- **Fehler und Grenzfälle:** „Zurücksetzen“ leert das Zielalter.
- **Test:** –

### FIN-PRG-09 Jahr im Detail

- **Wo:** Zeitleiste; Zeile anklicken
- **Recht:** `finance.view`
- **Vorbedingung:** Einträge
- **Schritte:**
  1. Jahr anklicken.
- **Ergebnis:** Karte „Jahr im Detail“ mit Einnahmen, Ausgaben, Entnahmen
  und Töpfen; Kreuz schließt sie.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-PRG-10 Annahmen ändern

- **Wo:** Karte „Annahmen und Szenario“: Rendite, Inflation,
  Lohnsteigerung, Reihenfolge der Entnahme, Stresstest, Hinterbliebene
  („Es stirbt“, Rechnung für), Ausgaben im Alter (Bezugsperson, Phasen
  ab Alter mit Faktor), Abschläge ausgleichen (§ 187a SGB VI)
- **Recht:** Schreibrecht zum Speichern; Ansehen reicht zum Spielen
- **Vorbedingung:** keine
- **Schritte:**
  1. Werte ändern; alle Karten rechnen sofort.
- **Ergebnis:** Die Prognose gilt als geändert („dirty“); „Speichern“
  schreibt sie in das gewählte Szenario.
- **Fehler und Grenzfälle:** Ohne Schreibrecht lässt sich spielen, nicht
  speichern.
- **Test:** –

### FIN-PRG-11 Szenario speichern, wechseln, vergleichen, löschen

- **Wo:** Auswahl „Szenario“, „Als neues Szenario“, „Speichern“,
  „Löschen“, Mehrfachauswahl „Szenarien vergleichen“
- **Recht:** Schreibrecht für Speichern und Löschen
- **Vorbedingung:** keine
- **Schritte:**
  1. „Als neues Szenario“: Dialog „Szenario speichern“, Name (zum
     Beispiel `Beide mit 62`), „Speichern“.
  2. Szenario in der Auswahl wechseln; „Speichern“ schreibt Änderungen
     ins gewählte; „Löschen“ entfernt es nach Rückfrage.
  3. Mehrere Szenarien zum Vergleich wählen.
- **Ergebnis:** Zeitleiste zeigt die gewählten Szenarien nebeneinander.
- **Fehler und Grenzfälle:** Das Grundszenario lässt sich nicht löschen.
- **Test:** –

### FIN-PRG-12 Prognose teilen

- **Wo:** Knopf „Teilen“ (nur Besitzer)
- **Recht:** Besitzer der Prognose
- **Vorbedingung:** keine
- **Schritte:**
  1. Dialog „Prognose teilen“: Person oder Gruppe wählen, Recht (Lesen,
     Schreiben), „Freigeben“.
  2. Unter „Geteilt mit“ Recht ändern oder Freigabe beenden.
- **Ergebnis:** Der Empfänger sieht beim Öffnen von `PRG` den Hinweis
  „Zur geteilten Prognose wechseln“.
- **Fehler und Grenzfälle:** Ohne Personen oder Gruppen steht ein
  Hinweis statt der Auswahl.
- **Test:** –

### FIN-PRG-13 Plan und Wirklichkeit

- **Wo:** Karte „Plan und Wirklichkeit“
- **Recht:** `finance.view`
- **Vorbedingung:** Einträge mit verknüpftem Konto
- **Schritte:**
  1. Lesen.
- **Ergebnis:** Je Eintrag der geplante gegen den tatsächlichen Saldo des
  Kontos.
- **Fehler und Grenzfälle:** keine
- **Test:** –

---

## ZAH: Erwartete Zahlungen (`/finanzen/zahlungen`)

Liste der Lastschriften und Überweisungen, die aus den Mandaten und
wiederkehrenden Buchungen für den gewählten Zeitraum erwartet werden,
mit Fälligkeit, Gegenseite, Betrag und Konto; nie Karte oder Bargeld.

### FIN-ZAH-01 Zeitraum und Kanal wählen

- **Wo:** Umschalter „Rest dieses Monats“, „Nächster Monat“, „Nächste 3
  Monate“, „Nächste 12 Monate“ und „Lastschriften und Überweisungen“,
  „Nur Lastschriften“, „Nur Überweisungen und Daueraufträge“
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Umschalten.
- **Ergebnis:** Liste und Summe folgen; `period` und `channel` in der
  URL.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-ZAH-02 Verlauf einer Zahlung aufklappen

- **Wo:** Pfeil in der Zeile
- **Recht:** `finance.view`
- **Vorbedingung:** frühere Buchungen des Mandats
- **Schritte:**
  1. Pfeil drücken.
- **Ergebnis:** Frühere Buchungen mit Datum und Betrag; Klick öffnet
  `BDT`.
- **Fehler und Grenzfälle:** keine
- **Test:** –

---

## ANO: Anomalien (`/finanzen/anomalien`)

Karten mit Auffälligkeiten: Betragsänderung, möglicherweise doppelt,
neues Lastschriftmandat, erwartete Buchung fehlt.

### FIN-ANO-01 Filtern und aktualisieren

- **Wo:** Typfilter („Alle“, „Betragsänderung“, „Möglicherweise doppelt“,
  „Neues Lastschriftmandat“, „Erwartete Buchung fehlt“), Knopf
  „Aktualisieren“
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Typ wählen; „Aktualisieren“ stößt die Erkennung an.
- **Ergebnis:** Liste folgt; der Zähler auf der Übersichtskachel passt
  sich an.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-ANO-02 Quittieren

- **Wo:** Knopf „Verstanden“ je Karte; „Alle quittieren“ oben
- **Recht:** `write` auf dem Konto
- **Vorbedingung:** offene Anomalie
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Karte verschwindet, der Zähler sinkt; die Anomalie kommt
  nicht wieder.
- **Fehler und Grenzfälle:** „Alle quittieren“ fragt nach.
- **Test:** –

### FIN-ANO-03 Buchung öffnen, Verlauf, Basket

- **Wo:** „Buchung öffnen“, Verlauf-Umschalter, Basket-Schalter je Karte;
  bei Duplikaten die Liste der Kandidaten
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** `BDT`; Verlauf zeigt frühere Beträge; Basket legt die
  Buchung ab.
- **Fehler und Grenzfälle:** keine
- **Test:** –

---

## STR: Steuer: Belege nach Anlage (`/finanzen/steuer`)

Je Steuerjahr die steuerrelevanten Dokumente, nach Anlage und Sektion
gruppiert, mit Rolle (Beleg oder Bezug) und Prüfstatus; pro Person der
Steuerakte ein Knopf. Die Ausfüllhilfe zeigt die Werte nach Kennzahl.

### FIN-STR-01 Steuerjahr und Person wählen, nur zu prüfen

- **Wo:** Auswahl „Steuerjahr“, Knöpfe der Personen, Schalter „Nur zu
  prüfen“
- **Recht:** `finance.view` und `documents.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Jahr wählen, Person wählen, Schalter setzen.
- **Ergebnis:** Gruppen zeigen die passenden Dokumente; die Einstellungen
  stehen in der URL.
- **Fehler und Grenzfälle:** Ohne steuerrelevante Dokumente im Jahr ist
  die Seite leer mit Hinweis.
- **Test:** –

### FIN-STR-02 Dokument öffnen

- **Wo:** Karte in „Belege“, Dokument-Link in „Formular“
- **Recht:** `documents.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Karte oder Link anklicken.
- **Ergebnis:** In allen Ansichten gleich: mit `documents.edit` der
  Beleg-Dialog über der Seite, sonst die Vorschau. Mit Strg/Cmd, Umschalt,
  Alt oder der mittleren Maustaste die Dokumentseite in einem neuen Tab.
- **Fehler und Grenzfälle:** Ein Dokument, das kein Beleg des Jahres ist
  (Vorjahresbeleg, die abgelegte Ausfüllhilfe), öffnet immer als Vorschau.
  „Öffnen“ in der Vorschau führt zur Dokumentseite; Zurück landet auf der
  Karte.
- **Test:** –

### FIN-STR-03 Ausfüllhilfe öffnen

- **Wo:** Ansicht „Formular“ der Steuerseite (Umschalter Belege | Formular
  | Durchgang in der Werkzeugleiste)
- **Recht:** `finance.view` und `documents.view`
- **Vorbedingung:** Steuerjahr gewählt (bei „Alle“ ein Hinweis statt des
  Formulars)
- **Schritte:**
  1. „Formular“ wählen; die Ausfüllhilfe steht auf der Seite, „Als PDF
     ablegen“ oben rechts.
- **Ergebnis:** Abschnitte „Werte nach Kennzahl“ (Anlage → Person → Zeile
  · Kz → Wert mit Belegen, daneben der Vorjahreswert), „Vorjahr
  vorhanden, Jahr noch ohne Wert“, „Nicht übernommen“, „Anlagen“,
  „Betriebe (EÜR)“, „Depot (Anlage KAP)“, „Hinweise“. Eine Summe der
  steuerrelevanten Buchungen gibt es nicht: ein Formularwert kommt aus den
  Belegen.
- **Fehler und Grenzfälle:** Eine Kennzahl ohne geprüfte Quelle steht
  ohne Nummer. Bei Versicherungen ohne Jahresbescheinigung (Haftpflicht,
  Unfall, Risikoleben, Berufsunfähigkeit, Kranken-Zusatztarife) ist der
  Beleg der Versicherungsschein oder die Beitragsrechnung; der Jahreswert
  ist die Summe der damit verknüpften Abbuchungen des Jahres („Jahreswert:
  Summe von 12 Abbuchungen …“, mit „ab … statt …“, wenn sich der Beitrag
  geändert hat). Ohne verknüpfte Abbuchung steht der Beleg unter „Nicht
  übernommen“; hochgerechnet wird nie. Ein Versicherungsschein aus einem
  früheren Jahr zählt in jedem Jahr, in dem Abbuchungen mit ihm verknüpft
  sind. Ein korrigierter Wert gilt statt der Summe. Die Abbuchungen
  verknüpft der Server selbst: über die Versicherungsnummer im
  Verwendungszweck, dann alle Lastschriften desselben Mandats; ohne Nummer
  wählt das KI-Modell die passende regelmäßige Lastschrift, verknüpft wird
  sie nur, wenn ihr Betrag dem Beitrag im Beleg entspricht, sonst steht sie
  als Vorschlag da. Nachholen lässt sich das mit „Abbuchungen suchen“ auf
  der Belegseite und „Versicherungsbeiträge verknüpfen“ über den
  Belegen auf Finanzen › Steuer. Eine von Hand getrennte Abbuchung verknüpft der
  Server nie wieder. Kommt nach einer Beitragsanpassung ein neuer Beleg
  desselben Vertrags (gleiche Versicherungsnummer), gehören ihm die
  Abbuchungen ab seinem Datum; die früheren bleiben beim alten Beleg, jede
  Abbuchung zählt nur einmal. Von Hand gesetzte Verknüpfungen verschiebt
  der Server nicht. Auf der Belegseite steht die Liste der verknüpften
  Buchungen unter den Steuerangaben und ist zugeklappt.
- **Test:** –

### FIN-STR-04 Wert bestätigen oder korrigieren

- **Wo:** Haken „bestätigen“ sowie Status („ausgelesen, ungeprüft“) und
  Lupe „am Beleg prüfen“ je Wert in der Ausfüllhilfe; Stift und „Nicht
  bar bezahlt“ bei einem Wert unter „Nicht
  übernommen“
- **Recht:** `write` auf dem Dokument
- **Vorbedingung:** gelesene Werte
- **Schritte:**
  1. Haken: Wert gilt als bestätigt.
  2. Status oder Lupe (unter „Nicht übernommen“ der Stift): Der Beleg
     öffnet sich als Dialog über der Ausfüllhilfe, auf der gelesenen Seite
     und mit markiertem Betrag. Wo der Wortlaut des Belegs missverständlich
     ist, steht darüber, was gemeint ist; bei einem Davon-Wert (etwa dem
     Gewinn aus Aktienveräußerungen) auch der Betrag, in dem er enthalten ist.
  3. Stimmt der Betrag: „Bestätigen“. Sonst den Betrag im Feld ändern, der
     Knopf heißt dann „Korrigieren“.
  4. „… und nächster“ (oder Eingabetaste) speichert und zeigt gleich den
     nächsten ungeprüften Wert; „Abbrechen“ oder Esc führt zurück an
     dieselbe Stelle der Ausfüllhilfe.
- **Ergebnis:** Status `confirmed` bzw. `corrected`; eine neue Lesung
  überschreibt beide nicht mehr; Korrekturen dienen als Beispiele für
  spätere Lesungen desselben Absenders.
- **Fehler und Grenzfälle:** Findet sich der Betrag nicht im Text des
  Belegs, sind für ihn noch keine Wortpositionen gespeichert oder ist er
  eine Summe von Abbuchungen, bleibt die Markierung aus und der Dialog
  nennt den Grund. Hat ein Davon-Wert denselben Betrag wie sein
  Gesamtbetrag, obwohl er eine eigene Zeile hat, warnt der Dialog; beim
  Lesen wird er abgelehnt, wenn der Betrag nur einmal im Beleg steht.
- **Test:** –

### FIN-STR-05 Ausfüllhilfe als PDF ablegen

- **Wo:** Knopf „Als PDF ablegen“ im Dialogfuß
- **Recht:** `documents.upload`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** PDF mit Werten je Anlage und Person, Anhang je Beleg,
  abgelegt als Dokument in den Dokumenten; Link im Toast.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-STR-06 Belegwerte nachlesen

- **Wo:** Dokumente › Einstellungen › Verarbeitung, Karte „Belegwerte
  nachlesen“ (`DOK-VER-04`); nicht mehr auf der Steuerseite
- **Recht:** `data.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Optional ein Steuerjahr eintragen, „Nachlesen“ drücken.
- **Ergebnis:** Die noch nicht ausgelesenen Belege (des Jahres oder aller
  Jahre) werden zum Lesen eingereiht; bestätigte und korrigierte Werte
  bleiben.
- **Fehler und Grenzfälle:** Belege ohne lesbare Belegart bleiben offen
  und werden gezählt.
- **Test:** –

---

### FIN-STR-07 Zahlungsnachweise prüfen

- **Wo:** Finanzen › Steuer, unter jedem Beleg, für den das Finanzamt eine
  Zahlung aufs Konto verlangt (Handwerker, haushaltsnahe Dienstleistungen,
  Kinderbetreuung); darüber „Steuerrelevante Buchungen ohne Beleg“
- **Recht:** `finance.view` und `documents.view`
- **Vorbedingung:** Ein Steuerjahr ist gewählt; die Belege sind ausgelesen
  (FIN-STR-06).
- **Schritte:**
  1. Unter dem Beleg steht „Bezahlt … (n Buchungen)“ oder ein Hinweis
     (keine Zahlung, anderes Jahr, bar, Sammelüberweisung ohne Anteil,
     Betrag weicht ab).
  2. „Verknüpfen“ an einer vorgeschlagenen Buchung übernimmt den Vorschlag
     des Belegabgleichs.
  3. „Buchung suchen“ öffnet die Abbuchungen des Jahres (bis 10. Januar
     des Folgejahres), vorbelegt mit dem Absender, auf Knopfdruck nach dem
     Betrag des Belegs; „Verknüpfen“ an einer Zeile verknüpft sie.
  4. „… steuerrelevante Buchungen ohne Beleg“ aufklappen, eine Buchung
     öffnen und dort den Beleg verknüpfen.
- **Ergebnis:** Jeder Beleg, für den das Finanzamt eine Zahlung sehen will,
  hat eine Buchung des Jahres.
- **Fehler und Grenzfälle:** Bar zählt bei diesen Belegen nicht. Spenden,
  Kirchensteuer, Krankheitskosten und Schulgeld bekommen hier keinen
  Status, weil das Finanzamt selten danach fragt; ihr Umsatznachweis steht
  auf der Belegseite und in der Ausfüllhilfe. Zahlungen um den
  Jahreswechsel bekommen einen Hinweis auf die Zehn-Tage-Regel; die App
  wendet sie nie selbst an.
- **Test:** –

### FIN-STR-08 Umsatznachweis zu einem Formularwert

- **Wo:** Ausfüllhilfe (FIN-STR-03), unter einem Wert, dessen Belege eine
  Zahlung zeigen sollen (Handwerker, Dienstleistungen, Kinderbetreuung,
  Spenden, Kirchensteuer, Krankheitskosten, Schulgeld) und die verknüpfte
  Buchungen des Steuerjahres haben; daneben Zahl der Buchungen und Summe
- **Recht:** `finance.view` und `documents.view`
- **Vorbedingung:** Die Belege des Werts haben verknüpfte Buchungen des
  Jahres. Ohne sie, und bei Werten wie dem Arbeitslohn, steht dort kein
  Knopf; was fehlt, zeigt FIN-STR-07.
- **Schritte:**
  1. „Umsatznachweis“ unter dem Wert drücken.
- **Ergebnis:** Ein PDF mit allen Zahlungen zu den Belegen dieses Werts,
  je Konto mit Summe, der Summe des Jahres und dem Betrag fürs Formular.
  Name `{Jahr}_{Bezeichnung}_Umsatznachweis.pdf`, so dass man es beim
  Hochladen in ELSTER neben die Belege legen kann.
- **Fehler und Grenzfälle:** Bei Handwerkern und Dienstleistern ist nur der
  Anteil der Arbeitskosten begünstigt; weicht die Zahlung vom Formularwert
  ab, sagt das PDF das als Hinweis. Konten, die man nicht sehen darf,
  fehlen im PDF.
- **Test:** –

### FIN-STR-09 Werte von der App prüfen lassen

- **Wo:** Ende des Durchgangs („Werte prüfen lassen“) oder in der
  Ausfüllhilfe der Kasten über den Werten („Werte prüfen lassen“, danach
  „Erneut prüfen“)
- **Recht:** `documents.edit`
- **Vorbedingung:** gelesene, noch ungeprüfte Werte des Jahres
- **Schritte:**
  1. Knopf drücken. Die Ausfüllhilfe öffnet sich mit dem Stand der Prüfung.
  2. Während Belege auf das lokale KI-Modell warten, steht das im Kasten;
     die Ausfüllhilfe schaut alle paar Sekunden nach.
- **Ergebnis:** Ein Wert geht ohne Rückfrage durch, wenn alle Regeln passen
  (Person zugeordnet, Betrag im Beleg verankert, Davon-Wert nicht größer als
  sein Ganzes, Belegdatum im Steuerjahr oder Anfang des Folgejahres, bei
  Handwerkern und Dienstleistungen eine verknüpfte Zahlung aufs Konto, keine
  starke Abweichung vom Vorjahr), das KI-Modell den Beleg „schlüssig“ nennt
  und du in diesem Feld schon mindestens 10 gelesene Werte selbst geprüft
  und von den letzten 20 höchstens einen korrigiert hast. Er heißt dann
  „von der App geprüft“ (nicht „bestätigt“), zählt nicht mehr als offen,
  und jede Zeile, deren Wert auf einem solchen Wert beruht, ist farbig
  hinterlegt, Summen eingeschlossen; das PDF sagt es neben dem Wert. Bei
  den übrigen nennt die Ausfüllhilfe unter dem Wert, was dagegen spricht.
- **Fehler und Grenzfälle:** Das KI-Modell nennt nie eine Zahl, nur
  „schlüssig“, „fraglich“ oder „Beleg fehlt“ mit einem Satz. Bestätigst oder
  korrigierst du einen Wert, gilt dein Wort; ändert sich ein Wert, gilt die
  Prüfung für ihn nicht mehr. Eine Korrektur senkt das Vertrauen in das Feld
  wieder. Felder, die im Vorjahr einen Wert hatten und jetzt keinen, stehen
  auf der Steuerseite als eigene Zeile „Vom Vorjahr“.
- **Test:** –

### FIN-STR-10 Tarifermäßigung nach § 32c beantragen

- **Wo:** Durchgang, Abschnitt „Betriebe und Verpachtung“
- **Recht:** `documents.view`, zum Antworten `documents.edit`; den Gewinn
  der drei Jahre zeigt die App nur mit `finance.view`
- **Vorbedingung:** ein landwirtschaftlicher Betrieb in der App oder ein
  gelesener Beleg dazu; Steuerjahr 2025 oder 2028 (letztes Jahr eines
  Dreijahreszeitraums), „Ja“ auf die erste Frage des Abschnitts
- **Schritte:**
  1. Hinweis mit dem Gewinn der drei Jahre lesen; darunter stehen Dokumente,
     in denen § 32c oder die Anlage 32c vorkommt.
  2. „Ja“ wählen und „Weiter“.
- **Ergebnis:** In der Ausfüllhilfe steht unter Anlage L „Antrag auf
  Tarifermäßigung nach § 32c EStG (eigene Anlage 32c)“ mit dem Wert 1 und dem
  Hinweis, ihn auf der Anlage 32c in Zeile 4 einzutragen.
- **Fehler und Grenzfälle:** Die App nennt keinen Erstattungsbetrag, den
  rechnet das Finanzamt aus. Gab es neben einem Gewinn auch einen Verlust,
  schlägt die App „Ja“ vor, weil sich der Antrag dann besonders lohnen kann,
  und nennt die Bedingung: Der Verlust darf nicht in den vorigen
  Dreijahreszeitraum zurückgetragen werden. Ohne ein Jahr mit Gewinn schlägt
  sie nichts vor.
- **Test:** –

## BET: Betriebe (`/finanzen/betriebe`)

Liste der Betriebe im steuerlichen Sinn (verpachtete Landwirtschaft,
Photovoltaik) mit Art, Buchungs-Tag und Jahresergebnis.

### FIN-BET-01 Betrieb anlegen

- **Wo:** Knopf „Neuer Betrieb“
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Dialog: Name (zum Beispiel `PV-Anlage Dach`), Art (Landwirtschaft,
     Photovoltaik, Sonstige), „Speichern“.
- **Ergebnis:** Zeile in der Liste; die Detailseite öffnet sich.
- **Fehler und Grenzfälle:** Name ist Pflicht.
- **Test:** –

### FIN-BET-02 Betrieb öffnen

- **Wo:** Zeile
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Zeile anklicken.
- **Ergebnis:** Seite `BTD`.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BET-03 Landwirtschaft aus Dokumenten anlegen

- **Wo:** Knopf „Landwirtschaft aus Dokumenten“ (nur solange kein
  landwirtschaftlicher Betrieb angelegt ist)
- **Recht:** `finance.view`, `finance.accounts.manage` und `documents.view`
- **Vorbedingung:** Unterlagen des Hofs liegen unter Dokumente, zum Beispiel
  ein Anlagenverzeichnis, eine Einnahmenüberschussrechnung, ein
  Pachtvertrag oder ein Grundbuchauszug
- **Schritte:**
  1. Knopf öffnen; noch nicht gelesene Unterlagen liest die App jetzt,
     neue Vorschläge erscheinen von selbst.
  2. Name und Wirtschaftsjahr prüfen, Anlagegüter und Flächen an- oder
     abwählen, fehlende Angaben eintragen. Ein Tipp auf eine Quelle zeigt
     das Dokument.
  3. „Betrieb anlegen“.
- **Ergebnis:** Der Betrieb mit den gewählten Anlagegütern und Flächen, jeder
  Eintrag mit seinen Dokumenten verknüpft. Vorher wird nichts eingetragen.
  Fehlen die Anschaffungskosten, berechnet die App sie aus AfA, Satz und
  Buchwert und schreibt „(berechnet)“ dahinter.
  Nennt ein Dokument den Wert einer Fläche mit Anschaffungsdatum, entsteht
  dazu das Anlagegut „Grund und Boden“; ohne Datum steht der Wert als Notiz an
  der Fläche. Steht nur ein Monat da, gilt der Erste des Monats.
  Hast du den Boden schon als Anlagegut eingetragen, wird das Flurstück damit
  verknüpft.
- **Fehler und Grenzfälle:** Was in keinem Dokument steht, bleibt leer. Nennt
  kein Dokument die Gemarkung, trägt „Gemarkung für … Flächen ohne Angabe“ sie
  bei allen auf einmal ein und wählt sie aus. Das
  Kreuz an einer Zeile heißt „Nicht mehr vorschlagen“.
  „Konnte nicht gelesen werden“ nennt Dokumente, deren Lesung gescheitert
  ist; beim nächsten Öffnen versucht die App es noch einmal.
- **Test:** –

---

## BTD: Betrieb (`/finanzen/betriebe/:id`)

Detailseite mit Jahr-Auswahl, Karten „Stammdaten“ (Name, Art,
Buchungs-Tag, bei Photovoltaik Leistung in kWp, Inbetriebnahme und
Status nach § 3 Nr. 72 EStG mit Override), „Anlagegüter“, „EÜR“,
bei Landwirtschaft „Belege“, dann „Flächen“ und „Dokumente“. Ein
landwirtschaftlicher Betrieb rechnet nach seinem Wirtschaftsjahr (ab Werk
Juli bis Juni), alle anderen nach dem Kalenderjahr.

### FIN-BTD-01 Stammdaten bearbeiten oder Betrieb löschen

- **Wo:** Stift und Papierkorb in `#actions`
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Stift: Dialog mit den Stammdaten, „Speichern“. „Wirtschaftsjahr“ (nur
     Landwirtschaft) legt den Beginn fest, „Betreiber“, bei wem der Gewinn
     in der Steuererklärung steht, „Kleinunternehmer“, ob alle Einnahmen in
     Zeile 12 der Anlage EÜR gehören.
  2. Papierkorb: Rückfrage mit Namen bestätigen.
- **Ergebnis:** Werte gespeichert bzw. Betrieb mit Anlagegütern, Flächen
  und Verknüpfungen gelöscht; die Buchungen bleiben.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BTD-02 Jahr wählen

- **Wo:** Auswahl „Jahr“
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Jahr wählen.
- **Ergebnis:** EÜR, AfA, Belege und Einspeisung zeigen dieses Jahr. Bei
  Landwirtschaft heißt es „2025/2026“; ohne Wahl steht das laufende
  Wirtschaftsjahr da.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BTD-03 Anlagegut anlegen, bearbeiten, löschen

- **Wo:** Karte „Anlagegüter“: „Neues Anlagegut“, Stift, Papierkorb
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Dialog: Bezeichnung, Anschaffungsdatum, Anschaffungskosten,
     Nutzungsdauer in Jahren, optional Abgang; „Speichern“.
- **Ergebnis:** Zeile mit Buchwert und AfA des Jahres; die EÜR übernimmt
  die AfA.
- **Fehler und Grenzfälle:** Lineare AfA monatsgenau bis 1 €
  Erinnerungswert, je Jahr auf volle Euro aufgerundet, im letzten Jahr der
  Rest; ein Abgang beendet die AfA im Abgangsmonat. Was schon auf 1 €
  steht, bekommt auch im Jahr des Abgangs keine AfA; der 1 € ist dann der
  Restbuchwert. Beim Verschenken gehört der aktuelle Wert in das Feld
  „Erlös“.
- **Test:** –

### FIN-BTD-04 AfA-Plan ansehen

- **Wo:** Knopf „AfA-Plan“ in der Zeile
- **Recht:** `finance.view`
- **Vorbedingung:** Anlagegut
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Dialog mit Jahr, AfA und Restbuchwert über die
  Nutzungsdauer.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BTD-05 EÜR lesen, Zeilen zuordnen, PDF

- **Wo:** Karte „EÜR“: Tabelle, Knopf „Zeilen“, Knopf „PDF“
- **Recht:** `finance.view`
- **Vorbedingung:** Buchungen mit dem Buchungs-Tag des Betriebs
- **Schritte:**
  1. „Zeilen“: Dialog, der die weiteren Tags den Zeilen der Anlage EÜR
     zuordnet; Rest fällt unter „Sonstige“. Die Zeile des Vordrucks
     schlägt die App vor, eine andere lässt sich wählen; „Speichern“.
  2. „PDF“: erzeugt die EÜR des Jahres als PDF.
- **Ergebnis:** Tabelle mit Betriebseinnahmen, -ausgaben, AfA und
  Ergebnis; darunter „Anlage EÜR nach Zeilen“ mit Zeile, Kennzahl und
  Betrag zum Abtippen; PDF zum Herunterladen oder Ablegen. Der Gewinn
  eines landwirtschaftlichen Betriebs steht anteilig in der Ausfüllhilfe
  unter Anlage L (Zeile 7 und 8).
- **Fehler und Grenzfälle:** Ein laufendes Wirtschaftsjahr ist als
  vorläufig markiert. Fehlt der Vordruck des Jahres, gelten die Zeilen des
  nächstliegenden, mit Hinweis. Bei steuerfreier Photovoltaik (§ 3 Nr. 72)
  steht die EÜR nur zur Information, mit Hinweis.
- **Test:** –

### FIN-BTD-06 Photovoltaik: Einspeisung und Status

- **Wo:** Karte „Photovoltaik“
- **Recht:** `finance.view`
- **Vorbedingung:** Betrieb der Art Photovoltaik
- **Schritte:**
  1. Lesen; Override des Status über die Stammdaten.
- **Ergebnis:** Einspeisung des Jahres aus dem Energiebericht der Zähler
  (Rolle Einspeisung), abgeleiteter Status steuerfrei/steuerpflichtig.
- **Fehler und Grenzfälle:** Ohne Zähler mit Rolle Einspeisung fehlt der
  Wert, mit Hinweis.
- **Test:** –

### FIN-BTD-07 Fläche anlegen, bearbeiten, löschen

- **Wo:** Karte „Flächen“
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Dialog: Bezeichnung oder Flurstück, Größe, Pächter, Pacht je Jahr,
     „Speichern“.
- **Ergebnis:** Zeile mit Pacht; die Summe steht in der EÜR als Hinweis.
- **Fehler und Grenzfälle:** Pächtername ist ein freier Text; keine
  Verknüpfung zu Personen.
- **Test:** –

### FIN-BTD-08 Dokument verknüpfen oder lösen

- **Wo:** Karte „Dokumente“: „Dokument verknüpfen“, Kreuz je Zeile
- **Recht:** `finance.view` und `documents.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Dialog: Dokument suchen, Bezug wählen (Betrieb, ein Anlagegut, eine
     Fläche), „Verknüpfen“.
  2. Kreuz löst die Verknüpfung nach Rückfrage.
- **Ergebnis:** Dokument steht in der Karte mit Bezug; die Dokumentseite
  zeigt den Betrieb unter „Verwandte Dokumente“.
- **Fehler und Grenzfälle:** keine
- **Test:** –

### FIN-BTD-09 Belege mit den Buchungen vergleichen

- **Wo:** Abschnitt „Belege“ (nur Landwirtschaft)
- **Recht:** `finance.view` und `documents.view`
- **Vorbedingung:** Belege des Betriebs sind gelesen (ältere über
  „Belegwerte nachlesen“ unter Dokumente › Einstellungen › Verarbeitung)
- **Schritte:**
  1. Abschnitt lesen; ein Tipp auf den Titel öffnet das Dokument.
- **Ergebnis:** je Beleg Betrag und „gebucht“, „teilweise gebucht“ oder
  „keine Buchung gefunden“. In den Gewinn zählen nur die Buchungen.
- **Fehler und Grenzfälle:** Bei mehreren landwirtschaftlichen Betrieben
  zählt ein nicht verknüpfter Beleg zu keinem; der Abschnitt nennt die
  Anzahl.
- **Test:** –

### FIN-BTD-10 Anlagegüter und Flächen aus Dokumenten übernehmen

- **Wo:** „Aus Dokumenten“ an „Anlagegüter“ und „Flächen“ (nur eigene
  Landwirtschaft)
- **Recht:** `finance.view`, `finance.accounts.manage` und `documents.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf öffnen, Vorschläge mit ihren Quellen prüfen.
  2. Zeilen wählen, fehlende Angaben eintragen, „Übernehmen“.
- **Ergebnis:** neue Anlagegüter und Flächen mit verknüpften Dokumenten; an
  einer schon eingetragenen Fläche werden nur leere Felder gefüllt.
- **Fehler und Grenzfälle:** Schon Eingetragenes wird nicht noch einmal
  vorgeschlagen. Gilt eine Pacht für mehrere Flurstücke zusammen, steht sie
  als Hinweis da und wird nicht aufgeteilt. Rechnungen bis 800 € netto
  (sofort abziehbar) werden nicht vorgeschlagen.
- **Test:** –

---

## FSA: Steuer: Freistellungsaufträge (`/finanzen/freistellungsauftraege`)

Je Steuerjahr die Freistellungsaufträge des Haushalts nach Bank, gegen den
Sparer-Pauschbetrag. Bei Zusammenveranlagung gilt ein gemeinsamer Betrag,
sonst einer je Person. Die Veranlagung kommt aus den Einstellungen der
Bezugspersonen; ohne Angabe gilt Zusammenveranlagung, solange ein Ehegatte
ohne eigene Steuererklärung eingetragen ist. Den Pauschbetrag je Jahr
pflegt `finance.admin` als Daten (ab 2023: 1.000 € / 2.000 €).

### FIN-FSA-01 Jahr wählen und Stand lesen

- **Wo:** Auswahl des Jahres oben rechts
- **Recht:** `finance.view`
- **Vorbedingung:** keine
- **Schritte:**
  1. Jahr wählen.
- **Ergebnis:** Kacheln „Sparer-Pauschbetrag“, „Erteilt“ und „Noch frei“
  bzw. „Zu viel erteilt“ (bei Einzelveranlagung je Person), Hinweise und
  die Tabelle der im Jahr gültigen Aufträge je Bank mit Konten und
  Bestätigung. Aufträge anderer Jahre stehen zugeklappt darunter. Das Jahr
  steht in der Adresse (`year`).
- **Fehler und Grenzfälle:** Hinweise bei Summe über dem Pauschbetrag,
  gemeinsamem Auftrag ohne Zusammenveranlagung, Auftrag des Ehegatten ohne
  Ehegatten unter den Bezugspersonen und zwei Aufträgen derselben Person bei
  einer Bank.
- **Test:** –

### FIN-FSA-02 Auftrag anlegen, bearbeiten oder löschen

- **Wo:** Knopf „Neuer Auftrag“, Stift an der Zeile
- **Recht:** `finance.view` (nur die eigenen Aufträge)
- **Vorbedingung:** keine
- **Schritte:**
  1. Dialog: optional Bankkontakt (füllt Bank und Konten vor), Bank, Für
     (ich, Ehegatte, gemeinsam), Betrag, gültig ab und bis Jahr, Konten bei
     dieser Bank, optional die Bestätigung der Bank als Dokument, Notiz.
  2. „Speichern“, oder „Löschen“ mit Rückfrage.
- **Ergebnis:** Der Auftrag steht in jedem Jahr seiner Gültigkeit.
- **Fehler und Grenzfälle:** Bank und Betrag sind Pflicht, „gültig bis“
  nicht vor „gültig ab“; nur eigene Konten und sichtbare Dokumente.
- **Test:** –

### FIN-FSA-03 Ab einem Jahr ändern

- **Wo:** Kalender-Knopf an einer Zeile, die vor dem gewählten Jahr beginnt
- **Recht:** `finance.view`
- **Vorbedingung:** Auftrag gilt seit einem früheren Jahr
- **Schritte:**
  1. Neuen Betrag (und was sich sonst ändert) eintragen, „Speichern“.
- **Ergebnis:** Ein neuer Auftrag ab dem gewählten Jahr; der bisherige
  endet im Jahr davor. Frühere Jahre zeigen weiter den alten Betrag.
- **Fehler und Grenzfälle:** Der neue Auftrag muss nach dem Beginn des
  bisherigen anfangen.
- **Test:** –

### FIN-FSA-04 Zinsen aus Kontoauszügen prüfen

- **Wo:** Abschnitt „Zinsen aus Kontoauszügen“ unter den Aufträgen
- **Recht:** `finance.view` (Auszüge unter den sichtbaren Dokumenten)
- **Vorbedingung:** Rechnungsabschlüsse oder Zinsabrechnungen liegen unter
  Dokumente. Neue Auszüge werden nach der Einordnung von selbst gelesen;
  „Auszüge einlesen“ liest alle sichtbaren Auszüge ohne Lesung nach.
- **Schritte:**
  1. Je Auszug Konto, Zeitraum, Zinsen, Satz, Steuern, freigestellten
     Betrag und die gefundene Buchung prüfen; das Zitat zeigt die Zeile
     des Auszugs.
  2. Haken „Übernehmen“, Kreuz „Verwerfen“ oder Stift „Korrigieren“
     (Konto, Zeitraum und Beträge von Hand).
- **Ergebnis:** Die Lesung steht mit Status im Jahr, in dem ihr Zeitraum
  endet. Ist dieselbe Gutschrift als Buchung da (gleiches Konto, gleicher
  Betrag vor oder nach Steuern, bis 7 Tage um das Ende des Zeitraums),
  steht sie unter „Buchung“ und zählt nur einmal. Eine Korrektur sucht die
  Buchung neu; eine entschiedene oder korrigierte Lesung wird nie
  überschrieben.
- **Fehler und Grenzfälle:** Das Konto wird über die IBAN des Auszugs
  gefunden, sonst über die Konten des Auftrags der Bank, die der Auszug
  nennt; bei zwei Kandidaten bleibt es offen. Sollzinsen und
  Wertpapierabrechnungen (Kupons) zählen nicht.
- **Test:** –

### FIN-FSA-05 Erwartete Kapitalerträge je Bank lesen

- **Wo:** Abschnitt „Erwartete Kapitalerträge“ unter den Aufträgen
- **Recht:** `finance.view` (nur Konten, die der Nutzer sieht)
- **Vorbedingung:** Aufträge des Jahres mit ihren Konten (FIN-FSA-02);
  für die Schätzung bis Jahresende ein Kontostand und ein Zinssatz, aus
  einem Auszug (FIN-FSA-04) oder von Hand im Kontodialog unter Finanzen ›
  Konten („Zinssatz“).
- **Schritte:**
  1. Je Bank Auftrag, Erträge bisher, noch erwartet, Summe und Spielraum
     lesen.
  2. Pfeil öffnet die Herkunft: Zinsen, Depot (Ausschüttungen, Gewinne und
     Verluste, steuerpflichtig nach Verlustverrechnung), einbehaltene
     Steuern, Konten mit Stand und Zinssatz, und jede Buchung, jeder
     Auszug, jede Ausschüttung und jeder Verkauf mit Betrag.
- **Ergebnis:** Der Spielraum ist der Auftrag minus der Summe; rot heißt,
  die Bank wird auf den Rest Steuer einbehalten. Eigene Konten ohne
  Auftrag stehen als „ohne Auftrag“ darunter, wenn sie Erträge haben.
- **Fehler und Grenzfälle:** Zinsen zählen im Jahr, in dem ihr Zeitraum
  endet (Festgeld also im Jahr der Fälligkeit). Fehlt bei einem verzinsten
  Konto Satz oder Stand, ist die Bank „unvollständig“. Die Vorabpauschale
  steht nicht in den Belegen und fehlt in der Summe (Hinweis bei der Bank).
  Erwartete Ausschüttungen sind die des Vorjahrs am selben Tag.
- **Test:** –

### FIN-FSA-06 Vorschlag zur Verteilung übernehmen

- **Wo:** Abschnitt „Vergleich und Vorschlag“ unter den erwarteten Kapitalerträgen
- **Recht:** `finance.view`
- **Vorbedingung:** Erwartete Erträge je Bank (FIN-FSA-05).
- **Schritte:**
  1. Je Bank Auftrag, erwartete Erträge, die Steuer, die ohne Änderung
     einbehalten würde, den Vorschlag und die Änderung lesen.
  2. „Übernehmen“ öffnet den Auftrag mit dem vorgeschlagenen Betrag; ein
     Auftrag aus einem früheren Jahr wird „Ab {Jahr} geändert“, eine Bank
     ohne Auftrag bekommt einen neuen mit ihren Konten.
  3. Im Dialog prüfen und speichern.
- **Ergebnis:** Der Pauschbetrag ist im Verhältnis der erwarteten Erträge
  verteilt, in Schritten von 10 €. Erst „Speichern“ ändert etwas.
- **Fehler und Grenzfälle:** Die Steuer rechnet mit 26,375 %, mit
  Kirchensteuer (FIN-FSA-09) mit dem Satz des Inhabers. Eine Bank ohne Auftrag bekommt nur einen vorgeschlagen,
  wenn mehr als 10 € erwartet werden. Bei mehreren Aufträgen einer Bank
  ist „Übernehmen“ gesperrt. Nennt die Jahressteuerbescheinigung (oder
  ein Kontoauszug) mehr verbrauchten Pauschbetrag als der Auftrag, steht
  ein Hinweis da; Bescheinigungen ohne passende Bank stehen darunter.
- **Test:** –

### FIN-FSA-07 Den Assistenten fragen

- **Wo:** Assistent (`/assistent`)
- **Recht:** `finance.view` und `module.assistant`
- **Vorbedingung:** Aufträge des Jahres (FIN-FSA-02).
- **Schritte:**
  1. Fragen wie „Wie sollte ich meine Freistellungsaufträge verteilen?“
     oder „Wie viele Zinsen bekomme ich dieses Jahr noch?“ stellen.
  2. Die Antwort nennt Aufträge, erwartete Erträge, Steuer und Vorschlag
     je Bank; die Zeilen daneben öffnen die Seite des Jahres.
- **Ergebnis:** Dieselben Zahlen wie auf der Seite (FIN-FSA-05 und -06).
  Der Assistent ändert keinen Auftrag; das geschieht bei der Bank und
  danach auf der Seite.
- **Fehler und Grenzfälle:** Die Ausfüllhilfe der Steuer nennt die
  Aufträge unter Anlage KAP nur als Hinweis. In die Anlage gehört der
  verbrauchte Pauschbetrag laut Jahressteuerbescheinigung.
- **Test:** –

### FIN-FSA-08 Aufträge mit dem Haushalt teilen

- **Wo:** Finanzen › Steuer › Freistellungsaufträge, Dialog eines Auftrags
- **Recht:** `finance.view`
- **Vorbedingung:** Der Nutzer gehört zu einer Haushaltsgruppe.
- **Schritte:**
  1. Einen Auftrag anlegen oder bearbeiten (FIN-FSA-02).
  2. „Mit Haushalt „…“ teilen“ ein- oder ausschalten und speichern.
- **Ergebnis:** Alle im Haushalt sehen den Auftrag, mit „eingetragen von …“
  unter dem Inhaber. Ein für mich eingetragener Auftrag des Ehepartners
  heißt bei ihm „für mich“ und bei mir „für den Ehepartner“; gemeinsame
  bleiben gemeinsam. Neue Aufträge sind ab Werk geteilt, ältere bleiben
  privat, bis sie geteilt werden.
- **Fehler und Grenzfälle:** Ändern und löschen können nur, wer den Auftrag
  eingetragen hat, und die Besitzer des Haushalts; den anderen fehlt der
  Stift, und „Übernehmen“ im Vorschlag sagt, wer ihn ändern kann. Konten,
  die nur der andere sieht, bleiben am Auftrag, zählen aber in der eigenen
  Prognose nicht mit.
- **Test:** –

### FIN-FSA-09 Kirchensteuer und Gemeinschaftskonten

- **Wo:** Finanzen › Steuer › Freistellungsaufträge, erste Kachel;
  Finanzen › Konten, Dialog eines Kontos
- **Recht:** `finance.view`
- **Vorbedingung:** Ich und der Ehegatte stehen unter Dokumente ›
  Bezugspersonen.
- **Schritte:**
  1. Unter dem Pauschbetrag je Person „Kirchensteuer“ auf keine, 8 % oder
     9 % stellen.
  2. Im Kontodialog unter „Inhaber“ für ein gemeinsames Konto oder Depot
     „Gemeinsam (Gemeinschaftskonto)“ wählen.
- **Ergebnis:** Die Steuer im Vergleich rechnet mit Kirchensteuer des
  Inhabers (gemeinsamer Auftrag: halb und halb). Hat eine Bank mit einem
  Gemeinschaftskonto nur einen Auftrag für einen von beiden, steht ein
  Hinweis da: dieses Konto deckt nur ein gemeinsamer Auftrag, seine
  Erträge gelten als nicht freigestellt.
- **Fehler und Grenzfälle:** Fehlt die Person unter Bezugspersonen, lehnt
  die Seite die Kirchensteuer mit diesem Hinweis ab.
- **Test:** –

### FIN-FSA-10 Konten ohne Bankzugang einrechnen

- **Wo:** Finanzen › Konten, „Neues Konto“ oder Dialog eines Kontos;
  Ergebnis unter Finanzen › Steuer › Freistellungsaufträge
- **Recht:** `finance.accounts.manage` für den Kontodialog, `finance.view`
  für die Seite
- **Vorbedingung:** –
- **Schritte:**
  1. Ein Konto ohne Bankzugang anlegen, zum Beispiel das Sparbuch des
     Ehegatten, mit IBAN, falls bekannt.
  2. „Bank“, „Erwartete Zinsen im Jahr“ und „Inhaber“ (Ich, Ehegatte,
     Gemeinsam) eintragen.
  3. Optional das Konto dem Freistellungsauftrag der Bank zuordnen
     (FIN-FSA-02).
- **Ergebnis:** Die erwarteten Kapitalerträge (FIN-FSA-05) rechnen mit
  dem eingetragenen Jahresbetrag statt mit Kontostand und Zinssatz.
  Zinsen aus Kontoauszügen unter Dokumente zählen weiter (Zuordnung über
  die IBAN oder die Konten des Auftrags der Bank); erwartet bleibt nur
  der Rest bis zum eingetragenen Betrag. Ohne Auftrag erscheint das Konto
  unter seiner Bank. Liegt das Konto des Ehegatten bei einer Bank, deren
  Aufträge nur für dich gelten (oder umgekehrt), warnt der Vergleich: ein
  Auftrag deckt nur die Konten dessen, für den er erteilt ist, ein
  gemeinsamer Auftrag beide.
- **Fehler und Grenzfälle:** Für vergangene Jahre zählt nur, was in
  Auszügen gefunden wurde. Ein Konto ohne Inhaber gilt als gedeckt.
- **Test:** –

---

## BAB: Belegabgleich (`/finanzen/belegabgleich`)

Vorschläge, die Belegdaten (Betrag, Datum, Händler aus OCR) mit
Buchungen zusammenbringen.

### FIN-BAB-01 Vorschlag übernehmen, bearbeiten, verwerfen

- **Wo:** Knöpfe je Karte
- **Recht:** `write` auf dem Konto
- **Vorbedingung:** Vorschläge
- **Schritte:**
  1. „Übernehmen“ verknüpft Beleg und Buchung und übernimmt Tags.
  2. „Bearbeiten“ öffnet die Buchung (`BDT`) mit dem Panel „Beleg
     verknüpfen“.
  3. „Verwerfen“ merkt sich die Ablehnung.
- **Ergebnis:** Karte verschwindet.
- **Fehler und Grenzfälle:** Verworfene Paare werden nicht wieder
  vorgeschlagen.
- **Test:** –

---

## ZUG: Einstellungen: Konto-Zugriff (`/finanzen/admin/zugriff`)

### FIN-ZUG-01 Zugriff vergeben, ändern, entziehen

- **Wo:** Auswahl „Konto“, Liste der Einträge mit Nutzer und Stufe
  (`read`, `write`), „Nutzer hinzufügen“, Kreuz, „Speichern“
- **Recht:** `finance.admin`
- **Vorbedingung:** Konto
- **Schritte:**
  1. Konto wählen.
  2. Nutzer hinzufügen und Stufe wählen, oder Stufe ändern, oder Eintrag
     entfernen.
  3. „Speichern“ (gesperrt, solange nichts geändert ist).
- **Ergebnis:** Der Nutzer sieht das Konto in Übersicht und Konten; mit
  `write` darf er Buchungen bearbeiten.
- **Fehler und Grenzfälle:** Der Besitzer des Kontos lässt sich nicht
  entfernen. Wer sich selbst den Zugriff nimmt, verliert die Sicht
  sofort.
- **Test:** –

---

## KIT: Einstellungen: KI-Tagging (`/finanzen/ki-tagging`)

Warteschlange des Tag-Vorschlagsdienstes mit Zählern (wartend, läuft,
fertig, fehlgeschlagen).

### FIN-KIT-01 Warteschlange steuern

- **Wo:** Knöpfe „Alle einreihen“, „Fehlgeschlagene wiederholen“,
  „Abbrechen“
- **Recht:** `data.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Knopf drücken.
- **Ergebnis:** Zähler ändern sich; Vorschläge erscheinen danach in der
  Karte „KI-Vorschläge“ der Buchungen.
- **Fehler und Grenzfälle:** „Alle einreihen“ stellt jede Buchung ohne
  Entscheidung neu an; schon beantwortete Vorschläge bleiben.
- **Test:** –

---

## HLF: Hilfe: Bankkontakte (`/finanzen/bankkontakte/hilfe`)

### FIN-HLF-01 Hilfe lesen

- **Wo:** über den Fragezeichen-Knopf auf `BKL`
- **Recht:** `finance.accounts.manage`
- **Vorbedingung:** keine
- **Schritte:**
  1. Lesen: wie FinTS-Zugänge eingerichtet werden, was die TAN-Verfahren
     bedeuten, warum ein Abruf über 90 Tage eine TAN braucht.
- **Ergebnis:** Zurück führt zu `BKL`.
- **Fehler und Grenzfälle:** keine
- **Test:** –

---

## Abdeckung

| ID | Aktion | Recht | Test |
|---|---|---|---|
| FIN-UEB-01 | Buchungen eines Kontos öffnen | view | – |
| FIN-UEB-02 | Buchungen einer Sektion öffnen | view | – |
| FIN-UEB-03 | Anomalien öffnen | view | – |
| FIN-UEB-04 | Übersicht konfigurieren | view | – |
| FIN-KON-01 | Konto anlegen | accounts.manage | – |
| FIN-KON-02 | Stammdaten bearbeiten | accounts.manage | – |
| FIN-KON-03 | Bargeldbuchung aus der Kontenliste | write | – |
| FIN-KON-04 | Buchungen des Kontos öffnen | view | – |
| FIN-BUC-01 | Suchen | view | – |
| FIN-BUC-02 | Filtern | view | – |
| FIN-BUC-03 | Sortieren | view | – |
| FIN-BUC-04 | Buchung öffnen | view | – |
| FIN-BUC-05 | Auswahlmodus und Mehrfachauswahl | view | `finance.spec.ts` |
| FIN-BUC-06 | Tags im Stapel setzen | write | `finance.spec.ts` |
| FIN-BUC-07 | Auswahl ablegen | view | – |
| FIN-BUC-08 | Als Regel-Mappe speichern | view | – |
| FIN-BUC-09 | Bargeldbuchung anlegen | write | – |
| FIN-BUC-10 | Summe lesen | view | – |
| FIN-BUC-11 | Depotbestand lesen und Position öffnen | view | – |
| FIN-BUC-12 | Depot-Transaktion von Hand | write | – |
| FIN-BUC-13 | Sammelmappe mit Buchungen öffnen | view | – |
| FIN-BUC-14 | Weitere Buchungen laden | view | – |
| FIN-BNE-01 | Buchung erfassen | write | – |
| FIN-BNE-02 | Empfänger aus „Zuletzt verwendet“ | write | – |
| FIN-BNE-03 | Beleg fotografieren | write | – |
| FIN-BNE-04 | Dokument suchen und verknüpfen | write | – |
| FIN-BDT-01 | Zurück und Abbrechen | view | – |
| FIN-BDT-02 | Durch den Basket blättern | view | – |
| FIN-BDT-03 | Ablegen | view | – |
| FIN-BDT-04 | Link teilen | view | – |
| FIN-BDT-05 | Felder einer Bargeldbuchung ändern | write | – |
| FIN-BDT-06 | IBAN kopieren | view | – |
| FIN-BDT-07 | Tag hinzufügen oder entfernen | write | `finance.spec.ts` |
| FIN-BDT-08 | Notiz schreiben | write | – |
| FIN-BDT-09 | KI-Vorschläge annehmen oder ablehnen | write | – |
| FIN-BDT-10 | Steuerrelevanz setzen | write | – |
| FIN-BDT-11 | Buchung aufteilen | write | – |
| FIN-BDT-12 | Beleg fotografieren | write | – |
| FIN-BDT-13 | Beleg suchen und verknüpfen | write | – |
| FIN-BDT-14 | Vorgeschlagene Belege annehmen oder verwerfen | write | – |
| FIN-BDT-15 | Beleg öffnen oder Verknüpfung trennen | write | – |
| FIN-BDT-16 | Wiederkehrende Buchung, Tags übernehmen | write | – |
| FIN-BDT-17 | Bargeldbuchung löschen | write | – |
| FIN-BKL-01 | Bankkontakt anlegen | accounts.manage | – |
| FIN-BKL-02 | Sync jetzt | accounts.manage | – |
| FIN-BKL-03 | TAN eingeben | accounts.manage | – |
| FIN-BKL-04 | Bankkontakt öffnen | accounts.manage | – |
| FIN-BKL-05 | Hilfe öffnen | accounts.manage | – |
| FIN-BKD-01 | Stammdaten ändern | accounts.manage | – |
| FIN-BKD-02 | TAN-Verfahren abrufen und wählen | accounts.manage | – |
| FIN-BKD-03 | Sync jetzt | accounts.manage | – |
| FIN-BKD-04 | Ab Datum abrufen | accounts.manage | – |
| FIN-BKD-05 | Sync-Zeiten bearbeiten | accounts.manage | – |
| FIN-BKD-06 | Bankkonto importieren, verknüpfen, ignorieren | accounts.manage | – |
| FIN-BKD-07 | Konto des Kontakts öffnen | accounts.manage | – |
| FIN-BKD-08 | Bankkontakt löschen | accounts.manage | – |
| FIN-SYN-01 | Zeitplan setzen | accounts.manage | – |
| FIN-POR-01 | Aktualisieren | view | – |
| FIN-POR-02 | Filtern | view | – |
| FIN-POR-03 | Belege einlesen | view | – |
| FIN-POR-04 | Zeitraum der Performance | view | – |
| FIN-POR-05 | Zu prüfen bearbeiten | write | – |
| FIN-POR-06 | Position öffnen | view | – |
| FIN-POR-07 | Allokation und Erträge umschalten | view | – |
| FIN-POR-08 | Weitere Transaktionen laden | view | – |
| FIN-POR-10 | Steuersicht eines Jahres lesen | view | – |
| FIN-POS-01 | Aktualisieren und Link teilen | view | – |
| FIN-POS-02 | Verlauf lesen | view | – |
| FIN-POS-03 | Nachrichten lesen | view | – |
| FIN-POS-04 | Zuordnung zu Depots ändern | write | – |
| FIN-POS-05 | Bestandsabgleich prüfen | view | – |
| FIN-POS-06 | Verkäufe, Pro Jahr, Transaktionen | view | – |
| FIN-KUR-01 | Kurse abrufen | view | – |
| FIN-KUR-02 | Depots eingrenzen und Zeitspanne | view | – |
| FIN-KUR-03 | Kachel öffnen | view | – |
| FIN-KUR-04 | Zum Portfolio | view | – |
| FIN-PRG-01 | Person anlegen, bearbeiten, entfernen | schreiben | – |
| FIN-PRG-02 | Zeitpunkt anlegen oder ändern | schreiben | – |
| FIN-PRG-03 | Eintrag anlegen, bearbeiten, löschen | schreiben | – |
| FIN-PRG-04 | Konten übernehmen | schreiben | – |
| FIN-PRG-05 | Dokumente und Buchungen eines Eintrags | view | – |
| FIN-PRG-06 | Ausstiegsalter spielen | view | – |
| FIN-PRG-07 | Alle Kombinationen vergleichen | view | – |
| FIN-PRG-08 | Robustheit, Zielalter, Kaufkraft | view | – |
| FIN-PRG-09 | Jahr im Detail | view | – |
| FIN-PRG-10 | Annahmen ändern | schreiben | – |
| FIN-PRG-11 | Szenario speichern, wechseln, vergleichen, löschen | schreiben | – |
| FIN-PRG-12 | Prognose teilen | Besitzer | – |
| FIN-PRG-13 | Plan und Wirklichkeit | view | – |
| FIN-ZAH-01 | Zeitraum und Kanal wählen | view | – |
| FIN-ZAH-02 | Verlauf einer Zahlung | view | – |
| FIN-ANO-01 | Filtern und aktualisieren | view | – |
| FIN-ANO-02 | Quittieren | write | – |
| FIN-ANO-03 | Buchung öffnen, Verlauf, Basket | view | – |
| FIN-STR-01 | Steuerjahr und Person wählen | view | – |
| FIN-STR-02 | Dokument öffnen | documents.view | – |
| FIN-STR-03 | Ausfüllhilfe öffnen | view | – |
| FIN-STR-04 | Wert bestätigen oder korrigieren | write | – |
| FIN-STR-05 | Ausfüllhilfe als PDF ablegen | documents.upload | – |
| FIN-STR-06 | Belegwerte nachlesen | data.manage | – |
| FIN-STR-07 | Zahlungsnachweise prüfen | view | – |
| FIN-STR-08 | Umsatznachweis zu einem Formularwert | view | – |
| FIN-STR-09 | Werte von der App prüfen lassen | write | – |
| FIN-STR-10 | Tarifermäßigung nach § 32c beantragen | documents.edit | – |
| FIN-BET-01 | Betrieb anlegen | view | – |
| FIN-BET-02 | Betrieb öffnen | view | – |
| FIN-BET-03 | Landwirtschaft aus Dokumenten anlegen | accounts.manage | – |
| FIN-BTD-01 | Stammdaten bearbeiten oder löschen | view | – |
| FIN-BTD-02 | Jahr wählen | view | – |
| FIN-BTD-03 | Anlagegut anlegen, bearbeiten, löschen | view | – |
| FIN-BTD-04 | AfA-Plan ansehen | view | – |
| FIN-BTD-05 | EÜR lesen, Zeilen, PDF | view | – |
| FIN-BTD-06 | Photovoltaik | view | – |
| FIN-BTD-07 | Fläche anlegen, bearbeiten, löschen | view | – |
| FIN-BTD-08 | Dokument verknüpfen oder lösen | view | – |
| FIN-BTD-09 | Belege mit den Buchungen vergleichen | view | – |
| FIN-BTD-10 | Anlagegüter und Flächen aus Dokumenten | accounts.manage | – |
| FIN-FSA-01 | Jahr wählen und Stand lesen | view | – |
| FIN-FSA-02 | Auftrag anlegen, bearbeiten oder löschen | view | – |
| FIN-FSA-03 | Ab einem Jahr ändern | view | – |
| FIN-FSA-04 | Zinsen aus Kontoauszügen prüfen | view | – |
| FIN-FSA-05 | Erwartete Kapitalerträge je Bank lesen | view | – |
| FIN-FSA-06 | Vorschlag zur Verteilung übernehmen | view | – |
| FIN-FSA-07 | Den Assistenten fragen | view | – |
| FIN-FSA-08 | Aufträge mit dem Haushalt teilen | view | – |
| FIN-FSA-09 | Kirchensteuer und Gemeinschaftskonten | view | – |
| FIN-FSA-10 | Konten ohne Bankzugang einrechnen | accounts.manage | – |
| FIN-BAB-01 | Vorschlag übernehmen, bearbeiten, verwerfen | write | – |
| FIN-ZUG-01 | Zugriff vergeben, ändern, entziehen | finance.admin | – |
| FIN-KIT-01 | Warteschlange steuern | data.manage | – |
| FIN-HLF-01 | Hilfe lesen | accounts.manage | – |
