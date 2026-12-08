# ConsentAuge

Webapp zur technischen Vorprüfung von Cookie-Bannern. Im lokalen Betrieb liegen Ergebnisse und Screenshots im Projektordner `data/`. Die App benötigt weder ein Konto noch eine Cloud für importierte URLs und Scans.

## Über GitHub bearbeiten

Der Quellcode kann in einem privaten GitHub-Repository liegen und dort von jedem Gerät über den Browser bearbeitet werden. Nach Änderungen auf GitHub die lokale Kopie mit `git pull` aktualisieren und den lokalen Server neu starten. Umgekehrt gelangen lokale Änderungen erst mit Commit und Push nach GitHub. Die Scan-Ergebnisse, Screenshots und Zugangsdaten in `data/` beziehungsweise `.env` sind von Git ausgeschlossen. GitHub speichert den Code; für eine von überall erreichbare laufende App ist zusätzlich der unten beschriebene Cloud-Betrieb nötig.

## Starten

Voraussetzung: Node.js 22 oder neuer sowie ein lokal installiertes Microsoft Edge oder Google Chrome. Das Browserprogramm ist für JavaScript-basierte CMPs erforderlich.

1. Unter Windows `start.cmd` doppelklicken oder im Projektordner `node src/server.js` ausführen.
2. `http://127.0.0.1:4387` im Browser öffnen.
3. URLs einfügen oder eine Datei hochladen; anschließend „Scan starten“ wählen.

Für eine Liste **ohne URLs** unter „Webseiten“ den Bereich „Unternehmensliste prüfen“ verwenden. Namen einfügen oder eine Datei hochladen; die Suche und der anschließende Scan starten automatisch. Bestätigte Firmennamen werden dauerhaft mit ihrer URL gespeichert, auch wenn mehrere Unternehmen dieselbe Website nutzen oder die Importliste später gelöscht wird. Die Zuordnung erscheint in der Detailansicht und im CSV-/JSON-Export.

In „Prüfergebnisse“ lassen sich mehrere Webseiten per Häkchen auswählen und über „Markierte löschen“ samt Ergebnissen und Screenshots entfernen. Die Aktion fragt vor dem Löschen nach. Im Bereich „Unternehmensliste prüfen“ kann die zuletzt hochgeladene Liste über „Liste neu hochladen“ durch eine neue Datei ersetzt werden; die gefundenen Webseiten werden dann erneut geprüft. „Liste löschen“ entfernt den gespeicherten Firmenimport. Bereits erstellte Prüfergebnisse bleiben dabei erhalten und können bei Bedarf separat markiert und gelöscht werden.

In den Prüfdetails kann jeder der neun Befunde nach eigener Prüfung mit Bewertung und Begründung korrigiert werden. Diese Einträge sind sichtbar als „manuell bestätigt“ gekennzeichnet; der automatische Befund bleibt darunter lesbar. Die Korrektur bleibt auch nach einem erneuten Scan bestehen und kann jederzeit entfernt werden. Für Services und Kategorien durchsucht der Scanner auch „Einstellungen“ im zweiten Banner-Bereich. Bekannte CMP-Dienste wie Usercentrics werden als Consent-Verwaltung dokumentiert und nicht als kritische Drittanbieter bewertet. Netzwerkanfragen nach einem Klick auf „Ablehnen“ werden getrennt von Anfragen vor der Entscheidung ausgewiesen.

