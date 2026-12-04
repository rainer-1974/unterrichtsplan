/* Unterrichtsplan – reine Logik ohne Oberfläche und ohne Netzwerk.
   Berechnet aus den gespeicherten Daten den Wochenplan (Montag bis Freitag) und stellt die
   Änderungen bereit (Schüler, reguläre Termine, Abweichungen, freie Tage, schulfreie Tage).

   Grundsätze:
   - Daten sind reines JSON. Jede Änderungsfunktion arbeitet auf einer Kopie und gibt die neuen
     Daten zurück; das Original bleibt unverändert. Ungültige Änderungen werfen einen Error mit
     verständlicher Meldung.
   - Kalendertage sind ISO-Texte ("2026-12-08"), Uhrzeiten "HH:MM". Gerechnet wird mit UTC-Daten
     ohne Uhrzeit, damit Zeitumstellung und Zeitzone keine Rolle spielen.
   - "bis" in einem Termineintrag ist der letzte Tag, an dem der Eintrag gilt (einschließlich).
   - "alle_wochen": 2 in einem Termineintrag heißt vierzehntäglich. Der erste passende Wochentag
     ab "ab" ist ein Unterrichtstag, danach jeder 14. Tag. Fehlt die Angabe, gilt jede Woche.
   - Eine Abweichung bezieht sich immer auf den regulären Termin am Tag "datum". */
