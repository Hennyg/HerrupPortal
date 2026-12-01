// api/favoritter/index.js
//
// Gemmer den enkelte brugers stjernemarkerede links ("Mine favoritter")
// centralt i Dataverse, så valget følger brugeren over på tværs af enheder
// (i stedet for kun at ligge lokalt i browseren på én maskine).
//
// Tabel (i HerrupPortal-Dataverse-miljøet, peget ud af DV_HerrupPortal_URL): cr175_lch_favoritter
//   Sætnavn (bruges i URL'en): cr175_lch_favoritters
//   cr175_lch_favoritterid  (primær nøgle, autogenereret af Dataverse)
//   cr175_lch_mail          (tekst — én række pr. bruger, lowercase mail/UPN)
//   cr175_lch_favoritjson   (tekst — JSON med brugerens valg)
//       Nyt format:  {"ids":["guid1","guid2"],"sektioner":["andet","lely favoritter"],"sortering":{"andet":"az"}}
//       Gammelt format (læses stadig): ["guid1","guid2"]
//
// GET  /api/favoritter          → { ids: [...], sektioner: [...], sortering: {...} } for den indloggede bruger
// PUT  /api/favoritter          → body { ids?, sektioner?, sortering? } — det, der sendes
//                                 med, overskrives; det, der ikke sendes, beholdes
// POST /api/favoritter          → samme som PUT (nogle klienter foretrækker POST)
//
// "sektioner" er rækkefølgen af sektionerne på forsiden (nøgler i lowercase).
// "sortering" er brugerens valgte sortering pr. sektion: az, za eller std.
//
// Miljøvariabler: DV_TENANT_ID, HerrupPortal_ClientID, HerrupPortal_ClientSecret, DV_HerrupPortal_URL

const fetch = globalThis.fetch;

const TABLE   = "cr175_lch_favoritters";
const IDCOL   = "cr175_lch_favoritterid";
const MAILCOL = "cr175_lch_mail";
const JSONCOL = "cr175_lch_favoritjson";

// Fornuftig øvre grænse — beskytter mod at et korrupt/ondsindet payload
// vokser JSON-feltet ubegrænset.
const MAX_IDS = 500;
const MAX_SECTIONS = 50;
const SORT_MODES = ["az", "za", "std"];

function cleanSort(obj) {
  const out = {};
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj).slice(0, MAX_SECTIONS)) {
    const key = String(k).trim().toLowerCase().substring(0, 100);
    if (key && SORT_MODES.includes(v)) out[key] = v;
  }
  return out;
}

function json(context, status, body) {
  context.res = { status, headers: { "Content-Type": "application/json; charset=utf-8" }, body };
}

// Samme mønster som resten af API'et: brugerens mail slås op direkte i
// x-ms-client-principal-headeren (base64-encoded JSON), uden Graph-kald.
function getPrincipal(req) {
  const b64 = req.headers["x-ms-client-principal"];
  if (!b64) return null;
  try {
    return JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

async function getDataverseToken() {
  const tenant       = process.env.DV_TENANT_ID;
  const clientId     = process.env.HerrupPortal_ClientID;
  const clientSecret = process.env.HerrupPortal_ClientSecret;
  const dvUrl        = process.env.DV_HerrupPortal_URL;

  const missing = [];
  if (!tenant)       missing.push("DV_TENANT_ID");
  if (!clientId)     missing.push("HerrupPortal_ClientID");
  if (!clientSecret) missing.push("HerrupPortal_ClientSecret");
  if (!dvUrl)        missing.push("DV_HerrupPortal_URL");
  if (missing.length) throw new Error("Manglende miljøvariabler: " + missing.join(", "));

  const r = await fetch(
    `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type:    "client_credentials",
        client_id:     clientId,
        client_secret: clientSecret,
        scope:         `${dvUrl}/.default`
      })
    }
  );
  const j = await r.json();
  if (!r.ok) throw new Error(`token_error ${r.status}: ${j.error_description || JSON.stringify(j)}`);
  return j.access_token;
}

async function findRowByMail(token, dvUrl, mail) {
  const filter = encodeURIComponent(`${MAILCOL} eq '${mail.replace(/'/g, "''")}'`);
  const url = `${dvUrl}/api/data/v9.2/${TABLE}?$select=${IDCOL},${MAILCOL},${JSONCOL}&$filter=${filter}&$top=1`;

  const r = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "OData-MaxVersion": "4.0",
      "OData-Version": "4.0",
      Accept: "application/json"
    }
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`dataverse_error ${r.status}: ${j.error?.message || JSON.stringify(j)}`);
  return (j.value && j.value[0]) || null;
}

