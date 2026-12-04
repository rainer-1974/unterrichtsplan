/* Unterrichtsplan – Abruf der Schulferien und Feiertage in Bayern über die OpenHolidays-API
   (ohne Schlüssel, Abruf aus dem Browser erlaubt). Die Auswahl der Einträge übernimmt
   UnterrichtKern.wandleFeiertage. */
(function (global) {
  "use strict";

  const BASIS = "https://openholidaysapi.org/";

  async function abruf(endpunkt, jahr) {
    const q = new URLSearchParams({
      countryIsoCode: "DE",
      subdivisionCode: "DE-BY",
      languageIsoCode: "DE",
      validFrom: jahr + "-01-01",
      validTo: jahr + "-12-31",
    });
    const steuerung = new AbortController();
    const zeit = setTimeout(() => steuerung.abort(), 15000);
    try {
      const r = await fetch(BASIS + endpunkt + "?" + q.toString(), { headers: { Accept: "application/json" }, signal: steuerung.signal });
      if (!r.ok) throw new Error("Ferien-API antwortet mit " + r.status + ".");
      return await r.json();
    } finally {
      clearTimeout(zeit);
    }
  }

  // Lädt Ferien und Feiertage eines Kalenderjahres. Rückgabe: Zeiträume wie in schulfrei.tage.
  async function ladeJahr(jahr) {
    const [ferien, feiertage] = await Promise.all([abruf("SchoolHolidays", jahr), abruf("PublicHolidays", jahr)]);
    return global.UnterrichtKern.wandleFeiertage(ferien, feiertage);
  }

  global.UnterrichtFerien = { ladeJahr };
})(window);
