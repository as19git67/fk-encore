# iOS-App (F4mil / FKPhotos)

Die iOS-App (`ios/`) ist der mobile Zugang zu Fotos, Alben, Personen,
Rückblicken, Gruppen-Review und Suche, synchronisiert die
iPhone-Mediathek auf den Server und enthält den Reiseplaner („Trip“).
Eine Share-Extension nimmt Fotos und Webseiten aus anderen Apps entgegen.
Die Rechte sind dieselben wie im Web (`fotos-galerie.md`); die App zeigt
nur, was der angemeldete Nutzer darf.

Dieser Teil ist auf **Bildschirm-Ebene** geschrieben: je Bildschirm die
Aktionen in einer Liste, nicht je Aktion ein eigener Eintrag mit
Schritten. Der Reiseplaner hat rund 45 Bildschirme und braucht für die
volle Tiefe einen eigenen Durchgang. Regeln für Aktionen an Spots stehen
in `.claude/CLAUDE.md` („Aktionen an Spots in der iOS-App“): was man mit
einem Spot tun kann, ist in Liste, Detail, Pin-Sheet und Karte dasselbe.

## Tabs und Bildschirme

| Kürzel | Tab / Bildschirm | Titel in der App |
|---|---|---|
| `LOG` | Anmeldung | – |
| `FED` | Tab Feed | Feed |
| `ALB` | Tab Alben | Alben, Album, Album-Einstellungen, Freigabe, Filter & Sortierung, Gruppen-Review, Eigene Ansicht |
| `FOT` | Foto-Raster und Vollbild (aus Alben, Suche, Personen) | Details, Datum ändern, Bearbeiten, Zuschnitt, Layout wählen, Collage bearbeiten, Fotos hochladen |
| `PER` | Personen | Personen, Person |
| `RUE` | Rückblicke | Rückblicke, Player |
| `REV` | Gruppen-Review | Gruppen-Review, Bewertung, Auswahl anpassen |
| `SUC` | Tab Suche | Suche |
| `TRP` | Tab Trip | Trip, Trip starten, Trip & Reise |
| `PLN` | Reiseplaner | Neue Reise, Reiseverlauf, Spot hinzufügen mit Wünschen, Tagesablauf, Karte, Ideen, Reisegruppe, Planen mit, Dokumente, Reisebereit?, Danach, Unterwegs ohne Netz, … |
| `ASS` | Assistent (aus der Feed-Toolbar) | Assistent, Neue Unterhaltung, Dokument |
| `SET` | Tab Einstellungen | Profil, Server, Foto-Synchronisierung, Upload-Warteschlange, iPhone-Mediathek, Benachrichtigungen, Suche auf dem iPhone, Trip & Reise, Karten-App, Benutzer, Rollen, Quellen & Lizenzen |
| `SHR` | Share-Extension | Gefunden, Fund übernehmen |

---

## LOG: Anmeldung

### IOS-LOG-01 Anmelden und Server wählen

- Server-URL eintragen (Einstellungen › Server-Verbindung), E-Mail und
  Passwort, „Fertig“. Die Sitzung bleibt bis „Abmelden“ in den
  Einstellungen.
- Fehler: falsche URL oder Zugangsdaten zeigen die Meldung des Servers.
- **Test:** –

---

## FED: Feed

### IOS-FED-01 Feed lesen und reagieren

- Karten der neuesten Fotos; Gefällt mir, Kommentar („Kommentar…“), Foto
  einmal antippen öffnet das Vollbild; oben der Streifen „Rückblicke“ mit
  „Rückblick … abspielen“.
- Nur Fotos aus geteilten Alben; private Alben bleiben draußen, auch für
  ihren Eigentümer.
- Leer: „Kein Feed“.
- **Test:** –

### IOS-FED-02 Geteiltes Album öffnen

- Ein Album, das jemand mit dir teilt, steht einmal als Albumkarte im Feed
  („… hat ein Album mit dir geteilt“, Name, Anzahl, Vorschaubilder), nicht
  mit jedem seiner Fotos. Antippen öffnet das Album.
- Wird die Freigabe zurückgenommen oder verlässt du das Album, verschwindet
  die Karte beim nächsten Laden.
- **Test:** –

---

## ALB: Alben

### IOS-ALB-01 Albenliste

- Alben als Kacheln; Filter (Geteilt, Ansicht), Sortierung (Feld,
  Richtung, Jahr, Monat); „Neues Album erstellen“ (Name, Beschreibung
  optional); „Anpinnen“ / „Angepinnt“; Album antippen öffnet es.
- **Test:** –

### IOS-ALB-02 Album

- Raster mit Monats-Sprüngen, „Karte“ (wenn aktiviert), „Diashow“,
  „Filter“ (Filter & Sortierung: Ausgeblendet, Nur Favoriten,
  Formatvarianten anzeigen, GPS-Standort, Feld, Richtung), „Ansicht: …“
  (Eigene Ansicht gegen Gruppen-Highlights, „Auf Gruppen-Highlights
  zurücksetzen“), „Gruppen-Review“ des Albums, „Album-Einstellungen“,
  „Freigeben…“, Mehrfachauswahl mit „Teilen“, „Zu Album hinzufügen“,
  „Aus „Album“ entfernen“, „Löschen“, „Collage“.
- **Test:** –

### IOS-ALB-03 Album-Einstellungen

- Name, Beschreibung, „Karte aktivieren“, Albumcover („Als Albumcover
  festlegen“, „Albumcover entfernen“), „Album löschen“ mit Rückfrage
  „Album löschen?“.
- **Test:** –

### IOS-ALB-04 Freigabe

- Benutzer und Zugriff (Nur lesen, Bearbeiten, Bearbeiten + Teilen)
  „Hinzufügen“, „Lösen“; „Öffentlichen Link erstellen“ mit Gültigkeit,
  „Link teilen“, „Link löschen“; „Ohne Freigabe schliessen“.
- **Test:** –

### IOS-ALB-05 Fotos hochladen

- „Alle Fotos hochladen“ oder Auswahl aus der Mediathek in ein Album;
  Fortschritt in der Upload-Warteschlange.
- **Test:** –

---

## FOT: Foto-Vollbild und Bearbeitung

### IOS-FOT-01 Vollbild

- Wischen, Zoomen, „Details“ (Metadaten, Ort, Personen, Alben, Text im
  Bild mit „Gesamten Text kopieren“), Favorit, Ausblenden, „Teilen“, „Zu
  Album hinzufügen“, „Diashow“ mit „Intervall“ und „Andere Musik“,
  „Datum ändern“, „Zuschnitt…“ und „Frei zuschneiden und bearbeiten…“,
  Formatvariante wechseln, „Löschen“.
