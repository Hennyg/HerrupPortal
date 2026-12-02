// /api/datakvalitet/index.js
//
// GET /api/datakvalitet[?refresh=1]  ->  { afvigelser: [...], antal: {...}, kilder: {...}, beregnet }
//
// Sammenligner kundedata på tværs af:
//   K = Kundelisten          (Dataverse, kundeliste-miljøet: kunder + adresser)
//   U = Uniconta             (debitorer 8000…, via _unicontaKunder)
//   S = Salesforce           (tabellen lch_sf_account, CSV-import)
//   E = Kontakter i Entra    (gæstebrugere med kundenr. i companyName, "(ejer)" i efternavn)
//
// Kunderne kobles på kundenummeret. Uniconta bruger 8000xxxx, alle andre
// 008000xxxx – numrene fyldes derfor op til 10 cifre før sammenligning.
// Tekst sammenlignes uden hensyn til store/små bogstaver, mellemrum og tegn.
//
// Adgang: siden "datakvalitet" i _unicontaAccess.js (rollen
// portal_datakvalitet eller portal_admin). Resultatet caches 10 min.

const A = require("../_unicontaAccess");
const { fetchAll } = require("../_dvKunde");
const U = require("../_unicontaKunder");
const { graphGet } = require("../_graphKunde");

const SF_SET = process.env.SF_ENTITY_SET || "cr1eb_lch_sf_accounts";
const CACHE_MS = 10 * 60 * 1000;
let cache = { at: 0, data: null, pending: null };

// ── Normalisering ───────────────────────────────────────────────────────────
const t = v => String(v ?? "").trim();
function nr(v) {
  const d = t(v).replace(/\D/g, "");
  if (!d) return "";
  return d.length < 10 ? d.padStart(10, "0") : d;
}
const normTxt = v => t(v).toLowerCase().replace(/[^0-9a-zæøåäöüé]/g, "");
const normMail = v => t(v).toLowerCase();
function normTlf(v) {
  let d = t(v).replace(/\D/g, "");
  if (d.startsWith("0045")) d = d.slice(4);
  else if (d.startsWith("45") && d.length === 10) d = d.slice(2);
  return d;
}
const pn = v => t(v).replace(/\D/g, "");

// ── Hent data ───────────────────────────────────────────────────────────────
async function hentKundeliste() {
  const [kunder, adresser] = await Promise.all([
    fetchAll("cr1eb_lch_kundes?$select=cr1eb_lch_kundeid,cr1eb_lch_kundenr,cr1eb_lch_navn,cr1eb_lch_omraade,cr1eb_lch_aktiv&$top=5000"),
    fetchAll("cr1eb_lch_kundeadresses?$select=cr1eb_lch_adresse,cr1eb_lch_postnr,cr1eb_lch_by,_cr1eb_lch_kunde_value&$top=5000")
  ]);
  const adrByKunde = new Map();
  for (const a of adresser) {
    const id = a._cr1eb_lch_kunde_value;
    if (!id) continue;
    if (!adrByKunde.has(id)) adrByKunde.set(id, []);
    adrByKunde.get(id).push({ adresse: t(a.cr1eb_lch_adresse), postnr: t(a.cr1eb_lch_postnr), by: t(a.cr1eb_lch_by) });
  }
  return kunder.map(k => ({
    kundenr: nr(k.cr1eb_lch_kundenr),
    raw: t(k.cr1eb_lch_kundenr),
    navn: t(k.cr1eb_lch_navn),
    omraade: t(k.cr1eb_lch_omraade),
    aktiv: k.cr1eb_lch_aktiv === true,
    adresser: adrByKunde.get(k.cr1eb_lch_kundeid) || []
  })).filter(k => k.kundenr);
}

async function hentSalesforce() {
  const rows = await fetchAll(`${SF_SET}?$select=cr1eb_lch_name,cr1eb_lch_m3_kundenr,cr1eb_lch_serviceomrade,cr1eb_lch_phone,` +
    `cr1eb_lch_billing_street,cr1eb_lch_billing_postal_code,cr1eb_lch_city,cr1eb_lch_primary_contact_full_name,` +
    `cr1eb_lch_primary_contact_email,cr1eb_lch_primary_contact_mobile`);
  return rows.map(r => ({
    kundenr: nr(r.cr1eb_lch_m3_kundenr),
    raw: t(r.cr1eb_lch_m3_kundenr),
    navn: t(r.cr1eb_lch_name),
    omraade: t(r.cr1eb_lch_serviceomrade),
    adresse: t(r.cr1eb_lch_billing_street),
    postnr: t(r.cr1eb_lch_billing_postal_code),
    by: t(r.cr1eb_lch_city),
    kNavn: t(r.cr1eb_lch_primary_contact_full_name),
    kMail: t(r.cr1eb_lch_primary_contact_email),
    kMobil: t(r.cr1eb_lch_primary_contact_mobile)
  }));
}

