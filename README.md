# Speditions-Anfragen

Ein kleines Windows-Tool für Transportanfragen. Man gibt Ware, Menge, Lade- und Entladestelle ein, Claude Code sucht passende Speditionen in der Nähe der Ladestelle und schreibt eine Anfrage. Man wählt aus, wen man anschreibt, und sendet über das eigene Outlook oder Microsoft 365.

## Aufbau

- `Speditions-Anfragen starten.cmd` startet das Tool (Doppelklick).
- `app/start.ps1` sieht nach einer neuen Version, startet den lokalen Server und öffnet den Browser.
- `app/server.ps1` ist der lokale Server (nur auf diesem Computer erreichbar): Suche über Claude Code, Mailversand.
- `app/update.ps1` spielt neue Versionen ein. Eine Version wird nur installiert, wenn ihre Beschreibung (`update.json` im Release) mit dem Schlüssel des Projekts unterschrieben ist und die ZIP genau die angegebene Prüfsumme hat. Startet die neue Version nicht, geht das Tool von selbst zur vorherigen zurück.
- `app/ui/` ist die Oberfläche im Browser, `app/prompts/` sind die Anweisungen für Claude.

## Daten

Aufträge und Einstellungen liegen in `Dokumente\Speditions-Tool`, interne Dateien in `%LOCALAPPDATA%\Speditions-Tool`. Ein Update tauscht nur den Ordner `app` aus, die vorherige Version bleibt in `app.alt`.

## Voraussetzungen

Windows 10 oder 11 mit Windows PowerShell 5.1, Claude Code (angemeldet), Outlook oder Microsoft 365.