- „Teilen“ (Symbol unten links) öffnet das Teilen-Menü von iOS; F4mil
  selbst steht dort nicht als Ziel, damit ein Foto nicht in die App
  zurückgeteilt wird. Das gilt für jedes Teilen-Menü, das die App öffnet.
- **Test:** –

### IOS-FOT-02 Zuschnitt und Bearbeiten

- „Zuschnitt“: Seitenverhältnis, „Vorschlag … übernehmen“, „Ganzes
  Bild“, „Auf Original zurücksetzen“; „Bearbeiten“ (Rezept-Editor):
  Auto-Levels, Drehen, Regler, „Speichern“, „Zurücksetzen“.
- **Test:** –

### IOS-FOT-03 Collage

- „Layout wählen“, „Collage bearbeiten“ mit „Text hinzufügen“ („Text über
  die Collage …“, Größe, Farbe, Ausrichtung), „Sichern“ / „Teilen“;
  „Keine Collage möglich“ bei falscher Anzahl.
- **Test:** –

---

## PER: Personen

### IOS-PER-01 Personen und Person

- Liste der Personen; Person öffnet ihre Fotos; „Umbenennen“ („Name
  eingeben“, bei vorhandenem Namen „Zusammenführen mit …“),
  „Ignorieren“ („Gesicht ignorieren?“), „Alle ignorieren“ („Alle
  Gesichter ignorieren?“).
- **Test:** –

---

## RUE: Rückblicke

### IOS-RUE-01 Rückblicke abspielen

- Liste; Player mit Pause, Weiter, „Andere Musik“, Favorit, „Foto aus
  Rückblick entfernen“, „Schließen“.
- Mit Apple Music (Profil › „Musik in Rückblicken“, „Apple Music
  verwenden“) und Abo: Musik aus der Mediathek um die Zeit des Rückblicks,
  sonst eine Playlist zur Stimmung; im Player „Anderer Titel“ und
  „Playlist wählen“ („Automatisch“ oder eine eigene Playlist).
- **Test:** –

---

## REV: Gruppen-Review

### IOS-REV-01 Gruppen entscheiden

- Warteschlange mit „Nach Sicherheit filtern“ (Sicherheit); je Gruppe
  „KI-Vorschlag“, „Nur dieses behalten“, „Dieses Foto ausblenden“,
  „Hoch + Quer“ / „Als Formatpaar behandeln“, „Nicht dasselbe Motiv“,
  „Konsens der anderen übernehmen“, „Auswahl anpassen …“, „Vergleichen …“,
  „Rückgängig“, „Später“, „Weitere laden“, „Durch!“ am Ende.
- Vergleich („Bewertung“): zwei Fotos, „Schärfe anzeigen“, „Gleich gut“,
  „Groß ansehen“, „Weiter vergleichen“, „Übernehmen“; Prozentwerte der
  KI je Foto.
- **Test:** –

---

## SUC: Suche

### IOS-SUC-01 Suchen

- Freitext (natürliche Sprache wie im Web), Treffer als Raster; „Keine
  Ergebnisse“. Spotlight-Suche des iPhones über Einstellungen › Suche
  auf dem iPhone („Personen und Alben“, „Text in Fotos“, „Jetzt
  aktualisieren“).
- **Test:** –

---

## TRP: Trip

### IOS-TRP-01 Trip starten und beenden

- „Trip starten“ (Trip-Name, Startort, „Neue Fotos automatisch ins Album
  legen“), während des Trips Fotos im Trip-Album, „Weiter unterwegs“ /
  „Trip beenden“; Vorschläge „Trip-Vorschläge“ mit „Nicht jetzt“ und „In
  dieser Gegend nicht mehr fragen“; „Reisezeiten prüfen“, „Das hier
  merken“, „Plan öffnen“ zum Reiseplaner.
- **Test:** –

---

## PLN: Reiseplaner

Bildschirme (je Titel ein Bildschirm): Neue Reise, Reise, Reiseverlauf
(Aufenthalte und Weiterreisen als eine Kette, Zuhause an beiden Enden,
Plus auf der Linie, Umsortieren, ein Datum im Kopf), Spot hinzufügen (Suche, Chips
Alles, Ideen, Highlights, Ausflüge, Strecken, Essen, Mehr; Abstimmungs-Ring je Idee,
Feste Zeit, Für andere Reisen merken, Priorität, Aus den Ideen entfernen), Tagesablauf (Blöcke, feste Zeiten, Fotostopp,
Wetter, „Ab hier umplanen“, „Umräumen“), Ausflug, Karte, Strecken (anlegen,
auf der Karte, Als GPX exportieren), Reisezeiten prüfen,
Fortbewegung, Ideen (In der Nähe, Ausflug, Essen in der Nähe, Artikel
lesen und auslesen, Artikel-Sprachen, „In eine Reise übernehmen“, „Wer
schreibt mit“), Reisegruppe und Mobilität,
Jemanden eintragen, Planen mit (Teilnehmer, „Rolle übergeben“, „Reise
verlassen“), Dokumente, Reisebereit?, Unterwegs ohne Netz („Plan fürs
Gerät laden“, „Vom Gerät löschen“), Änderungen (Journal), Danach
(Rückblick „Ja, waren wir“), Einstellungen der Reise, Karten-App (Apple
Karten / Google Maps), Spot hinzufügen, Ort bearbeiten, Gefunden / Fund
übernehmen (aus der Share-Extension).

### IOS-PLN-01 Reise anlegen und Aufenthalte planen

- „Neue Reise“ öffnet gleich das Blatt „Neuer Aufenthalt“, dasselbe wie
  im Reiseverlauf: Wo, Wann (Von, Bis), Ankunft und Abfahrt, Vor Ort und
  Übernachtung. „Hinzufügen“ legt die Reise an und öffnet den
  Reiseverlauf mit einem Namensvorschlag (ändern über Koffer ›
  Einstellungen); dort weitere Aufenthalte und die
  Weiterreisen dazwischen. Ein Plus unter einer Schiffsfahrt fügt einen
  Hafen ein.
- Die Aufenthalte sind das Gerüst der Reise. Das Blatt eines Aufenthalts
  fragt unter „Wann?“ Von und Bis; die Länge steht als „4 Tage · 3
  Nächte“ darunter. Das „Von“ des ersten Aufenthalts ist der Beginn der
  Reise, auch mit Zuhause (die Anreise rechnet rückwärts). Jeder weitere
  Aufenthalt rutscht mit, wenn sich davor etwas ändert, außer er ist
  angepinnt: „Beginn steht fest“ (ein gebuchtes Hotel, ein Hafen) hält
  ihn an seinem Tag, und die Weiterreise davor bekommt die Nächte
  dazwischen. Passt das nicht (davor zu lang, oder mehr als sechs Nächte
  frei, mit dem Schiff 30), sichert das Blatt nicht und sagt, was zu tun
  ist: davor kürzen, einen Aufenthalt einfügen oder den Pin lösen. Eine
  Nadel im Reiseverlauf trägt jeder Aufenthalt, dessen Beginn feststeht:
  angepinnt, der erste einer Reise mit Datum, oder erreicht über eine
  Weiterreise mit festem Termin. Ohne Datum
  gibt es nichts anzupinnen, und die Länge ist ein Zähler.