async function hentKontakter() {
  const select = "id,displayName,mail,otherMails,userPrincipalName,userType,companyName,mobilePhone,businessPhones,surname";
  let path = `/users?$top=999&$select=${encodeURIComponent(select)}`;
  const out = [];
  for (let guard = 0; guard < 100 && path; guard++) {
    const page = await graphGet(path);
    for (const u of page?.value || []) {
      if (t(u.userType).toLowerCase() !== "guest") continue;
      const k = nr(u.companyName);
      if (!k || !/^0*8000\d+$/.test(k)) continue;
      const mail = t(u.mail) || t((u.otherMails || [])[0]);
      out.push({
        kundenr: k,
        navn: t(u.displayName).replace(/\s*\(ejer\)\s*$/i, ""),
        ejer: /\(ejer\)\s*$/i.test(t(u.surname)),
        mail: mail.toLowerCase().includes("@nix.dk") ? "" : mail,
        mobil: t(u.mobilePhone),
        tlf: t((u.businessPhones || [])[0])
      });
    }
    const nl = page?.["@odata.nextLink"];
    path = nl ? nl.replace("https://graph.microsoft.com/v1.0", "") : null;
  }
  return out;
}

// ── Sammenligning ───────────────────────────────────────────────────────────
function beregn(K, Uni, S, E, fejl) {
  const out = [];
  const add = (type, kundenr, navn, felt, v, note = "") =>
    out.push({ type, kundenr, navn, felt, kundeliste: v.k ?? "", uniconta: v.u ?? "", salesforce: v.s ?? "", kontakter: v.e ?? "", note });

  const groupBy = (arr) => { const m = new Map(); arr.forEach(x => { if (!m.has(x.kundenr)) m.set(x.kundenr, []); m.get(x.kundenr).push(x); }); return m; };
  const kMap = groupBy(K), uMap = groupBy(Uni || []), sMap = groupBy(S || []), eMap = groupBy(E || []);
  const harU = !!Uni, harS = !!S, harE = !!E;
  const jaNej = b => (b ? "Aktiv" : "Inaktiv");

  // Dubletter
  for (const [n, list] of kMap) if (list.length > 1) add("Dublet", n, list[0].navn, "Kundenr.", { k: `${list.length} kunder` }, "Samme kundenr. flere gange i kundelisten");
  for (const [n, list] of sMap) if (list.length > 1) add("Dublet", n, list[0].navn, "M3 Customer Number", { s: `${list.length} accounts` }, "Samme M3-nr. flere gange i Salesforce");

  for (const [n, [k]] of kMap) {
    const u = uMap.get(n)?.[0], s = sMap.get(n)?.[0], e = eMap.get(n) || [];

    // Mangler
    if (harU && k.aktiv && !u) add("Mangler", n, k.navn, "Uniconta", { k: "Aktiv", u: "Findes ikke" }, "Aktiv i kundelisten, men ikke i Uniconta");
    if (harS && k.aktiv && !s) add("Mangler", n, k.navn, "Salesforce", { k: "Aktiv", s: "Findes ikke" }, "Aktiv i kundelisten, men ikke i Salesforce");
    if (harE && k.aktiv && !e.length) add("Mangler", n, k.navn, "Kontakter", { k: "Aktiv", e: "Ingen kontakter" }, "Ingen kontaktpersoner i Entra med dette kundenr.");

    // Status
    if (u && u.aktiv !== k.aktiv) add("Status", n, k.navn, "Aktiv", { k: jaNej(k.aktiv), u: jaNej(u.aktiv) }, "Aktiv/inaktiv er forskellig");

    // Navn
    if (u && u.navn && k.navn && normTxt(u.navn) !== normTxt(k.navn)) add("Navn", n, k.navn, "Navn", { k: k.navn, u: u.navn });
    if (s && s.navn && k.navn && normTxt(s.navn) !== normTxt(k.navn)) add("Navn", n, k.navn, "Navn", { k: k.navn, s: s.navn });

    // Serviceområde (kundelistens område = Service Area i Salesforce)
    if (s && s.omraade && k.omraade && normTxt(s.omraade) !== normTxt(k.omraade)) add("Område", n, k.navn, "Serviceområde", { k: k.omraade, s: s.omraade });
    else if (s && !!s.omraade !== !!k.omraade) add("Område", n, k.navn, "Serviceområde", { k: k.omraade || "(tom)", s: s.omraade || "(tom)" });

    // Adresse: Salesforce-faktureringsadressen skal findes blandt kundens adresser
    if (s && s.adresse) {
      const match = k.adresser.some(a => normTxt(a.adresse) === normTxt(s.adresse) && (!pn(a.postnr) || !pn(s.postnr) || pn(a.postnr) === pn(s.postnr)));
      if (!match) add("Adresse", n, k.navn, "Billing address",
        { k: k.adresser.map(a => `${a.adresse}, ${a.postnr} ${a.by}`.trim()).join(" | ") || "(ingen adresser)", s: `${s.adresse}, ${s.postnr} ${s.by}`.trim() },
        "Salesforce-adressen findes ikke blandt kundens adresser");
    }

    // Salesforce primær kontakt skal findes som kontakt i Entra (mail eller mobil)
    if (harE && s && (s.kMail || s.kMobil) && e.length) {
      const ok = e.some(c => (s.kMail && normMail(c.mail) === normMail(s.kMail)) ||
                             (s.kMobil && [c.mobil, c.tlf].some(x => x && normTlf(x) === normTlf(s.kMobil))));
      if (!ok) add("Kontakt", n, k.navn, "Primary Contact",
        { s: [s.kNavn, s.kMail, s.kMobil].filter(Boolean).join(" · "), e: e.map(c => c.navn + (c.ejer ? " (ejer)" : "")).join(", ") },
        "Salesforce' primære kontakt findes ikke blandt kontakterne (mail/mobil)");
    }
  }

  // Findes andre steder, men ikke i kundelisten
  if (harU) for (const [n, [u]] of uMap) if (u.aktiv && !kMap.has(n)) add("Kun i ét system", n, u.navn, "Kundelisten", { k: "Findes ikke", u: "Aktiv" }, "Aktiv i Uniconta, men ikke i kundelisten");
  if (harS) for (const [n, [s]] of sMap) if (!kMap.has(n)) add("Kun i ét system", n, s.navn, "Kundelisten", { k: "Findes ikke", s: s.navn }, "Findes i Salesforce, men ikke i kundelisten");
  if (harE) for (const [n, list] of eMap) if (!kMap.has(n)) add("Kun i ét system", n, "", "Kundelisten",
    { k: "Findes ikke", e: list.map(c => c.navn).join(", ") }, "Kontakter på et kundenr., der ikke findes i kundelisten");

  // Tilføj aktiv-status fra kundelisten, så listen kan filtreres på den
  const aktivMap = new Map(K.map(k => [k.kundenr, k.aktiv]));
  out.forEach(r => { r.kundeAktiv = aktivMap.has(r.kundenr) ? aktivMap.get(r.kundenr) : null; });
  out.sort((a, b) => a.type.localeCompare(b.type, "da") || a.kundenr.localeCompare(b.kundenr));

  const antal = {};
  out.forEach(r => { antal[r.type] = (antal[r.type] || 0) + 1; });
  return {
    afvigelser: out,
    antal,
    kilder: {
      kundeliste: { antal: K.length, aktive: K.filter(k => k.aktiv).length },
      uniconta: Uni ? { antal: Uni.length } : { fejl: fejl.uniconta },
      salesforce: S ? { antal: S.length } : { fejl: fejl.salesforce },
      kontakter: E ? { antal: E.length } : { fejl: fejl.kontakter }
    },
    beregnet: new Date().toISOString()
  };
}

