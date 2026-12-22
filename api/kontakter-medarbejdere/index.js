// GET /api/kontakter-medarbejdere → { medarbejdere: [...] }   (kun portal_admin)
//
// Kontrolliste – funktionen LÆSER kun og opretter eller retter ingenting:
//   kontrol  Entra ID's telefon/adresse holdt op mod Privat-kortet på herrup.html
//            og adressen på medarbejderens kontakt i kontakter@
//   plan     de to kontakter, der kan oprettes i kontakter@: én med nummeret fra
//            Entra ID og én med nummeret fra Privat-kortet
//
// Har medarbejderen valgt ikke at vise telefon/adresse for kolleger, sendes selve
// oplysningen ikke til browseren, og den private kontakt kan ikke oprettes (den
// ville ellers ende på alles telefoner).

const N = require("../_news");
const M = require("../_medarbejder");
const K = require("../_kontakter");
const { F } = M;

const GROUP_NAME = "Alle - lely center herrup";   // samme gruppe som personalelisten
const mailKey = v => K.text(v).toLowerCase();

// "+45 12 34 56 78" / "004512345678" / "12345678" → "12345678". Udenlandske beholder landekoden.
function tlf(v) {
  const s = K.text(v);
  let d = s.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 10 && d.startsWith("45")) d = d.slice(2);
  return d;
}
function gyldig(v) {
  const s = K.text(v), d = tlf(v);
  return /^\s*(\+|00)/.test(s) ? (d.length === 8 || (d.length >= 9 && d.length <= 15)) : d.length === 8;
}
const adrNorm = v => K.text(v).toLowerCase().replace(/[^0-9a-zæøåäöüé]/g, "");

async function hentMedlemmer() {
  const token = await N.graphToken();
  const g = await N.graphJson(token, `groups?$filter=${encodeURIComponent(`displayName eq '${GROUP_NAME}'`)}&$select=id`);
  const id = g.value?.[0]?.id;
  if (!id) throw new Error(`Gruppe ikke fundet: "${GROUP_NAME}"`);
  const out = new Map();
  let url = `groups/${id}/transitiveMembers/microsoft.graph.user?$top=999&$select=id,displayName,mail,userPrincipalName,jobTitle,department,accountEnabled,mobilePhone,businessPhones,streetAddress,postalCode,city`;
  for (let guard = 0; url && guard < 50; guard++) {
    const j = await N.graphJson(token, url);
    for (const u of j.value || []) if (u.accountEnabled !== false) out.set(u.id, u);
    url = j["@odata.nextLink"] || null;
  }
  return [...out.values()];
}

function kontrolTlf(entra, privat, vises) {
  const p = tlf(privat);
  const felter = [entra.tlf && tlf(entra.tlf) === p && "Primær telefon", entra.mobil && tlf(entra.mobil) === p && "Mobil"].filter(Boolean);
  if (!p) return { kode: "tom", tekst: "Privat telefon er ikke udfyldt" };
  if (felter.length) {
    return vises ? { kode: "ens", tekst: `Står i Entra ID som ${felter.join(" og ")}` }
                 : { kode: "obs", tekst: `Skal være skjult, men står i Entra ID som ${felter.join(" og ")}` };
  }
  return { kode: "forskel", tekst: "Det private nummer står ikke i Entra ID" };
}

function kontrolAdr(entra, privat, vises) {
  const e = adrNorm(entra), p = adrNorm(privat);
  if (!e && !p) return { kode: "tom", tekst: "Ingen adresse" };
  if (!p) return { kode: "tom", tekst: "Privat adresse er ikke udfyldt" };
  if (e === p) return vises ? { kode: "ens", tekst: "Ens" } : { kode: "obs", tekst: "Skal være skjult, men står i Entra ID" };
  return { kode: "forskel", tekst: e ? "Forskellig" : "Står ikke i Entra ID" };
}

// Adressen på kontakten i kontakter@: holdes op mod Privat-kortet, ellers mod Entra ID.
// En kontakt har op til tre adresser – det er nok, at én af dem passer.
function kontrolKontakt(kontakt, entra, privat, vises) {
  if (!kontakt) return { kode: "ingen", tekst: "Ingen kontakt fundet på mail eller nummer" };
  const har = kontakt.adresser.map(adrNorm);
  const p = adrNorm(privat), e = adrNorm(entra);
  if (p && har.includes(p)) return vises ? { kode: "ens", tekst: "Samme som Privat-kort" } : { kode: "obs", tekst: "Skal være skjult, men står på kontakten" };
  if (!p && !e) return { kode: har.length ? "forskel" : "tom", tekst: har.length ? "Står kun på kontakten" : "Ingen adresse" };
  if (!har.length) return { kode: "forskel", tekst: "Kontakten har ingen adresse" };
  if (p) return { kode: "forskel", tekst: `Forskellig fra Privat-kort${e ? (har.includes(e) ? ", samme som Entra ID" : " og Entra ID") : ""}` };
  return har.includes(e) ? { kode: "ens", tekst: "Samme som Entra ID" } : { kode: "forskel", tekst: "Forskellig fra Entra ID" };
}

