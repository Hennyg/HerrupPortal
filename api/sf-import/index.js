// /api/sf-import/index.js
//
// Import af Salesforce-rapporter (CSV) til tabellen lch_sf_account.
// Browseren læser CSV-filen og sender rækkerne hertil i bidder.
//
//   GET  /api/sf-import                      -> { kolonner: { "CSV-overskrift": "dv_kolonne" }, felter: [...] }
//   POST /api/sf-import  { rows, blankClears } -> { behandlet, fejl: [...], ukendte: [...], springet }
//   POST /api/sf-import?action=sletalle       -> { slettet }   (kun til testfasen)
//
// Rækkerne flettes via nøglen M3 Customer Number (lch_m3_kundenr): findes
// kunden, opdateres kun de kolonner, der er i filen – resten røres ikke. Så
// rapport 1 (kontakter/adresse) og rapport 2 (gård/besætning) kan begge
// importeres og ender på samme række. Tomme felter i filen springes over,
// medmindre blankClears = true.
//
// Kolonner i CSV-filen, som ikke findes i tabellen, ignoreres og meldes tilbage.
// Adgang: portal_admin / portal_herrup_portal_admin, eller rollerne i
// app-setting SF_IMPORT_ROLES (kommasepareret).

const { dvFetch, fetchAll } = require("../_dvKunde");
const A = require("../_unicontaAccess");

const LOGICAL = "cr1eb_lch_sf_account";
const SET = process.env.SF_ENTITY_SET || "cr1eb_lch_sf_accounts";
const ID = "cr1eb_lch_sf_accountid";
const KEY = "cr1eb_lch_m3_kundenr";
const MAX_ROWS = 500;          // pr. kald
const PARALLEL = 6;

// CSV-overskrift (begge rapporter) -> kolonne i Dataverse
const MAP = {
  "M3 Customer Number": KEY,
  "Account Name": "cr1eb_lch_name",
  // Rapport 1
  "Service Area": "cr1eb_lch_serviceomrade",
  "Phone": "cr1eb_lch_phone",
  "Invoice Email": "cr1eb_lch_invoice_email",
  "Billing Street": "cr1eb_lch_billing_street",
  "Billing Zip/Postal Code": "cr1eb_lch_billing_postal_code",
  "Billing City": "cr1eb_lch_city",
  "Billing Country": "cr1eb_lch_country",
  "Primary Contact: Full Name": "cr1eb_lch_primary_contact_full_name",
  "Primary Contact: Salutation": "cr1eb_lch_primary_contact_salutation",
  "Primary Contact: First Name": "cr1eb_lch_primary_contact_first_name",
  "Primary Contact: Last Name": "cr1eb_lch_primary_contact_last_name",
  "Primary Contact: Mobile": "cr1eb_lch_primary_contact_mobile",
  "Primary Contact: Phone": "cr1eb_lch_primary_contact_phone",
  "Primary Contact: Email": "cr1eb_lch_primary_contact_email",
  // Rapport 2
  "VAT Number": "cr1eb_lch_vat_number",
  "Farm Number": "cr1eb_lch_farm_number",
  "Primary Contact": "cr1eb_lch_primary_contact_full_name",
  "Email": "cr1eb_lch_primary_contact_email",
  "Account: Phone": "cr1eb_lch_phone",
  "Milking Cows": "cr1eb_lch_milking_cows",
  "Youngstock": "cr1eb_lch_youngstock",
  "Beef Cattle": "cr1eb_lch_beef_cattle",
  "Bulls Herd Size": "cr1eb_lch_bulls_herd_size",
  "Dairy XL": "cr1eb_lch_dairy_xl",
  "Total Milk Produced Per Day (Kg)": "cr1eb_lch_milk_per_day_kg",
  "Type of Barn Floor": "cr1eb_lch_barn_floor_type",
  "Farm Size (ha)": "cr1eb_lch_farm_size_ha",
  "Farm's Field Size (Ha)": "cr1eb_lch_field_size_ha",
  "Type of Barn": "cr1eb_lch_barn_type",
  "Number of Barns": "cr1eb_lch_number_of_barns",
  "Floor Cleaning": "cr1eb_lch_floor_cleaning",
  "Grazing": "cr1eb_lch_grazing",
  "Manure System Make": "cr1eb_lch_manure_make",
  "Manure System Install Year": "cr1eb_lch_manure_install_year",
  "Milk Installation": "cr1eb_lch_milk_installation",
  "Milk Installation Make": "cr1eb_lch_milk_installation_make",
  "Milk Installation Install Year": "cr1eb_lch_milk_install_year",
  "Number of Installations": "cr1eb_lch_number_of_installations",
  "Feeding System": "cr1eb_lch_feeding_system",
  "Feeding System Make": "cr1eb_lch_feeding_make",
  "Feeding System Install Year": "cr1eb_lch_feeding_install_year",
  "Feed Pushing": "cr1eb_lch_feed_pushing",
  "Account Record Type": "cr1eb_lch_record_type",
  "Customer Type": "cr1eb_lch_customer_type",
  "Account Status": "cr1eb_lch_account_status",
  "Account Owner": "cr1eb_lch_account_owner"
};
// Overskrifter sammenlignes uden hensyn til store/små bogstaver og mellemrum
const normH = h => String(h ?? "").replace(/^\ufeff/, "").trim().toLowerCase().replace(/\s+/g, " ");
const MAP_N = new Map(Object.entries(MAP).map(([h, c]) => [normH(h), c]));

const ADMIN = ["portal_admin", "portal_herrup_portal_admin"];
const importRoles = () => [...ADMIN, ...String(process.env.SF_IMPORT_ROLES || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean)];
const canImport = user => (user.roles || []).some(r => importRoles().includes(String(r).toLowerCase()));

