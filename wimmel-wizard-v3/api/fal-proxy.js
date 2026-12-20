// /api/fal-proxy.js — Vercel Serverless Function
// Hält den fal.ai-API-Key serverseitig geheim. Der Browser des Kunden
// schickt nur den fertigen Prompt her und bekommt die Bild-URL zurück.
// Der Key liegt als Umgebungsvariable FAL_KEY im Vercel-Projekt (Wichtig: im
// v3-Vercel-Projekt "wimmel-wizard-v3" bisher NICHT gesetzt — muss dort
// analog zum alten Projekt ergänzt werden, sonst schlägt jeder Aufruf mit
// "FAL_KEY ist im Vercel-Projekt nicht gesetzt" fehl).
//
// PORTIERT aus dem alten Repo (api/fal-proxy.js, Commit-Stand beim Kopieren),
// NICHT aus dem Gedächtnis neu geschrieben — siehe
// wimmel-wizard-technische-spezifikation-final.md. Zwei Stellen wurden gemäß
// der dort bestätigten Ergebnisse als NEUER STANDARD (nicht mehr nur
// experimentelles Opt-in) umgestellt: nano-banana-pro/edit für den Szenen-
// Edit-Pfad, und 4K/21:9 als Szenen-Default (siehe Kommentare unten an den
// jeweiligen Stellen). Alles andere unverändert aus dem Original übernommen.
//
// BUGFIX (Sammel-Runde 10.09.2026, Prioritaet 1: wiederholtes "Load failed" beim Foto-Upload-Weg,
// ein reiner Netzwerk-/Verbindungsfehler des BROWSERS, kein von uns kontrolliert zurueckgegebener
// Fehler -- unsere eigenen res.status(...).json({error:...})-Antworten unten wuerden nie als "Load
// failed" beim Client ankommen). Ursache: es gab bisher KEIN explizites maxDuration fuer diese
// Funktion, Vercel killt eine Serverless-Function-Ausfuehrung nach Ablauf ihres Default-Zeitlimits
// (je nach Plan/Konfiguration bereits nach 10s) OHNE eine echte HTTP-Antwort zu senden -- die
// Verbindung wird einfach abgebrochen, was der Browser als rohen Netzwerkfehler meldet (in Safari
// wortwoertlich "Load failed"). Ein einzelner nano-banana-2/edit- bzw. nano-banana-pro/edit-Aufruf
// (erst recht mit mehreren image_urls) kann durchaus laenger als 10s dauern. Damals explizit auf
// 60s gesetzt (Hobby-Tarif-Maximum zum Zeitpunkt dieses Fixes) -- sollte den ueberwiegenden Teil
// dieser Timeouts beheben, mit dem ausdruecklichen Hinweis: "Falls 'Load failed' danach im
// Live-Test immer noch auftritt, ist das ein Hinweis, dass selbst 60s nicht reichen und ein
// Pro-Tarif (bis 300s) noetig waere."
// GENAU DAS ist im Live-Test der Sammel-Runde 11.09.2026 wieder aufgetreten -- diesmal beim
// bisher stabilen Chips-Weg ("Zeichnen hat nicht geklappt: Load failed", ausgeloest von der
// generateImage()-Textzu-Bild-Anfrage in charakter.js generateCharacterImage(), NICHT von einer
// der drei parallelen Zusatz-Ansichten -- die haben ihr eigenes Promise.allSettled-Fangnetz und
// wuerden nie diese Fehlermeldung ausloesen). Vor einem Tarif-Upgrade gepruefte, guenstigere
// Erklaerung (Live-Abruf der aktuellen Vercel-Dokumentation, docs zuletzt aktualisiert am
// 24.08.2026): Vercel hat die Hobby-Tarif-Grenzen inzwischen angehoben. Mit "Fluid Compute"
// (seit einiger Zeit fuer NEUE Projekte automatisch aktiv, https://vercel.com/docs/fluid-compute)
// liegt maxDuration auf dem Hobby-Tarif jetzt bei Default UND Maximum 300s (5 Minuten) -- nicht
// mehr nur 60s wie zum Zeitpunkt des urspruenglichen Fixes. Die bisherige maxDuration:60 in
// vercel.json war also vermutlich eine SELBST gesetzte, inzwischen unnoetig enge Grenze, keine
// von Vercel erzwungene. Jetzt auf 300 angehoben (siehe vercel.json) -- kein Tarif-Upgrade
// erforderlich, sofern Fluid Compute fuer dieses Projekt aktiv ist (Standard bei allen neu
// angelegten Projekten). Falls "Load failed" TROTZDEM weiterhin auftritt, ist das ein Hinweis,
// dass entweder Fluid Compute fuer dieses konkrete Projekt nicht aktiv ist (in den Vercel-
// Projekteinstellungen unter "Functions" pruefbar) oder dass tatsaechlich ein anderer Fehler
// vorliegt (z.B. fal.ai-seitige Rate-Limitierung/Ueberlastung) -- in dem Fall lohnt sich ein Blick
// in die Vercel-Funktionslogs (Projekt -> "Logs"/"Observability") fuer den genauen Zeitpunkt des
// Fehlers.

// LoRA v5 (wmlstil_v5_final_training.zip, 110 Bild/Caption-Paare: 80 Original + 30 neue Seiten-/
// 3-4-/Rückansicht-Beispiele mit echten Referenzbildern erzeugt, siehe dev-tools/scenario-runner.js
// Szenario "view_angle_real_style_test"). Getestet via testLoraUrl gegen die alte Produktiv-LoRA:
// Frontal-, Seiten- und Rückansicht funktionieren jetzt zuverlässig direkt aus dem Trigger-Wort
// ohne Referenzbild; 3/4-Ansicht bleibt schwächer und sollte weiterhin über den Referenzbild+Edit-
// Weg laufen. Alte LoRA-URL (v4) zur Referenz: https://v3b.fal.media/files/b/0aa36425/nJRUo6q_ooBzcjEy5KaWZ_pytorch_lora_weights.safetensors
const LORA_URL =
  "https://v3b.fal.media/files/b/0aa5f3be/JhuEcl1_gByql8TcQ1Tqh_pytorch_lora_weights.safetensors";

