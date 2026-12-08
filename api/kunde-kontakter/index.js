// api/kunde-kontakter/index.js
// GET /api/kunde-kontakter → { kontakter: [{ kundenr, navn, ejer, tlf, mobil, mail }] }
//
// Kontaktpersoner fra Kontakter-appens postkasse (kontakter@lcherrup.dk) – bruges af
// "Udskriv kundeliste", tilen "Kontakter". Matches på kundenummer (Outlook-feltet
// companyName = "Kundenummer" i Kontakter-appen).
//
//   ejer = Kontaktnavn indeholder "(ejer)" (samme markering som IFS-importen laver)
//   mail = tom, hvis det kun er en pladsholder (nixNN@nix.dk)
//
// Kræver Graph-applikationstilladelsen Contacts.Read (samme som kontakt-sammenlign).
// Postkassen kan ændres med app setting KONTAKTER_MAILBOX. Caches 2 min.

const N = require("../_news");

const KILDE = () => String(process.env.KONTAKTER_MAILBOX || "kontakter@lcherrup.dk").trim();
const SELECT = "surname,givenName,displayName,companyName,emailAddresses,businessPhones,mobilePhone";

let cache = { at: 0, kontakter: null };

const txt = v => String(v ?? "").trim();
const erPladsholder = m => /^nix\d*@nix\.dk$/i.test(m);

function mapKontakt(c) {
  const kundenr = txt(c.companyName);
  const navn = txt(c.surname) || txt(c.displayName);
  const mail = (c.emailAddresses || []).map(e => txt(e.address)).find(m => m && !erPladsholder(m)) || "";
  return {
    kundenr,
    navn,
    ejer: /\(ejer\)/i.test(navn),
    tlf: (c.businessPhones || []).map(txt).filter(Boolean).join(", "),
    mobil: txt(c.mobilePhone),
    mail
  };
}

async function hentAlle(token) {
  const out = [];
  let url = `users/${encodeURIComponent(KILDE())}/contacts?$select=${SELECT}&$top=999`;
  for (let guard = 0; url && guard < 50; guard++) {
    const j = await N.graphJson(token, url);
    out.push(...(j.value || []));
    url = j["@odata.nextLink"] || null;
  }
  return out;
}

module.exports = async function (context, req) {
  if (!N.getPrincipal(req)) return N.json(context, 401, { error: "Ikke logget ind" });

  try {
    if (!cache.kontakter || Date.now() - cache.at > 2 * 60 * 1000) {
      const token = await N.graphToken();
      const rows = await hentAlle(token);
      cache = {
        at: Date.now(),
        kontakter: rows.map(mapKontakt).filter(k => k.kundenr && /\d/.test(k.kundenr) && k.navn)
      };
    }
    return N.json(context, 200, { kontakter: cache.kontakter, mailbox: KILDE() });
  } catch (e) {
    context.log("kunde-kontakter ERROR:", e.message);
    const hint = /403|Access is denied|Authorization_RequestDenied|ErrorAccessDenied/i.test(e.message)
      ? " – mangler appen Graph-tilladelsen Contacts.Read (applikation)?" : "";
    return N.json(context, 500, { error: e.message + hint });
  }
};
