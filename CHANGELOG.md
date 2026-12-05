# Changelog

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