// NEU (Sammel-Runde 11.09.2026, "Lastverhalten vor Launch": Nutzer fragt gezielt nach
// fal.ai-Concurrency-Limits bei parallelen Nutzerinnen). Live-Recherche in fal.ais eigener
// Dokumentation (fal.ai/docs/documentation/model-apis/concurrency-limits, Stand 11.09.2026):
// JEDER fal-Account hat ein globales Concurrency-Limit (wie viele Anfragen GLEICHZEITIG im Status
// "IN_PROGRESS" sein duerfen) -- ein frischer Account startet bei 2, steigt automatisch mit
// Guthaben-Kaeufen der letzten 4 Wochen, Selbstbedienungs-Obergrenze 40 (mehr nur auf Anfrage bei
// fal). Wird das Limit erreicht, antwortet fal NICHT mit einem harten Fehler, sondern mit HTTP 429
// (Typ "concurrent_requests_limit") -- die fal-eigenen SDKs (fal_client.run()/subscribe()) fangen
// das automatisch mit exponentiellem Backoff ab (bis zu 10 Versuche bzw. serverseitige Queue ohne
// Obergrenze), unser Code hier macht aber KEINE SDK-Aufrufe, sondern rohe fetch()-HTTP-Requests --
// bisher OHNE jede Retry-Logik: ein 429 landete bisher 1:1 als harter 502-Fehler beim Client, genau
// in dem Moment, wo mehrere Nutzerinnen gleichzeitig zeichnen/zaubern (jede Charaktergenerierung
// loest bereits intern 4 parallele fal-Aufrufe aus, siehe generateExtraViewsAndFinish() in
// charakter.js -- schon 1-2 gleichzeitige Nutzerinnen koennen das Standard-Limit von 2 reissen).
// fetchFalWithRetry() faengt genau das jetzt ab: bei 429 mit exponentiellem Backoff (Basis 1s,
// verdoppelt, gedeckelt bei 16s pro Versuch, bis zu 6 Versuche = max. ca. 63s zusaetzliche
// Wartezeit) erneut versuchen, bevor als Fehler aufgegeben wird -- bleibt innerhalb des auf 300s
// angehobenen maxDuration-Budgets (siehe vercel.json/Kommentar oben). Ersetzt keine echte
// Erhoehung des Concurrency-Limits (dafuer muesste auf fal.ai Guthaben gekauft werden, siehe
// https://fal.ai/dashboard/usage-billing/concurrency) -- macht kurzzeitige Lastspitzen aber
// transparent fuer die Nutzerin ueberbrueckbar statt sie sofort als Fehler zu sehen.
async function fetchFalWithRetry(url, options, maxRetries) {
  maxRetries = maxRetries == null ? 6 : maxRetries;
  for (let attempt = 0; ; attempt++) {
    const resp = await fetch(url, options);
    if (resp.status !== 429 || attempt >= maxRetries) return resp;
    const retryAfterHeader = resp.headers && resp.headers.get ? resp.headers.get("retry-after") : null;
    const backoffMs = retryAfterHeader && !isNaN(Number(retryAfterHeader))
      ? Number(retryAfterHeader) * 1000
      : Math.min(16000, 1000 * Math.pow(2, attempt));
    await new Promise((r) => setTimeout(r, backoffMs));
  }
}

const { checkRateLimit } = require("./_lib/rate-limit");
// NEU (Auftrag 3 Teil 0, 18.10.2026): Sitzungs-/Job-Pflicht, siehe api/_lib/sitzung.js.
const { sitzungErforderlich } = require("./_lib/sitzung");
const format = require("./_lib/format");
const { fotoErlaubt, FOTO_GESPERRT_TEXT } = require("./_lib/free-tier");
const { MAX_PROMPT_ZEICHEN } = require("./_lib/grenzen");
const { deckelErlaubt, deckelBuchen } = require("./_lib/kosten-deckel");
const { logFalError, mediaLifecycleHeaders, VERIFY_LLM, VERIFY_MAX_TOKENS } = require("./_lib/fal-queue");

// BUGFIX (Sammel-Runde 16.09.2026, live gefunden: "fal.ai 403 User is locked. Reason: TOP_UP").
// Bisher landete JEDER rohe fal.ai-Fehlertext (Status + bis zu 200 Zeichen Rohtext, z.B. genau
// dieses `{"detail":"User is locked. Reason: TOP_UP"}`) unveraendert beim Client -- weder
// verstaendlich noch fuer eine Kinderbuch-App angemessen. sendFalError()/sendConnectionError() sind
// jetzt die EINZIGEN Stellen, an denen ein fal.ai-Fehler den Client erreicht -- die eigentliche
// Logging-/Billing-Alarm-Logik liegt zentral in logFalError() (api/_lib/fal-queue.js, geteilt mit
// char-job-engine.js/scene-job-engine.js/den *-job-start.js-Einstiegspunkten, siehe dortiger
// ausfuehrlicher Kommentar), damit es nur EINE Stelle gibt, die "sieht das nach einer Account-Sperre
// aus?" entscheidet.
async function sendFalError(res, status, rawText, context) {
  const friendly = await logFalError(context, "status " + status + ": " + String(rawText || "").slice(0, 500));
  res.status(502).json({ error: friendly });
}

