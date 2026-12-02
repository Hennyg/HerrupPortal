// /api/sf-kontakter/index.js
//
// GET /api/sf-kontakter  ->  { items: [...], hentet }
//
// Kunder og primære kontakter fra Salesforce (tabellen lch_sf_account i
// kundeliste-miljøet, KL_DV_URL). Data importeres fra en CSV-fil.
// Adgang: rollen portal_salesforce_kontakter (eller portal_admin), styret i
// _unicontaAccess.js (siden "salesforce"). Kan ændres med app-setting
// SALESFORCE_KONTAKTER_ROLES. Entity set kan ændres med SF_ENTITY_SET.

const { fetchAll } = require("../_dvKunde");
const A = require("../_unicontaAccess");

const ENTITY_SET = process.env.SF_ENTITY_SET || "cr1eb_lch_sf_accounts";
const F = {
  id:          "cr1eb_lch_sf_accountid",
  navn:        "cr1eb_lch_name",
  m3:          "cr1eb_lch_m3_kundenr",
  omraade:     "cr1eb_lch_serviceomrade",
  telefon:     "cr1eb_lch_phone",
  fakturaMail: "cr1eb_lch_invoice_email",
  adresse:     "cr1eb_lch_billing_street",
  postnr:      "cr1eb_lch_billing_postal_code",
  by:          "cr1eb_lch_city",
  land:        "cr1eb_lch_country",
  kNavn:       "cr1eb_lch_primary_contact_full_name",
  kTitel:      "cr1eb_lch_primary_contact_salutation",
  kFornavn:    "cr1eb_lch_primary_contact_first_name",
  kEfternavn:  "cr1eb_lch_primary_contact_last_name",
  kMobil:      "cr1eb_lch_primary_contact_mobile",
  kTelefon:    "cr1eb_lch_primary_contact_phone",
  kMail:       "cr1eb_lch_primary_contact_email"
};

// Svaret huskes 5 min. pr. Functions-instans
const CACHE_MS = 5 * 60 * 1000;
let cache = { at: 0, items: null };

const t = v => String(v ?? "").trim();

module.exports = async function (context, req) {
  const user = await A.requireUniconta(context, req, "salesforce");
  if (!user) return;

  try {
    const force = String(req.query?.refresh || "") === "1";
    if (force || !cache.items || Date.now() - cache.at > CACHE_MS) {
      const select = [...new Set(Object.values(F)), "modifiedon"].join(",");
      const rows = await fetchAll(`${ENTITY_SET}?$select=${select}&$orderby=${F.navn} asc`);
      const items = rows.map(r => {
        const o = { opdateret: r.modifiedon || null };
        for (const [k, f] of Object.entries(F)) o[k] = t(r[f]);
        if (!o.kNavn) o.kNavn = [o.kFornavn, o.kEfternavn].filter(Boolean).join(" ");
        return o;
      });
      cache = { at: Date.now(), items };
    }
    const importRoles = ["portal_admin", "portal_herrup_portal_admin",
      ...String(process.env.SF_IMPORT_ROLES || "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean)];
    const canImport = (user.roles || []).some(r => importRoles.includes(String(r).toLowerCase()));
    return A.json(context, 200, { items: cache.items, hentet: new Date(cache.at).toISOString(), canImport });
  } catch (e) {
    context.log.error("sf-kontakter:", e);
    const mangler = /does not exist|Resource not found|0x80060888/i.test(e.message);
    return A.json(context, 500, {
      error: mangler ? `Tabellen ${ENTITY_SET} blev ikke fundet i kundeliste-miljøet (sæt evt. app-setting SF_ENTITY_SET)` : e.message
    });
  }
};
