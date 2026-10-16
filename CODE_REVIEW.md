# Code-Review – ConsentAuge (14.10.2026)

Geprüft wurden HTTP-API, Speicherung, Import, Suche, Browser-Scanner, Auswertung, Oberfläche und Tests. Die Priorität bezieht sich auf den geplanten Betrieb als einzelne, passwortgeschützte Cloud-Instanz.

## Behobene Befunde

| Priorität | Befund | Änderung |
| --- | --- | --- |
| Hoch | Eine beschädigte `state.json` wurde als leerer Zustand behandelt; der nächste Speichervorgang konnte bestehende Ergebnisse überschreiben. | Start bricht bei beschädigter Datei ab; vor dem Überschreiben wird eine Sicherung `state.json.bak` angelegt. |
| Hoch | Die bisherige API war nur für `127.0.0.1` ausgelegt und hatte keinen Zugangsschutz für eine Cloud-Adresse. | Cloud-Modus verlangt HTTPS-Origin und Passwort; alle App- und API-Routen sind geschützt. `/healthz` gibt nur den Betriebsstatus zurück. |
| Hoch | Ein laufender Scan ging bei einem Serverneustart verloren. | Scanaufträge speichern Ziel-IDs und Fortschritt; die Cloud-Instanz setzt offene Ziele nach einem Neustart fort. Stoppen und geordnetes Herunterfahren werden getrennt behandelt. |
| Hoch | Beliebige Scan-Ziele konnten im Cloud-Modus interne Adressen erreichen. | Private und lokale Adressen werden vor dem Scan und bei Browser-Anfragen einschließlich Weiterleitungen gesperrt. Zusätzlich bleibt eine Netzsperre auf Serverebene erforderlich. |
| Mittel | Pfadregeln der Negativliste wurden in der Oberfläche anders ausgewertet als im Server. | Der Server berechnet den Ausschlussstatus und liefert ihn an die Oberfläche; neu ausgeschlossene Ziele werden auch während eines laufenden Auftrags übersprungen. |
| Mittel | Ein grüner Drittanbieter-Befund konnte entstehen, obwohl unbekannte externe Hosts geladen wurden. | Solche Hosts werden im Befund genannt und führen zu „unklar“; bekannte Tracking-Endpunkte und Marketing-Skripte bleiben auffällig. |
| Mittel | Office-Archive konnten über viele ZIP-Einträge übermäßig viel Speicher beanspruchen. | Anzahl, Einzelgröße, Gesamtgröße und Verzeichnisgrenzen werden begrenzt. |
| Mittel | Von Webseiten gelieferte Namen konnten im CSV-Export als Tabellenformel interpretiert werden. | Gefährliche Zellanfänge werden als Text exportiert. |
| Niedrig | Fehlgeschlagene Browserstarts oder Scans konnten temporäre Profile beziehungsweise Screenshots zurücklassen. | Startpfad und Fehlerbereinigung wurden ergänzt. |

## Architektur und verbleibende Grenzen

- Die Anwendung ist weiterhin eine technische Vorprüfung. Banner-Erkennung und Service-Zuordnung beruhen auf DOM- und Netzwerk-Heuristiken. Geschlossene Shadow Roots, ungewöhnliche CMP-Frames und unbekannte Tracking-Muster können Ergebnisse offenlassen.
- Die Drittanbieter-Zuordnung nutzt eine vereinfachte Domain-Gruppierung. Sie meldet Zweifelsfälle als „unklar“, kann den rechtlichen Zweck einer Anfrage aber nicht bestimmen.
- Die Cloud-Sperre für interne Ziele prüft DNS-Ergebnisse und Browser-Anfragen. Gegen DNS-Rebinding und andere Netzwerkwege ist zusätzlich eine ausgehende Firewall-Regel für private Netze und Metadatenadressen nötig.
- Die JSON-Speicherung unterstützt **eine** Serverinstanz. Für mehrere Worker oder mehrere Benutzer wären eine Datenbank, Benutzerkonten und eine zentrale Job-Queue nötig.
- Der Cloud-Zugang verwendet ein gemeinsames HTTP-Basic-Passwort. Für mehrere Personen, getrennte Rollen oder Zugriffsprotokolle wäre ein vorgeschalteter Identitätsdienst erforderlich.
- Für bis zu 100 manuell gestartete Ziele ist die sequentielle Verarbeitung bewusst schonend. Sie kann lange dauern; die neue Auftragsfortsetzung verhindert, dass ein Serverneustart alle offenen Ziele verwirft.
- Wikidata liefert Unternehmensgröße und Umsatz lückenhaft; Brave liefert diese Angaben meist nicht. Diese Quellenbegrenzung lässt sich nicht allein durch Filtercode beseitigen.
- Die Docker-Vorlage wurde hier nicht gebaut, weil Docker auf dem Arbeitsrechner nicht installiert ist. Ein erster Container-Test auf dem gewählten Server ist noch erforderlich.

## Prüfung

- `node --test`: Unit- und HTTP-Integrationstests.
- `RUN_BROWSER_SMOKE=1` mit Headless-Browser: fünf echte Browserfälle, einschließlich Shadow DOM und zweitem CMP-Layer.
- Keine echte Cloud-Adresse und kein produktiver Scan wurden in diesem Review eingerichtet.