Bei manuellem Start vor dem ersten Mal `npm ci` im Projektordner ausführen; `start.cmd` erledigt das bei Bedarf selbst. Die PDF-Erstellung nutzt das lokal installierte Paket PDFKit; dafür sind weder Cloud noch API-Schlüssel nötig. Unter Windows startet der Scanner Chrome/Edge in einer eigenen, minimierten Sitzung. Er probiert Chrome und bei einem Startfehler Edge; auch der Installationsort unter `Program Files (x86)` wird berücksichtigt. So werden CMPs erfasst, die im Headless-Modus nicht erscheinen. Die Sitzung nutzt ein temporäres Browserprofil. Wer kein Browserfenster im Hintergrund möchte, kann vor dem Start in PowerShell `$env:CMP_BROWSER_HEADLESS='1'` setzen. Turbogrün wurde in diesem Modus erfolgreich geprüft; einzelne andere CMPs können dort abweichend reagieren. Auch im Headless-Modus läuft lokal eine Browser-Engine, weil JavaScript, Klicks und Netzwerkanfragen geprüft werden. Falls Edge/Chrome an einem anderen Ort liegt, vor dem Start `CMP_BROWSER_PATH` auf die ausführbare Datei setzen. Ein anderer Port ist über `PORT` möglich.

## Schnelltest ohne Cloud

1. Die laufende App unter `http://127.0.0.1:4387` öffnen oder mit `start.cmd` starten.
2. „Webseiten“ wählen und die Datei `beispiel-urls.csv` aus diesem Projektordner hochladen.
3. Nur die beiden Zeilen „Demo: vollständiger Banner“ und „Demo: fehlende Funktionen“ anhaken und „Scan starten“ wählen. Die Häkchen sind wichtig, wenn bereits andere Webseiten in der Liste stehen.
4. Nach dem Scan auf „Webseiten“ und bei einer Demo auf `›` klicken. Die erste lokale Seite zeigt funktionierende CMP-Bestandteile; die zweite ist absichtlich unvollständig und soll rote Kriterien zeigen.

Beide Demo-Seiten liegen auf `127.0.0.1` und laden keine externen Dienste. Für diesen Test sind weder ein Cloud-Konto noch ein API-Schlüssel oder eine Internetverbindung erforderlich. Die Demo ist ein Funktionstest des Tools, keine rechtliche Muster-CMP.

## Optionale KI-Prüfung

Unter **KI-Prüfung** kannst du OpenAI, Claude oder Gemini auswählen. Trage den API-Schlüssel des gewählten Anbieters ein und klicke auf **Verbinden & Modelle laden**. ConsentAuge prüft den Zugang und zeigt danach die verfügbaren Modelle an. Wähle ein Modell und speichere die Auswahl. Die KI lässt sich als Standard für neue Scans aktivieren oder vor einem einzelnen Scan über **KI zuschalten** ein- und ausschalten. Ohne KI-Einrichtung bleiben alle bisherigen Scan-Funktionen nutzbar.

Bei aktivierter KI sendet ConsentAuge den Screenshot beim Laden sowie ausgewählte Prüfbefunde und Netzwerkinformationen an den gewählten Anbieter. Die KI-Einschätzung steht in den Webseiten-Details getrennt von der technischen Bewertung und von manuellen Korrekturen. Schlägt die KI-Anfrage fehl, bleibt der technische Scan erhalten und zeigt den KI-Fehler separat an. Ein API-Schlüssel wird ausschließlich in `data/ai-secrets.json` beziehungsweise im konfigurierten `DATA_DIR` auf dem Server gespeichert. Der Standardordner `data/` ist von Git ausgeschlossen; bei einem eigenen `DATA_DIR` muss der Ordner ebenfalls außerhalb der Versionsverwaltung liegen. Im Cloud-Betrieb gehört die Datei zum persistenten Daten-Volume und sollte wie ein Passwort geschützt und gesichert werden. Die Nutzung kann Kosten beim Anbieter verursachen. Ein Chat-Abo ist nicht automatisch ein API-Zugang; vorhandene API-Gutschriften können gegebenenfalls genutzt werden.