async function compute(context) {
  const fejl = {};
  const safe = (name, p) => p.catch(e => { context.log.warn(`datakvalitet: ${name} fejlede:`, e.message); fejl[name] = e.message; return null; });
  const [K, Uni, S, E] = await Promise.all([
    hentKundeliste(),                                   // uden kundelisten giver rapporten ingen mening
    safe("uniconta", U.unicontaKunder()),
    safe("salesforce", hentSalesforce()),
    safe("kontakter", hentKontakter())
  ]);
  return beregn(K, Uni, S, E, fejl);
}

module.exports = async function (context, req) {
  const user = await A.requireUniconta(context, req, "datakvalitet");
  if (!user) return;
  try {
    const force = String(req.query?.refresh || "") === "1";
    if (force || !cache.data || Date.now() - cache.at > CACHE_MS) {
      if (!cache.pending) {
        cache.pending = compute(context)
          .then(d => { cache = { at: Date.now(), data: d, pending: null }; return d; })
          .catch(e => { cache.pending = null; throw e; });
      }
      await cache.pending;
    }
    return A.json(context, 200, cache.data);
  } catch (e) {
    context.log.error("datakvalitet:", e);
    return A.json(context, 500, { error: e.message });
  }
};

module.exports.beregn = beregn;   // til test