(function (global) {
  "use strict";

  const VERSION = 1;
  const WOCHENTAGE = ["", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];
  const WT_KURZ = ["", "Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
  const FARBEN = [
    "#e8590c", "#1c7ed6", "#2f9e44", "#ae3ec9", "#f08c00", "#0c8599",
    "#d6336c", "#5c940d", "#4263eb", "#9c36b5", "#c92a2a", "#495057",
  ];
  const STANDARD_BEREICH = { von: 14 * 60, bis: 18 * 60 };
  const ARTEN = ["verschoben", "ausfall", "findet_statt"];

  /* ---------- Datum und Uhrzeit ---------- */

  function istIso(s) {
    if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = zuDatum(s);
    return !isNaN(d) && zuIso(d) === s;
  }

  function zuDatum(iso) {
    const [j, m, t] = iso.split("-").map(Number);
    return new Date(Date.UTC(j, m - 1, t));
  }

  function zuIso(d) {
    return d.toISOString().slice(0, 10);
  }

  function plusTage(iso, n) {
    const d = zuDatum(iso);
    d.setUTCDate(d.getUTCDate() + n);
    return zuIso(d);
  }

  // 1 = Montag … 7 = Sonntag
  function wochentag(iso) {
    const w = zuDatum(iso).getUTCDay();
    return w === 0 ? 7 : w;
  }

  function montag(iso) {
    return plusTage(iso, 1 - wochentag(iso));
  }

  // ISO-Kalenderwoche: Die Woche gehört zu dem Jahr, in dem ihr Donnerstag liegt.
  function kw(iso) {
    const donnerstag = plusTage(montag(iso), 3);
    const jahrAnfang = Date.UTC(+donnerstag.slice(0, 4), 0, 1);
    return Math.floor((zuDatum(donnerstag) - jahrAnfang) / 864e5 / 7) + 1;
  }

  // Heutiger Kalendertag nach der Uhr des Geräts.
  function heuteIso(jetzt) {
    const d = jetzt || new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function istUhrzeit(s) {
    const m = typeof s === "string" && s.match(/^(\d{2}):(\d{2})$/);
    return !!m && +m[1] < 24 && +m[2] < 60;
  }

  function minuten(hhmm) {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  }

  function uhrzeit(min) {
    return String(Math.floor(min / 60)).padStart(2, "0") + ":" + String(min % 60).padStart(2, "0");
  }

  function datumKurz(iso) {
    return iso.slice(8, 10) + "." + iso.slice(5, 7) + ".";
  }

  function datumLang(iso) {
    return datumKurz(iso) + iso.slice(0, 4);
  }

  function tagText(iso) {
    return WT_KURZ[wochentag(iso)] + " " + datumKurz(iso);
  }

  /* ---------- Daten anlegen und prüfen ---------- */

  function kopie(o) {
    return JSON.parse(JSON.stringify(o));
  }

  function leer() {
    return { version: VERSION, schueler: [], abweichungen: [], freie_tage: [], schulfrei: { geladen_am: null, jahre: [], tage: [] } };
  }

  /* Prüft eingelesene Daten und ergänzt fehlende leere Listen. Gibt eine bereinigte Kopie zurück
     oder wirft einen Error, wenn der Aufbau nicht stimmt. */
  function pruefeDaten(obj) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("Die Datei enthält keine Plandaten.");
    if (typeof obj.version !== "number") throw new Error("Die Datei hat keine Versionsangabe.");
    if (obj.version > VERSION) throw new Error("Die Datei stammt aus einer neueren Version der App. Bitte die App neu laden.");
    const d = Object.assign(leer(), kopie(obj));
    for (const feld of ["schueler", "abweichungen", "freie_tage"]) {
      if (!Array.isArray(d[feld])) throw new Error("Der Abschnitt „" + feld + "“ ist beschädigt.");
    }
    if (!d.schulfrei || !Array.isArray(d.schulfrei.tage)) d.schulfrei = leer().schulfrei;
    if (!Array.isArray(d.schulfrei.jahre)) d.schulfrei.jahre = [];
    const ids = new Set();
    for (const s of d.schueler) {
      if (!s || !s.id || ids.has(s.id)) throw new Error("Ein Schülereintrag hat keine eindeutige Kennung.");
      ids.add(s.id);
      if (!Array.isArray(s.termine)) throw new Error("Bei „" + (s.name || s.id) + "“ fehlen die Termine.");
      for (const t of s.termine) {
        if (!istIso(t.ab) || (t.bis !== null && t.bis !== undefined && !istIso(t.bis)) || !(t.wochentag >= 1 && t.wochentag <= 7) ||
            !istUhrzeit(t.beginn) || (t.dauer_min !== undefined && t.dauer_min !== null && !(t.dauer_min > 0)) ||
            (t.alle_wochen !== undefined && t.alle_wochen !== null && !(Number.isInteger(t.alle_wochen) && t.alle_wochen >= 1 && t.alle_wochen <= 4))) {
          throw new Error("Bei „" + (s.name || s.id) + "“ ist ein Termin beschädigt.");
        }
        if (t.bis === undefined) t.bis = null;
      }
      if (!(s.dauer_min > 0)) throw new Error("Bei „" + (s.name || s.id) + "“ fehlt die Stundendauer.");
    }
    d.version = VERSION;
    return d;
  }

  function neueId(daten) {
    const vorhanden = new Set(daten.schueler.map((s) => s.id));
    let id;
    do {
      id = "s-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    } while (vorhanden.has(id));
    return id;
  }

  function vorschlagFarbe(daten) {
    const benutzt = daten.schueler.filter((s) => istAktivAb(s, heuteIso())).map((s) => s.farbe);
    return FARBEN.find((f) => !benutzt.includes(f)) || FARBEN[daten.schueler.length % FARBEN.length];
  }

  /* ---------- Abfragen ---------- */

  function findeSchueler(daten, id) {
    const s = daten.schueler.find((x) => x.id === id);
    if (!s) throw new Error("Schüler nicht gefunden.");
    return s;
  }

  // Termineintrag, der an diesem Tag gilt (unabhängig vom Wochentag), oder null.
  function eintragAm(s, datum) {
    return s.termine.find((t) => t.ab <= datum && (!t.bis || datum <= t.bis)) || null;
  }

  // Stundendauer eines Termineintrags: eigene Angabe, sonst die des Schülers.
  function dauerVon(s, t) {
    return (t && t.dauer_min) || s.dauer_min;
  }

  // Rhythmus eines Termineintrags in Wochen: 1 = jede Woche, 2 = alle zwei Wochen.
  function rhythmus(t) {
    return t && t.alle_wochen > 1 ? t.alle_wochen : 1;
  }

  // Erster Unterrichtstag eines Termineintrags: der erste passende Wochentag ab "ab".
  function ersterTermin(t) {
    return plusTage(t.ab, (t.wochentag - wochentag(t.ab) + 7) % 7);
  }

  function tageZwischen(von, bis) {
    return Math.round((zuDatum(bis) - zuDatum(von)) / 864e5);
  }

  function imRhythmus(t, datum) {
    const n = rhythmus(t);
    if (n === 1) return true;
    const d = tageZwischen(ersterTermin(t), datum);
    return d >= 0 && d % (7 * n) === 0;
  }

  // Regulärer Termin genau an diesem Tag oder null.
  function regulaerAm(s, datum) {
    const t = eintragAm(s, datum);
    return t && t.wochentag === wochentag(datum) && imRhythmus(t, datum) ? t : null;
  }

  // Die nächsten regulären Termine ab "von" (höchstens "anzahl", gesucht wird ein Jahr weit).
  function naechsteTermine(s, von, anzahl) {
    const liste = [];
    for (let i = 0, d = von; i < 366 && liste.length < anzahl; i++, d = plusTage(d, 1)) {
      if (regulaerAm(s, d)) liste.push(d);
    }
    return liste;
  }

  // Hat der Schüler an diesem Tag oder später noch einen gültigen Termineintrag?
  function istAktivAb(s, datum) {
    return s.termine.some((t) => !t.bis || t.bis >= datum);
  }

  function istArchiviert(s, heute) {
    return !istAktivAb(s, heute);
  }

  // Der für die Bearbeitung maßgebliche Eintrag: der heute gültige, sonst der nächste künftige, sonst der letzte.
  function aktuellerEintrag(s, heute) {
    const sortiert = s.termine.slice().sort((a, b) => a.ab.localeCompare(b.ab));
    return eintragAm(s, heute) || sortiert.find((t) => t.ab > heute) || sortiert[sortiert.length - 1] || null;
  }

  function freierTag(daten, datum) {
    return daten.freie_tage.find((f) => f.von <= datum && datum <= (f.bis || f.von)) || null;
  }

  function schulfreiAm(daten, datum) {
    return (daten.schulfrei.tage || []).filter((t) => t.von <= datum && datum <= t.bis);
  }

  // Grund, warum an diesem Tag regulär nicht unterrichtet wird, oder null.
  function sperrGrund(daten, datum) {
    const f = freierTag(daten, datum);
    if (f) return { art: "frei", text: f.grund || "frei" };
    const s = schulfreiAm(daten, datum);
    if (s.length) {
      const feiertag = s.find((x) => x.art === "feiertag");
      return { art: feiertag ? "feiertag" : "ferien", text: (feiertag || s[0]).name || "schulfrei" };
    }
    return null;
  }

  function abweichung(daten, schuelerId, datum) {
    return daten.abweichungen.find((a) => a.schueler === schuelerId && a.datum === datum) || null;
  }

  /* ---------- Wochenplan ---------- */

  const STATUS_RANG = { aktiv: 0, entfaellt: 1, ausfall: 2, verschoben_weg: 3 };

  /* Berechnet den Plan der Woche, in der "datum" liegt.
     Rückgabe: {montag, freitag, kw, tage: [{datum, wochentag, schulfrei: [Namen], frei, eintraege}], bereich: {von, bis}}
     Ein Eintrag hat: schueler, name, instrument, farbe, notiz, dauer, regDatum, regBeginn, datum,
     beginn, von, bis (Minuten), status und je nach Lage:
       aktiv           findet statt; verschoben: true mit regDatum/regBeginn als Herkunft;
                       ausnahme: true, wenn an einem gesperrten Tag ausdrücklich freigegeben
       entfaellt       regulärer Termin an einem schulfreien oder freien Tag; grund {art, text}
       ausfall         abgesagt
       verschoben_weg  blasser Platzhalter am ursprünglichen Platz; nach {datum, beginn}
     sowie spalte/spalten für die Anordnung nebeneinander und konflikt/konfliktMit (nur aktive). */
  function woche(daten, datum) {
    const mo = montag(datum);
    const tage = [0, 1, 2, 3, 4].map((i) => plusTage(mo, i));
    const fr = tage[4];
    const nachId = new Map(daten.schueler.map((s) => [s.id, s]));
    const eintraege = [];

    function basis(s, regDatum, t) {
      return {
        schueler: s.id, name: s.name, instrument: s.instrument || "", farbe: s.farbe || FARBEN[0], notiz: s.notiz || "",
        dauer: dauerVon(s, t), alle_wochen: rhythmus(t), regDatum, regBeginn: t.beginn, datum: regDatum, beginn: t.beginn,
      };
    }

    for (const s of daten.schueler) {
      for (const d of tage) {
        const t = regulaerAm(s, d);
        if (!t) continue;
        const e = basis(s, d, t);
        const a = abweichung(daten, s.id, d);
        if (a && a.art === "verschoben") {
          e.status = "verschoben_weg";
          e.nach = { datum: a.neu_datum, beginn: a.neu_beginn };
        } else if (a && a.art === "ausfall") {
          e.status = "ausfall";
        } else {
          const g = sperrGrund(daten, d);
          if (g && !(a && a.art === "findet_statt")) {
            e.status = "entfaellt";
            e.grund = g;
          } else {
            e.status = "aktiv";
            e.ausnahme = !!g;
          }
        }
        eintraege.push(e);
      }
    }

    // Termine, die aus einer anderen Woche oder einem anderen Tag hierher verschoben wurden.
    for (const a of daten.abweichungen) {
      if (a.art !== "verschoben" || a.neu_datum < mo || a.neu_datum > fr) continue;
      const s = nachId.get(a.schueler);
      const t = s && regulaerAm(s, a.datum);
      if (!t) continue; // verwaiste Abweichung
      const e = basis(s, a.datum, t);
      e.datum = a.neu_datum;
      e.beginn = a.neu_beginn;
      e.status = "aktiv";
      e.verschoben = true;
      eintraege.push(e);
    }

    for (const e of eintraege) {
      e.von = minuten(e.beginn);
      e.bis = e.von + e.dauer;
      e.konflikt = false;
      e.konfliktMit = [];
    }

    const ergebnisTage = tage.map((d) => {
      const liste = eintraege.filter((e) => e.datum === d);
      anordnen(liste);
      const frei = freierTag(daten, d);
      return {
        datum: d,
        wochentag: wochentag(d),
        schulfrei: Array.from(new Set(schulfreiAm(daten, d).map((x) => x.name))),
        frei: frei ? (frei.grund || "frei") : null,
        eintraege: liste,
      };
    });

    const bereich = zeitBereich(eintraege);
    return { montag: mo, freitag: fr, kw: kw(mo), tage: ergebnisTage, bereich, abschnitte: zeitAbschnitte(eintraege, bereich) };
  }

  /* Teilt den angezeigten Zeitbereich in Abschnitte {von, bis, luecke}. Mindestens zwei volle
     Stunden am Stück ohne jeden Eintrag (etwa die Mittagszeit zwischen einem Vormittags- und den
     Nachmittagsterminen) sind eine Lücke; die Oberfläche zeigt sie zusammengestaucht. */
  const MIN_LUECKE = 120;
  function zeitAbschnitte(eintraege, bereich) {
    if (!eintraege.length) return [{ von: bereich.von, bis: bereich.bis, luecke: false }];
    const stunden = [];
    for (let h = bereich.von; h < bereich.bis; h += 60) {
      const frei = !eintraege.some((e) => e.von < h + 60 && h < e.bis);
      const letzte = stunden[stunden.length - 1];
      if (letzte && letzte.frei === frei) letzte.bis = Math.min(h + 60, bereich.bis);
      else stunden.push({ von: h, bis: Math.min(h + 60, bereich.bis), frei });
    }
    const abschnitte = [];
    for (const a of stunden) {
      const luecke = a.frei && a.bis - a.von >= MIN_LUECKE;
      const letzter = abschnitte[abschnitte.length - 1];
      if (letzter && !letzter.luecke && !luecke) letzter.bis = a.bis;
      else abschnitte.push({ von: a.von, bis: a.bis, luecke });
    }
    return abschnitte;
  }

  /* Sortiert die Einträge eines Tages, verteilt sich überschneidende Einträge auf Spalten und
     markiert Doppelbelegungen unter den stattfindenden Terminen. */
  function anordnen(liste) {
    liste.sort((a, b) => a.von - b.von || STATUS_RANG[a.status] - STATUS_RANG[b.status] || a.name.localeCompare(b.name, "de"));
    let gruppe = [];
    let gruppeEnde = -1;
    function abschliessen() {
      const spaltenEnde = [];
      for (const e of gruppe) {
        let i = spaltenEnde.findIndex((ende) => ende <= e.von);
        if (i < 0) { i = spaltenEnde.length; spaltenEnde.push(0); }
        spaltenEnde[i] = e.bis;
        e.spalte = i;
      }
      for (const e of gruppe) e.spalten = spaltenEnde.length;
    }
    for (const e of liste) {
      if (gruppe.length && e.von >= gruppeEnde) { abschliessen(); gruppe = []; gruppeEnde = -1; }
      gruppe.push(e);
      gruppeEnde = Math.max(gruppeEnde, e.bis);
    }
    if (gruppe.length) abschliessen();

    const aktiv = liste.filter((e) => e.status === "aktiv");
    for (let i = 0; i < aktiv.length; i++) {
      for (let j = i + 1; j < aktiv.length; j++) {
        const a = aktiv[i], b = aktiv[j];
        if (a.von < b.bis && b.von < a.bis) {
          a.konflikt = b.konflikt = true;
          a.konfliktMit.push(b.name);
          b.konfliktMit.push(a.name);
        }
      }
    }
  }

  // Angezeigter Zeitbereich: volle Stunden um alle Einträge der Woche, sonst 14 bis 18 Uhr.
  function zeitBereich(eintraege) {
    if (!eintraege.length) return Object.assign({}, STANDARD_BEREICH);
    const von = Math.min(...eintraege.map((e) => e.von));
    const bis = Math.max(...eintraege.map((e) => e.bis));
    return { von: Math.floor(von / 60) * 60, bis: Math.min(24 * 60, Math.ceil(bis / 60) * 60) };
  }

  /* ---------- Prüfung von Eingaben ---------- */

  function pruefeBeginn(beginn) {
    if (!istUhrzeit(beginn)) throw new Error("Bitte eine gültige Uhrzeit angeben.");
    if (minuten(beginn) % 5 !== 0) throw new Error("Der Beginn muss auf 5 Minuten genau sein.");
  }

  function pruefeDatum(datum, was) {
    if (!istIso(datum)) throw new Error("Bitte ein gültiges Datum für „" + was + "“ angeben.");
  }

  function pruefeWochentag(wt) {
    if (!(Number.isInteger(wt) && wt >= 1 && wt <= 5)) throw new Error("Unterricht ist nur von Montag bis Freitag möglich.");
  }

  function pruefeDauer(dauer) {
    if (!(Number.isInteger(dauer) && dauer >= 10 && dauer <= 180 && dauer % 5 === 0)) {
      throw new Error("Die Stundendauer muss zwischen 10 und 180 Minuten liegen (in 5-Minuten-Schritten).");
    }
  }

  // Fehlt die Angabe, gilt jede Woche.
  function pruefeRhythmus(n) {
    const w = n === undefined || n === null || n === "" ? 1 : Number(n);
    if (w !== 1 && w !== 2) throw new Error("Bitte „jede Woche“ oder „alle 2 Wochen“ wählen.");
    return w;
  }

  function setzeRhythmus(t, n) {
    if (n > 1) t.alle_wochen = n; else delete t.alle_wochen;
    return t;
  }

  // Name, Instrument, Farbe und Notiz. Die Dauer gehört zum regulären Termin.
  function pruefeStammdaten(f) {
    const name = String(f.name || "").trim();
    if (!name) throw new Error("Bitte einen Namen angeben.");
    const farbe = f.farbe && /^#[0-9a-fA-F]{6}$/.test(f.farbe) ? f.farbe.toLowerCase() : null;
    return { name, instrument: String(f.instrument || "").trim(), farbe, notiz: String(f.notiz || "").trim() };
  }

  function ueberschneiden(beginnA, dauerA, beginnB, dauerB) {
    const a = minuten(beginnA), b = minuten(beginnB);
    return a < b + dauerB && b < a + dauerA;
  }

  /* ---------- Schüler und reguläre Termine ---------- */

  // f: {name, instrument, dauer_min, farbe, notiz, wochentag, beginn, ab[, alle_wochen][, id]}
  function neuerSchueler(daten, f) {
    const st = pruefeStammdaten(f);
    st.dauer_min = Number(f.dauer_min);
    pruefeDauer(st.dauer_min);
    pruefeWochentag(f.wochentag);
    pruefeBeginn(f.beginn);
    pruefeDatum(f.ab, "ab");
    const n = pruefeRhythmus(f.alle_wochen);
    const neu = kopie(daten);
    const id = f.id || neueId(neu);
    if (neu.schueler.some((s) => s.id === id)) throw new Error("Die Kennung ist schon vergeben.");
    neu.schueler.push({
      id, name: st.name, instrument: st.instrument, dauer_min: st.dauer_min, farbe: st.farbe || vorschlagFarbe(neu), notiz: st.notiz,
      termine: [setzeRhythmus({ ab: f.ab, bis: null, wochentag: f.wochentag, beginn: f.beginn }, n)],
    });
    return neu;
  }

  // Ändert Name, Instrument, Farbe und Notiz. Regulärer Termin und Dauer bleiben unberührt (siehe aendereTermin).
  function bearbeiteSchueler(daten, id, f) {
    const st = pruefeStammdaten(f);
    const neu = kopie(daten);
    const s = findeSchueler(neu, id);
    Object.assign(s, { name: st.name, instrument: st.instrument, notiz: st.notiz });
    if (st.farbe) s.farbe = st.farbe;
    return neu;
  }

  // Schreibt die Dauer in jeden Termineintrag, der sie bisher vom Schüler übernommen hat.
  function dauerFestschreiben(s) {
    for (const t of s.termine) if (!t.dauer_min) t.dauer_min = s.dauer_min;
  }

  // Entfernt Abweichungen, die sich auf keinen regulären Termin mehr beziehen.
  function entferneVerwaiste(daten, id) {
    const s = daten.schueler.find((x) => x.id === id);
    daten.abweichungen = daten.abweichungen.filter((a) => a.schueler !== id || (s && regulaerAm(s, a.datum)));
  }

  /* Ändert den regulären Termin (Tag, Beginn, auf Wunsch Dauer) ab "ab" dauerhaft. Wochen davor
     bleiben unverändert: Der bisher gültige Eintrag endet am Vortag, ein neuer beginnt an "ab"
     und übernimmt ein vorhandenes Ende. Ändert sich die Dauer, wird die bisherige in den älteren
     Einträgen festgeschrieben. Ohne Angabe von "alleWochen" bleibt der bisherige Rhythmus; bei
     vierzehntäglichem Unterricht ist der erste passende Wochentag ab "ab" ein Unterrichtstag. */
  function aendereTermin(daten, id, ab, wt, beginn, dauer, alleWochen) {
    pruefeDatum(ab, "gilt ab");
    pruefeWochentag(wt);
    pruefeBeginn(beginn);
    if (dauer !== undefined && dauer !== null) pruefeDauer(dauer);
    if (alleWochen !== undefined && alleWochen !== null) pruefeRhythmus(alleWochen);
    const neu = kopie(daten);
    const s = findeSchueler(neu, id);
    const c = eintragAm(s, ab);
    if (!c) throw new Error(s.name + " ist am " + datumLang(ab) + " nicht aktiv. Zum Zurückholen bitte „Wieder aufnehmen“ verwenden.");
    const alteDauer = dauerVon(s, c);
    const neueDauer = dauer || alteDauer;
    const n = alleWochen === undefined || alleWochen === null ? rhythmus(c) : pruefeRhythmus(alleWochen);
    if (c.wochentag === wt && c.beginn === beginn && neueDauer === alteDauer && n === rhythmus(c)) return neu;
    if (neueDauer !== alteDauer) dauerFestschreiben(s);
    if (c.ab === ab) {
      c.wochentag = wt;
      c.beginn = beginn;
      if (c.dauer_min) c.dauer_min = neueDauer;
      setzeRhythmus(c, n);
    } else {
      const t = setzeRhythmus({ ab, bis: c.bis, wochentag: wt, beginn }, n);
      if (c.dauer_min) t.dauer_min = neueDauer;
      s.termine.push(t);
      c.bis = plusTage(ab, -1);
      s.termine.sort((a, b) => a.ab.localeCompare(b.ab));
    }
    if (neueDauer !== alteDauer && !s.termine.some((t) => t.ab > ab)) s.dauer_min = neueDauer;
    entferneVerwaiste(neu, id);
    return neu;
  }

  // Archiviert ab "ab" (erster Tag ohne Unterricht). Spätere Einträge und Abweichungen entfallen.
  function archiviere(daten, id, ab) {
    pruefeDatum(ab, "ab");
    const neu = kopie(daten);
    const s = findeSchueler(neu, id);
    if (!istAktivAb(s, ab)) throw new Error(s.name + " ist ab diesem Datum bereits archiviert.");
    s.termine = s.termine.filter((t) => t.ab < ab);
    const c = eintragAm(s, plusTage(ab, -1));
    if (c && (!c.bis || c.bis >= ab)) c.bis = plusTage(ab, -1);
    neu.abweichungen = neu.abweichungen.filter((a) => a.schueler !== id || a.datum < ab);
    return neu;
  }

  // Nimmt einen archivierten Schüler ab "ab" mit neuem regulärem Termin (und auf Wunsch neuer Dauer) wieder auf.
  function reaktiviere(daten, id, ab, wt, beginn, dauer, alleWochen) {
    pruefeDatum(ab, "ab");
    pruefeWochentag(wt);
    pruefeBeginn(beginn);
    if (dauer !== undefined && dauer !== null) pruefeDauer(dauer);
    const n = pruefeRhythmus(alleWochen);
    const neu = kopie(daten);
    const s = findeSchueler(neu, id);
    if (istAktivAb(s, ab)) throw new Error(s.name + " hat ab diesem Datum schon einen regulären Termin.");
    if (dauer && dauer !== s.dauer_min) {
      dauerFestschreiben(s);
      s.dauer_min = dauer;
    }
    s.termine.push(setzeRhythmus({ ab, bis: null, wochentag: wt, beginn }, n));
    s.termine.sort((a, b) => a.ab.localeCompare(b.ab));
    return neu;
  }

  // Nur für versehentlich angelegte Schüler: entfernt alle Angaben, auch vergangene Wochen.
  function entferneSchueler(daten, id) {
    const neu = kopie(daten);
    findeSchueler(neu, id);
    neu.schueler = neu.schueler.filter((s) => s.id !== id);
    neu.abweichungen = neu.abweichungen.filter((a) => a.schueler !== id);
    return neu;
  }

  /* Treffen zwei Einträge am selben Wochentag in derselben Woche zusammen? Zwei vierzehntägliche
     Termine im Wechsel tun das nie. */
  function rhythmusTrifft(a, b) {
    const na = rhythmus(a), nb = rhythmus(b);
    if (na === 1 || nb === 1 || na !== nb) return true;
    return tageZwischen(ersterTermin(a), ersterTermin(b)) % (7 * na) === 0;
  }

  /* Namen anderer Schüler, deren regulärer Termin sich ab "ab" mit dem des Schülers überschneidet. */
  function regelKonflikte(daten, id, ab) {
    const s = findeSchueler(daten, id);
    const t = eintragAm(s, ab) || s.termine.find((x) => x.ab >= ab);
    if (!t) return [];
    const von = t.ab > ab ? t.ab : ab;
    const namen = [];
    for (const s2 of daten.schueler) {
      if (s2.id === id) continue;
      const trifft = s2.termine.some((t2) =>
        t2.wochentag === t.wochentag &&
        (!t2.bis || t2.bis >= von) && (!t.bis || t2.ab <= t.bis) &&
        ueberschneiden(t.beginn, dauerVon(s, t), t2.beginn, dauerVon(s2, t2)) && rhythmusTrifft(t, t2));
      if (trifft) namen.push(s2.name);
    }
    return namen;
  }

  /* ---------- Abweichungen ---------- */

  function setzeAbweichung(daten, a) {
    if (!ARTEN.includes(a.art)) throw new Error("Unbekannte Art der Abweichung.");
    pruefeDatum(a.datum, "Termin");
    const s = findeSchueler(daten, a.schueler);
    const t = regulaerAm(s, a.datum);
    if (!t) throw new Error(s.name + " hat am " + datumLang(a.datum) + " keinen regulären Termin.");
    const neu = kopie(daten);
    neu.abweichungen = neu.abweichungen.filter((x) => !(x.schueler === a.schueler && x.datum === a.datum));
    let eintrag = null;
    if (a.art === "verschoben") {
      pruefeDatum(a.neu_datum, "neuer Tag");
      if (wochentag(a.neu_datum) > 5) throw new Error("Unterricht ist nur von Montag bis Freitag möglich.");
      pruefeBeginn(a.neu_beginn);
      if (a.neu_datum !== a.datum || a.neu_beginn !== t.beginn) {
        eintrag = { schueler: a.schueler, datum: a.datum, art: "verschoben", neu_datum: a.neu_datum, neu_beginn: a.neu_beginn };
      } else if (sperrGrund(daten, a.datum)) {
        // Auf den eigenen Platz an einem gesperrten Tag „verschoben“ heißt: findet statt.
        eintrag = { schueler: a.schueler, datum: a.datum, art: "findet_statt" };
      }
    } else if (a.art === "ausfall") {
      eintrag = { schueler: a.schueler, datum: a.datum, art: "ausfall" };
    } else if (sperrGrund(daten, a.datum)) {
      eintrag = { schueler: a.schueler, datum: a.datum, art: "findet_statt" };
    }
    if (eintrag) neu.abweichungen.push(eintrag);
    neu.abweichungen.sort((x, y) => x.datum.localeCompare(y.datum) || x.schueler.localeCompare(y.schueler));
    return neu;
  }

  function verschiebe(daten, schuelerId, datum, neuDatum, neuBeginn) {
    return setzeAbweichung(daten, { schueler: schuelerId, datum, art: "verschoben", neu_datum: neuDatum, neu_beginn: neuBeginn });
  }

  function sageAb(daten, schuelerId, datum) {
    return setzeAbweichung(daten, { schueler: schuelerId, datum, art: "ausfall" });
  }

  function findetStatt(daten, schuelerId, datum) {
    return setzeAbweichung(daten, { schueler: schuelerId, datum, art: "findet_statt" });
  }

  // Nimmt die Abweichung am regulären Termin "datum" zurück.
  function nimmZurueck(daten, schuelerId, datum) {
    const neu = kopie(daten);
    neu.abweichungen = neu.abweichungen.filter((a) => !(a.schueler === schuelerId && a.datum === datum));
    return neu;
  }

  /* Namen der stattfindenden Termine, mit denen sich der Termin nach dem Verschieben überschneiden
     würde. Ändert nichts. */
  function konflikteBeiVerschiebung(daten, schuelerId, datum, neuDatum, neuBeginn) {
    const probe = verschiebe(daten, schuelerId, datum, neuDatum, neuBeginn);
    const w = woche(probe, neuDatum);
    for (const tag of w.tage) {
      const e = tag.eintraege.find((x) => x.schueler === schuelerId && x.regDatum === datum && x.status === "aktiv");
      if (e) return e.konfliktMit.slice();
    }
    return [];
  }

  /* ---------- Freie Tage ---------- */

  function neueFreieTage(daten, von, bis, grund) {
    pruefeDatum(von, "von");
    pruefeDatum(bis || von, "bis");
    if ((bis || von) < von) throw new Error("„bis“ darf nicht vor „von“ liegen.");
    const neu = kopie(daten);
    neu.freie_tage.push({ von, bis: bis || von, grund: String(grund || "").trim() });
    neu.freie_tage.sort((a, b) => a.von.localeCompare(b.von));
    return neu;
  }

  function entferneFreieTage(daten, von, bis) {
    const neu = kopie(daten);
    const vorher = neu.freie_tage.length;
    neu.freie_tage = neu.freie_tage.filter((f) => !(f.von === von && (f.bis || f.von) === bis));
    if (neu.freie_tage.length === vorher) throw new Error("Eintrag nicht gefunden.");
    return neu;
  }

  /* ---------- Schulfreie Tage (OpenHolidays) ---------- */

  const BUNDESLAND = "DE-BY";

  /* Wandelt die Antworten von /SchoolHolidays und /PublicHolidays in Zeiträume um.
     Übernommen werden nur bundesweite Einträge und solche mit genau dem Code DE-BY;
     örtliche Feiertage (etwa DE-BY-AU) bleiben außen vor. */
  function wandleFeiertage(ferienJson, feiertageJson) {
    const name = (e) => {
      const n = (e.name || []).find((x) => x.language === "DE") || (e.name || [])[0];
      return n && n.text ? n.text : "";
    };
    const gilt = (e) => e.nationwide === true || (e.subdivisions || []).some((s) => s.code === BUNDESLAND);
    const tage = [];
    for (const [liste, art] of [[ferienJson, "ferien"], [feiertageJson, "feiertag"]]) {
      for (const e of Array.isArray(liste) ? liste : []) {
        if (!e || !istIso(e.startDate) || !istIso(e.endDate) || !gilt(e)) continue;
        tage.push({ von: e.startDate, bis: e.endDate, name: name(e), art });
      }
    }
    return tage;
  }

  function schulfreiSchluessel(t) {
    return t.von + "|" + t.bis + "|" + t.art + "|" + t.name;
  }

  /* Übernimmt die für ein Kalenderjahr geladenen Zeiträume. Bisherige Einträge, die in dieses Jahr
     fallen, werden ersetzt; jahresübergreifende Ferien erscheinen nur einmal. */
  function ergaenzeSchulfrei(daten, jahr, tage, heute) {
    const neu = kopie(daten);
    const j = String(jahr);
    const alt = neu.schulfrei.tage.filter((t) => t.von.slice(0, 4) !== j && t.bis.slice(0, 4) !== j);
    const gesehen = new Set();
    neu.schulfrei.tage = alt.concat(tage).filter((t) => {
      const k = schulfreiSchluessel(t);
      if (gesehen.has(k)) return false;
      gesehen.add(k);
      return true;
    }).sort((a, b) => a.von.localeCompare(b.von));
    neu.schulfrei.jahre = Array.from(new Set(neu.schulfrei.jahre.concat([+jahr]))).sort();
    neu.schulfrei.geladen_am = heute || heuteIso();
    return neu;
  }

  // Kalenderjahre der angezeigten Woche, für die noch keine schulfreien Tage geladen sind.
  function fehlendeJahre(daten, datum) {
    const mo = montag(datum);
    const jahre = new Set([+mo.slice(0, 4), +plusTage(mo, 4).slice(0, 4)]);
    return Array.from(jahre).filter((j) => !daten.schulfrei.jahre.includes(j));
  }

  // Vereinigt zwei Stände der schulfreien Tage (für Geräte, die nur ansehen).
  function vereinigeSchulfrei(a, b) {
    const gesehen = new Set();
    const tage = (a.tage || []).concat(b.tage || []).filter((t) => {
      const k = schulfreiSchluessel(t);
      if (gesehen.has(k)) return false;
      gesehen.add(k);
      return true;
    }).sort((x, y) => x.von.localeCompare(y.von));
    return {
      geladen_am: [a.geladen_am, b.geladen_am].filter(Boolean).sort().pop() || null,
      jahre: Array.from(new Set((a.jahre || []).concat(b.jahre || []))).sort(),
      tage,
    };
  }

  global.UnterrichtKern = {
    VERSION, WOCHENTAGE, WT_KURZ, FARBEN,
    istIso, plusTage, wochentag, montag, kw, heuteIso, istUhrzeit, minuten, uhrzeit, datumKurz, datumLang, tagText,
    leer, kopie, pruefeDaten, neueId, vorschlagFarbe,
    eintragAm, regulaerAm, rhythmus, ersterTermin, naechsteTermine, dauerVon, istAktivAb, istArchiviert, aktuellerEintrag, freierTag, schulfreiAm, sperrGrund, abweichung,
    woche, zeitBereich, zeitAbschnitte,
    neuerSchueler, bearbeiteSchueler, aendereTermin, archiviere, reaktiviere, entferneSchueler, regelKonflikte,
    setzeAbweichung, verschiebe, sageAb, findetStatt, nimmZurueck, konflikteBeiVerschiebung,
    neueFreieTage, entferneFreieTage,
    wandleFeiertage, ergaenzeSchulfrei, fehlendeJahre, vereinigeSchulfrei,
  };
})(typeof window !== "undefined" ? window : globalThis);
