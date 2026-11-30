# Haus

Ein Nachschlagewerk für die technischen Anlagen des Hauses: je Anlage
Steckbrief, Anleitungen mit Fotos und Warnungen, Einzelteile vor Ort (etwa
Perlatoren je Armatur mit Gewinde), passende Ersatzteile mit Lagerort und
Bestand, datierte Notizen, Messwerte und verknüpfte Dokumente. Es gibt keine
Aufgaben, Fälligkeiten oder Erinnerungen. Plan:
`documentation/plans/haus-anlagen.md`.

**Modulrecht:** `module.home` schaltet den Menüpunkt „Haus“ frei.

| Schlüssel | erlaubt |
|---|---|
| `home.view` | Anlagen und Ersatzteile sehen |
| `home.manage` | Anlagen und Ersatzteile anlegen; Anleitungen, Einzelteile, Notizen, Fotos, Zuordnungen und Bestand ändern |

Die Rolle „Haus User“ hat alle drei. Wie bei den Zählern gilt außerdem je
Anlage und Ersatzteil ein Besitzerrecht: Steckbrief bearbeiten, teilen,
archivieren und löschen kann nur, wer das Ding besitzt oder Besitzer seiner
Gruppe ist. Anleitungen, Einzelteile, Notizen, Fotos und den Bestand ändert
jeder mit `home.manage`, der das Ding sieht.

**Begriffe:**

- **Anlage** ist eine technische Einrichtung des Hauses (Heizung,
  Enthärtungsanlage, Lüftung …) in einem Bereich (Heizung, Wasser, Lüftung,
  Sanitär, Elektrik, Garten, Gebäude, Sonstiges).
- **Anleitung** ist eine Seite in Markdown zu einer Anlage. Jede Änderung
  hebt die Fassung davor auf („Frühere Fassungen“).
- **Einzelteil vor Ort** ist ein Teil, das an einer Stelle eingebaut ist, mit
  frei wählbaren Eigenschaften (Gewinde, Schlüsselweite …) und optional dem
  Ersatzteil, das es braucht.
- **Ersatzteil** ist ein Teil im Vorrat mit Lagerort und Bestand. „Nicht
  gezählt“ heißt: ohne Bestandszahl.
- **Messwert** ist ein Zähler der Art „Messwert“ aus dem Zählermodul
  (Wasserhärte, Anlagendruck) mit optionalem Zielbereich; siehe `zaehler.md`.
- **Haushalt** ist die Gruppe, mit der neue Anlagen und Ersatzteile
  automatisch geteilt werden.

## Seiten

| Kürzel | Seite | Pfad | Recht |
|---|---|---|---|
| `LST` | Anlagen | `/haus/anlagen` | `home.view` |
| `ANL` | Anlage | `/haus/anlagen/:id` | `home.view` |
| `ETL` | Ersatzteile | `/haus/ersatzteile` | `home.view` |
| `ETD` | Ersatzteil | `/haus/ersatzteile/:id` | `home.view` |

Das Untermenü zeigt „Anlagen“ und „Ersatzteile“.

---

## LST: Anlagen (`/haus/anlagen`)

Karten je Anlage mit Symbol des Bereichs, Name, Ort, Hersteller und Modell,
Zahl der Anleitungen, Einzelteile und Notizen und dem Datum der letzten
Notiz. Toolbar nach `allgemein.md` mit Suche, Bereich und Zustand.

### HAU-LST-01 Anlage öffnen

- **Wo:** Klick auf eine Karte, oder Karte mit Tab anfahren und Enter drücken
- **Recht:** `home.view`
- **Ergebnis:** Seite `ANL`. Beim Zurückkehren steht die Liste wieder auf
  dieser Karte.
- **Test:** –

### HAU-LST-02 Anlage anlegen

- **Wo:** Knopf „Neue Anlage“; Dialog „Neue Anlage“
- **Recht:** `home.manage`
- **Schritte:**
  1. Name und Bereich angeben (Pflicht).
  2. Optional Ort, Hersteller, Modell, „Eingebaut am“ und eine
     Kurzbeschreibung (Markdown).
  3. „Geteilt mit“: vorbelegt mit dem Haushalt, sonst eine eigene Gruppe
     oder „Privat (nur ich)“. „Anlegen“.
- **Ergebnis:** Die Anlage öffnet sich (`ANL`).
- **Test:** –

### HAU-LST-03 Suchen und filtern

- **Wo:** Suchfeld „Anlagen, Anleitungen, Teile…“, Auswahl „Bereich“ und
  „Zustand“ („In Betrieb“, „Archiviert“)