// ── Tabellens kolonner (type og længde) – caches 10 min ─────────────────────
let meta = { at: 0, cols: null };
async function columns() {
  if (meta.cols && Date.now() - meta.at < 10 * 60 * 1000) return meta.cols;
  const base = `EntityDefinitions(LogicalName='${LOGICAL}')/Attributes`;
  const [all, str] = await Promise.all([
    dvFetch(`${base}?$select=LogicalName,AttributeType`),
    dvFetch(`${base}/Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=LogicalName,MaxLength`).catch(() => ({ value: [] }))
  ]);
  const cols = new Map();
  for (const a of all?.value || []) cols.set(a.LogicalName, { type: a.AttributeType, max: null });
  for (const a of str?.value || []) if (cols.has(a.LogicalName)) cols.get(a.LogicalName).max = a.MaxLength;
  meta = { at: Date.now(), cols };
  return cols;
}

// ── Værdier ─────────────────────────────────────────────────────────────────
const t = v => String(v ?? "").trim();
function m3(v) {
  const s = t(v).replace(/\s/g, "");
  return /^\d+$/.test(s) && s.length < 10 ? s.padStart(10, "0") : s;
}
// "1.234,5" / "1234,5" / "1234.5" / "1,234.5" -> tal
function num(v) {
  let s = t(v).replace(/\s|\u00a0/g, "");
  if (!s) return null;
  const c = s.lastIndexOf(","), p = s.lastIndexOf(".");
  if (c >= 0 && p >= 0) s = c > p ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (c >= 0) s = s.replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
function convert(value, col) {
  const s = t(value);
  switch (col.type) {
    case "Integer": case "BigInt": {
      const n = num(s); if (n === null) return null;
      if (Number.isNaN(n)) throw new Error(`"${s}" er ikke et tal`);
      return Math.round(n);
    }
    case "Decimal": case "Double": case "Money": {
      const n = num(s); if (n === null) return null;
      if (Number.isNaN(n)) throw new Error(`"${s}" er ikke et tal`);
      return n;
    }
    case "Boolean":
      if (!s) return null;
      return /^(ja|yes|true|1|sand|x)$/i.test(s);
    case "String": case "Memo":
      if (!s) return null;
      return col.max ? s.slice(0, col.max) : s;
    default:
      throw new Error(`kolonnetypen ${col.type} understøttes ikke`);
  }
}

async function runParallel(items, fn) {
  const q = items.slice();
  await Promise.all(Array.from({ length: Math.min(PARALLEL, q.length) }, async () => {
    while (q.length) await fn(q.shift());
  }));
}

module.exports = async function (context, req) {
  const user = await A.requireUniconta(context, req, "salesforce");
  if (!user) return;
  if (!canImport(user)) return A.json(context, 403, { error: "Import kræver portal_admin" });

  try {
    // Kolonneoversigt til browseren
    if (req.method === "GET") {
      const cols = await columns();
      return A.json(context, 200, {
        kolonner: MAP,
        mangler: [...new Set(Object.values(MAP))].filter(c => !cols.has(c))
      });
    }

    // Slet alle rækker (testfase)
    if (String(req.query?.action || "") === "sletalle") {
      const rows = await fetchAll(`${SET}?$select=${ID}`);
      let slettet = 0;
      await runParallel(rows, async r => {
        await dvFetch(`${SET}(${r[ID]})`, { method: "DELETE" });
        slettet++;
      });
      context.log(`sf-import: ${user.email || user.userId} slettede ${slettet} rækker`);
      return A.json(context, 200, { slettet });
    }

    // Import / fletning
    const body = req.body || {};
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) return A.json(context, 400, { error: "Ingen rækker" });
    if (rows.length > MAX_ROWS) return A.json(context, 400, { error: `Højst ${MAX_ROWS} rækker pr. kald` });
    const blankClears = body.blankClears === true;
    const cols = await columns();

    // Overskrifterne i filen -> kolonner, der findes i tabellen
    const headers = Object.keys(rows[0] || {});
    const mapped = [], ukendte = [];
    for (const h of headers) {
      const c = MAP_N.get(normH(h));
      if (c && cols.has(c)) mapped.push([h, c]);
      else ukendte.push(c ? `${h} (kolonnen ${c} findes ikke i tabellen)` : h);
    }
    const keyHeader = mapped.find(([, c]) => c === KEY)?.[0];
    if (!keyHeader) return A.json(context, 400, { error: "Filen har ingen kolonne \"M3 Customer Number\"" });

    const fejl = [];
    let behandlet = 0, springet = 0;
    await runParallel(rows, async row => {
      const key = m3(row[keyHeader]);
      if (!key) { springet++; return; }
      const data = {};
      try {
        for (const [h, c] of mapped) {
          if (c === KEY) continue;
          const v = convert(row[h], cols.get(c));
          if (v === null && !blankClears) continue;
          data[c] = v;
        }
        // PATCH med alternativ nøgle = opret eller opdater (upsert)
        await dvFetch(`${SET}(${KEY}='${key.replace(/'/g, "''")}')`, { method: "PATCH", body: data });
        behandlet++;
      } catch (e) {
        fejl.push({ m3: key, fejl: String(e.message || e).replace(/^dv_error \d+:\s*/, "").slice(0, 300) });
      }
    });

    return A.json(context, 200, { behandlet, springet, fejl, ukendte });
  } catch (e) {
    context.log.error("sf-import:", e);
    return A.json(context, 500, { error: e.message });
  }
};

module.exports._test = { num, m3, convert, MAP_N, normH };