- Ankunft und Abfahrt stehen im Blatt des Aufenthalts und lassen sich
  dort ändern; es sind dieselben Zeiten wie an der Weiterreise daneben
  („Auto von …“). Der erste Aufenthalt ohne Anreise hat seine eigene
  Ankunft, der letzte ohne Heimreise seine eigene Abfahrt („Abreise“ am
  letzten Tag). In einem Hafen heißen sie „An Land ab“ und „An Bord bis“.
  Eine offene Zeit zeigt „offen · festlegen“ und, womit der Tag rechnet
  („rechnet mit 15:00“). Unter „Übernachtung“ steht eine Wahl aus
  „Unterkunft steht fest“, „Noch nichts gebucht“ und „An Bord“.
- Das Blatt einer Weiterreise hat Verkehrsmittel, Abfahrt und Ankunft
  (je „offen · festlegen“), Nächte unterwegs und eine Notiz (Flugnummer,
  Sitzplatz), die auch auf ihrer Karte im Verlauf steht. Ist der
  Aufenthalt danach angepinnt, ergeben sich die Nächte daraus und stehen
  nur da. Neben Abfahrt und Ankunft steht der Tag, auf den sie fallen,
  zum Lesen. „Angaben zurücksetzen“ nimmt Verkehrsmittel, Termin, Zeiten,
  Nächte und Notiz weg; die Verbindung zwischen den Aufenthalten bleibt
  mit offenen Zeiten.
- Mit einem Ticket (Zug, Flug, Fähre) schaltet „Termin steht fest“ im
  Blatt der Anreise, Weiterreise oder Heimreise Abfahrtstag und
  Ankunftstag frei. Die Weiterreise ist dann angepinnt: der Aufenthalt
  davor endet am Abfahrtstag (seine Länge folgt daraus), die Aufenthalte
  danach rücken mit der Ankunft. Was sich verschiebt, steht vor „Sichern“
  im Blatt. Liegt der Termin vor dem Beginn des Aufenthalts davor, müsste
  der länger als 14 Tage dauern oder beginnt ein angepinnter Aufenthalt
  danach an einem anderen Tag, sagt das Blatt das in Rot und sichert
  nicht. Eine Weiterreise mit Termin trägt im Verlauf eine Nadel.
- Mit Auto, Rad oder zu Fuß an einem Tag hat das Blatt den Abschnitt
  „Halte unterwegs“: „Halt hinzufügen“ öffnet die Spot-Auswahl mit Orten
  nah am Weg (die Entfernung ist der Umweg), „Unterwegs einplanen“ legt
  einen auf die Fahrt. Wischen löscht einen Halt. Ohne Abfahrt und
  Ankunft gibt es noch keine Halte.
- Im Reiseverlauf steht jeder Halt als eigene Zeile unter seiner
  Weiterreise, mit geschätzter Uhrzeit und Dauer. Ein Tipp öffnet die
  Details (Dauer, feste Zeit, Notiz; Wischen blättert zum nächsten
  Halt), „⋯“ hat dieselben Aktionen wie ein Spot an einem Tag, „Halt
  unterwegs einplanen“ darunter öffnet die Spot-Auswahl. Auf der Karte
  läuft die Linie der Weiterreise über ihre Halte; eine Weiterreise mit
  Halten hat eine eigene Karte zwischen den Aufenthalten.
- Die Planung eines Aufenthalts beginnt mit seinem Namen, darunter Tage,
  Daten und Unterkunft (unterwegs „Tag n von m · heute“ und das Wetter),
  und der Knopf „Ideen (n) und Suche“ öffnet die Spot-Auswahl. Oben steht
  nur der Weg zurück in den Reiseverlauf. Jeder Tag zeigt im Kopf
  Ankunft bzw. Abfahrt und rechts „verplant von verfügbar“, unterwegs
  „n von m besucht“; jede Karte nennt Art und Dauer, darunter die
  geschätzte Uhrzeit. Ein Ausflugstag trägt oben die Zeile „Ausflug
  nach …“ mit Hin- und Rückweg, „Weg zeigen“, „Dort suchen“ und
  „Fahrt ändern“. „Dort suchen“ und der leere Tag öffnen die
  Spot-Auswahl um das Ausflugsziel, und „+ Tag n“ legt auf diesen Tag.
- Ein Ausflug muss nicht den ganzen Tag dauern: „⋯“ am Tag › „Ausflug
  hinzufügen“ öffnet das Blatt „Ausflug“ mit Ziel, „Ganzer Tag |
  Zeitfenster“, Abfahrt an der Unterkunft und Rückfahrt vom Ziel. Ein
  Zeitfenster steht im Tag als eigener Abschnitt mit seinen Spots und
  „+ Spot in …“, das um das Ziel sucht und in dieses Fenster legt;
  davor und danach plant der Tag an der Unterkunft. An einem Tag gehen
  mehrere Ausflüge, solange sie sich nicht überschneiden. „⋯“ am
  Abschnitt schlägt die Reihenfolge seiner Spots vor, ändert die Zeiten,
  zeigt den Weg oder entfernt den Ausflug; seine Spots gehen dann zurück
  zu den Ideen. „Reihenfolge vorschlagen“ ordnet nur die Spots dieses
  Ausflugs, vom Ziel aus und so, dass der letzte Spot nah am Weg zurück
  zur Unterkunft (oder weiter zum nächsten Ziel) liegt; bei
  hintereinander gefahrenen Ausflügen ordnet das „⋯“ oben alle Ziele auf
  einmal. Der Rest des Tages bleibt, wie er ist.
- „Spot hinzufügen“ sagt oben unter „Für“, wohin „+“ legt: in den
  Aufenthalt, in einen Ausflug (mit Zeitfenster und „noch … frei“) oder
  auf einen ganztägigen Ausflug; „Ändern“ wählt etwas anderes. Bei einem
  Ausflug sucht die Liste um das Ziel, nennt die Entfernung vom Ziel und
  zeigt die Ideen nahe dem Ziel zuerst; was nicht mehr ins Fenster
  passt, steht blass da und geht trotzdem hinein. Für den Aufenthalt
  geöffnet, sagt eine Zeile am Ziel eines Ausflugs „nahe … · Ausflug
  Tag n“, und „+“ legt sie in diesen Ausflug. Langes Drücken bietet
  jeden Ausflug, jeden Tag und „Als Idee behalten“.