- **Recht:** `home.view`
- **Ergebnis:** Die Suche findet auch Text in Anleitungen, Einzelteilen,
  Notizen und zugeordneten Ersatzteilen; unter der Karte steht dann, wo
  (zum Beispiel „Anleitung: Salz nachfüllen“). Filter stehen als Chips in
  der Toolbar und in der Adresse.
- **Fehler und Grenzfälle:** Ohne Treffer „Keine Anlage passt dazu“.
- **Test:** –

### HAU-LST-04 Nur die Anlagen einer Sammelmappe

- **Wo:** eine Sammelmappe vom Typ „Anlagen“ öffnen, oder „Als Liste
  öffnen“ in einer gemischten Mappe (`sammelmappen.md`)
- **Recht:** `home.view`
- **Ergebnis:** Die Liste zeigt nur die Anlagen der Mappe, auch archivierte,
  mit dem Chip „Sammelmappe: …“. Den Chip entfernen zeigt wieder alle.
- **Test:** –

---

## ANL: Anlage (`/haus/anlagen/:id`)

Detailseite mit Zurück-Pfeil, „Ablegen“, „Bearbeiten“, „Notiz“ und dem
Mehr-Menü (⋮). Darunter die Karten „Steckbrief“, „Anleitungen“,
„Einzelteile vor Ort“, „Ersatzteile“, „Messwerte“ (nur mit `meters.view`),
„Dokumente“ (nur mit `documents.view`) und „Notizen“.

### HAU-ANL-01 Steckbrief bearbeiten

- **Wo:** Knopf „Bearbeiten“; Dialog „Anlage bearbeiten“
- **Recht:** `home.manage` und Besitzerrecht
- **Schritte:** Felder wie `HAU-LST-02` ändern, „Speichern“.
- **Ergebnis:** Steckbrief zeigt Bereich, Ort, Hersteller, Modell,
  Eingebaut und mit wem die Anlage geteilt ist.
- **Test:** –

### HAU-ANL-02 Fotos der Anlage, einer Anleitung, eines Einzelteils oder einer Notiz

- **Wo:** Fotoleiste unter dem jeweiligen Abschnitt, Knopf „Foto“
- **Recht:** Ansehen `home.view`; hinzufügen, Unterschrift ändern und
  löschen `home.manage`
- **Schritte:**
  1. „Foto“ und ein Bild wählen.
  2. Ein Foto antippen öffnet es groß; dort Unterschrift ändern
     („Speichern“), blättern („Voriges Foto“, „Nächstes Foto“) oder
     „Löschen“ (mit Rückfrage).
- **Ergebnis:** Das Foto wird ohne Metadaten gespeichert (GPS und Kamera
  fallen weg).
- **Test:** –

### HAU-ANL-03 Anleitung schreiben

- **Wo:** Karte „Anleitungen“, Knopf „Neue Anleitung“ oder Stift an einer
  Anleitung; Dialog „Neue Anleitung“ bzw. „Anleitung bearbeiten“
- **Recht:** `home.manage`
- **Schritte:**
  1. Titel und Text in Markdown. Eine Warnung schreibt man als
     `> [!WARNING]` mit dem Text in den folgenden `>`-Zeilen, einen Hinweis
     als `> [!NOTE]`.
  2. „Foto einfügen“ lädt ein Bild hoch und setzt es an der Schreibmarke
     ein. „Speichern“.
- **Ergebnis:** Die Anleitung steht mit Warnkästen und Bildern in der Karte,
  darunter „Geändert … von …“.
- **Test:** –

### HAU-ANL-04 Anleitungen ordnen und löschen

- **Wo:** Pfeile „Nach oben“/„Nach unten“ und Papierkorb an einer Anleitung
- **Recht:** `home.manage`
- **Ergebnis:** Neue Reihenfolge; „Anleitung löschen“ fragt nach.
- **Test:** –

### HAU-ANL-05 Frühere Fassung ansehen und wiederherstellen

- **Wo:** „Frühere Fassungen (n)“ unter einer Anleitung
- **Recht:** Ansehen `home.view`, wiederherstellen `home.manage`
- **Schritte:** 1. Fassung nach Datum wählen. 2. „Diese Fassung
  wiederherstellen“.
- **Ergebnis:** Die Anleitung hat wieder diesen Stand; der Stand davor ist
  selbst eine frühere Fassung.
- **Test:** –

### HAU-ANL-06 Einzelteil vor Ort anlegen, ändern, löschen

- **Wo:** Karte „Einzelteile vor Ort“, Knopf „Einzelteil“, Stift oder
  Papierkorb in der Zeile; Dialog „Neues Einzelteil“
