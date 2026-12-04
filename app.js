/* Unterrichtsplan – Oberfläche. Zeigt den Wochenplan, nimmt Änderungen entgegen und gleicht
   die Plandatei mit Dropbox ab. Die Berechnung steckt in kern.js, der Netzzugriff in
   dropbox.js und ferien.js. */
(function () {
  "use strict";

  const K = window.UnterrichtKern;
  const DBX = window.UnterrichtDropbox;
  const FER = window.UnterrichtFerien;

  const SPEICHER_STAND = "unterrichtsplan.stand";
  const SPEICHER_GERAET = "unterrichtsplan.geraet";

  function lies(schluessel) {
    try { return JSON.parse(localStorage.getItem(schluessel)); } catch (e) { return null; }
  }
  function schreib(schluessel, wert) {
    try { localStorage.setItem(schluessel, JSON.stringify(wert)); } catch (e) { /* privater Modus */ }
  }
  function loesche(schluessel) {
    try { localStorage.removeItem(schluessel); } catch (e) { /* ignorieren */ }
  }

  function leererStand() {
    return { daten: null, rev: null, geladen: null, geaendert: null, ausstehend: false };
  }

  /* stand.daten     zuletzt bekannte Plandaten (auch offline sichtbar)
     stand.rev       Dropbox-Version, auf der diese Daten beruhen
     stand.ausstehend  lokale Änderungen, die noch nicht in Dropbox gespeichert sind */
  let stand = Object.assign(leererStand(), lies(SPEICHER_STAND) || {});
  if (stand.daten) {
    try { stand.daten = K.pruefeDaten(stand.daten); } catch (e) { stand = leererStand(); }
  }
  const geraet = Object.assign({ nurAnsehen: false }, lies(SPEICHER_GERAET) || {});
  let wocheIso = K.montag(K.heuteIso());
  let arbeitet = false;
  let nochmal = false;
  const ferienVersucht = new Set();

  const $ = (id) => document.getElementById(id);

  function el(tag, klasse, inhalt) {
    const e = document.createElement(tag);
    if (klasse) e.className = klasse;
    if (inhalt !== undefined && inhalt !== null) e.textContent = inhalt;
    return e;
  }

  function knopf(text, klasse, aktion) {
    const b = el("button", klasse, text);
    b.type = "button";
    b.addEventListener("click", aktion);
    return b;
  }

  function sichere() { schreib(SPEICHER_STAND, stand); }
  function nurAnsehen() { return !!geraet.nurAnsehen; }

  function datumZeit(isoText) {
    const d = new Date(isoText);
    if (isNaN(d)) return "";
    return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }) + ", " +
      d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  }

  function hell(hex) {
    const n = parseInt(hex.slice(1), 16);
    return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + ",0.17)";
  }

  function zeigeMeldung(t) {
    $("meldung").textContent = t || "";
    $("meldung").hidden = !t;
  }

  function zeigeFehler(id, t) {
    const p = $(id);
    p.textContent = t || "";
    p.hidden = !t;
  }

  /* ---------- Abgleich mit Dropbox ---------- */

  async function abgleichen() {
    if (!DBX.istVerbunden()) { zeichne(); return; }
    if (arbeitet) { nochmal = true; return; }
    arbeitet = true;
    $("neu-laden").classList.add("laedt");
    zeichneStand();
    try {
      do {
        nochmal = false;
        if (stand.ausstehend && !nurAnsehen()) await hochladen();
        else await herunterladen();
      } while (nochmal);
      zeigeMeldung("");
    } catch (e) {
      if (e instanceof DBX.NetzFehler) {
        zeigeMeldung(stand.ausstehend
          ? "Keine Verbindung. Die letzte Änderung ist nur auf diesem Gerät gespeichert und wird nach Dropbox übertragen, sobald wieder Netz da ist."
          : (stand.daten ? "Keine Verbindung – angezeigt wird der zuletzt geladene Stand." : e.message));
      } else {
        zeigeMeldung(e.message);
      }
    } finally {
      arbeitet = false;
      $("neu-laden").classList.remove("laedt");
      zeichne();
    }
    pruefeSchulfrei();
  }

  async function herunterladen() {
    const r = await DBX.ladeDaten();
    if (stand.ausstehend && !nurAnsehen()) { nochmal = true; return; } // inzwischen geändert
    if (!r) {
      if (nurAnsehen()) throw new Error("In Dropbox gibt es noch keinen Plan. Er entsteht, sobald auf dem Hauptgerät der erste Eintrag gespeichert ist.");
      stand.daten = stand.daten || K.leer();
      stand.rev = null;
      stand.ausstehend = true;
      nochmal = true;
      return;
    }
    let d;
    try { d = K.pruefeDaten(JSON.parse(r.text)); } catch (e) {
      throw new Error("Die Plandatei in Dropbox ist nicht lesbar: " + e.message + " Frühere Stände liefert der Versionsverlauf von Dropbox.");
    }
    if (nurAnsehen() && stand.daten) d.schulfrei = K.vereinigeSchulfrei(d.schulfrei, stand.daten.schulfrei);
    stand = { daten: d, rev: r.rev, geaendert: r.geaendert, geladen: new Date().toISOString(), ausstehend: false };
    sichere();
  }

  async function hochladen() {
    const gesendet = stand.daten;
    const ersteDatei = !stand.rev;
    try {
      const r = await DBX.speichereDaten(JSON.stringify(gesendet, null, 1), stand.rev);
      stand.rev = r.rev;
      stand.geaendert = r.geaendert;
      stand.geladen = new Date().toISOString();
      if (stand.daten === gesendet) stand.ausstehend = false;
      else nochmal = true;
      sichere();
    } catch (e) {
      if (!(e instanceof DBX.KonfliktFehler)) throw e;
      stand.ausstehend = false;
      await herunterladen();
      throw new Error(ersteDatei
        ? "In Dropbox gab es schon einen Plan. Er wurde übernommen; was vorher nur auf diesem Gerät stand, ist verworfen."
        : "Der Plan in Dropbox war neuer als der auf diesem Gerät und wurde neu geladen. Die letzte Änderung ist dabei verloren gegangen – bitte noch einmal eintragen.");
    }
  }

  /* Übernimmt eine Änderung: fn bekommt die aktuellen Daten und gibt neue zurück (oder wirft). */
  function aendere(fn, fehlerId) {
    try {
      stand.daten = fn(stand.daten);
    } catch (e) {
      if (fehlerId) zeigeFehler(fehlerId, e.message);
      else zeigeMeldung(e.message);
      return false;
    }
    stand.ausstehend = true;
    sichere();
    zeichne();
    abgleichen();
    return true;
  }

  /* ---------- Schulferien und Feiertage ---------- */

  async function ladeSchulfrei(jahre) {
    let geladen = 0;
    for (const j of jahre) {
      try {
        const tage = await FER.ladeJahr(j);
        if (!stand.daten) return 0;
        stand.daten = K.ergaenzeSchulfrei(stand.daten, j, tage, K.heuteIso());
        geladen++;
      } catch (e) { /* Markierung bleibt leer; eigene freie Tage gehen weiterhin */ }
    }
    if (geladen) {
      if (!nurAnsehen()) stand.ausstehend = true;
      sichere();
      zeichne();
      if (!nurAnsehen()) abgleichen();
    }
    return geladen;
  }

  function pruefeSchulfrei() {
    if (!stand.daten) return;
    const fehlend = K.fehlendeJahre(stand.daten, wocheIso).filter((j) => !ferienVersucht.has(j));
    if (!fehlend.length) return;
    fehlend.forEach((j) => ferienVersucht.add(j));
    ladeSchulfrei(fehlend);
  }

  /* ---------- Darstellung ---------- */

  function zeichneStand() {
    const s = $("stand");
    let t = "";
    let warnend = false;
    if (!stand.daten) {
      t = arbeitet ? "Lädt …" : "";
    } else if (!DBX.istVerbunden()) {
      t = "Nur auf diesem Gerät – Dropbox nicht verbunden";
      warnend = true;
    } else if (arbeitet) {
      t = stand.ausstehend && !nurAnsehen() ? "Speichert …" : "Lädt …";
    } else if (stand.ausstehend && !nurAnsehen()) {
      t = "Letzte Änderung noch nicht in Dropbox";
      warnend = true;
    } else if (stand.geladen) {
      t = (nurAnsehen() ? "Nur ansehen · " : "Gespeichert · ") + "Stand " + datumZeit(stand.geladen);
    }
    s.textContent = t;
    s.classList.toggle("warnend", warnend);
  }

  function zeichneKopf() {
    const fr = K.plusTage(wocheIso, 4);
    $("wochentitel").replaceChildren(el("strong", null, "KW " + K.kw(wocheIso)), document.createTextNode(K.datumKurz(wocheIso) + "–" + K.datumLang(fr)));
    $("heute").disabled = wocheIso === K.montag(K.heuteIso());
  }

  function markeText(e) {
    if (e.konflikt) return "⚠ doppelt";
    if (e.status === "verschoben_weg") return "→ " + K.tagText(e.nach.datum) + " " + e.nach.beginn;
    if (e.status === "ausfall") return "abgesagt";
    if (e.status === "entfaellt") return e.grund.art === "frei" ? "frei" : e.grund.art === "feiertag" ? "Feiertag" : "Ferien";
    if (e.verschoben) return "verschoben von " + K.tagText(e.regDatum);
    if (e.ausnahme) return "findet statt";
    return "";
  }

  function terminKnopf(e, y) {
    const b = el("button", "termin " + e.status);
    b.type = "button";
    if (e.status !== "aktiv") b.classList.add("blass");
    if (e.verschoben) b.classList.add("verschoben");
    if (e.ausnahme) b.classList.add("ausnahme");
    if (e.konflikt) b.classList.add("konflikt");
    const hoehe = y(e.bis) - y(e.von);
    b.style.top = y(e.von) + "px";
    b.style.height = Math.max(hoehe - 2, 18) + "px";
    const breite = 100 / e.spalten;
    b.style.left = e.spalte * breite + "%";
    b.style.width = "calc(" + breite + "% - 4px)";
    b.style.setProperty("--farbe", e.farbe);
    b.style.setProperty("--farbe-hell", hell(e.farbe));
    if (hoehe < 56) b.classList.add("kompakt");
    b.appendChild(el("span", "zeit", K.uhrzeit(e.von) + "–" + K.uhrzeit(e.bis)));
    b.appendChild(el("span", "name", e.name));
    if (e.instrument) b.appendChild(el("span", "instrument", e.instrument));
    const marke = markeText(e);
    if (marke) b.appendChild(el("span", "marke" + (e.konflikt ? " doppelt" : ""), marke));
    b.dataset.schueler = e.schueler;
    b.dataset.reg = e.regDatum;
    b.dataset.status = e.status;
    b.addEventListener("click", () => oeffneTermin(e));
    return b;
  }

  const LUECKE_HOEHE = 26; // Pixel für eine zusammengestauchte Lücke, gleich wie lang

  /* Zeitachse: Minuten → Pixel von oben. Normale Abschnitte linear mit "ppm", Lücken mit fester
     Höhe. Termine liegen nie in einer Lücke. */
  function zeitAchse(abschnitte, verfuegbar) {
    const luecken = abschnitte.filter((a) => a.luecke).length;
    const normal = abschnitte.filter((a) => !a.luecke).reduce((n, a) => n + a.bis - a.von, 0);
    const ppm = Math.max(1.1, Math.min(4, (verfuegbar - luecken * LUECKE_HOEHE) / normal));
    const teile = [];
    let oben = 0;
    for (const a of abschnitte) {
      const h = a.luecke ? LUECKE_HOEHE : (a.bis - a.von) * ppm;
      teile.push({ von: a.von, bis: a.bis, luecke: a.luecke, oben, h });
      oben += h;
    }
    const y = (min) => {
      const t = teile.find((x) => min <= x.bis) || teile[teile.length - 1];
      return t.oben + Math.min(1, Math.max(0, (min - t.von) / (t.bis - t.von))) * t.h;
    };
    return { y, teile, hoehe: Math.round(oben) };
  }

  function zeichnePlan() {
    const plan = $("plan");
    const w = K.woche(stand.daten, wocheIso);
    const bereich = w.bereich;
    const kopfHoehe = 60;
    const verfuegbar = window.innerHeight - plan.getBoundingClientRect().top - kopfHoehe - 14;
    const { y, teile: achsTeile, hoehe } = zeitAchse(w.abschnitte, verfuegbar);
    const heute = K.heuteIso();
    const teile = [el("div", "ecke")];

    for (const t of w.tage) {
      const kopf = el("div", "tag-kopf" + (t.datum === heute ? " heute" : ""));
      const datum = el("div", "datum");
      datum.appendChild(el("span", null, K.tagText(t.datum)));
      kopf.appendChild(datum);
      if (t.frei) kopf.appendChild(el("span", "band frei", "Frei: " + t.frei));
      if (t.schulfrei.length) kopf.appendChild(el("span", "band ferien", t.schulfrei.join(" · ")));
      teile.push(kopf);
    }

    const achse = el("div", "zeitachse");
    achse.style.height = hoehe + "px";
    // Beschriftet werden die vollen Stunden der normalen Abschnitte und der Beginn jeder Lücke.
    const marken = [];
    for (const a of achsTeile) {
      if (a.luecke) marken.push(a.von);
      else for (let m = a.von; m < a.bis; m += 60) marken.push(m);
    }
    for (const m of marken) {
      const s = el("span", null, K.uhrzeit(m));
      s.style.top = y(m) + "px";
      achse.appendChild(s);
    }
    teile.push(achse);

    // Stundenlinien, halbe Stunden heller, und die gestauchten Lücken als schraffierte Streifen.
    const raster = [];
    for (const a of achsTeile) {
      if (a.luecke) {
        const l = el("div", "luecke");
        l.style.top = a.oben + "px";
        l.style.height = a.h + "px";
        l.title = K.uhrzeit(a.von) + "–" + K.uhrzeit(a.bis) + " kein Termin";
        raster.push(l);
        continue;
      }
      for (let m = a.von; m < a.bis; m += 30) {
        const l = el("div", "stundenlinie" + (m % 60 ? " halb" : ""));
        l.style.top = y(m) + "px";
        raster.push(l);
      }
    }

    const jetzt = new Date();
    const jetztMin = jetzt.getHours() * 60 + jetzt.getMinutes();
    for (const t of w.tage) {
      const f = el("div", "tag-flaeche");
      f.style.height = hoehe + "px";
      if (t.schulfrei.length) f.classList.add("ferien");
      if (t.frei) f.classList.add("frei");
      f.dataset.datum = t.datum;
      for (const r of raster) f.appendChild(r.cloneNode(true));
      for (const e of t.eintraege) f.appendChild(terminKnopf(e, y));
      if (t.datum === heute && jetztMin >= bereich.von && jetztMin <= bereich.bis) {
        const linie = el("div", "jetzt-linie");
        linie.style.top = y(jetztMin) + "px";
        f.appendChild(linie);
      }
      teile.push(f);
    }

    if (!stand.daten.schueler.length) {
      teile.push(el("p", "leer-hinweis", nurAnsehen() ? "Noch keine Schüler eingetragen." : "Noch keine Schüler. Oben rechts unter „Schüler“ anlegen."));
    }
    plan.replaceChildren(...teile);
  }

  function zeichne() {
    document.body.classList.toggle("nur-ansehen", nurAnsehen());
    const hatDaten = !!stand.daten;
    $("willkommen").hidden = hatDaten || DBX.istVerbunden();
    $("plan").hidden = !hatDaten;
    for (const id of ["schueler-oeffnen", "frei-oeffnen"]) $(id).disabled = !hatDaten;
    zeichneStand();
    zeichneKopf();
    if (hatDaten) zeichnePlan();
  }

  function zeigeWoche(iso) {
    wocheIso = K.montag(iso);
    zeichne();
    pruefeSchulfrei();
  }

  /* ---------- Uhrzeit-Auswahl ---------- */

  function fuelleZeit(stundeId, minuteId, hhmm) {
    const [h, m] = hhmm.split(":").map(Number);
    const sh = $(stundeId), sm = $(minuteId);
    sh.replaceChildren();
    sm.replaceChildren();
    for (let i = Math.min(6, h); i <= Math.max(22, h); i++) sh.appendChild(new Option(String(i).padStart(2, "0"), i));
    for (let i = 0; i < 60; i += 5) sm.appendChild(new Option(String(i).padStart(2, "0"), i));
    sh.value = h;
    sm.value = m - (m % 5);
  }

  function leseZeit(stundeId, minuteId) {
    return K.uhrzeit(+$(stundeId).value * 60 + +$(minuteId).value);
  }

  /* ---------- Termin-Dialog ---------- */

  let aktuell = null;

  function grundText(g) {
    return g.art === "frei" ? "frei: " + g.text : g.text;
  }

  function oeffneTermin(e) {
    aktuell = e;
    const zeit = K.uhrzeit(e.von) + "–" + K.uhrzeit(e.bis);
    $("td-titel").textContent = e.name;
    $("td-info").textContent = [e.instrument, e.dauer + " Min.", rhythmusText(e.alle_wochen)].filter(Boolean).join(" · ");
    const st = $("td-status");
    let text, klasse = "";
    if (e.status === "aktiv" && e.verschoben) {
      text = "Verschoben auf " + K.tagText(e.datum) + ", " + zeit + " (regulär " + K.tagText(e.regDatum) + ", " + e.regBeginn + ")";
      klasse = "verschoben";
    } else if (e.status === "aktiv" && e.ausnahme) {
      text = "Findet statt am " + K.tagText(e.datum) + ", " + zeit + " (eigentlich " + grundText(K.sperrGrund(stand.daten, e.datum)) + ")";
      klasse = "ausnahme";
    } else if (e.status === "aktiv") {
      text = K.WOCHENTAGE[K.wochentag(e.datum)] + ", " + K.datumLang(e.datum) + ", " + zeit;
    } else if (e.status === "ausfall") {
      text = "Abgesagt: " + K.tagText(e.datum) + ", " + zeit;
      klasse = "blass";
    } else if (e.status === "entfaellt") {
      text = "Entfällt (" + grundText(e.grund) + "): " + K.tagText(e.datum) + ", " + zeit;
      klasse = "blass";
    } else {
      text = "Verschoben von " + K.tagText(e.regDatum) + ", " + e.regBeginn + " auf " + K.tagText(e.nach.datum) + ", " + e.nach.beginn;
      klasse = "blass";
    }
    if (e.konflikt) {
      text += "\nÜberschneidet sich mit " + e.konfliktMit.join(", ") + ".";
      klasse = "konflikt";
    }
    st.textContent = text;
    st.style.whiteSpace = "pre-line";
    st.className = "status-zeile " + klasse;
    $("td-notiz").textContent = e.notiz ? "Notiz: " + e.notiz : "";
    $("td-notiz").hidden = !e.notiz;

    const akt = $("td-aktionen");
    akt.replaceChildren();
    if (!nurAnsehen()) {
      const sid = e.schueler, reg = e.regDatum;
      const tue = (fn) => () => { if (aendere(fn, "td-fehler")) $("termin-dialog").close(); };
      const zurueck = (text) => knopf(text, "zweit-knopf", tue((d) => K.nimmZurueck(d, sid, reg)));
      const verschieben = (text) => knopf(text, "zweit-knopf", () => zeigeVerschieben(e));
      const absagen = () => knopf("Ausfallen lassen", "zweit-knopf", tue((d) => K.sageAb(d, sid, reg)));
      if (e.status === "aktiv" && e.verschoben) {
        akt.append(verschieben("Anders verschieben …"), zurueck("Verschieben zurücknehmen"), absagen());
      } else if (e.status === "aktiv" && e.ausnahme) {
        akt.append(verschieben("Verschieben …"), zurueck("Doch nicht – Termin entfällt"));
      } else if (e.status === "aktiv") {
        akt.append(verschieben("Verschieben …"), absagen());
      } else if (e.status === "ausfall") {
        akt.append(zurueck("Absage zurücknehmen"), verschieben("Nachholen (verschieben) …"));
      } else if (e.status === "entfaellt") {
        akt.append(knopf("Findet statt", "zweit-knopf", tue((d) => K.findetStatt(d, sid, reg))), verschieben("Nachholen (verschieben) …"));
      } else {
        akt.append(zurueck("Verschieben zurücknehmen"), verschieben("Anders verschieben …"));
      }
      akt.append(knopf("Schüler bearbeiten", "text-knopf", () => {
        $("termin-dialog").close();
        oeffneSchueler(sid);
      }));
    }
    $("td-verschieben").hidden = true;
    akt.hidden = false;
    zeigeFehler("td-fehler", "");
    $("termin-dialog").showModal();
  }

  function zeigeVerschieben(e) {
    $("td-aktionen").hidden = true;
    $("td-verschieben").hidden = false;
    $("td-datum").value = e.datum;
    fuelleZeit("td-stunde", "td-minute", e.beginn);
    pruefeVerschieben();
  }

  function pruefeVerschieben() {
    const e = aktuell;
    const datum = $("td-datum").value;
    const beginn = leseZeit("td-stunde", "td-minute");
    const ok = $("td-ok");
    ok.textContent = "Verschieben";
    ok.classList.remove("warnend");
    zeigeFehler("td-fehler", "");
    const warnung = $("td-warnung");
    warnung.hidden = true;
    if (!K.istIso(datum)) { $("td-tag").textContent = ""; return; }
    const hinweise = [K.WOCHENTAGE[K.wochentag(datum)] + ", " + K.datumLang(datum)];
    if (K.wochentag(datum) > 5) { $("td-tag").textContent = hinweise[0] + " – am Wochenende ist kein Unterricht vorgesehen."; return; }
    const g = K.sperrGrund(stand.daten, datum);
    if (g) hinweise.push("eigentlich " + grundText(g) + "; der Termin findet dann trotzdem statt");
    $("td-tag").textContent = hinweise.join(" – ");
    try {
      const konflikte = K.konflikteBeiVerschiebung(stand.daten, e.schueler, e.regDatum, datum, beginn);
      if (konflikte.length) {
        warnung.textContent = "Zu dieser Zeit ist schon " + konflikte.join(" und ") + " eingetragen. Beide Termine stehen dann nebeneinander.";
        warnung.hidden = false;
        ok.textContent = "Trotzdem verschieben";
        ok.classList.add("warnend");
      }
    } catch (err) { /* Meldung folgt beim Absenden */ }
  }

  $("td-verschieben").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const e = aktuell;
    const datum = $("td-datum").value;
    const beginn = leseZeit("td-stunde", "td-minute");
    if (aendere((d) => K.verschiebe(d, e.schueler, e.regDatum, datum, beginn), "td-fehler")) $("termin-dialog").close();
  });
  for (const id of ["td-datum", "td-stunde", "td-minute"]) $(id).addEventListener("change", pruefeVerschieben);
  $("td-abbrechen").addEventListener("click", () => { $("td-verschieben").hidden = true; $("td-aktionen").hidden = false; zeigeFehler("td-fehler", ""); });

  /* ---------- Schüler ---------- */

  let bearbeitet = null; // Kennung oder null für neu
  let speichernBestaetigt = false;
  let gewaehlteFarbe = null;

  function rhythmusText(n) {
    return n > 1 ? "alle " + n + " Wochen" : "";
  }

  function wannText(s, heute) {
    const t = K.aktuellerEintrag(s, heute);
    if (!t) return "";
    return K.WT_KURZ[t.wochentag] + " " + t.beginn + (t.ab > heute ? " (ab " + K.datumKurz(t.ab) + ")" : "");
  }

  function schuelerZeile(s, wann) {
    const li = el("li");
    const b = el("button");
    b.type = "button";
    const punkt = el("span", "punkt");
    punkt.style.background = s.farbe;
    const heute = K.heuteIso();
    const jetzt = K.aktuellerEintrag(s, heute);
    const teile = [s.instrument, K.dauerVon(s, jetzt) + " Min.", rhythmusText(K.rhythmus(jetzt))];
    // Vorgemerkte Änderung des regulären Termins anzeigen.
    const kuenftig = jetzt && jetzt.ab <= heute && s.termine.find((t) => t.ab > heute);
    if (kuenftig) {
      teile.push("ab " + K.datumKurz(kuenftig.ab) + ": " + [K.WT_KURZ[kuenftig.wochentag] + " " + kuenftig.beginn,
        K.dauerVon(s, kuenftig) + " Min.", rhythmusText(K.rhythmus(kuenftig))].filter(Boolean).join(", "));
    }
    b.append(punkt, el("span", "wann", wann), el("span", "wer", s.name), el("span", "was", teile.filter(Boolean).join(" · ")));
    b.dataset.id = s.id;
    b.addEventListener("click", () => zeigeFormular(s.id));
    li.appendChild(b);
    return li;
  }

  function zeigeListe() {
    $("sl-liste-ansicht").hidden = false;
    $("sf").hidden = true;
    const heute = K.heuteIso();
    const aktiv = [], archiv = [];
    for (const s of stand.daten.schueler) (K.istArchiviert(s, heute) ? archiv : aktiv).push(s);
    const schluessel = (s) => { const t = K.aktuellerEintrag(s, heute); return t ? t.wochentag + t.beginn : "9"; };
    aktiv.sort((a, b) => schluessel(a).localeCompare(schluessel(b)) || a.name.localeCompare(b.name, "de"));
    archiv.sort((a, b) => a.name.localeCompare(b.name, "de"));
    $("sl-liste").replaceChildren(...aktiv.map((s) => schuelerZeile(s, wannText(s, heute))));
    if (!aktiv.length) $("sl-liste").appendChild(el("li", "hinweis", "Noch keine aktiven Schüler."));
    $("sl-archiv").replaceChildren(...archiv.map((s) => {
      const ende = s.termine.map((t) => t.bis).filter(Boolean).sort().pop();
      return schuelerZeile(s, ende ? "bis " + K.datumKurz(ende) : "");
    }));
    $("sl-archiv-anzahl").textContent = archiv.length;
    $("sl-archiv-block").hidden = !archiv.length;
  }

  function oeffneSchueler(id) {
    if (id) zeigeFormular(id); else zeigeListe();
    $("schueler-dialog").showModal();
  }

  function waehleFarbe(f) {
    gewaehlteFarbe = f;
    for (const b of $("sf-farben").children) b.setAttribute("aria-checked", String(b.dataset.farbe === f));
  }

  function zeigeFormular(id) {
    const heute = K.heuteIso();
    const s = id ? stand.daten.schueler.find((x) => x.id === id) : null;
    bearbeitet = s ? s.id : null;
    $("sl-liste-ansicht").hidden = true;
    $("sf").hidden = false;
    $("sf-titel").textContent = s ? s.name : "Neuer Schüler";
    $("sf-name").value = s ? s.name : "";
    $("sf-instrument").value = s ? s.instrument : "";
    $("sf-notiz").value = s ? s.notiz : "";

    const archiviert = !!s && K.istArchiviert(s, heute);
    const t = s ? K.aktuellerEintrag(s, heute) : null;
    const dauer = s ? K.dauerVon(s, t) : 45;
    const sd = $("sf-dauer");
    sd.replaceChildren();
    const werte = new Set([20, 25, 30, 35, 40, 45, 50, 55, 60, 75, 90, 120, dauer]);
    for (const m of Array.from(werte).sort((a, b) => a - b)) sd.appendChild(new Option(m + " Min.", m));
    sd.value = dauer;

    const farben = $("sf-farben");
    farben.replaceChildren();
    const palette = K.FARBEN.slice();
    if (s && !palette.includes(s.farbe)) palette.push(s.farbe);
    for (const f of palette) {
      const b = el("button");
      b.type = "button";
      b.style.background = f;
      b.dataset.farbe = f;
      b.setAttribute("role", "radio");
      b.setAttribute("aria-label", "Farbe " + f);
      b.addEventListener("click", () => { waehleFarbe(f); speichernBestaetigt = false; });
      farben.appendChild(b);
    }
    waehleFarbe(s ? s.farbe : K.vorschlagFarbe(stand.daten));

    const wt = $("sf-wochentag");
    wt.replaceChildren();
    for (let i = 1; i <= 5; i++) wt.appendChild(new Option(K.WOCHENTAGE[i], i));
    wt.value = t && t.wochentag <= 5 ? t.wochentag : 1;
    fuelleZeit("sf-stunde", "sf-minute", t ? t.beginn : "15:00");
    const n = archiviert ? 1 : K.rhythmus(t);
    $("sf-rhythmus").value = n;
    let ab = t && !archiviert && t.ab > heute ? t.ab : heute;
    // Vierzehntäglich: den nächsten Unterrichtstag vorschlagen, damit eine Änderung den Rhythmus hält.
    if (n > 1 && ab === heute) ab = K.naechsteTermine(s, heute, 1)[0] || heute;
    $("sf-ab").value = ab;
    zeigeRhythmusHinweis();

    $("sf-termin-titel").textContent = archiviert ? "Wieder aufnehmen" : "Regulärer Termin";
    $("sf-termin-hinweis").textContent = !s
      ? "Der erste Termin liegt frühestens an diesem Tag."
      : archiviert
        ? "Archiviert. Zum Wieder aufnehmen Tag, Beginn und Datum wählen."
        : "Eine Änderung gilt ab diesem Datum. Frühere Wochen bleiben unverändert.";
    $("sf-reaktivieren").hidden = !archiviert;
    $("sf-archivieren").hidden = !s || archiviert;
    $("sf-archiv-ab").value = heute;
    $("sf-loeschen").hidden = !s;
    speichernBestaetigt = false;
    $("sf-speichern").textContent = "Speichern";
    $("sf-speichern").classList.remove("warnend");
    zeigeFehler("sf-fehler", "");
    $("sf-warnung").hidden = true;
  }

  // Bei „alle 2 Wochen“ die ersten Termine nennen, die sich aus Wochentag und „gilt ab“ ergeben.
  function zeigeRhythmusHinweis() {
    const n = +$("sf-rhythmus").value, ab = $("sf-ab").value, h = $("sf-rhythmus-hinweis");
    h.hidden = !(n > 1 && K.istIso(ab));
    if (h.hidden) return;
    const probe = { dauer_min: 45, termine: [{ ab, bis: null, wochentag: +$("sf-wochentag").value, beginn: "15:00", alle_wochen: n }] };
    h.textContent = "Termine: " + K.naechsteTermine(probe, ab, 3).map(K.tagText).join(", ") + " … Der erste passende Tag ab „gilt ab“ ist ein Unterrichtstag.";
  }
  for (const id of ["sf-rhythmus", "sf-wochentag", "sf-ab"]) $(id).addEventListener("change", zeigeRhythmusHinweis);

  function stammdaten() {
    return {
      name: $("sf-name").value,
      instrument: $("sf-instrument").value,
      farbe: gewaehlteFarbe,
      notiz: $("sf-notiz").value,
    };
  }

  $("sf").addEventListener("submit", (ev) => {
    ev.preventDefault();
    zeigeFehler("sf-fehler", "");
    const f = stammdaten();
    const wt = +$("sf-wochentag").value;
    const beginn = leseZeit("sf-stunde", "sf-minute");
    const dauer = +$("sf-dauer").value;
    const ab = $("sf-ab").value;
    const alle = +$("sf-rhythmus").value;
    const heute = K.heuteIso();
    let neu, id = bearbeitet, pruefen = false;
    try {
      if (!id) {
        id = K.neueId(stand.daten);
        neu = K.neuerSchueler(stand.daten, Object.assign({}, f, { id, dauer_min: dauer, wochentag: wt, beginn, ab, alle_wochen: alle }));
        pruefen = true;
      } else {
        const s = stand.daten.schueler.find((x) => x.id === id);
        neu = K.bearbeiteSchueler(stand.daten, id, f);
        if (!K.istArchiviert(s, heute)) {
          const t = (K.istIso(ab) && K.eintragAm(s, ab)) || K.aktuellerEintrag(s, heute);
          if (!t || t.wochentag !== wt || t.beginn !== beginn || K.dauerVon(s, t) !== dauer || K.rhythmus(t) !== alle) {
            neu = K.aendereTermin(neu, id, ab, wt, beginn, dauer, alle);
            pruefen = true;
          }
        }
      }
    } catch (e) {
      zeigeFehler("sf-fehler", e.message);
      return;
    }
    const konflikte = pruefen && K.istIso(ab) ? K.regelKonflikte(neu, id, ab) : [];
    if (konflikte.length && !speichernBestaetigt) {
      $("sf-warnung").textContent = "Der reguläre Termin überschneidet sich mit " + konflikte.join(" und ") + ". Beide Termine stehen dann nebeneinander.";
      $("sf-warnung").hidden = false;
      $("sf-speichern").textContent = "Trotzdem speichern";
      $("sf-speichern").classList.add("warnend");
      speichernBestaetigt = true;
      return;
    }
    if (aendere(() => neu, "sf-fehler")) zeigeListe();
  });

  $("sf").addEventListener("input", () => {
    if (!speichernBestaetigt) return;
    speichernBestaetigt = false;
    $("sf-speichern").textContent = "Speichern";
    $("sf-speichern").classList.remove("warnend");
    $("sf-warnung").hidden = true;
  });

  $("sf-reaktivieren").addEventListener("click", () => {
    const id = bearbeitet;
    const wt = +$("sf-wochentag").value, beginn = leseZeit("sf-stunde", "sf-minute"), ab = $("sf-ab").value;
    const dauer = +$("sf-dauer").value, alle = +$("sf-rhythmus").value;
    const f = stammdaten();
    if (aendere((d) => K.reaktiviere(K.bearbeiteSchueler(d, id, f), id, ab, wt, beginn, dauer, alle), "sf-fehler")) zeigeListe();
  });

  $("sf-archiv-knopf").addEventListener("click", () => {
    const id = bearbeitet;
    const ab = $("sf-archiv-ab").value;
    const s = stand.daten.schueler.find((x) => x.id === id);
    if (!K.istIso(ab)) { zeigeFehler("sf-fehler", "Bitte das Datum wählen, ab dem kein Unterricht mehr ist."); return; }
    if (!confirm(s.name + " ab " + K.datumLang(ab) + " archivieren? Verschiebungen und Absagen ab diesem Tag entfallen.")) return;
    if (aendere((d) => K.archiviere(d, id, ab), "sf-fehler")) zeigeListe();
  });

  $("sf-loeschen").addEventListener("click", () => {
    const id = bearbeitet;
    const s = stand.daten.schueler.find((x) => x.id === id);
    if (!confirm(s.name + " endgültig löschen, auch aus allen vergangenen Wochen?\n\nWer aufhört oder pausiert, wird besser archiviert.")) return;
    if (aendere((d) => K.entferneSchueler(d, id), "sf-fehler")) zeigeListe();
  });

  $("sl-neu").addEventListener("click", () => zeigeFormular(null));
  $("sf-zurueck").addEventListener("click", zeigeListe);
  $("schueler-oeffnen").addEventListener("click", () => oeffneSchueler(null));

  /* ---------- Freie Tage ---------- */

  function zeitraumText(f) {
    const bis = f.bis || f.von;
    return K.tagText(f.von) + (bis !== f.von ? " – " + K.tagText(bis) : "") + " " + bis.slice(0, 4) + (f.grund ? " · " + f.grund : "");
  }

  function zeichneFrei() {
    const heute = K.heuteIso();
    const kommend = [], alt = [];
    for (const f of stand.daten.freie_tage) ((f.bis || f.von) >= heute ? kommend : alt).push(f);
    const zeile = (f) => {
      const li = el("li");
      li.appendChild(el("span", null, zeitraumText(f)));
      li.appendChild(knopf("Entfernen", "text-knopf", () => { if (aendere((d) => K.entferneFreieTage(d, f.von, f.bis || f.von), "ff-fehler")) zeichneFrei(); }));
      return li;
    };
    $("ff-liste").replaceChildren(...kommend.map(zeile));
    if (!kommend.length) $("ff-liste").appendChild(el("li", "hinweis", "Keine kommenden freien Tage eingetragen."));
    $("ff-alt").replaceChildren(...alt.reverse().map(zeile));
    $("ff-alt-anzahl").textContent = alt.length;
    $("ff-alt").parentElement.hidden = !alt.length;
  }

  $("frei-oeffnen").addEventListener("click", () => {
    $("ff-von").value = K.heuteIso();
    $("ff-bis").value = "";
    $("ff-grund").value = "";
    zeigeFehler("ff-fehler", "");
    zeichneFrei();
    $("frei-dialog").showModal();
  });

  $("ff-von").addEventListener("change", () => {
    if ($("ff-bis").value && $("ff-bis").value < $("ff-von").value) $("ff-bis").value = $("ff-von").value;
  });

  $("ff").addEventListener("submit", (ev) => {
    ev.preventDefault();
    zeigeFehler("ff-fehler", "");
    const von = $("ff-von").value, bis = $("ff-bis").value || von, grund = $("ff-grund").value;
    if (aendere((d) => K.neueFreieTage(d, von, bis, grund), "ff-fehler")) {
      $("ff-grund").value = "";
      $("ff-bis").value = "";
      zeichneFrei();
    }
  });

  /* ---------- Einstellungen ---------- */

  function zeichneEinstellungen() {
    const verbunden = DBX.istVerbunden();
    $("getrennt").hidden = verbunden;
    $("verbunden").hidden = !verbunden;
    $("abmelden-bereich").hidden = !verbunden && !stand.daten;
    zeigeFehler("verbindung-fehler", "");
    if (!verbunden) {
      $("appkey").value = DBX.appKey();
      bereiteAnmeldungVor();
    }
    $("nur-ansehen").checked = nurAnsehen();
    const sf = stand.daten && stand.daten.schulfrei;
    $("ferien-stand").textContent = sf && sf.jahre.length
      ? "Geladen für " + sf.jahre.join(", ") + (sf.geladen_am ? " (am " + K.datumLang(sf.geladen_am) + ")" : "") + "."
      : "Noch nicht geladen.";
    $("ferien-neu").disabled = !stand.daten;
  }

  // Die Anmeldeadresse wird vorab erzeugt, damit Safari den Link nicht als Pop-up blockiert.
  let vorbereitung = 0;
  async function bereiteAnmeldungVor() {
    const link = $("anmelden");
    const key = $("appkey").value.trim();
    const nr = ++vorbereitung;
    link.classList.add("deaktiviert");
    link.setAttribute("aria-disabled", "true");
    link.removeAttribute("href");
    if (!key) return;
    const url = await DBX.anmeldeAdresse(key);
    if (nr !== vorbereitung) return;
    link.href = url;
    link.classList.remove("deaktiviert");
    link.setAttribute("aria-disabled", "false");
  }

  document.querySelectorAll("[data-oeffne-einstellungen], #einstellungen-oeffnen").forEach((b) => {
    b.addEventListener("click", () => { zeichneEinstellungen(); $("einstellungen").showModal(); });
  });

  let keyTimer = null;
  $("appkey").addEventListener("input", () => { clearTimeout(keyTimer); keyTimer = setTimeout(bereiteAnmeldungVor, 300); });

  $("verbinden").addEventListener("click", async () => {
    zeigeFehler("verbindung-fehler", "");
    const code = $("code").value.trim();
    if (!code) { zeigeFehler("verbindung-fehler", "Bitte den von Dropbox angezeigten Code einfügen."); return; }
    try {
      await DBX.codeEinloesen(code);
      $("code").value = "";
      zeichneEinstellungen();
      abgleichen();
    } catch (e) {
      zeigeFehler("verbindung-fehler", e.message);
    }
  });

  $("nur-ansehen").addEventListener("change", (ev) => {
    const an = ev.target.checked;
    if (an && stand.ausstehend && !confirm("Auf diesem Gerät gibt es eine Änderung, die noch nicht in Dropbox gespeichert ist. Sie geht verloren. Trotzdem nur ansehen?")) {
      ev.target.checked = false;
      return;
    }
    geraet.nurAnsehen = an;
    schreib(SPEICHER_GERAET, geraet);
    if (an) stand.ausstehend = false;
    sichere();
    zeichne();
    abgleichen();
  });

  $("ferien-neu").addEventListener("click", async () => {
    const jahr = +K.heuteIso().slice(0, 4);
    const jahre = Array.from(new Set([jahr, jahr + 1, +wocheIso.slice(0, 4)]));
    $("ferien-stand").textContent = "Lade …";
    const n = await ladeSchulfrei(jahre);
    zeichneEinstellungen();
    if (!n) $("ferien-stand").textContent = "Die Ferien-API ist gerade nicht erreichbar. Eigene freie Tage gehen weiterhin.";
  });

  $("abmelden").addEventListener("click", async () => {
    if (!confirm("Dropbox-Verbindung trennen und den Plan von diesem Gerät löschen? Der Plan in Dropbox bleibt erhalten.")) return;
    await DBX.abmelden();
    loesche(SPEICHER_STAND);
    stand = leererStand();
    ferienVersucht.clear();
    zeichneEinstellungen();
    zeichne();
  });

  /* ---------- Allgemeine Bedienung ---------- */

  $("ausprobieren").addEventListener("click", () => {
    stand.daten = K.leer();
    stand.ausstehend = true;
    sichere();
    zeichne();
    pruefeSchulfrei();
  });

  document.querySelectorAll("[data-schliessen]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));
  document.querySelectorAll("dialog").forEach((d) => d.addEventListener("click", (ev) => {
    if (ev.target !== d) return;
    const r = d.getBoundingClientRect();
    if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) d.close();
  }));

  $("zurueck").addEventListener("click", () => zeigeWoche(K.plusTage(wocheIso, -7)));
  $("vor").addEventListener("click", () => zeigeWoche(K.plusTage(wocheIso, 7)));
  $("heute").addEventListener("click", () => zeigeWoche(K.heuteIso()));
  $("neu-laden").addEventListener("click", () => { zeigeMeldung(""); abgleichen(); });

  document.addEventListener("keydown", (ev) => {
    if (document.querySelector("dialog[open]") || /INPUT|SELECT|TEXTAREA/.test(ev.target.tagName)) return;
    if (ev.key === "ArrowLeft") zeigeWoche(K.plusTage(wocheIso, -7));
    if (ev.key === "ArrowRight") zeigeWoche(K.plusTage(wocheIso, 7));
  });

  // Wischen nach links oder rechts blättert eine Woche weiter.
  let wisch = null;
  $("plan").addEventListener("touchstart", (ev) => {
    wisch = ev.touches.length === 1 ? { x: ev.touches[0].clientX, y: ev.touches[0].clientY, t: Date.now() } : null;
  }, { passive: true });
  $("plan").addEventListener("touchend", (ev) => {
    if (!wisch) return;
    const p = ev.changedTouches[0];
    const dx = p.clientX - wisch.x, dy = p.clientY - wisch.y;
    if (Math.abs(dx) > 70 && Math.abs(dy) < 50 && Date.now() - wisch.t < 700) zeigeWoche(K.plusTage(wocheIso, dx < 0 ? 7 : -7));
    wisch = null;
  }, { passive: true });

  let groesseTimer = null;
  window.addEventListener("resize", () => { clearTimeout(groesseTimer); groesseTimer = setTimeout(zeichne, 150); });
  window.addEventListener("online", abgleichen);
  let verborgenSeit = null;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { verborgenSeit = Date.now(); return; }
    // Nach längerer Pause wieder mit der aktuellen Woche beginnen.
    if (verborgenSeit && Date.now() - verborgenSeit > 4 * 3600 * 1000) wocheIso = K.montag(K.heuteIso());
    if (stand.ausstehend || !stand.geladen || Date.now() - new Date(stand.geladen) > 2 * 60 * 1000) abgleichen();
    else zeichne();
    pruefeSchulfrei();
  });
  setInterval(() => { if (document.visibilityState === "visible" && stand.daten) zeichnePlan(); }, 60 * 1000);

  /* ---------- Start ---------- */

  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js").catch(() => { /* nur Offline-Komfort */ });
  }

  // Für die automatischen Prüfungen (test/pruefen.py): Woche gezielt anzeigen, Abgleich abwarten.
  window.UnterrichtApp = { zeigeWoche, beschaeftigt: () => arbeitet };

  zeichne();
  abgleichen();
  pruefeSchulfrei();
})();
