# Changelog

## 0.8.0

- Neu: Rechte-Editor. Das Schild neben dem Servernamen öffnet ihn; er zeigt Servergruppen,
  Channelgruppen, Channels und Personen und was dort gesetzt ist
- Zwei Ansichten: „Einfach“ mit den gängigen Rechten in klaren Worten und Schaltern, „Erweitert“ mit
  allen Rechten des Servers, Wert, Negiert, Skip und Vergabe, mit Suche und „Nur gesetzte“
- „Nur was ich ändern darf“: Nachhall fragt den Server, was für dich gilt, und blendet Gruppen und
  Rechte aus, die er dir ohnehin verweigern würde. Abschaltbar, dann siehst du alles und das
  Gesperrte ist ausgegraut
- „Meine Rechte“ und „Was gilt“ bei jeder Person: alle Gruppen und Einzelrechte zusammengerechnet,
  mit der Angabe, woher jeder Wert kommt
- Ränge vergeben: Servergruppen einer Person per Schalter, Channelgruppe per Auswahl, Mitgliederliste
  je Servergruppe. Erreichbar auch über das Kontextmenü und das Profil einer Person
- Rechte einer Person wahlweise überall oder nur in einem Channel; Rechte eines Channels über sein
  Kontextmenü
- Gruppen anlegen, umbenennen und löschen (löschen nur, solange sie keine Mitglieder haben)
- Lehnt der Server etwas ab, sagt Nachhall warum und welches Recht dafür fehlt

## 0.7.0

- Neu: Avatare. Wer auf dem Server ein Profilbild hat, erscheint damit im Channel-Baum, auf den Kacheln
  und im Kontextmenü
- Neu: Ränge und Abzeichen. Neben jedem Namen stehen die Icons der Server- und Channel-Gruppen, das
  eigene Icon und bis zu drei TeamSpeak-Abzeichen; Gruppen, die ihren Namen vor oder hinter den
  Nickname setzen, tun das auch hier
- Neu: „Profil ansehen“ im Kontextmenü einer Person: Avatar, Beschreibung, alle Ränge, Abzeichen
  mit Erklärung, Land, Kennung und Datenbank-ID
- Server- und Channel-Icons werden angezeigt
- Die Bilder holt Nachhall über die Dateiübertragung des Servers und legt sie lokal ab, damit sie beim
  nächsten Mal sofort da sind. Angenommen werden nur PNG, JPEG, GIF und WebP bis zu einer festen Größe.
  Die Bilder der Abzeichen kommen von TeamSpeaks eigenem Server (badges-content.teamspeak.com)

## 0.6.0

- Die Lautstärke, die du für jemanden einstellst, bleibt: Nachhall merkt sie sich je Person, auch nach
  einem Neustart und auf jedem Server. Das gilt genauso für „Für mich stummschalten“
- Neu: „Hör dich selbst“ in den Audio-Einstellungen. Du hörst dein Mikrofon so, wie es bei den anderen
  ankommt, mit Verstärkung, Rauschunterdrückung und Sendeschwelle
- Neu: Symbol neben der Uhr. Schließt du das Fenster, während du verbunden bist, läuft Nachhall dort
  weiter. Ein Klick holt das Fenster zurück, per Rechtsklick schaltest du stumm oder beendest. Ein roter
  Punkt zeigt, dass Mikrofon oder Ton aus sind. Abschaltbar unter Einstellungen → Allgemein

## 0.5.1

- Channel-Passwörter lassen sich merken: Beim Beitreten gibt es das Häkchen „Passwort merken“,
  danach kommst du ohne Nachfrage hinein, auch beim automatischen Verbinden zurück in den Channel
- Die Passwörter liegen im Anmeldespeicher des Systems, nicht in der Einstellungsdatei
- Stimmt ein gemerktes Passwort nicht mehr, fragt Nachhall neu; über das Kontextmenü des Channels
  lässt es sich auch von Hand vergessen

## 0.5.0

- Neu: Overlay im Spiel. Ein kleines Feld in einer Bildschirmecke zeigt, wer in deinem Channel ist,
  wer gerade spricht und wer stumm ist, dazu kurze Hinweise, wenn jemand kommt, geht, dich anstupst
  oder schreibt. Es nimmt nie den Fokus und lässt jeden Klick durch
- Es erscheint von selbst, sobald ein Programm im Vollbild vorn ist, und verschwindet auf dem Desktop
  wieder. Wahlweise bleibt es immer da, oder immer dann, wenn Nachhall nicht vorn ist
- Neue Einstellungsseite „Overlay“: Ecke, alle oder nur Sprechende, Hinweise, Größe, Deckkraft
  und ein Tastenkürzel zum Ein- und Ausblenden. Akzentfarbe, Schrift und Ecken folgen „Aussehen“
- Das Overlay ist ein eigenes Fenster und greift nicht ins Spiel ein. Es braucht dafür randloses
  Vollbild oder Fenstermodus; nur unter Windows