- **Recht:** `home.manage`
- **Schritte:**
  1. Bezeichnung (z. B. „Küche“) und Ort (z. B. „Spüle, Erdgeschoss“).
  2. „Eigenschaft“ fügt ein Paar aus Eigenschaft und Wert hinzu (z. B.
     Gewinde M24), das Kreuz entfernt es.
  3. Optional das Ersatzteil, das es braucht. „Speichern“.
- **Ergebnis:** Zeile mit Eigenschaften; ein gewähltes Ersatzteil ist der
  Anlage danach auch zugeordnet.
- **Test:** –

### HAU-ANL-07 Ersatzteile zuordnen

- **Wo:** Karte „Ersatzteile“, Knopf „Zuordnen“; Dialog „Ersatzteile
  zuordnen“
- **Recht:** `home.manage`
- **Schritte:**
  1. Ersatzteile wählen; „Neues Ersatzteil“ legt eins an (`HAU-ETL-02`)
     und wählt es gleich.
  2. „Speichern“.
- **Ergebnis:** Die Karte zeigt jedes Teil mit Lagerort und Bestand,
  „Keins mehr da“ hervorgehoben.
- **Test:** –

### HAU-ANL-08 Messwert anlegen und eintragen

- **Wo:** Karte „Messwerte“, Knopf „Messwert anlegen“ bzw. „Messen“ an
  einem Messwert
- **Recht:** Karte `meters.view`; anlegen `meters.manage`; eintragen
  `meters.read_entry`
- **Ergebnis:** „Messwert anlegen“ öffnet das Anlegen eines Zählers der Art
  „Messwert“, der zu dieser Anlage gehört (`zaehler.md`). „Messen“ trägt
  einen Wert mit Zeitpunkt ein; ein Wert außerhalb des Zielbereichs trägt
  den Hinweis „außerhalb des Zielbereichs“, der Verlauf zeigt das Zielband.
- **Test:** –

### HAU-ANL-09 Dokumente verknüpfen und lösen

- **Wo:** Karte „Dokumente“, Knopf „Verknüpfen“; Dialog „Dokument
  verknüpfen“ mit Suche „Titel, Absender, Inhalt …“
- **Recht:** Karte `documents.view`; verknüpfen `home.manage`
- **Schritte:** 1. Unter „Als“ Anleitung, Rechnung, Wartungsbericht oder
  Sonstiges wählen, das Dokument suchen und anklicken. 2. „Schließen“.
- **Ergebnis:** Das Dokument steht in der Karte und öffnet sich per Klick;
  das Kreuz löst es wieder von der Anlage.
- **Test:** –

### HAU-ANL-10 Notiz schreiben, ändern, löschen

- **Wo:** Knopf „Notiz“ oben oder Karte „Notizen“: Datum, Feld „Was wurde
  gemacht?“, „Hinzufügen“; Stift und Papierkorb an einer Notiz
- **Recht:** `home.manage`
- **Ergebnis:** Neueste Notiz zuoberst, mit Datum und Verfasser.
- **Fehler und Grenzfälle:** Ein Datum in der Zukunft geht nicht.
- **Test:** –

### HAU-ANL-11 Archivieren und wieder in Betrieb nehmen

- **Wo:** Mehr-Menü (⋮) „Archivieren“ bzw. „Wieder in Betrieb nehmen“
- **Recht:** `home.manage` und Besitzerrecht
- **Ergebnis:** Archivierte Anlagen stehen nur unter „Zustand: Archiviert“;
  alles an ihnen bleibt.
- **Test:** –

### HAU-ANL-12 Anlage löschen

- **Wo:** Mehr-Menü (⋮) „Löschen …“; Dialog „Anlage löschen“
- **Recht:** `home.manage` und Besitzerrecht
- **Ergebnis:** Anlage mit Anleitungen, Einzelteilen, Notizen und Fotos ist
  weg, ebenso ihre Einträge in Sammelmappen; die Ersatzteile bleiben.
- **Fehler und Grenzfälle:** Die Rückfrage nennt, was mitgelöscht wird, und
  schlägt Archivieren vor.
- **Test:** –

### HAU-ANL-13 Ablegen und Handbuch drucken

- **Wo:** Knopf „Ablegen“ (Import-Symbol) oben; siehe `SAM-ABL-01`
- **Recht:** `home.view`
- **Schritte:**
  1. Die Anlage in eine Sammelmappe legen (z. B. „Hausbuch“), mit weiteren
     Anlagen und Ersatzteilen.
  2. In der Mappe „Exportieren“ (`SAM-EXP-01`), „Datei erstellen“.
