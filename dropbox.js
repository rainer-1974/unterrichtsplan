/* Unterrichtsplan – einziger Zugriff auf Dropbox. Aufgerufen werden nur:
   - oauth2/authorize + oauth2/token   Anmeldung mit PKCE, ohne Geheimnis
   - 2/files/download                  Plandatei lesen (liefert die rev mit)
   - 2/files/get_metadata              rev nachlesen, falls der Browser den Antwortkopf verbirgt
   - 2/files/upload                    Plandatei schreiben, nur mit der zuletzt gelesenen rev
   - 2/auth/token/revoke               Anmeldung beim Abmelden widerrufen
   Die Dropbox-App hat nur Zugriff auf ihren App-Ordner (/Apps/Unterrichtsplan/). Pfade sind
   relativ zu diesem Ordner. */
(function (global) {
  "use strict";

  const SPEICHER = "unterrichtsplan.dropbox";
  const DATEI = "/unterrichtsplan.json";
  // App key der Dropbox-App „Unterrichtsplan“ (öffentlich, steht ohnehin in jeder Anmeldeadresse).
  // In den Einstellungen lässt er sich überschreiben.
  const STANDARD_APP_KEY = "hyhupflxeyn6tnz";

  class KonfliktFehler extends Error {}
  class NetzFehler extends Error {}

  function lade() {
    try { return JSON.parse(localStorage.getItem(SPEICHER)) || {}; } catch (e) { return {}; }
  }
  function speichere(z) {
    try { localStorage.setItem(SPEICHER, JSON.stringify(z)); } catch (e) { /* privater Modus */ }
  }

  function base64url(bytes) {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function pkcePaar() {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return { verifier, challenge: base64url(new Uint8Array(hash)) };
  }

  async function netz(url, optionen) {
    try {
      return await fetch(url, optionen);
    } catch (e) {
      throw new NetzFehler("Keine Verbindung zu Dropbox.");
    }
  }

  /* Schritt 1: Anmeldeadresse erzeugen. Ohne redirect_uri zeigt Dropbox nach der Zustimmung
     einen Code an, den man in die App einfügt – zuverlässig auch als Home-Bildschirm-App. */
  async function anmeldeAdresse(appKey) {
    const p = await pkcePaar();
    const z = lade();
    z.appKey = appKey;
    z.verifier = p.verifier;
    speichere(z);
    const q = new URLSearchParams({
      client_id: appKey,
      response_type: "code",
      code_challenge: p.challenge,
      code_challenge_method: "S256",
      token_access_type: "offline",
    });
    return "https://www.dropbox.com/oauth2/authorize?" + q.toString();
  }

  async function tokenAnfrage(params) {
    const r = await netz("https://api.dropboxapi.com/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error_description || j.error || "Anmeldung fehlgeschlagen (" + r.status + ")");
    return j;
  }

  // Schritt 2: angezeigten Code gegen ein dauerhaftes Refresh-Token tauschen.
  async function codeEinloesen(code) {
    const z = lade();
    if (!z.appKey || !z.verifier) throw new Error("Bitte zuerst Schritt 1 ausführen.");
    const j = await tokenAnfrage({
      code: code.trim(),
      grant_type: "authorization_code",
      client_id: z.appKey,
      code_verifier: z.verifier,
    });
    speichere({
      appKey: z.appKey,
      refresh: j.refresh_token,
      access: j.access_token,
      ablauf: Date.now() + (j.expires_in - 60) * 1000,
    });
  }

  function istVerbunden() {
    return !!lade().refresh;
  }

  async function accessToken() {
    const z = lade();
    if (!z.refresh) throw new Error("Nicht mit Dropbox verbunden.");
    if (z.access && z.ablauf > Date.now()) return z.access;
    const j = await tokenAnfrage({ grant_type: "refresh_token", refresh_token: z.refresh, client_id: z.appKey });
    z.access = j.access_token;
    z.ablauf = Date.now() + (j.expires_in - 60) * 1000;
    speichere(z);
    return z.access;
  }

  // HTTP-Header dürfen nur ASCII enthalten; Dropbox verlangt \uXXXX für Zeichen außerhalb davon.
  function headerJson(obj) {
    return JSON.stringify(obj).replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  }

  async function fehlerAus(r, was) {
    const t = await r.text().catch(() => "");
    if (r.status === 401) return new Error("Dropbox-Anmeldung abgelaufen oder widerrufen – bitte in den Einstellungen neu verbinden.");
    if (r.status === 409 && t.includes("conflict")) return new KonfliktFehler("Die Plandatei wurde inzwischen an anderer Stelle geändert.");
    if (r.status === 429 || r.status >= 500) return new NetzFehler("Dropbox ist gerade nicht erreichbar (" + r.status + ").");
    return new Error(was + " fehlgeschlagen (" + r.status + ").");
  }

  async function revNachlesen(token) {
    const r = await netz("https://api.dropboxapi.com/2/files/get_metadata", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ path: DATEI }),
    });
    if (!r.ok) throw await fehlerAus(r, "Lesen");
    return (await r.json()).rev;
  }

  /* Liest die Plandatei. Rückgabe {text, rev, geaendert} oder null, wenn es sie noch nicht gibt. */
  async function ladeDaten() {
    const token = await accessToken();
    const r = await netz("https://content.dropboxapi.com/2/files/download", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Dropbox-API-Arg": headerJson({ path: DATEI }) },
    });
    if (r.status === 409) {
      const t = await r.text().catch(() => "");
      if (t.includes("not_found")) return null;
      throw new Error("Lesen fehlgeschlagen (409).");
    }
    if (!r.ok) throw await fehlerAus(r, "Lesen");
    let meta = {};
    try { meta = JSON.parse(r.headers.get("Dropbox-API-Result")) || {}; } catch (e) { /* Kopf nicht freigegeben */ }
    const text = await r.text();
    const rev = meta.rev || (await revNachlesen(token));
    return { text, rev, geaendert: meta.server_modified || null };
  }

  /* Schreibt die Plandatei. Mit rev nur, wenn die Datei seither unverändert ist (sonst
     KonfliktFehler); ohne rev nur, wenn es sie noch nicht gibt. Rückgabe: neue rev. */
  async function speichereDaten(text, rev) {
    const token = await accessToken();
    const modus = rev ? { ".tag": "update", update: rev } : { ".tag": "add" };
    const r = await netz("https://content.dropboxapi.com/2/files/upload", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/octet-stream",
        "Dropbox-API-Arg": headerJson({ path: DATEI, mode: modus, autorename: false, mute: true }),
      },
      body: new TextEncoder().encode(text),
    });
    if (!r.ok) throw await fehlerAus(r, "Speichern");
    const j = await r.json();
    return { rev: j.rev, geaendert: j.server_modified || null };
  }

  async function abmelden() {
    const z = lade();
    try {
      if (z.refresh) {
        const token = await accessToken();
        await fetch("https://api.dropboxapi.com/2/auth/token/revoke", { method: "POST", headers: { Authorization: "Bearer " + token } });
      }
    } catch (e) { /* lokal trotzdem löschen */ }
    try { localStorage.removeItem(SPEICHER); } catch (e) { /* ignorieren */ }
  }

  function appKey() {
    return lade().appKey || STANDARD_APP_KEY;
  }

  global.UnterrichtDropbox = {
    anmeldeAdresse, codeEinloesen, istVerbunden, ladeDaten, speichereDaten, abmelden, appKey,
    KonfliktFehler, NetzFehler,
  };
})(window);