- Der Weg zu einem Ausflug zählt nie zu Fuß: mit Auto oder Bahn im
  Aufenthalt gilt das, sonst Bahn und Bus. Deshalb schlägt der Chip
  „Ausflüge“ auch bei einem Aufenthalt zu Fuß die Städte der Umgebung vor.
- Eine Reise öffnet sich mit ihrem Reiseverlauf. Ein Tipp auf einen
  Aufenthalt öffnet sein Blatt; „Planen“ daneben oder eine seiner
  Tageszeilen öffnet die Planung des Aufenthalts mit allen Tagen auf
  einem Bildschirm, „Zurück“ führt in den Verlauf. Das „⋯“ an der Karte
  (auch langes Drücken) trägt ohne Datum „Nach oben“ und „Nach unten“,
  und „Entfernen“; eine Reise mit nur einem Aufenthalt hat kein „⋯“.
  „Sichern“ in einem Blatt wird erst aktiv, wenn sich etwas geändert
  hat. Unterwegs öffnet sich die Reise gleich in der Planung, am
  laufenden Tag. Ein Tag hat keinen eigenen Bildschirm: sein „⋯“ im Kopf
  trägt „Reihenfolge vorschlagen“, „Pause einfügen“, „Feste Zeit
  eintragen“ und „Ausflug planen“. Feste Zeiten ohne Spot und Pausen
  stehen über den Karten des Tages und gehen mit dem Kreuz wieder weg.
  Eine Weiterreise hat nur ihr Blatt im Reiseverlauf.
- Eine neue Reise beginnt je Aufenthalt mit einer leeren Liste „Ideen“:
  die App sucht und plant nichts selbst. Ideen kommen über „Spot hinzufügen“,
  „Hier, wo ich bin“, Entdecken („Gegend wählen“, „Andere Gegend…“), Teilen
  aus Apple Karten oder Google Maps und „Aus dem Ideenvorrat“ im Koffer-Menü; von dort
  legt man sie auf einen Tag. Wird die Reise neu geplant (Einstellung,
  fester Termin, Reiseverlauf), bleiben die Stopps auf ihren Tagen; fällt
  ein Tag weg, gehen seine Stopps zurück zu den Ideen. Auch Reisen von
  vorher sind seit dem Umbau Reisen mit Ideen: ihre Tage, Stopps und
  eigenen Funde bleiben, die gesuchten Kandidaten nicht.
- „Spot hinzufügen“ (im Aufenthalt, am Tag und in der Planung des
  Aufenthalts) ist der eine Weg hinein: ein Suchfeld für einen Namen oder
  einen Karten-Link, darunter die Chips Alles, Ideen, Highlights, Essen
  und Mehr. **Highlights** zeigt, wofür die Gegend um den Aufenthalt
  bekannt ist (Bild, eine Zeile dazu, Entfernung zur Unterkunft), solange
  das lokale Modell sie noch ordnet nach Bekanntheit mit dem Hinweis
  „Das lokale Modell ordnet die Highlights noch“. Unter dem Namen steht,
  sobald es einen gibt, ein kurzer deutscher Satz, was der Ort ist (vom
  lokalen Modell aus Wikivoyage, Wikipedia oder der Website des Orts
  gemacht); derselbe Satz steht auf der Karte des Spots in der Planung des
  Aufenthalts. Das „+“ am Ende der Zeile legt einen Treffer auf den
  vorgeschlagenen Tag, langes Drücken auf einen anderen Tag oder nur zu den Ideen; was
  schon dort ist, steht als „In der Reise“ oder „Schon eingeplant“ in der
  Liste. Der Kopf eines Aufenthalts öffnet dieselbe Auswahl über „Spot
  hinzufügen“, „Ideen (n)“, „Ausflüge“ und „Strecken“, jeweils auf ihrem
  Chip. Ort, Tage und Unterkunft ändert ein Tipp auf die Kopfzeile der
  Planung (Name und Tage, mit „>“); er öffnet das Blatt „Aufenthalt“
  wie im Reiseverlauf.
- **Noch offen.** Über den Tagen steht, was noch keinem Tag gehört: eine
  Zeile „ca. Muss … · Will … · frei …“ (oder wie viel zu viel ist) und die
  offenen Spots, Muss zuerst. Ein Tipp auf einen offenen Spot öffnet
  seine Details. Per Ziehen oder über „⋯“ kommt er fest auf einen Tag. „Tag füllen“ unter einem Tag (oder „Alle Tage
  füllen“) schlägt passende Spots mit Grund vor; „–“ lässt einen offen,
  erst „Übernehmen“ legt sie auf den Tag, mit „Rückgängig“. Was so auf
  einen Tag kam, trägt „von der App“ und ist abends wieder offen, wenn der
  Tag es nicht erreicht hat. Das „⋯“ einer Idee (auch langes Drücken, in
  der Spot-Auswahl ebenso) trägt dazu „Für andere Reisen merken“ und „Aus
  den Ideen entfernen“. Priorität, Dauer und „Feste Zeit“ (legt sie auf
  den Tag und hält die Uhrzeit) stehen in den Details unter „Planung“.
- **Beschreibung kopieren.** In den Details eines Spots lässt sich die
  Beschreibung (und der kurze Satz darüber) wie in Safari markieren:
  lange drücken, Auswahl aufziehen, „Kopieren“. Das „⋯“ jedes Spots (Karte
  am Tag, offene Spots, Spot-Auswahl) trägt „Beschreibung kopieren“ für
  den ganzen Text; ohne Beschreibung steht es ausgegraut da.
- **Regen.** Regnet es laut Vorhersage an einem Tag mit Spots draußen,
  steht oben am Tag in der Planung des Aufenthalts ein Hinweis. „Mit Fr
  tauschen“ zeigt erst ein Blatt, welcher Tag was bekommt und was mit
  fester Zeit am Tag bleibt, und tauscht dann; angeboten nur, wenn am
  trockeneren Tag alles drinnen ist. „Nur draußen verschieben“ legt nur
  die Spots draußen auf den trockeneren Tag. Beides lässt sich über die
  Leiste unten oder unter „Änderungen“ zurücknehmen.
- **Abendlicht.** Die Details eines Spots mit Blick (Fotostopp,
  Aussichtspunkt, Fassade mit bekannter Richtung) zeigen das beste Licht
  an den Tagen des Aufenthalts und einen Tag mit Wolken. „+ Tag n am
  Abend“ plant ihn fest am Abend mit dem Grund „Licht“, langes Drücken
  wählt einen anderen Tag; ein späterer Abend ersetzt den früheren.