- **Ergebnis:** Ein PDF „… - Handbuch.pdf“: Titelseite mit Inhalt, je
  Anlage ein Kapitel mit Steckbrief, Anleitungen samt Warnkästen und Fotos,
  Einzelteilen, passenden Ersatzteilen und Notizen (ab Werk die neuesten
  zehn); einzeln abgelegte Ersatzteile als Liste am Ende. Messwerte und
  Dokumente stehen nicht darin.
- **Test:** –

---

## ETL: Ersatzteile (`/haus/ersatzteile`)

Liste aller sichtbaren Ersatzteile mit Foto, Bezeichnung, Hersteller,
Teilenummer, Lagerort, Bestand und den Anlagen, zu denen es passt.

### HAU-ETL-01 Ersatzteil öffnen

- **Wo:** Klick auf eine Zeile
- **Recht:** `home.view`
- **Ergebnis:** Seite `ETD`.
- **Test:** –

### HAU-ETL-02 Ersatzteil anlegen

- **Wo:** Knopf „Neues Ersatzteil“; Dialog „Neues Ersatzteil“
- **Recht:** `home.manage`
- **Schritte:**
  1. Bezeichnung (Pflicht), optional Hersteller, Teilenummer, „Maße und
     Eigenschaften“, Lagerort, Bestand (leer = nicht gezählt),
     Bezugsquelle (Link), EAN und Notizen.
  2. „Geteilt mit“ wie bei einer Anlage. „Anlegen“.
- **Test:** –

### HAU-ETL-03 Suchen, „Keins mehr da“, Sammelmappe

- **Wo:** Suchfeld „Teil, Nummer, Lagerort…“, Schalter „Keins mehr da“
- **Recht:** `home.view`
- **Ergebnis:** „Keins mehr da“ zeigt nur Teile mit Bestand 0. Aus einer
  Sammelmappe vom Typ „Ersatzteile“ geöffnet zeigt die Liste nur deren
  Teile, mit dem Chip „Sammelmappe: …“.
- **Test:** –

---

## ETD: Ersatzteil (`/haus/ersatzteile/:id`)

Detailseite mit Zurück-Pfeil, „Ablegen“, „Bearbeiten“ und Mehr-Menü (⋮);
Karten „Bestand“, „Steckbrief“ mit Fotos und „Passt zu“ (Anlagen und
„Eingebaut bei“).

### HAU-ETD-01 Eins entnehmen oder dazulegen

- **Wo:** Karte „Bestand“, „1 entnommen“ bzw. Plus („Eins dazu“)
- **Recht:** `home.manage`
- **Vorbedingung:** Das Teil wird gezählt.
- **Ergebnis:** Der Bestand ändert sich sofort; bei 0 steht „Keins mehr da“.
- **Fehler und Grenzfälle:** Unter 0 geht es nicht, „1 entnommen“ ist dann
  gesperrt.
- **Test:** –

### HAU-ETD-02 Ersatzteil bearbeiten

- **Wo:** Knopf „Bearbeiten“; Dialog „Ersatzteil bearbeiten“
- **Recht:** `home.manage`; „Geteilt mit“ nur mit Besitzerrecht
- **Test:** –

### HAU-ETD-03 Ersatzteil löschen

- **Wo:** Mehr-Menü (⋮) „Löschen …“; Dialog „Ersatzteil löschen“
- **Recht:** `home.manage` und Besitzerrecht
- **Ergebnis:** Das Teil ist weg; die Rückfrage nennt, bei wie vielen
  Anlagen und Einzelteilen es ausgetragen wird.
- **Test:** –

### HAU-ETD-04 Ablegen

- **Wo:** Knopf „Ablegen“ oben; siehe `SAM-ABL-01`
- **Recht:** `home.view`
- **Ergebnis:** Das Teil liegt im Basket oder in einer Mappe; im Handbuch
  (`HAU-ANL-13`) steht es in der Ersatzteilliste am Ende.
- **Test:** –

---

## Im Assistenten

Mit `module.assistant` beantwortet der Assistent Fragen zu Anlagen,
Anleitungen und Ersatzteilen (`assistent.md`) und schlägt Notizen,
Messwerte und Entnahmen aus dem Bestand als Karten vor, die erst mit
„Ausführen“ geschrieben werden. Ebenso als Karten: eine weitere Anleitung,
geänderte Daten einer Anlage, ein geändertes Ersatzteil samt Zuordnung zu
Anlagen, Einzelteile vor Ort anlegen und ändern und einen neuen Zähler oder
Messpunkt (mit `meters.manage`). Fotos nimmt nur eine Verbindung an
(`HAU-VRB-*`), nicht der Chat des Assistenten.