Nach jedem neuen Prüflauf zeigt die Seitenleiste die vom KI-Anbieter gemeldeten Token und die Summe der geschätzten Eurokosten über alle ab jetzt erfassten Scans; darunter steht der Verbrauch des letzten Laufs. Die Detailansicht zeigt den Verbrauch je Webseite. Ohne KI beträgt der Verbrauch null. ConsentAuge verwendet hinterlegte Standardpreise für ausgewählte Modelle von [OpenAI](https://developers.openai.com/api/docs/pricing), [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) und [Google](https://ai.google.dev/gemini-api/docs/pricing); andere Modellpreise können unter **KI-Prüfung → Preis für Euro-Schätzung** eingetragen werden. Die USD-Preise werden mit dem [EZB-Referenzkurs](https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml) umgerechnet. Die Anzeige ist eine Schätzung, keine Anbieterrechnung: Tarife, Freikontingente und Steuern können abweichen. Fehlen Tokenangaben, Modellpreise oder ein Wechselkurs, erscheint kein erfundener Eurogesamtbetrag. Für frühere Scans ohne erfasste Nutzungsdaten ist keine rückwirkende Berechnung möglich.

Die allgemeine Websuche verwendet optional die [Brave Search API](https://api-dashboard.search.brave.com/documentation/quickstart). Der Schlüssel bleibt im Serverprozess und wird nicht an den Browser gesendet. Vor dem Start in PowerShell setzen:

```powershell
$env:BRAVE_SEARCH_API_KEY = 'DEIN_SCHLUESSEL'
node src/server.js
```

Ohne Schlüssel bleiben URL-Import, die freie [Wikidata-Firmensuche](https://www.wikidata.org/wiki/Help:Data_access) und die ergänzende OpenStreetMap-Suche für hochgeladene Firmennamen nutzbar. Bei ungeklärten Firmen fragt ConsentAuge zusätzlich die frei zugängliche DuckDuckGo-Lite-Suche ab. Deren Treffer sind **unbestätigte Vorschläge** und werden nie automatisch gescannt. Die Suchseite kann sich ändern oder Anfragen begrenzen; dann bleibt eine Websuche per Link und die manuelle URL-Eingabe möglich. Die offizielle Brave-Such-API [verlangt einen API-Schlüssel](https://api-dashboard.search.brave.com/documentation/guides/authentication); [aktuelle Preise](https://api-dashboard.search.brave.com/documentation/pricing) bitte vor Nutzung prüfen. Eine DACH-Suche ruft die Länder DE, AT und CH einzeln ab und verbraucht mindestens drei API-Anfragen. Für Websuche werden Suchbegriffe an Brave oder DuckDuckGo gesendet. Der Scan sendet Seitenaufrufe an die jeweiligen Zielseiten.

## Import und Auswahl

- Direkte Eingabe von Domains und URLs.
- Unternehmenslisten ohne URLs: ein Firmenname pro Zeile oder CSV, TSV, XLSX, DOCX, JSON und TXT hochladen. Bei Tabellen wird die Spalte `Unternehmen`, `Firma`, `Company` oder `Name` gelesen; optionale Spalten `Land`, `Ort` und `Branche` verbessern die Zuordnung. Eine JSON-Datei kann ein Array von Namen/Objekten oder ein Objekt mit `companies` enthalten. Bis zu 100 Unternehmen pro Import.
- Zuerst sucht das Tool die offizielle Webseite in Wikidata. Anfragen werden gedrosselt und zwischengespeichert, damit größere Listen die öffentliche API nicht überlasten. Danach ergänzt es fehlende Treffer über [OpenStreetMap-Mitwirkende](https://www.openstreetmap.org/copyright) (ODbL): Es gleicht Firmenname, Domain und auf Wunsch Ort/Land ab. Diese Suche benötigt keinen API-Schlüssel, wird ebenfalls zwischengespeichert und respektiert die Anfragegrenze des öffentlichen Nominatim-Dienstes. Bei vorhandenem `BRAVE_SEARCH_API_KEY` folgt eine breitere Websuche. Eine zusätzliche freie Websuche liefert bei ungeklärten Einträgen unbestätigte Vorschläge, die vor dem Scan geöffnet und einzeln bestätigt werden müssen. Fehlt ein brauchbarer Treffer, gibt es pro Unternehmen einen Websuch-Link und ein Feld für die manuelle URL. „Vorschläge suchen“ ergänzt auch ältere Firmenimporte; „Offene erneut suchen“ wiederholt die gesamte Zuordnung. Die Negativliste wirkt auch hier.
- Dateien: CSV, TSV, XLSX, DOCX, JSON und TXT bis 12 MB. Google Sheets und Google Docs als XLSX/CSV beziehungsweise DOCX exportieren.
- Tabellen können Spalten für URL, Unternehmen, Branche, Unternehmensgröße und Umsatz enthalten. Fehlen Angaben, zeigt die App „Unbekannt“.
- Negativliste für Domains (`beispiel.de`), Subdomains (`*.beispiel.de`) und URL-Pfade (`beispiel.de/karriere`). Sie wirkt bei Import, Suche und Scan.
- Optional Wikidata oder Brave Websuche zur automatischen Auswahl. Bitte einen Firmennamen, Suchbegriff oder eine Branche eingeben. Die Wikidata-Suche prüft deutsche und englische Entitätstreffer, findet Firmen über Namen und Branchen, lädt Firmendaten gezielt nach und bevorzugt die Landeswebsite des Unternehmens. Mehrere Firmen mit derselben Website erscheinen nur einmal. Bei mehreren datierten Umsatzangaben wird der neueste Wert gewählt. Der Umsatzfilter vergleicht ausschließlich Werte, die Wikidata ausdrücklich in EUR ausweist. CHF und Beträge ohne klare Währung werden angezeigt und als nicht vergleichbar markiert, sofern „unbekannte Angaben anzeigen“ aktiv ist. Größen- und Umsatzfilter sind nur so zuverlässig wie die Quelldaten. Die Websuche liefert diese Angaben meist nicht.
- Maximal 100 Webseiten pro manuellem Scan. Die Ziele werden nacheinander geprüft, um den Rechner und die Zielseiten zu schonen.

## Neun Prüfkriterien

1. Bekannte Tracking-Anfragen, Tracking-/Marketing-Skripte, Tracking-Cookies und Verbindungen zu bekannten Analyse- oder Werbediensten vor Einwilligung und nach Ablehnung: unter anderem GA4, Meta Pixel, Google Ads, Clarity, Mouseflow, Microsoft UET, Klaviyo und ABlyft. Diese Kontakte werden rot markiert; die Belege unterscheiden gesendete Events, Skriptabrufe, Cookies und sonstige Kontakte. Ein einzelner Kontakt beweist noch kein gesendetes Tracking-Event und ist kein Rechtsurteil. Google-Publisher-Tag-Dateien wie `gpt.js`, `pubads_impl.js` oder `ppub_config` zählen nicht als Tracking-Event. Ein Google-Ad-Manager-Werbeaufruf (`/gampad/ads`) bleibt ohne Prüfung des Consent-Signals und des Speicherzugriffs „unklar“. Ein bloß geladener Tag Manager zählt ebenfalls nicht automatisch als Event.
2. Sichtbares Consent-Banner.
3. Vergleich von Fläche, Schriftgröße, Deckkraft und Lesbarkeit der beiden Buttons. Fehlt neben „Akzeptieren“ eine gleichwertige Ablehnen-Option auf der ersten Ebene, ist das Kriterium rot. Unterschiedliche Farben allein sind kein Fehler. Ein klar schlechter sichtbares „Ablehnen“ wird rot; ein leichter oder nur optischer Unterschied wird als gelber „Gestaltungshinweis“ angezeigt. Grau bleibt für technisch nicht messbare Fälle.
4. Vorhandensein einer Anbieter-/Service-Liste und einer Cookie-, Kategorie- oder Zweckliste in den geöffneten CMP-Details, auch im zweiten Layer. Bei Usercentrics und TCF-Dialogen werden getrennte Registerkarten für Anbieter/Services und Kategorien/Verarbeitungszwecke geöffnet und die sichtbaren Einträge gezählt. Das TCF-Label allein reicht nicht für Grün. Die Vollständigkeit und Richtigkeit der Listen wird nicht bewertet. Wenn die Listen technisch nicht eindeutig auslesbar sind, bleibt das Ergebnis „unklar“.
5. Impressum und Datenschutz als frei anklickbare Links direkt im Consent-Banner.
6. Beide Rechtstexte laden und werden nicht großflächig vom Banner verdeckt.
7. Mindestens ein optionaler Kategorie- oder Service-Schalter in den CMP-Einstellungen. Bereits aktivierte optionale Schalter werden als Vorauswahl rot markiert.
8. Nach Zustimmung öffnet ein Cookie-Einstellungslink oder Button die Consent-Auswahl erneut. Fehlt nach dem Akzeptieren ein Widerrufslink oder Sticky-Button, ist das Kriterium nicht erfüllt.
9. Google Consent Mode: Wenn Google-Messdienste im Scan beobachtet werden, prüft das Tool einen Consent-Standardzustand und eine Aktualisierung nach Zustimmung. Es liest Consent-Befehle in der Data Layer und vergleicht zusätzlich `gcs`-Signale in Google-Anfragen vor und nach der Entscheidung. `gcd` allein ist kein Nachweis. Werden weder vor noch nach der Zustimmung Google-Messdienste beobachtet, ist der Consent Mode nicht erforderlich und das Kriterium grün. Ohne getestete Zustimmung oder ohne sicher beobachtbare Aktualisierung bleibt der Befund „unklar“.

Grün bedeutet „technisch erfüllt“, Gelb „Hinweis“, Rot „auffällig/nicht erfüllt“ und Grau „unklar oder nicht geprüft“. Das ist eine **technische Vorprüfung**, keine rechtliche Bewertung. Google Fonts vor der Einwilligung gilt als auffällig (Übermittlung der IP-Adresse an Google, vgl. LG München I, 3 O 17493/20). Bekannte CDNs ergeben einen Hinweis, unbekannte externe Hosts bleiben „unklar“, sofern keine bekannte Auffälligkeit bereits Rot begründet. Die lokale Service-Liste nutzt Kategorien aus der [Tracker-Radar-Taxonomie](https://github.com/duckduckgo/tracker-radar/blob/main/docs/CATEGORIES.md), ist aber keine vollständige Kopie der Tracker-Radar-Datenbank. Geschlossene Shadow Roots werden über einen frühen Browser-Patch geprüft; CMP-Frames und bisher unbekannte Tracker können eine Bewertung weiter verhindern. Lädt ein erkennbares CMP im Test-Browser nicht, bleiben abhängige Kriterien grau. Blockiert ein Bot-Schutz die Zielseite, wird der Scan als Fehler mit Screenshot angezeigt; die Kriterien bleiben ungeprüft. Die Detailansicht zeigt Belege und einen Screenshot. Nicht sicher beurteilbare Fälle sind bewusst grau statt grün.

Google-Anfragen mit `gcs` und `gcd` werden als Signale dokumentiert. Ein Google-Analytics-Tracking-Aufruf vor Zustimmung wird als technische Auffälligkeit rot markiert, auch wenn `gcs` verweigerten Speicherzugriff meldet. Das belegt keine Cookie-Speicherung und ist kein Rechtsurteil. `gcd` allein wird nicht als Einwilligung oder Nachweis des Consent Mode ausgelegt, weil Google diesen Parameter auch ohne aktivierten Consent Mode sendet. Der Scanner entschlüsselt dessen veränderliches Format nicht. Die Gesamtampel ist rot bei mindestens einem Fehler, sonst grau bei offenen Punkten, sonst gelb bei Hinweisen und andernfalls grün. Die Demo unter `/demo-cmp-iframe.html` prüft eingebettete Banner.

## Export und Tests

Die Webseitenansicht exportiert CSV oder JSON. CSV enthält für jedes der neun Kriterien den Status. In den Details einer vollständig geprüften Webseite gibt es zusätzlich „Mini-Audit PDF“. Das PDF enthält Scan-Zeitpunkt, Webseite, eine farbige Übersicht und zu jedem der neun Kriterien eine kurze Erklärung sowie die konkrete Beobachtung. Lange Einzelbeobachtungen werden als Kurzfassung gekennzeichnet; die vollständigen Details bleiben im Tool. Das Dokument ist eine technische Vorprüfung, kein Rechtsgutachten. Die lokalen Tests laufen mit:

```powershell
node --test
```

Ein zusätzlicher Test mit einem echten Browser kann gestartet werden mit:

```powershell
$env:RUN_BROWSER_SMOKE = '1'
node --test test/smoke.test.js
```

Falls der Browser in einer abgeschotteten Umgebung nicht gestartet werden darf, bleibt dieser Test standardmäßig übersprungen. Beim Start eines Scans zeigt die App dann einen konkreten Fehler pro Zielseite.
Unter Windows lässt sich mit `CMP_BROWSER_HEADLESS=1` der Headless-Modus ohne Browserfenster nutzen; manche CMPs erscheinen dann nicht.

## Cloud-Betrieb vorbereiten

Das Projekt enthält ein `Dockerfile` und `compose.yaml` für **eine** dauerhaft laufende Instanz auf einem Linux-Server. Ein Scan läuft serverseitig weiter, wenn der Web-Tab geschlossen wird. Bei einem Neustart setzt die Cloud-Instanz einen begonnenen Scan bei den noch offenen Webseiten fort. Die Ergebnisse und Screenshots liegen im persistenten Docker-Volume `consentauge-data`. Scans starten weiterhin manuell; es gibt keinen automatischen Zeitplan.

1. Eine Domain auf den Server zeigen lassen und HTTPS mit einem Reverse Proxy einrichten. Der Proxy leitet an `127.0.0.1:4387` weiter. Der Container-Port ist in `compose.yaml` nur an die lokale Schnittstelle des Servers gebunden.
2. `.env.example` nach `.env` kopieren. `PUBLIC_ORIGIN` auf die tatsächliche HTTPS-Origin setzen, zum Beispiel `https://scanner.example.com`, und ein eigenes Passwort mit mindestens 16 Zeichen als `APP_PASSWORD` eintragen. `BRAVE_SEARCH_API_KEY` bleibt optional.
3. `docker compose up -d --build` ausführen. Danach `docker compose ps` und `docker compose logs consentauge` prüfen.
4. Die HTTPS-Adresse öffnen und sich mit Benutzername `admin` und dem eingerichteten Passwort anmelden.

Die Cloud-Instanz startet nicht, wenn Passwort oder HTTPS-Origin fehlen. Ohne `APP_CLOUD_MODE=1` bindet die lokale App weiterhin nur an Loopback. Im Cloud-Modus werden Zugriffe auf private oder lokale Zieladressen bei Scans gesperrt. Für einen öffentlich erreichbaren Betrieb sollte zusätzlich die ausgehende Verbindung des Servers zu privaten Netzen und Cloud-Metadatenadressen per Firewall gesperrt werden. Der Container startet Chromium als unprivilegierter Benutzer; weil dessen eigene Sandbox im Container deaktiviert ist, gehört diese Netztrennung zur Einrichtung.

Die JSON-Datei ist für eine einzelne Instanz ausgelegt. Deshalb keine zweite Replica oder einen zweiten Serverprozess auf dasselbe Datenverzeichnis starten. Vor Updates das Volume sichern. Angefangene Firmenimporte und ihre Scans werden im Cloud-Modus nach einem Serverneustart fortgesetzt. Lokale Ergebnisse aus `data/` werden nicht automatisch in die Cloud übertragen; dafür die Dateien `state.json` und `screenshots/` in das Cloud-Volume kopieren, während der Container gestoppt ist. Das Container-Setup konnte hier mangels installierter Docker-Umgebung nicht gebaut oder gestartet werden; die Cloud-Konfiguration und der HTTP-Passwortschutz sind lokal automatisiert geprüft.