module.exports = async function (context, req) {
  if (!await K.requireAccess(context, req, { portalAdmin: true })) return;
  try {
    const [members, rows, outlook] = await Promise.all([
      hentMedlemmer(),
      M.dvGetAll(`${M.TABLE}?$select=${[F.mail, F.privatTlf, F.telefonVises, F.privatAdresse, F.privatPostby, F.adresseVises].join(",")}`),
      K.hentKontakter()
    ]);

    const privatByMail = new Map();
    for (const r of rows) {
      const k = mailKey(r[F.mail]);
      const old = privatByMail.get(k);
      if (k && (!old || (!K.text(old[F.privatTlf]) && K.text(r[F.privatTlf])))) privatByMail.set(k, r);
    }

    // Alle numre og mails, der allerede findes på en kontakt i kontakter@
    const byTlf = new Map(), byMail = new Map(), kontaktByTlf = new Map();
    for (const c of outlook) {
      const navn = K.text(c.displayName) || "(uden navn)";
      const nr = [...(c.businessPhones || []), c.mobilePhone].map(K.text).filter(Boolean);
      const m = K.fromContact(c);
      const info = { navn, nr, adresser: [m.adr1, m.adr2, m.adr3].filter(Boolean) };
      for (const n of nr) if (tlf(n) && !byTlf.has(tlf(n))) { byTlf.set(tlf(n), navn); kontaktByTlf.set(tlf(n), info); }
      for (const e of c.emailAddresses || []) if (mailKey(e?.address) && !byMail.has(mailKey(e.address))) byMail.set(mailKey(e.address), info);
    }

    const medarbejdere = members.map(u => {
      const mails = [mailKey(u.mail), mailKey(u.userPrincipalName)].filter(Boolean);
      const p = mails.map(m => privatByMail.get(m)).find(Boolean) || {};
      const navn = K.text(u.displayName);
      const entra = {
        tlf: (u.businessPhones || []).map(K.text).find(Boolean) || "",
        mobil: K.text(u.mobilePhone),
        adresse: K.formatAddress(u.streetAddress, u.postalCode, u.city)
      };
      const privatTlf = K.text(p[F.privatTlf]);
      const privatAdr = [K.text(p[F.privatAdresse]), K.text(p[F.privatPostby])].filter(Boolean).join(", ");
      const tlfVises = M.fromJaNej(p[F.telefonVises]);
      const adrVises = M.fromJaNej(p[F.adresseVises]);

      // ── Kontakt 1: nummeret fra Entra ID (primær telefon, ellers mobil) ──
      const arbNr = entra.tlf || entra.mobil;
      const arbejde = { navn, nummer: arbNr, kode: "kan", tekst: "Kan oprettes" };
      const samme = mails.map(m => byMail.get(m)).find(Boolean);
      if (!arbNr) Object.assign(arbejde, { kode: "kanikke", tekst: "Intet nummer i Entra ID" });
      else if (!gyldig(arbNr)) Object.assign(arbejde, { kode: "kanikke", tekst: "Nummeret i Entra ID er ikke ét gyldigt nummer" });
      else if (byTlf.has(tlf(arbNr))) Object.assign(arbejde, { kode: "findes", tekst: `Nummeret findes på kontakten "${byTlf.get(tlf(arbNr))}"` });
      else if (samme) Object.assign(arbejde, { kode: "tjek", tekst: `Mailen findes på "${samme.navn}" med ${samme.nr.length ? `nummer ${samme.nr.join(" / ")}` : "intet nummer"} – ret den i stedet for at oprette` });
      if (entra.tlf && entra.mobil && tlf(entra.tlf) !== tlf(entra.mobil)) arbejde.note = `Entra ID har også Mobil ${entra.mobil}`;

      // ── Kontakt 2: nummeret fra Privat-kortet ──
      const privat = { navn: `${navn} (privat)`, nummer: tlfVises ? privatTlf : "", kode: "kan", tekst: "Kan oprettes" };
      if (!privatTlf) Object.assign(privat, { kode: "kanikke", tekst: "Privat telefon er ikke udfyldt" });
      else if (!tlfVises) Object.assign(privat, { kode: "kanikke", tekst: "Udfyldt, men medarbejderen har valgt ikke at vise det for kolleger" });
      else if (!gyldig(privatTlf)) Object.assign(privat, { kode: "kanikke", tekst: "Privat telefon er ikke ét gyldigt nummer" });
      else if (arbNr && tlf(privatTlf) === tlf(arbNr)) Object.assign(privat, { kode: "samme", tekst: "Samme nummer som i Entra ID – én kontakt er nok" });
      else if (byTlf.has(tlf(privatTlf))) Object.assign(privat, { kode: "findes", tekst: `Nummeret findes på kontakten "${byTlf.get(tlf(privatTlf))}"` });

      // Medarbejderens kontakt i kontakter@: på mail, ellers på Entra-nummeret
      const kontakt = samme || [entra.tlf, entra.mobil].filter(Boolean).map(n => kontaktByTlf.get(tlf(n))).find(Boolean) || null;

      return {
        id: u.id, navn, mail: K.text(u.mail || u.userPrincipalName), titel: K.text(u.jobTitle), afdeling: K.text(u.department),
        entra,
        privat: {
          tlf: tlfVises ? privatTlf : "", tlfSkjult: !!privatTlf && !tlfVises,
          adresse: adrVises ? privatAdr : "", adresseSkjult: !!privatAdr && !adrVises
        },
        kontakt: kontakt && { navn: kontakt.navn, adresser: kontakt.adresser },
        kontrol: { kontakt: kontrolKontakt(kontakt, entra.adresse, privatAdr, adrVises), tlf: kontrolTlf(entra, privatTlf, tlfVises), adresse: kontrolAdr(entra.adresse, privatAdr, adrVises) },
        plan: { arbejde, privat }
      };
    }).sort((a, b) => a.navn.localeCompare(b.navn, "da"));

    return K.json(context, 200, { medarbejdere });
  } catch (e) { return K.fail(context, "kontakter-medarbejdere", e); }
};