async function createRow(token, dvUrl, mail, data) {
  const r = await fetch(`${dvUrl}/api/data/v9.2/${TABLE}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "OData-MaxVersion": "4.0",
      "OData-Version": "4.0",
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ [MAILCOL]: mail, [JSONCOL]: JSON.stringify(data) })
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(`dataverse_error ${r.status}: ${j.error?.message || JSON.stringify(j)}`);
  }
}

async function updateRow(token, dvUrl, recordId, data) {
  const r = await fetch(`${dvUrl}/api/data/v9.2/${TABLE}(${recordId})`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "OData-MaxVersion": "4.0",
      "OData-Version": "4.0",
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ [JSONCOL]: JSON.stringify(data) })
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(`dataverse_error ${r.status}: ${j.error?.message || JSON.stringify(j)}`);
  }
}

const cleanList = (arr, max, lower = false) => Array.isArray(arr)
  ? [...new Set(arr.filter(x => typeof x === "string" && x.trim())
      .map(x => lower ? x.trim().toLowerCase().substring(0, 100) : x.trim()))].slice(0, max)
  : [];

// Læser både det gamle format (et array af id'er) og det nye ({ ids, sektioner })
function parseDataSafe(text) {
  try {
    const v = JSON.parse(text || "[]");
    if (Array.isArray(v)) return { ids: cleanList(v, MAX_IDS), sektioner: [], sortering: {} };
    return { ids: cleanList(v?.ids, MAX_IDS), sektioner: cleanList(v?.sektioner, MAX_SECTIONS, true), sortering: cleanSort(v?.sortering) };
  } catch {
    return { ids: [], sektioner: [], sortering: {} };
  }
}

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: "Ikke logget ind" });

  const mail = (principal.userDetails || "").toLowerCase().trim();
  if (!mail) return json(context, 401, { error: "Ingen mail på brugeren" });

  const method = (req.method || "GET").toUpperCase();

  try {
    const token = await getDataverseToken();
    const dvUrl = process.env.DV_HerrupPortal_URL;

    if (method === "GET") {
      const row = await findRowByMail(token, dvUrl, mail);
      const data = row ? parseDataSafe(row[JSONCOL]) : { ids: [], sektioner: [], sortering: {} };
      return json(context, 200, data);
    }

    if (method === "PUT" || method === "POST") {
      const body = req.body || {};
      const row = await findRowByMail(token, dvUrl, mail);
      const current = row ? parseDataSafe(row[JSONCOL]) : { ids: [], sektioner: [], sortering: {} };

      // Kun det, der sendes med, ændres – fx må et gem af stjerner ikke
      // nulstille sektionsrækkefølgen og omvendt.
      const data = {
        ids: Array.isArray(body.ids) ? cleanList(body.ids, MAX_IDS) : current.ids,
        sektioner: Array.isArray(body.sektioner) ? cleanList(body.sektioner, MAX_SECTIONS, true) : current.sektioner,
        sortering: body.sortering && typeof body.sortering === "object" ? { ...current.sortering, ...cleanSort(body.sortering) } : current.sortering
      };

      if (row) {
        await updateRow(token, dvUrl, row[IDCOL], data);
      } else {
        await createRow(token, dvUrl, mail, data);
      }
      return json(context, 200, { ok: true, ...data });
    }

    return json(context, 405, { error: "method_not_allowed" });
  } catch (e) {
    context.log("favoritter ERROR:", e.message);
    return json(context, 500, { error: e.message });
  }
};