// sendConnectionError(): Pendant zu sendFalError() fuer den Fall, dass die Verbindung zu fal.ai
// selbst fehlschlug (Exception, NIE eine HTTP-Antwort erhalten) -- kein Billing-Check moeglich (dafuer
// braeuchte es eine echte fal.ai-Antwort), aber dieselbe serverseitige Protokollierung + derselbe
// freundliche Client-Text.
function sendConnectionError(res, e, context) {
  console.error("[FAL_CONNECTION_ERROR]", context, String(e));
  res.status(502).json({ error: "Da hat gerade etwas nicht geklappt. Versuch es bitte in ein paar Minuten nochmal." });
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Nur POST erlaubt.", vorAufruf: true });
    return;
  }

  // NEU (Sicherheit, siehe ausfuehrlichen Kommentar in api/lib/rate-limit.js): dieser Endpunkt hat
  // KEINE Authentifizierung -- IP-basierte Rate-Limitierung als erste, pragmatische Absicherung vor
  // dem Launch. 40/Stunde deckt eine einzelne echte Nutzerin grosszuegig ab (Figur + 3
  // Zusatzansichten + mehrere Szenen samt "Nochmal zaubern"/Stift-Korrekturen + Verify-Aufrufe),
  // begrenzt aber, wie oft eine EINZELNE Quelle unser FAL_KEY-Guthaben pro Stunde verbrauchen kann.
  if (!(await checkRateLimit(req, res, { keyPrefix: "falproxy", limit: 40, windowSeconds: 3600 }))) return;
  // NEU (Auftrag 3 Teil 0, 18.10.2026): zusaetzlich zur IP-Grenze muss der Aufruf eine dem Server
  // bekannte Sitzung (body.sessionId) oder einen bekannten Job (body.jobId) nennen -- sonst 403.
  // Alle Produkt-Aufrufer (pipeline.js generateImage()/verifyImage()) schicken die sessionId mit.
  if (!(await sitzungErforderlich(req, res))) return;
  // NEU (23.09.2026): Tagesdeckel, siehe kosten-deckel.js. Gebucht wird nicht hier, sondern beim
  // tatsaechlichen Aufruf weiter unten -- hier steht nur das Tor.
  if (!(await deckelErlaubt(req, res, "stift"))) return;

  const FAL_KEY = process.env.FAL_KEY;
  if (!FAL_KEY) {
    res.status(500).json({ error: "Server-Fehler: FAL_KEY ist im Vercel-Projekt nicht gesetzt.", vorAufruf: true });
    return;
  }

  const body = req.body || {};

  // EXPERIMENTAL (Verify-Retry-Minimalversion, Cowork-Chat "Wie aufwendig wäre das umzusetzen?"):
  // zweiter, komplett eigenständiger Modus für Vision-QA-Checks (z.B. "sind alle 4 benannten
  // Charaktere vorhanden? hat irgendeine Figur einen sichtbaren Mund?"). Läuft über denselben FAL_KEY
  // wie der Rest dieser Datei, aber über einen anderen fal.ai-Endpoint (openrouter/router/vision,
  // Gemini 2.5 Flash als Vision-Language-Model) statt eines Bildgenerierungs-Endpoints – kein neuer
  // Secret/Provider nötig. Kein Teil des regulären Produktpfads (der Client setzt body.mode nie auf
  // "verify") – nur für composeSceneImage()'s internen Kandidaten-Auswahlschritt in v2.html. Early
  // Return VOR den unten folgenden prompt/imageUrl-Validierungen, weil dieser Modus ein komplett
  // anderes Request-Format hat (image_urls + Frage statt prompt + evtl. imageUrl).
  if (body.mode === "verify") {
    const isImageRefV = (v) => typeof v === "string" && (/^https?:\/\//.test(v) || /^data:image\/[a-zA-Z0-9.+-]+;base64,/.test(v));
    const verifyImageUrls = (Array.isArray(body.imageUrls) ? body.imageUrls : []).filter(isImageRefV).slice(0, 14);
    const verifyPrompt = String(body.verifyPrompt || "").trim();
    // NEU (Auftrag 3 Teil 4, 18.10.2026): FOTO ERST NACH AUFLADEN. Der einzige Produkt-Aufrufer, der
    // hier ein data:-Bild schickt, ist die Foto-Beschreibung (describePhotoTraits() in pipeline.js,
    // body.zweck === "foto") -- alle anderen Pruefungen arbeiten mit fal.media-URLs. Ohne bezahlten
    // Zustand (free-tier.js fotoErlaubt(), Test-Schalter TEST_BEZAHLT_SESSION_IDS) wird abgelehnt,
    // BEVOR das Foto irgendwohin geht.
    const istFotoPfad = body.zweck === "foto" || verifyImageUrls.some((u) => /^data:/.test(u));
    if (istFotoPfad && !(await fotoErlaubt(body.sessionId))) {
      res.status(403).json({ error: FOTO_GESPERRT_TEXT, vorAufruf: true, fotoGesperrt: true });
      return;
    }
    if (!verifyImageUrls.length || !verifyPrompt) {
      res.status(400).json({ error: "Verify: imageUrls und verifyPrompt erforderlich.", vorAufruf: true });
      return;
    }
    // EXPERIMENTAL (Live-Test: gemini-2.5-flash liefert bei identischem Bild/Prompt/temperature:0
    // widersprüchliche Ergebnisse zwischen zwei Aufrufen bei feinen Details wie einem "ganz leichten
    // Strich und Punkt" als Mund – Vermutung: Detailverlust beim internen Downscaling eines 4K-Bilds
    // bei diesem kleineren Modell). Optionaler Pass-Through auf ein stärkeres Vision-Modell zum
    // Vergleich, NUR für gezielte manuelle Testaufrufe (Client setzt body.verifyModel nie im
    // regulären Produktpfad) – nur bekannte, per Whitelist erlaubte Modell-IDs, damit hier keine
    // beliebigen/kaputten Modellnamen an fal.ai durchgereicht werden.
    // Live-Vergleichstest (dieselben 2 Wintercamp-Kandidaten, identischer Prompt, 3 Modelle):
    // gemini-2.5-flash war nicht deterministisch (ein Aufruf "alles ok", der nächste "alles Verstoß"
    // am selben Bild). claude-sonnet-4.5 schreibt eine so lange Begründung vor der JSON-Antwort, dass
    // sie trotz max_tokens 1200 teils mitten im JSON abgeschnitten wurde. gemini-2.5-pro war beidfach
    // konsistent, knapp genug für das Tokenbudget UND hat den vom Nutzer visuell bestätigten
    // Mund-Verstoß korrekt erkannt (mouths_ok: false bei beiden Kandidaten) – daher jetzt neuer Default.
    // FIX 20.12.2026: gemini-2.5-* gibt es bei OpenRouter nicht mehr -- Default aus fal-queue.js (VERIFY_LLM).
    const ALLOWED_VERIFY_MODELS = [VERIFY_LLM, "google/gemini-3-flash-preview", "anthropic/claude-sonnet-4.6"];
    const verifyModel = ALLOWED_VERIFY_MODELS.includes(body.verifyModel) ? body.verifyModel : VERIFY_LLM;
    try {
      const resp = await fetchFalWithRetry("https://fal.run/openrouter/router/vision", {
        method: "POST",
        headers: { Authorization: "Key " + FAL_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({
          image_urls: verifyImageUrls,
          prompt: verifyPrompt,
          // Nutzer-Feedback Runde 1 (Live-Test Wintercamp-Szene): erste Version dieses system_prompt
          // ("only answer the question, no additional information") hat das Modell offenbar dazu
          // gebracht, oberflächlich/optimistisch zu urteilen ("mouths_ok: true" bei einem Bild, das
          // bei genauerem Hinsehen sichtbare Münder, Nasen und Ohren hatte). Jetzt ausdrücklich zum
          // sorgfältigen Durchsuchen des GESAMTEN Bilds aufgefordert, inkl. kleiner Hintergrundfiguren
          // – kurze Begründung vor der JSON-Antwort ist jetzt erlaubt (parseVerifyResult in v2.html
          // extrahiert ohnehin nur den ersten {...}-Block, egal was davor/danach steht), weil das
          // Modell beim "erst hinschauen, dann urteilen" nachweislich gründlicher prüft als bei einer
          // reinen Direktantwort ohne jede Zwischenüberlegung.
          // Bugfix Runde 2 (Live-Test): bei max_tokens 600 hat das Modell bei einer dicht bevölkerten
          // Szene eine so lange Begründung geschrieben (eine Zeile PRO Figur), dass die Antwort MITTEN
          // im JSON abgeschnitten wurde – parseVerifyResult fand dadurch gar kein gültiges {...} mehr
          // und hat den Kandidaten fälschlich komplett als "false" gewertet, obwohl die (abgeschnittene)
          // Begründung "heroes_ok: alle vorhanden" sagte. Jetzt: Begründung ausdrücklich auf STICHWORTE
          // beschränkt (nicht eine volle Zeile pro Figur) UND großzügigerer Tokenrahmen als Sicherheitsnetz.
          system_prompt: "You are a meticulous visual QA checker for a children's illustration style guide. Carefully scan the ENTIRE image before answering - every single character, including small or partially visible background figures, not just the most prominent ones in the foreground. You may add reasoning before the JSON, but keep it to brief keywords or short phrases only, not a full sentence per character - the JSON object itself must always fit within your response and be the very last thing in your answer, with no markdown formatting.",
          model: verifyModel,
          // temperature 0: für einen Ja/Nein-Check soll dasselbe Bild bei jedem Aufruf dieselbe
          // Antwort liefern (deterministisch), nicht kreativ variieren.
          temperature: 0,
          // reasoning: true + höheres max_tokens, damit das Modell vor der JSON-Antwort tatsächlich
          // Platz hat, das Bild systematisch durchzugehen (siehe system_prompt oben), statt sofort zu
          // antworten. max_tokens von 600 auf 1200 erhöht (siehe Bugfix-Kommentar oben) – auch bei
          // ausführlicherer Begründung bleibt so garantiert Platz für das abschließende JSON.
          reasoning: true,
          max_tokens: VERIFY_MAX_TOKENS,
        }),
      });
      if (!resp.ok) {
        const txt = await resp.text().catch(() => "");
        await sendFalError(res, resp.status, txt, "verify");
        return;
      }
      const data = await resp.json();
      await deckelBuchen("verify", 1);
      res.status(200).json({ output: (data && data.output) || "" });
    } catch (e) {
      sendConnectionError(res, e, "verify");
    }
    return;
  }

  // EXPERIMENTAL (Stilbruch-Untersuchung 16.09.2026, Lösungsweg (a): "Szene weiter mit
  // nano-banana-pro komponieren, danach ein Stil-Durchgang mit dem Flux-wmlstil-LoRA (Bild-zu-Bild,
  // mittlere Stärke)"). Dritter, eigenständiger Modus: nimmt ein bereits fertig komponiertes
  // Szenenbild (imageUrl) und schickt es durch fal-ai/flux-lora/image-to-image MIT unserem
  // wmlstil-LoRA, um den trainierten Stil über die von nano-banana-pro/edit gelieferte, stilistisch
  // abweichende Komposition zu legen. strength (fal.ai-Doku: 0.0=Original bleibt, 1.0=komplett neu)
  // per body.strength einstellbar, Default 0.5 ("mittlere Stärke", wie vom Nutzer selbst
  // vorgeschlagen) – bewusst NICHT höher, weil eine zu hohe strength bei einem Bild-zu-Bild-Schritt
  // ohne jedes Referenzbild der Charaktere deren Wiedererkennbarkeit zerstören könnte (das exakt
  // gegenteilige Risiko von Lösungsweg (b)). Kein Teil des regulären Produktpfads (der Client setzt
  // body.mode nie auf "style_pass") – nur für den hier laufenden, gezielten Vergleichstest.
  if (body.mode === "style_pass") {
    const isImageRefS = (v) => typeof v === "string" && (/^https?:\/\//.test(v) || /^data:image\/[a-zA-Z0-9.+-]+;base64,/.test(v));
    const sourceUrl = isImageRefS(body.imageUrl) ? body.imageUrl : undefined;
    const stylePrompt = String(body.prompt || "").trim();
    const strength = Number.isFinite(body.strength) ? Math.min(1, Math.max(0, body.strength)) : 0.5;
    if (!sourceUrl || !stylePrompt) {
      res.status(400).json({ error: "style_pass: imageUrl und prompt erforderlich.", vorAufruf: true });
      return;
    }
    try {
      const resp = await fetchFalWithRetry("https://fal.run/fal-ai/flux-lora/image-to-image", {
        method: "POST",
        // Aufbewahrungsdauer der erzeugten Datei, siehe MEDIA_TTL_SECONDS in _lib/fal-queue.js.
        headers: Object.assign({ Authorization: "Key " + FAL_KEY, "Content-Type": "application/json" }, mediaLifecycleHeaders()),
        body: JSON.stringify({
          prompt: stylePrompt,
          image_url: sourceUrl,
          strength,
          loras: [{ path: (typeof body.testLoraUrl === "string" && /^https:\/\/[a-z0-9.-]*fal\.media\//.test(body.testLoraUrl)) ? body.testLoraUrl : LORA_URL, scale: 1 }],
          num_inference_steps: 46,
          guidance_scale: 5,
          num_images: 1,
          enable_safety_checker: true,
          output_format: "png",
        }),
      });
      if (!resp.ok) {
        const txt = await resp.text().catch(() => "");
        await sendFalError(res, resp.status, txt, "style_pass");
        return;
      }
      const data = await resp.json();
      const url = data && data.images && data.images[0] && data.images[0].url;
      if (!url) {
        res.status(502).json({ error: "fal.ai hat kein Bild geliefert." });
        return;
      }
      res.status(200).json({ url, seed: typeof data.seed === "number" ? data.seed : undefined });
    } catch (e) {
      sendConnectionError(res, e, "style_pass");
    }
    return;
  }

  const prompt = String(body.prompt || "").trim();
  const kind = body.kind === "scene" ? "scene" : "char";
  // Seed: wird vom Client mitgegeben, um bei Neu-Generierungen ("Nochmal zaubern") reproduzierbar
  // zu bleiben.
  const seed = Number.isFinite(body.seed) ? Math.trunc(body.seed) : undefined;
  // imageUrl: wenn gesetzt, läuft die Anfrage über fal-ai/nano-banana-2/edit statt Text-zu-Bild.
  // Getestet wurde vorher fal-ai/flux-kontext-lora mit unserem Stil-LoRA – das lieferte live beim
  // Nutzertest sehr unzuverlässige Ergebnisse (komplett andere Proportionen/Personen statt nur der
  // gewünschten Detail-Änderung), vermutlich weil unser LoRA nie für dieses Editier-Modell trainiert
  // wurde. Nano Banana 2 (Google, Gemini 3.1 Flash Image) braucht kein LoRA: Stilkonsistenz kommt
  // stattdessen über mitgeschickte Referenzbilder (das aktuelle Bild + optional ein bereits
  // akzeptiertes Bild aus dem selben Buch), Bildidentität/Komposition über das aktuelle Bild als
  // Ausgangspunkt. "prompt" ist in diesem Fall die kurze Editier-Anweisung, nicht die volle
  // Bildbeschreibung.
  // Akzeptiert entweder eine normale https-URL (bereits generiertes Bild aus dem Buch) ODER eine
  // data:image/…-Base64-URI (frisch hochgeladenes Foto aus der Foto-Upload-Option, client-seitig
  // bereits verkleinert – siehe resizeImageToDataUri im Frontend).
  const isImageRef = (v) => typeof v === "string" && (/^https?:\/\//.test(v) || /^data:image\/[a-zA-Z0-9.+-]+;base64,/.test(v));
  const imageUrl = isImageRef(body.imageUrl) ? body.imageUrl : undefined;
  // P0.4 (Arbeitsauftrag v1.1, Abschnitt 8, auf Szenen-EDITS skaliert): statt nur EINES beliebigen
  // "irgendein akzeptiertes Buchbild"-Stilankers akzeptieren wir jetzt ein ganzes Array typisierter
  // Referenzbilder (z.B. die aktuellen Bilder ALLER Charaktere als CHARACTER_FRONT-Referenz, damit sie
  // bei einer Szenen-Änderung wiedererkennbar bleiben). styleRefUrl (Singular) bleibt als Fallback für
  // Altaufrufe/den Charakter-Edit-Pfad erhalten. Obergrenze 8: fal-ai/nano-banana-2/edit erlaubt bis zu
  // 14 image_urls insgesamt (inkl. imageUrl selbst), 8 zusätzliche Referenzen sind großzügig genug.
  const styleRefUrls = (Array.isArray(body.styleRefUrls) ? body.styleRefUrls : (body.styleRefUrl ? [body.styleRefUrl] : []))
    .filter(isImageRef)
    .slice(0, 13);
  // EXPERIMENTAL (P0.5: Multi-View-Machbarkeitstest, siehe Planungsdokument Abschnitt 6): erlaubt
  // testweise eine Generierung OHNE unser LoRA und OHNE Referenzbild, direkt über die reine
  // Nano-Banana-2-Text-zu-Bild-Variante (fal-ai/nano-banana-2, kein "/edit"). Diente dazu zu prüfen,
  // ob ein Modell ohne die auf Frontalbilder trainierte LoRA-Verzerrung Seiten-/Dreiviertelansichten
  // zuverlässiger umsetzt. Kein Teil des regulären Produktpfads (der Client setzt body.model nie),
  // nur für gezielte manuelle Testaufrufe. Ergebnis siehe Projektnotizen: brachte ebenfalls keine
  // verlässliche Konsistenz zum Referenzcharakter, da hier gar kein Referenzbild mitgegeben wird.
  const useRawNanoBanana = body.model === "nano_banana_raw" && !imageUrl;
  // EXPERIMENTAL (P0.5, Fortsetzung): erlaubt testweise, ein ANDERES LoRA als das Produktiv-LoRA zu
  // verwenden (z.B. das testweise auf prozeduralen Seiten-/3-4-Ansicht-Bildern trainierte LoRA aus
  // fal-ai/flux-lora-fast-training), OHNE LORA_URL fest zu überschreiben. Nur eine fal.media-URL wird
  // akzeptiert; kein Teil des regulären Produktpfads (Client setzt body.testLoraUrl nie).
  const testLoraUrl = typeof body.testLoraUrl === "string" && /^https:\/\/[a-z0-9.-]*fal\.media\//.test(body.testLoraUrl)
    ? body.testLoraUrl
    : undefined;
  // EXPERIMENTAL (Website-Header-Illustration, Cowork-Chat "wide horizontal illustration for a
  // website header"): optionaler image_size-Override, NUR für den Text-zu-Bild-Pfad (flux-lora, kein
  // imageUrl gesetzt). Das bisherige image_size war für diesen Pfad fest auf 1024x576 (kind:"scene")
  // bzw. 768x1024 (kind:"char") codiert – zu schmal für ein echtes Panorama-Bannerformat. Kein Teil
  // des regulären Produktpfads (der Client setzt body.imageWidth/body.imageHeight nie) – nur für
  // gezielte manuelle Testaufrufe über generateImage(..., extra). Werte auf ein sinnvolles Fenster
  // begrenzt und auf Vielfache von 64 gerundet (übliche Anforderung von Diffusionsmodellen wie FLUX),
  // damit hier keine beliebigen/kaputten Maße an fal.ai durchgereicht werden. Ohne diese Felder bleibt
  // das bisherige Verhalten unverändert.
  // Cap-Erhöhung (Live-Test): 1600 angefragt lieferte nur 1536x608 zurück (fal.ai/FLUX scheint intern
  // auf ~1536px längste Kante zu deckeln) – Cap probehalber auf 2200 angehoben, um zu prüfen, ob ein
  // höherer Anfragewert tatsächlich mehr Breite bringt oder ob 1536 die harte fal.ai-Grenze ist.
  const clampImageDim = (v) => {
    const n = Math.trunc(Number(v));
    if (!Number.isFinite(n)) return undefined;
    const clamped = Math.min(2200, Math.max(256, n));
    return clamped - (clamped % 64);
  };
  const testImageWidth = !imageUrl ? clampImageDim(body.imageWidth) : undefined;
  const testImageHeight = !imageUrl ? clampImageDim(body.imageHeight) : undefined;
  // EXPERIMENTAL (Testlauf 16-Vignetten-Wimmelbild, 2K/21:9-Anfrage): optionaler Pass-Through für
  // resolution/aspect_ratio, NUR für den Bild-Edit-Pfad (imageUrl gesetzt). Kein Teil des regulären
  // Produktpfads (der Client setzt body.resolution/body.aspectRatio nie) – nur für gezielte manuelle
  // Testaufrufe über generateImage(..., extra). Ohne diese Felder bleibt das bisherige Verhalten
  // (1K, 3:4 char / 16:9 scene) unverändert.
  const ALLOWED_RESOLUTIONS = ["1K", "2K", "4K"];
  const testResolution = ALLOWED_RESOLUTIONS.includes(body.resolution) ? body.resolution : undefined;
  const testAspectRatio = typeof body.aspectRatio === "string" && /^[0-9]{1,2}:[0-9]{1,2}$/.test(body.aspectRatio)
    ? body.aspectRatio
    : undefined;
  // v3-Update (siehe wimmel-wizard-technische-spezifikation-final.md, Abschnitt 1+2): nano-banana-pro/edit
  // ist beim Mehrpersonen-Szenentest zuverlässiger als -2 und ist jetzt der STANDARD für den Szenen-
  // Edit-Pfad (kind === "scene", imageUrl gesetzt) — nicht mehr nur ein experimenteller Opt-in-Test.
  // Charakter-Generierung (kind === "char") bleibt bei nano-banana-2/edit (Spezifikation Abschnitt 1:
  // "nano-banana-2/edit ... für Szenen: nano-banana-pro/edit"). body.model bleibt als expliziter
  // Override erhalten, falls ein Test doch das jeweils andere Modell erzwingen soll.
  const useProModel = !!imageUrl && (kind === "scene" ? body.model !== "nano_banana_2" : body.model === "nano_banana_pro");

  if (!prompt) {
    res.status(400).json({ error: "Kein Prompt übergeben.", vorAufruf: true });
    return;
  }
  // War vorher 2000: beim ausgiebigen Kundentest (5 Charaktere + 1 Szene mit 15 Wimmel-Situationen,
  // 5 nutzereigene + 10 aus der Gag-Bibliothek) hat scenePrompt() bei so vielen Situationen locker
  // über 2000 Zeichen erzeugt (im Test: 2481) und wurde von diesem MVP-Missbrauchsschutz fälschlich
  // als "zu lang" abgelehnt (400-Fehler, sichtbar als extrem schnelle/leere "Generierung" statt eines
  // echten Fehlers). Das ist keine fal.ai-Grenze, sondern nur unsere eigene defensive Obergrenze –
  // damals auf 6000 angehoben.
  // WEITER ERHOEHT (Sammel-Runde 10.09.2026, Punkt B3: "Zeichen-Limit pruefen/erhoehen, bevor es bei
  // längeren Freitexten reißt"). Seit der 6000er-Grenze sind mehrere neue, potenziell lange
  // Freitext-Quellen dazugekommen, die alle in denselben Szenen-Prompt einfliessen: der echte
  // Mehrzug-Chat (C17, sendChatTurn()/sceneChat() -- ein laengeres Gespraech kann mehr und
  // ausfuehrlichere situations_en liefern als die kuratierte GAG_LIBRARY), die echte
  // Audio-Transkription (C18 -- eine mehrminuetige vorgelesene Gute-Nacht-Geschichte transkribiert
  // zu einem entsprechend langen Text) und jetzt (Punkt A3) auch fal.ai's eigene Bildbeschreibung
  // pro Foto-Charakter. Keines dieser Freitextfelder hat ein hartes Zeichenlimit im Frontend (siehe
  // z.B. das charNote-Textarea/scene-chat-input in charakter.js/szene.js) -- 5 Charaktere mit
  // jeweils einer laengeren, echten Notiz PLUS 15 laengere, chat-generierte Vignetten koennten den
  // alten 6000er-Deckel in einem realistischen (nicht nur missbraeuchlichen) Fall erreichen oder
  // ueberschreiten. Auf 16000 angehoben -- immer noch eine bewusst endliche Obergrenze (echter
  // Missbrauchsschutz gegen z.B. ein absichtlich zehntausende Zeichen langes charNote bleibt
  // bestehen), aber mit deutlich mehr Sicherheitsabstand zum realistischen Wimmelbuch-Normalfall.
  // GEAENDERT (25.09.2026): die Zahl steht jetzt EINMAL, in api/_lib/grenzen.js -- sie war hier
  // seit dem 10.09. bei 16.000 stehen geblieben, waehrend scene-job-start.js am 22.09. auf 30.000
  // ging. Volle Begruendung dort.
  // Die Antwort sagt jetzt AUSDRUECKLICH, dass der bezahlte Dienst noch gar nicht gerufen wurde
  // (vorAufruf -- das Feld heisst bewusst nicht "vorFal", es gilt auch fuer Anthropic und OpenAI)
  // und nennt
  // Grenze und tatsaechliche Laenge. Ohne diese Felder muss ein Aufrufer raten, ob ein
  // gescheiterter Aufruf Geld gekostet hat -- und Raten ist genau das, was hier nirgends passieren
  // soll.
  if (prompt.length > MAX_PROMPT_ZEICHEN) {
    res.status(400).json({ error: "Prompt zu lang.", vorAufruf: true, grenze: MAX_PROMPT_ZEICHEN, laenge: prompt.length });
    return;
  }
  // Defensive Obergrenze: ein verkleinertes Foto (max. 1024px, JPEG q0.85) landet i.d.R. deutlich
  // darunter; das verhindert nur missbräuchlich riesige Payloads.
  if (imageUrl && imageUrl.startsWith("data:") && imageUrl.length > 4_000_000) {
    res.status(400).json({ error: "Foto ist zu groß.", vorAufruf: true });
    return;
  }
  // Einfache Missbrauchsbremse fürs MVP, ersetzt keine echte Nutzer-Authentifizierung/Rate-Limitierung.
  // Gilt nur für die Text-zu-Bild-Erstgenerierung (flux-lora braucht das Trigger-Wort); die
  // Editier-Anweisungen an Nano Banana 2 enthalten es bewusst nicht.
  if (!imageUrl && !prompt.startsWith("wmlstil")) {
    res.status(400).json({ error: "Prompt-Format ungültig.", vorAufruf: true });
    return;
  }

  const falBody = imageUrl
    ? {
        prompt,
        image_urls: [imageUrl, ...styleRefUrls],
        // GEAENDERT (Sammel-Runde 15.09.2026, Szenen-Qualitäts-Auftrag Punkt 3, "Seitenverhältnis-
        // Mismatch"): vorher 21:9 (2,33:1). Druck-Endformat ist 296×148mm = 2:1 -- nano-banana-pro/
        // edit unterstuetzt laut fal.ai-Doku kein exaktes 2:1 (Enum: auto, 21:9, 16:9, 3:2, 4:3, 5:4,
        // 1:1, 4:5, 3:4, 2:3, 9:16). 16:9 (1,78:1) liegt naeher an 2:1 als 21:9 UND der noetige
        // spaetere Beschnitt auf 2:1 passiert bei 16:9 oben/unten (~11,1% der Hoehe), bei 21:9 waere
        // es seitlich (~14,3% der Breite) -- seitlich beschneiden haette genau die sorgfaeltig
        // komponierten Vordergrund-Vignetten gefaehrdet. Siehe auch SAFE_MARGIN_RULE in pipeline.js
        // (Kompositions-Regel, die die aeusseren oberen/unteren ~6% bewusst unkritisch haelt). Der
        // eigentliche Pixel-Beschnitt 16:9->2:1 ist NICHT Teil dieser Aenderung, siehe offener Punkt.
        // GEAENDERT (Auftrag 3 Teil 3, 18.10.2026): Szenen 3:2 und Aufloesung per Schalter, beides
        // aus api/_lib/format.js -- identisch zu scene-job-engine.js (eine Stelle).
        aspect_ratio: testAspectRatio || (kind === "char" ? "3:4" : format.SZENE_ASPECT_RATIO),
        resolution: testResolution || (kind === "char" ? "1K" : format.szenenAufloesung()),
        // GEAENDERT (17.09.2026, D4): fuer SZENEN jetzt JPEG statt PNG -- volle Begruendung samt
        // Gegenargument siehe api/_lib/scene-job-engine.js bei output_format. Dieser Pfad erzeugt
        // die Szenen-Bearbeitungen des Stift-Werkzeugs, also ebenfalls Druckbilder in 4K.
        // Charakterbilder bleiben PNG: sie sind mit 1K klein, das Groessenproblem betrifft sie
        // nicht, und sie dienen als REFERENZBILDER fuer jede Szenengenerierung -- dort sind
        // moeglichst saubere Konturen wichtiger als ein paar gesparte Megabyte.
        output_format: kind === "char" ? "png" : "jpeg",
        num_images: 1,
        ...(seed !== undefined ? { seed } : {}),
      }
    : {
        prompt,
        loras: [{ path: testLoraUrl || LORA_URL, scale: 1 }],
        num_inference_steps: kind === "char" ? 42 : 46,
        guidance_scale: 5,
        num_images: 1,
        enable_safety_checker: true,
        // PNG statt JPEG: verlustfrei, wichtig für die dünnen schwarzen Outlines im Stil (JPEG-Kompression macht sie weich/unscharf).
        output_format: "png",
        image_size: kind === "char"
          ? { width: 768, height: 1024 }
          : (testImageWidth && testImageHeight ? { width: testImageWidth, height: testImageHeight } : { width: 1152, height: 768 }), // 3:2 (Auftrag 3 Teil 3)
        ...(seed !== undefined ? { seed } : {}),
      };
  const falEndpoint = imageUrl
    ? (useProModel ? "https://fal.run/fal-ai/nano-banana-pro/edit" : "https://fal.run/fal-ai/nano-banana-2/edit")
    : "https://fal.run/fal-ai/flux-lora";

  try {
    const resp = await fetchFalWithRetry(falEndpoint, {
      method: "POST",
      // Aufbewahrungsdauer der erzeugten Datei, siehe MEDIA_TTL_SECONDS in _lib/fal-queue.js.
      headers: Object.assign({ Authorization: "Key " + FAL_KEY, "Content-Type": "application/json" }, mediaLifecycleHeaders()),
      body: JSON.stringify(falBody),
    });

    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      await sendFalError(res, resp.status, txt, "generate(" + (imageUrl ? "edit" : "text-to-image") + ")");
      return;
    }

    const data = await resp.json();
    const url = data && data.images && data.images[0] && data.images[0].url;
    if (!url) {
      res.status(502).json({ error: "fal.ai hat kein Bild geliefert." });
      return;
    }
    // NEU (23.09.2026, Kosten-Notbremse): gebucht wird NACH einem gelieferten Bild -- ein
    // gescheiterter Aufruf kostet nichts. Die Art richtet sich nach dem tatsaechlich benutzten
    // Endpunkt, nicht nach dem kind-Feld des Clients: Ein Client soll die Buchung nicht durch eine
    // falsche Angabe verbilligen koennen.
    await deckelBuchen(imageUrl ? (useProModel ? "stift" : "charedit") : "figur", 1);
    // NEU (Sammel-Runde 10.09.2026, Punkt A3: "charInSceneFromChips()-Aufruf im Foto-Pfad mit den
    // tatsaechlichen Merkmalen befuellen statt leer"). Der Foto-Pfad hat keine Chip-/Notiz-UI (siehe
    // charakter.js buildFotoPanel()) -- es gibt dort schlicht keine vom Menschen eingegebenen
    // Merkmale, die wir "befuellen" koennten, ohne sie zu ERRATEN (genau das hatte der urspruengliche
    // Code-Kommentar an dieser Stelle bewusst vermeiden wollen). fal.ai liefert bei image_urls-Edit-
    // Aufrufen (Nano Banana 2/Pro) aber bereits ein eigenes "description"-Feld mit: eine kurze
    // englische Beschreibung dessen, was das Modell TATSAECHLICH gezeichnet hat (nicht von uns
    // geraten, sondern vom selben Modell, das auch das Bild erzeugt hat) -- bisher wurde dieses Feld
    // hier einfach verworfen. Jetzt durchgereicht, damit der Foto-Pfad (siehe pipeline.js
    // generateImage()/charakter.js generateCharacterImageFromPhoto()) daraus einen echten,
    // bild-basierten sceneDescription-Zusatz bauen kann statt eines leeren Strings. Leerer String,
    // wenn fal.ai kein description liefert (z.B. beim Text-zu-Bild-Pfad) -- kein Fehlerfall.
    res.status(200).json({ url, seed: typeof data.seed === "number" ? data.seed : seed, description: typeof data.description === "string" ? data.description : "" });
  } catch (e) {
    sendConnectionError(res, e, "generate(" + (imageUrl ? "edit" : "text-to-image") + ")");
  }
};