- Tastenkürzel festlegen ging in manchen Fällen nicht. Drei Ursachen sind behoben: zweimal
  geöffnete Einstellungen brachen jede Aufnahme selbst ab; Windows entfernt die Tastenüberwachung
  stillschweigend, wenn der PC kurz hängt (jetzt wird sie regelmäßig erneuert); und eine Taste,
  deren Loslassen Nachhall verpasst hatte, galt dauerhaft als gedrückt
- Kommt beim Festlegen keine Taste über die Überwachung an, zählt die Taste, die das Fenster selbst sieht
- Läuft die Aufnahme ab, ohne dass etwas gedrückt wurde, sagt Nachhall das, statt still aufzuhören

## 0.4.1

- Die Kacheln in deinem Channel füllen jetzt den Platz: Nachhall wählt Spaltenzahl und Größe passend
  zum Fenster, sodass zwei Leute zwei große Felder bekommen und zwanzig trotzdem hineinpassen
- Jede Kachel zeigt eine Signallampe, den Namen in der DIN-Schrift und den Status darunter
- Die Listenansicht bleibt auf großen Fenstern in einer lesbaren Breite

## 0.4.0

- Neues Aussehen: flache Flächen statt Karten, Namen und Überschriften in einer DIN-Schrift,
  ein Pegel aus einzelnen Segmenten und keine Verläufe oder Zierelemente mehr
- Neue Einstellungsseite „Aussehen“: helles, dunkles oder System-Farbschema, tiefes Schwarz,
  Grundton der Flächen, zehn Akzentfarben oder ein eigener Farbton, Schrift, Größe (90 bis 125 %),
  Dichte, eckige bis runde Ecken und Animationen an oder aus
- Die Leute in deinem Channel lassen sich als Kacheln oder als Liste mit Signallampe anzeigen
- Der Startbildschirm zeigt die Lesezeichen als Liste am linken Rand, dort wo später die Channels stehen
- Die Einstellungen haben eine Seitenleiste statt Reitern
- Das Fenster startet in der Farbe des gewählten Schemas, statt kurz weiß aufzublitzen

## 0.3.1

- Kurze Aussetzer im Audiopuffer schalten Mikrofon und Ton nicht mehr ab
  (vorher erschien „A buffer underrun or overrun occurred“ und das Mikrofon war weg)
- Nachhall läuft nur noch einmal: ein zweiter Start holt das offene Fenster nach vorn, statt sich
  mit derselben Identität ein zweites Mal zu verbinden
- Verständliche Meldung, wenn du mit deiner Identität schon auf dem Server verbunden bist

## 0.3.0

- Deine TeamSpeak-Identität lässt sich übernehmen: Nachhall findet die Identitäten aus TeamSpeak 6 und
  TeamSpeak 3 von selbst (Einstellungen → Identität) und schlägt beim Start einmal vor, die
  Standard-Identität zu nutzen. Deine Server erkennen dich dann wie gewohnt, mit Servergruppen und Rechten
- Alternativ lässt sich ein Identitäts-Export aus TeamSpeak einfügen
- Die bisherige Nachhall-Identität wird beim Wechsel als Sicherung aufgehoben

## 0.2.1

- Die Update-Hinweise zeigen umbrochene Changelog-Einträge wieder als einen Punkt
- Der Knopf „Lesezeichen anlegen“ steht in einer eigenen Zeile

## 0.2.0

- Globale Tastenkürzel für Push-to-Talk, Mikrofon an/aus, Ton an/aus und Abwesend – auch mit Kombinationen
  (Strg + Umschalt + M) und den Maustasten 3 bis 5. Unter Windows funktionieren sie auch im Spiel,
  ohne die Taste anderen Programmen wegzunehmen
- Neue Einstellungen mit den Seiten Audio, Tastenkürzel und Allgemein; Mikrofonpegel und Sprachschwelle
  lassen sich jetzt auch ohne Verbindung einstellen
- Hinweistöne, wenn jemand kommt oder geht, dich anstupst oder anschreibt und beim Stummschalten
  (abschaltbar, eigene Lautstärke)
- Lesezeichen lassen sich anlegen und bearbeiten und merken sich auf Wunsch das Serverpasswort
  (in der Windows-Anmeldeinformationsverwaltung)
- Automatisch verbinden beim Start, zurück in den zuletzt genutzten Channel
- Links im Chat sind klickbar; ts3server://-Links verbinden direkt in Nachhall
- „Einladen“ kopiert einen Link, der direkt in deinen Channel führt; Rechtsklick auf einen Channel ebenso
- Taskleiste blinkt bei Anstupsern und Privatnachrichten, ungelesene Nachrichten stehen im Fenstertitel
- Mikrofon und Ton lassen sich schon vor dem Verbinden stummschalten
- Chat: Pfeil hoch holt die letzten Nachrichten zurück, Strg + F sucht im Channel-Baum
- Nachhall merkt sich Fenstergröße und -position

## 0.1.0

- Erste öffentliche Version
- Verbinden, Channel-Baum, Bühne, Chat, Anstupsen, Lautstärke pro Person
- Opus mit Rauschunterdrückung, Sprachaktivierung, Push-to-Talk oder Dauersenden
- Aktualisiert sich selbst über die GitHub-Releases