- **Ausflüge.** Der Chip „Ausflüge“ in „Spot hinzufügen“ zeigt Orte eine
  halbe bis zwei Stunden entfernt, die einen Tag tragen, mit Fahrzeit und
  einigen Sehenswürdigkeiten. „+ Tag n“ macht den Tag zum Ausflug (Hin-
  und Rückweg zählen mit), langes Drücken wählt einen anderen Tag oder
  „Nicht mehr vorschlagen“. Danach sucht die Liste dort, und „+ Tag n“
  legt auf den Ausflugstag, bis man den Chip „Ausflug …“ schließt. Unter
  „Schon geplant“ stehen die Ausflüge des Aufenthalts mit „Dort suchen“.
- „Liste | Karte“ oben gilt auch für Ausflüge und Strecken: die Karte
  zeigt die Ausflugsziele (ein Tipp zeigt die Zeile mit „+“) bzw. alle
  Strecken mit ihrem Verlauf (ein Tipp öffnet die Details). Fehlen einem
  Highlight beim ersten Laden noch Bild und Beschreibung, holt der Server
  sie sofort nach und die Liste zeigt sie wenige Sekunden später.
- **Strecken.** Der Chip „Strecken“ in „Spot hinzufügen“ zeigt die
  ausgeschilderten Wander- und Radwege in der Nähe, die lohnendsten
  zuerst, mit geschätzter Dauer, Länge und Anstieg. Ein Tipp zeigt den
  Verlauf auf der Karte, „+“ legt die Strecke auf den Tag, langes
  Drücken wählt einen anderen Tag oder „Als Idee behalten“. Am Tag ist
  sie eine Karte mit Länge, Anstieg und „Weg zum Start“. „Strecke von
  Hand anlegen“ unter der Liste bleibt für einen Weg, den die Karte nicht
  kennt.
- Jede Idee hat eine Priorität: **Muss**, **Will** (Standard) oder **Wenn
  Zeit**. Langes Drücken auf „Zur Reise“ fragt sie beim Übernehmen, beim
  Teilen steht sie als Auswahl dabei; danach ändert man sie in den
  Details der Idee oder des Stopps unter „Planung“. Neben dem Namen steht, was zählt: die Priorität,
  ein gebuchtes Ticket, an welchen Tagen des Aufenthalts der Ort laut
  OpenStreetMap geschlossen ist (auf einem Tag: „an diesem Tag
  geschlossen“) oder „Öffnungszeiten unklar“, wenn die App die Angabe
  nicht sicher lesen kann.
- Kürzt oder entfernt eine Änderung im Reiseverlauf schon geplante Tage,
  steht sie unter „Änderungen“ und lässt sich dort mit „Rückgängig“
  zurücknehmen: die alten Tage kommen genau so wieder, wie sie waren.
  Zurücknehmen lässt sich immer nur die letzte solche Änderung; ein
  entfernter Aufenthalt kommt ohne seine Wünsche und Notizen zurück.
- **Test:** –

### IOS-PLN-02 Tag planen

- Spots einplanen, „Auf einen anderen Tag“ schieben, feste Zeit setzen,
  Fotostopp markieren, Abendlicht in den Details des Spots, Wetter prüfen, Route in der
  Karten-App öffnen („Ganzen Block in Karten öffnen“, „Route hierher“),
  „Erledigt“ unterwegs, „Löschen“ (ganz unten im „⋯“ oder nach links
  wischen; der Spot kommt zurück zu den Ideen). Für jeden Spot gilt:
  ein Tipp öffnet die Details, das „⋯“ handelt (Tag, Erledigt,
  Übersprungen, Route, Löschen), und was man über den Spot sagt
  (Priorität, Dauer, feste Zeit, Fotostopp, Titel, Notiz, Link, Art),
  steht in den Details und wird dort geändert. Das „⋯“ hat immer
  dieselben Einträge; was gerade nicht geht, ist ausgegraut.
- Umsortieren: eine Karte lange drücken und ziehen; eine Linie zeigt, wo
  sie landet, auch auf einem anderen Tag. Setzt man einem Spot eine feste
  Zeit, rückt ein Spot davor, der sonst in die feste Zeit liefe, dahinter.
- Ein Pin steht nur an einer Karte mit fester Zeit. „Feste Zeit“ unter
  „Planung“ in den Details öffnet ihr Blatt: dort wird sie mit Grund
  eingetragen, geändert oder unten mit „Feste Zeit entfernen“ wieder
  weggenommen. „Dauer“ im selben Abschnitt sagt, wie lange man bleibt
  (15 min bis 8 h); die Uhrzeiten des Tags rücken sofort nach. Die Zeile über dem Tag nennt Wege und Besuche („3 h 20 von 10 h“)
  und, wo man vor einer Tür auf die Öffnung wartet, die Wartezeit extra
  („…, 1 h warten“). Ohne Foto zeigt die Karte kein
  Bild und keinen Platzhalter.
- Die Details eines Spots sind ein Blatt: oben die Bilder (das Bild des
  Orts groß, weitere von Wikimedia Commons kleiner daneben, seitlich zum
  Weiterwischen), dann Name, Art und Entfernung zur Unterkunft, der kurze
  Satz mit seiner Quelle („aus Wikivoyage“) und eine Zeile mit
  Öffnungszeit, Dauer und Priorität (dazu die feste Zeit), darunter
  Ticket und „Geplant“, dann „Planung“ (Priorität, Dauer, feste Zeit,
  Fotostopp), Titel, Notiz und Link (gesichert beim Verlassen des Felds,
  kurz bestätigt mit „Gesichert“), Karte und der ganze Text. Unten stehen immer „Route“, „Karte“, „Anderer Tag“ (in der
  Spot-Auswahl „Hinzufügen“ mit „+“) und „Mehr“ mit allen übrigen
  Aktionen. Die Details einer Strecke haben dieselbe Leiste: „Route“ zum
  Start, „Karte“, „Hinzufügen“ und unter „Mehr“ „Als GPX exportieren“. Die Spot-Auswahl gliedert sich in „Eure Ideen“ und
  „Highlights in der Nähe“; Eingeplantes zeigt „✓ Tag n“.
- In den Details eines Spots stehen Art und die Namen
  weiter unten; die Art lässt sich dort ändern (nicht bei einer
  Strecke). Die Ideenliste der Spot-Auswahl zeigt unter dem Namen die
  Notiz, sonst die Beschreibung des Orts.
- Hat ein Aufenthalt nur einen Tag, fragt die App nicht nach dem Tag: ein
  Tipp auf eine Idee in der Karte legt sie auf diesen Tag, und das Blatt
  für eine feste Zeit zeigt keine Tagauswahl.
- „Feste Zeit“ an einem Spot fragt nur Uhrzeit, Tag, Grund (Ticket,
  Licht, Reservierung, Ereignis, Abfahrt) und Dauer; Ort und Weg sind die
  des Spots. Vom Tag aus („Feste Zeit eintragen“) ist eine feste Zeit
  ein Termin; wählt man dort einen Spot, fragt das Blatt nur noch
  dasselbe. Die Abfahrt am Ende eines Aufenthalts steht in dessen Blatt.