---

## VRB: Verbindungen für KI-Assistenten (`/profile`, Karte „Verbindungen“)

Ein KI-Client, der das Model Context Protocol (MCP) versteht, liest und
schreibt das Hausbuch über die Adresse `<App-Adresse>/mcp` mit einem
persönlichen Zugriffstoken (`Authorization: Bearer …`). Er spricht Anlagen,
Zähler und Ersatzteile mit ihrem Namen an; passt ein Name auf mehrere,
schreibt er nichts und fragt nach. Was er schreiben darf: Notizen, Messwerte
und Zählerstände, Bestände, neue und geänderte Ersatzteile samt Zuordnung zu
Anlagen, ein angehängter Abschnitt an einer Anleitung (bei einer Anlage ohne
Anleitung wird daraus die erste, „Anleitung“), weitere Anleitungen, neue
Anlagen und ihre Daten, Einzelteile vor Ort, Fotos (bis 10 MB, verkleinert
und ohne Ort und andere Metadaten wie beim Hochladen; auf Wunsch gleich als
Bild in eine Anleitung eingefügt) und — nur mit der Berechtigung „Neue Zähler
und Messpunkte anlegen“ — neue Zähler und Messpunkte, auf Wunsch mit einer
Anlage verknüpft. Nichts löschen, keine Freigaben ändern.

### HAU-VRB-01 Token erstellen

- **Wo:** Mein Profil › Verbindungen: Name, was die Verbindung darf,
  Gültigkeit, „Token erstellen“
- **Recht:** `home.view` oder `meters.view`; jede Berechtigung der
  Verbindung braucht die passenden Rechte (z. B. „schreiben“ `home.manage`)
- **Ergebnis:** Das Token steht einmal da, mit Knopf zum Kopieren; danach
  speichert die App nur noch seinen Fingerabdruck. Die Adresse für den
  Client steht darüber.
- **Test:** –

### HAU-VRB-02 Token widerrufen und entfernen

- **Wo:** „Widerrufen“ an einem aktiven Token, „Entfernen“ an einem
  widerrufenen oder abgelaufenen
- **Recht:** eigenes Token
- **Ergebnis:** Der Client wird ab dem nächsten Aufruf abgewiesen. Was er
  geschrieben hat, bleibt und trägt weiter seinen Namen.
- **Test:** –

### HAU-VRB-03 Geschriebenes rückgängig machen

- **Wo:** Verbindungen › „Zuletzt geschrieben“ › „Rückgängig“
- **Recht:** dasselbe wie für die Änderung in der App (`home.manage` bzw.
  `meters.read_entry`)
- **Recht (Zähler):** `meters.manage` für einen neu angelegten Zähler
- **Ergebnis:** Eine neue Notiz, ein Messwert, ein neues Ersatzteil, eine
  neue Anlage, Anleitung, ein Einzelteil, ein Foto oder ein neuer Zähler
  ist wieder weg (ein eingefügtes Foto auch aus seiner Anleitung); ein
  Bestand, eine Anleitung, die Daten einer Anlage, eines Ersatzteils (samt
  Zuordnung) oder eines Einzelteils stehen wie vorher. Hat seitdem jemand
  die Sache in der App geändert, bleibt alles, wie es ist, und die Meldung
  sagt es (bei Anleitungen mit Namen). Ein Zähler, der seitdem Stände hat,
  bleibt.
- **Test:** –

### HAU-VRB-04 Chat-App als Connector verbinden

- **Wo:** In der Chat-App einen eigenen Connector mit der Adresse
  `<App-Adresse>/mcp` anlegen; die App öffnet „Verbindung erlauben“
  (nach der Anmeldung), dort „Erlauben“ oder „Ablehnen“
- **Recht:** `home.view` oder `meters.view`; was fehlt, steht ausgegraut da
- **Ergebnis:** Die Chat-App meldet sich selbst an, ohne Token zum
  Kopieren. Die Verbindung steht mit dem Namen der Chat-App unter
  Verbindungen („angemeldet über die App“) und lässt sich dort widerrufen
  wie ein Token. Verbindet sich dieselbe App noch einmal, ersetzt die neue
  Verbindung die alte.
- **Voraussetzung:** Die App ist unter ihrer Adresse aus dem Internet
  erreichbar (DEPLOYMENT.md › „Connecting an AI chat app (MCP)“).
- **Test:** –

Auf der Anlage steht an Notizen, Anleitungen und Einzelteilen „via <Name
der Verbindung>“, in der Versionsliste einer Anleitung ebenso.
