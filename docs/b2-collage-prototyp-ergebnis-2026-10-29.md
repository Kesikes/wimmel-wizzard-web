# Collage-Prototyp B2 – Ergebnis und Lehren (29.10.2026)

**Status:** Prototyp abgeschlossen (Runden 1–3, gesamt ca. 9 $). Entscheidung Matthias: **Collage ist der Weg** für die Bild-Pipeline. Umsetzung im Produkt **nach** dem Bestellablauf (C4–C6).

## Was trägt
- **Hintergrund per GPT Image 2** (menschenleer, Stil-Karte): Gardasee, Bauernhof, eigenes Haus aus zwei Fotos – alle brauchbar, Haus klar wiedererkennbar.
- **Platzieren per Code:** jeder Held genau einmal, Falz frei, beide Bildhälften, Zonen mit Typ (gehen/stehen/sitzen/Ufer).
- **Kopfgröße über Wangenabstand** messen und je Bildtiefe einheitlich skalieren – löst die ungleichen Köpfe.
- **Schatten per Code (V4 „mittel“, kurz, harter Kern, direkt an den Füßen)** reicht – KI-Einbettung (GPT Image 2 / Nano Banana) bringt kaum etwas und entfällt.
- **Freistellen mit BiRefNet** (General Use Heavy) sauber; Sicherung: wenn BiRefNet Haut/Kleidung ausstanzt (> 0,5 % der Fläche), Ersatz per Farbschwelle. Kosten ca. 0,005 $ je Figur, einmalig.

## Was (noch) nicht trägt
- **Posen per Edit aus der Vorderansicht** (`nano-banana-2/edit`): in Runde 3 bestanden nur ca. ¼ die Prüfung. Typische Fehler: Ohren, Haare drehen nicht mit dem Kopf, Mund. Folge: viele Figuren fallen auf die Vorderansicht zurück, Bild wirkt wieder steif und leerer (12–15 statt 26–30 Figuren).
- **Prüfkriterium „Körper wie Vorlage / Erwachsener“** schlägt fast immer an: im WizzelWim-Stil (großer Kopf, kurzer Körper) hält das Prüfmodell auch Erwachsene für Kinder. Kriterium in dieser Form unbrauchbar.

## Für die Collage-Pipeline (Arbeitspakete)
1. **Posen anders erzeugen** – per Kontaktbogen vergleichen: (a) Edit wie bisher, (b) **direkt mit der LoRA** aus Text (Profil-Wortlaut aus `pipeline.js`, der im September Seitenansichten gut erzeugt hat) mit denselben Chip-Merkmalen, (c) LoRA mit Vorderansicht als Bildvorlage (image-to-image, niedrige Stärke).
2. **Posen sind Datenbank-Gut, nicht Laufzeit:** je Grundfigur einmal erzeugt, **von Matthias kuratiert** (Kurationsansicht), danach wiederverwendet. Automatische Prüfung nur als Vorfilter (Mund, Ohren, Augenzahl); „Körper/Alter“ streichen.
3. Situationen-Katalog (B1) aus der Gag-Durchsicht; Helden-Situationen per Edit funktionieren (Eis, Bank, Zeigen).
4. Zonen je Hintergrund automatisch vorschlagen (z. B. per Vision-Modell), Mensch korrigiert.
5. Dichte-Ziel 30+ Figuren nur mit genügend guten Posen erreichbar.

Werkzeuge: `dev-tools/collage-prototyp/` (collage.js, collage-runde2.js, collage-runde3.js, zonen.js, bild.js). Kontaktbögen in `dev-tools/ausgabe/` (lokal).