- Das Blatt „Ausflug“ fragt immer in derselben Reihenfolge: Ziel, wie
  lange (ganzer Tag oder Zeitfenster), Zeiten, wie weit. Am ganzen Tag
  sind Abfahrt und Rückfahrt „offen · festlegen“. Einen Ausflug oder
  Zuhause zu entfernen fragt einmal nach.
- Dieselben Aktionen in Liste, Detail („Alle Details“), Pin-Sheet und
  Karte.
- Die Etappenleiste oben zeigt die Reise als Kette: Aufenthalte als
  Chips, eine Weiterreise mit Nächten als Symbol ihres Verkehrsmittels
  auf der Linie dazwischen. Der Kopf darunter ist immer der Aufenthalt
  (Unterkunft, Fortbewegung) und öffnet dessen Sheet; der Ausflug eines
  Tages steht als erste Zeile im Rahmen des Tages und öffnet den Ausflug.
- Auf einer Reise mit Ideen ist der Tag ein Fenster ohne Vormittag und
  Nachmittag. Oben steht, wie viel verplant ist und wie viel frei bleibt,
  bei jedem Stopp die geschätzte Uhrzeit („ca. 10:40“) und eine Wartezeit,
  wenn er erst später öffnet. „Reihenfolge vorschlagen“ ordnet die Ideen
  des Tages nach Ticket, Öffnungszeiten und Wegen und lässt nichts weg;
  passt der Tag nicht, sind die Ideen markiert, die zurück zu den Ideen
  könnten („Wenn Zeit“ zuerst, nie „Muss“). „Pause“ fügt Mittag, Kaffee
  oder eine kurze Pause am Ende ein; das Kreuz entfernt sie wieder.
  Beides steht im „⋯“ des Tages in der Planung des Aufenthalts. Im
  Reiseverlauf zeigt unter jedem Tag ein dünner Balken, wie voll er ist.
- Restaurants und Cafés unter den Ideen stehen in der Liste unter „Essen
  & Trinken“ und kommen nie in die vorgeschlagene Reihenfolge. An einer
  Pause öffnet „Jetzt aussuchen“ die Lokale in der Nähe, eure eigenen
  Ideen zuerst („eure Idee“); die Wahl öffnet die Karten-App.
- Abstimmen ist auf einer Reise mit Ideen ab Werk aus. Einschalten unter
  Einstellungen › „Planen mit“ › „Abstimmen“; dann trägt jede Idee in
  „Spot hinzufügen“ einen Ring, und die Namen stehen darunter.
- **Test:** –

### IOS-PLN-03 Gemeinsam planen

- Teilnehmer einladen („Planen mit“), Wünsche abstimmen (der Ring an jeder
  Idee in „Spot hinzufügen“: Will ich, Egal, Lieber nicht, Herzenswunsch;
  Namen darunter),
  Ideen teilen („Wer schreibt mit“), Rolle übergeben, Reise verlassen.
- **Test:** –

### IOS-PLN-04 Unterwegs

- Plan offline laden, Dokumente der Reise, Reisebereit?-Checkliste,
  Strecken als GPX, nach der Reise „Danach“.
- Ohne Netz: geladene Reisen stehen in der Liste (Symbol ⬇︎), die anderen
  ausgegraut mit „Nicht für unterwegs geladen“. Die Reise öffnet sich auf
  dem gespeicherten Reiseverlauf mit der Leiste „Offline · Stand vom …“;
  ein Tipp darauf lädt neu. Ändern geht erst wieder mit Verbindung. Der
  gespeicherte Stand samt Bildern der Spots kommt nach jeder Änderung von
  selbst nach. „Anstehende Reisen von selbst laden“ (ab Werk an) lädt im
  WLAN jede Reise, die in den nächsten 7 Tagen beginnt oder läuft; eine
  von Hand gelöschte bleibt gelöscht. Abhaken („Erledigt“, „Doch nicht“,
  „Wart ihr hier?“) geht auch ohne Netz: die Karte zeigt es sofort mit
  „Wird gesendet, sobald wieder Netz da ist“. Die Dokumente der Reise
  liegen als PDF mit auf dem Gerät; ein Tipp in „Dokumente“ öffnet das
  PDF, auch ohne Netz.
- Am laufenden Tag zeigt die Aufenthaltsplanung oben das Besuchte, dann
  eine „jetzt“-Linie und was noch kommt; ein Kreis hakt ab, „Doch nicht“
  nimmt es zurück, „Neu ordnen“ plant den Rest ab jetzt. Hat der Tag
  Ausflüge, bleibt jeder Ausflug als eigener Rahmen stehen: darin oben das
  dort Besuchte, darunter was dort noch offen ist; die „jetzt“-Linie steht
  vor dem nächsten offenen Spot des Tages. Im Rahmen hängt „Weiteres Ziel
  anhängen“ ein Ziel an, das von dort weiterfährt; dasselbe bietet „⋯“ am
  Tag als „Weiter ab …“ mit dem letzten Ziel des Tages.
  Was man am laufenden Tag über „Ideen und Suche“ auf den Tag legt, landet
  im Teil an der Unterkunft, der noch kommt, also nach dem Ausflug statt
  am schon vergangenen Morgen.
- „Weg“: zwischen zwei Spots steht eine Wegzeile („9 min zu Fuß ·
  700 m“). Ein Tipp darauf, auf das Etikett eines Wegs auf der Tageskarte,
  auf „Route“ am nächsten Spot oder auf „Route hierher“ in den Details
  öffnet das Blatt mit Von und Nach (tauschbar), einer Dauer je
  Verkehrsmittel, dem Weg auf einer kleinen Karte, der Ankunft gegen
  Öffnungszeit und Ticket und „In der Karten-App starten“. Ein anderes
  Verkehrsmittel gilt nur für diesen Abschnitt; der Tag rechnet mit
  seiner Dauer weiter.
- **Test:** –

### IOS-PLN-05 Reise und Ideen als Datei

- Langes Drücken auf eine Reise in der Liste › „Als Datei exportieren …“
  schreibt die ganze Reise als ZIP-Datei mit Titel, Datum und Uhrzeit im
  Namen („Beispielreise 2026-11-14 23-40.zip“, Ortszeit des Telefons);
  darin liegt eine gleichnamige, eingerückte JSON-Datei: Aufenthalte und
  Weiterreisen, Tage, Ausflüge, Pausen, feste Zeiten, Spots mit Status,
  Ideen, Notizen, ausgeblendete Spots, gewählte Wege und die von Hand
  eingetragenen Mitreisenden. Nicht dabei: mit wem die Reise geteilt ist,
  Stimmen, Besuche, Änderungsjournal, Splits und verknüpfte Dokumente.
- Im Mehr-Menü der Reiseliste liest „Reise aus Datei importieren …“ eine
  solche Datei und legt eine **neue** Reise an, die dem Importierenden
  gehört; sie öffnet sich gleich. Eine bestehende Reise wird nie
  überschrieben oder zusammengeführt.
- In „Ideen“ › Mehr-Menü: „Meine Ideen exportieren …“ schreibt die eigene
  Sammlung als ZIP („Ideen 2026-11-14 23-40.zip“), „Ideen aus Datei importieren …“
  fügt sie der eigenen Sammlung hinzu. Was die Sammlung schon hat (gleiche
  OSM-Referenz), bleibt unverändert und wird als „schon vorhanden“ gezählt.
- Im Mehr-Menü der Reiseliste schreibt „Alle Reisen und Ideen
  exportieren …“ jede Reise, auf der man ist, und die eigene
  Ideensammlung in eine Datei („Reiseplaner 2026-11-14 23-40.zip“). „Alle Reisen und
  Ideen importieren …“ legt jede Reise daraus neu an und ergänzt die
  Ideen wie oben, alles oder nichts.
- Jeder Import nimmt die ZIP-Datei oder die nackte JSON-Datei (auch eine
  aus einem älteren Export). Eine Datei, die nicht passt, wird ganz abgelehnt; die Meldung nennt die
  Stelle („reise.legs[0].days[1].blocks[0].stops[2].lat: Zahl erwartet“).
  Datei: `trip-planner/exchange-file.ts`, Format: `trip-planner/exchange-format.ts` (`format` „f4mil.trip“,
  „f4mil.ideas“ bzw. „f4mil.tripplanner“, `version` 1).
- **Test:** `trip-planner/exchange.test.ts`, `ios/Tests/FKPhotosTests/TripExchangeTests.swift`

---

## SET: Einstellungen

### IOS-SET-01 Profil und Server

- Profil (Name, Rollen, „Abmelden“), Server-Verbindung („Server URL“,
  „Speichern“).
- **Test:** –

### IOS-SET-02 Foto-Synchronisierung

- „Automatisch synchronisieren“, „Nur WLAN“, „Screenshots
  ausschliessen“, Modus (Kopieren, Synchronisieren, Zwei-Wege), Auswahl
  der Alben der Mediathek („Auswahl ändern…“, „Alle Fotos hochladen“,
  „Nur neue ab jetzt“), Ziel-Album, „Vollen Zugriff erlauben“ /
  „Einstellungen öffnen“ bei verweigertem Zugriff, „Hintergrund-Task
  einplanen“, „Zurücksetzen“; Upload-Warteschlange mit Einträgen und
  „Löschen“; iPhone-Mediathek-Browser mit „Mehrere auswählen“,
  „Kopieren“, „Trennen“.
- **Test:** –

### IOS-SET-03 Benachrichtigungen und Spotlight

- „Push auf diesem iPhone“, „Hinweis auf neue Gruppen“, „Einstellungen
  öffnen“; Spotlight wie `IOS-SUC-01`.
- **Test:** –

### IOS-SET-04 Trip & Reise, Karten-App

- Trip-Vorschläge, Auto-Album, Bereich und Modus; Karten-App („Immer
  Apple Karten“, „Immer Google Maps“ oder jedes Mal fragen).
- **Test:** –

### IOS-SET-05 Admin und Quellen

- Benutzer (Liste), Rollen & Berechtigungen (nur mit Admin-Rechten);
  Quellen & Lizenzen (OpenStreetMap, Wikipedia, Wikimedia Commons,
  Wikivoyage, Wikidata, Open-Meteo, Apple Karten und die eingebaute
  Open-Source-Software mit Version, Lizenz- und NOTICE-Text).
- **Test:** –

### IOS-SET-06 Musik in Rückblicken

- „Apple Music verwenden“ fragt einmal nach dem Zugriff auf Apple Music
  und zeigt, ob ein Abo gefunden wurde; ohne Abo bleibt die lizenzfreie
  Musik.
- **Test:** –

---

## ASS: Assistent

### IOS-ASS-01 Fragen stellen

- Einstieg: Sprechblasen-Symbol in der Feed-Toolbar, nur mit dem Recht
  `module.assistant`. Liste der Unterhaltungen (neueste oben, wischen
  löscht), oben rechts „Neue Unterhaltung“.
- Chat: eigene Frage rechts, Antwort links mit den Ergebnisblöcken des
  Servers (Titel, „n von gesamt“, „Liste“ öffnet die Listenseite). Während
  der Antwort stehen die Werkzeugschritte („Buchungen durchsuchen“ …) mit
  Haken, darunter „Abbrechen“. Ein Satz vor einem Werkzeugaufruf bleibt grau
  stehen, eine zurückgenommene Antwort trägt „Zurückgenommen und erneut
  geprüft“.
- Leere Unterhaltung: eine Beispielfrage je Modul, das der Nutzer hat.
  Hinweis über dem Feld, wenn das Modell langsam, ungetestet oder gesperrt
  ist (gesperrt: Feld aus).
- Zeile antippen: Foto, Album, Person oder Rückblick öffnen in der App;
  ein Dokument als PDF-Vorschau mit Teilen; alles andere (Buchungen, Konten,
  Zähler, …) als Webseite im In-App-Browser, angemeldet als der Nutzer der
  App (einmaliger Übergabe-Code, eine Minute gültig; schlägt die Übergabe
  fehl, fragt die Seite einmal nach der Anmeldung).
- Verbindung weg: die Antwort läuft auf dem Server weiter; die App
  verbindet sich bis zu sechsmal neu, danach „Die Verbindung zur laufenden
  Antwort ist abgerissen …“, und die Antwort steht nach dem Neuladen da.
- Vorschläge (Album anlegen, Tags …) erscheinen als Karten „Vorschlag“,
  siehe IOS-ASS-04.
- **Test:** –

### IOS-ASS-02 Assistent zu Fotos fragen

- In der Auswahl (Zeitstrahl, Monatsraster, Album) „Assistent fragen“ in
  der Toolbar, im Menü (⋯) eines Albums „Assistent fragen“ für die
  gezeigten Fotos — nur mit dem Recht `module.assistant` und nur bis 25
  Fotos; ein größeres Album über eine Auswahl fragen.
- Öffnet eine neue Unterhaltung mit den Fotos als Kontext (Chips über dem
  Chat, wie auf der Web-Seite `/assistent?context=`), Beispielfragen zu den
  Fotos.
- **Test:** –

### IOS-ASS-03 Antwort als Mitteilung

- Verlässt man die App, während eine Antwort läuft, läuft sie auf dem
  Server weiter; ist sie fertig und niemand schaut zu, kommt eine Mitteilung
  mit dem Titel der Unterhaltung und dem Anfang der Antwort. Antippen
  öffnet die Unterhaltung. Zurück in der App zeigt der Chat die Antwort
  auch ohne Mitteilung.
- Abschaltbar im Web unter Profil › Benachrichtigungen › „Assistent“.
  Voraussetzung: Mitteilungen in der App eingeschaltet (IOS-SET-03).
- **Test:** –

### IOS-ASS-04 Vorschlag ausführen

- Schlägt der Assistent eine Änderung vor (Album anlegen, Fotos ins Album,
  Favoriten, Tags, Sammelmappe, Bericht, Brief, Collage, Fotobuch …), steht
  sie als Karte „Vorschlag“ mit Status „Wartet auf Bestätigung“ in der
  Antwort — auch schon, während die Antwort noch läuft. Nichts ist
  passiert, bis man „Ausführen“ antippt; „Verwerfen“ legt den Vorschlag ab
  (durchgestrichen). Schlägt das Ausführen fehl, bleibt die Karte offen mit
  dem Fehler und „Erneut ausführen“.
- Die Karte zeigt vorher, was sie tun wird: ein Brief mit Absender,
  Empfänger, Betreff, Text und Anlagen (Lücken `[[…]]` orange), ein
  Textdokument mit seinem Text, eine Collage mit ihren Fotos und der
  Bildunterschrift.
- Ein Brief oder eine Collage wird auf dem Telefon nicht bearbeitet. Bleibt
  im Brief eine Lücke, ist „Ausführen“ aus, die Karte sagt es, und „Im Web“
  öffnet die Unterhaltung angemeldet in der Web-Ansicht zum Ausfüllen.
- Nach dem Ausführen: Ergebniszeile mit Haken, „Ansehen“ öffnet das
  Ergebnis (Album in der App, sonst Web-Ansicht), „PDF ansehen“ zeigt
  Bericht oder Brief als Vorschau mit Teilen, ein Brief zusätzlich „Als
  E-Mail-Entwurf“. Steht auf der Karte „Nach dem Ausführen mache ich
  weiter: …“, stellt der Chat diese Frage von selbst (wartet, bis eine
  laufende Antwort fertig ist). Die Albenliste lädt sich neu, wenn ein
  Album entstanden ist.
- Ausnahme Notizen: eine neue Notiz („Notiere …“) und Text am Ende einer
  Notiz („Schreib Milch auf die Einkaufsliste“) laufen sofort. Die Karte
  heißt dann „Erledigt“ und trägt „Rückgängig“ (löscht die neue Notiz bzw.
  stellt den Text von vorher wieder her). Wurde die Notiz inzwischen
  geändert, bleibt sie, und die Karte sagt warum. Eine Notiz umschreiben
  oder kürzen bleibt ein Vorschlag mit „Ausführen“.
- **Test:** –

### IOS-ASS-05 Notiz per Siri

- „Notiz in F4mil Photos“ (auch „Notiere in …“, „Neue Notiz in …“): Siri
  fragt „Was soll ich notieren?“ und legt den diktierten Text als neue
  Notiz (Textdokument) in den Dokumenten an; die ersten Wörter sind der
  Titel. Die App öffnet sich nicht.
- „An Notiz anhängen in F4mil Photos“ (auch „Zur Notiz hinzufügen in …“):
  Siri fragt nach der Notiz (der Titel genügt, „Einkauf“ findet
  „Einkaufsliste“) und nach dem Text und hängt ihn ans Ende. Endet die
  Notiz mit einer Liste, wird der Text ihr nächster Punkt.
- Beide gibt es auch in der Kurzbefehle-App und für die Aktionstaste; dort
  lässt sich bei „Notiz anlegen“ ein Titel mitgeben.
- Recht: `documents.upload` zum Anlegen, `documents.edit` zum Anhängen;
  ohne sagt Siri „Dafür fehlt dir das Recht für Dokumente.“
- Ohne Assistent und ohne Modell: der Text geht so, wie er gesagt wurde,
  an den Server.
- **Test:** –

## SHR: Share-Extension

### IOS-SHR-01 Fotos aus einer anderen App hochladen

- Teilen-Menü → F4mil: „Album (optional)“ wählen, „Hochladen“;
  Fortschritt „n von m hochgeladen“, „Fertig“.
- **Test:** –

### IOS-SHR-02 Webseite als Ort übernehmen

- Teilen-Menü auf einer Webseite: die Extension liest Ort, Zitat und
  Aufenthaltsdauer („Gefunden“), „Wohin“ (Reise oder Ideen), „Zu den
  Kandidaten“ oder „Erstellen“; „Kein Ort gefunden“, wenn die Seite
  keinen Ort nennt. In der App wartet der Fund unter „Fund übernehmen“.
- **Test:** –

---

## Abdeckung

| ID | Bildschirm | Test |
|---|---|---|
| IOS-LOG-01 | Anmelden und Server wählen | – |
| IOS-FED-01 | Feed lesen und reagieren | – |
| IOS-FED-02 | Geteiltes Album öffnen | – |
| IOS-ALB-01 | Albenliste | – |
| IOS-ALB-02 | Album | – |
| IOS-ALB-03 | Album-Einstellungen | – |
| IOS-ALB-04 | Freigabe | – |
| IOS-ALB-05 | Fotos hochladen | – |
| IOS-FOT-01 | Vollbild | – |
| IOS-FOT-02 | Zuschnitt und Bearbeiten | – |
| IOS-FOT-03 | Collage | – |
| IOS-PER-01 | Personen und Person | – |
| IOS-RUE-01 | Rückblicke abspielen | – |
| IOS-REV-01 | Gruppen entscheiden | – |
| IOS-SUC-01 | Suchen | – |
| IOS-TRP-01 | Trip starten und beenden | – |
| IOS-PLN-01 | Reise anlegen und Aufenthalte planen | – |
| IOS-PLN-02 | Tag planen | – |
| IOS-PLN-03 | Gemeinsam planen | – |
| IOS-PLN-04 | Unterwegs | – |
| IOS-PLN-05 | Reise und Ideen als Datei | `trip-planner/exchange.test.ts` |
| IOS-ASS-01 | Fragen stellen | – |
| IOS-ASS-02 | Assistent zu Fotos fragen | – |
| IOS-ASS-03 | Antwort als Mitteilung | – |
| IOS-ASS-04 | Vorschlag ausführen | – |
| IOS-ASS-05 | Notiz per Siri | – |
| IOS-SET-01 | Profil und Server | – |
| IOS-SET-02 | Foto-Synchronisierung | – |
| IOS-SET-03 | Benachrichtigungen und Spotlight | – |
| IOS-SET-04 | Trip & Reise, Karten-App | – |
| IOS-SET-05 | Admin und Quellen | – |
| IOS-SHR-01 | Fotos aus einer anderen App hochladen | – |
| IOS-SHR-02 | Webseite als Ort übernehmen | – |
