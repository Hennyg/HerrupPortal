// api/_kontakter.js
// Fælles for Kontakter (kontakter.html, kontakter_entra.html, kontakter_log.html).
//
// App settings:
//   KONTAKTER_CLIENT_ID / KONTAKTER_CLIENT_SECRET  app-registreringen fra den gamle
//                                                  Kontakter-app (dens CLIENT_ID/CLIENT_SECRET)
//   KONTAKTER_DATAVERSE_URL                        miljøet med kontaktloggen (gl. DATAVERSE_URL)
//   KONTAKTER_MAILBOX                              valgfri, standard kontakter@lcherrup.dk
//   DV_TENANT_ID                                   findes i forvejen
//
// Adgang: rollen portal_kontakter / portal_kontakteradmin – enten som app-rolle på
// portalens login-app eller som medlemskab af de to Entra-grupper, den gamle app brugte.
// portal_admin har altid adgang til det hele.

const N = require("./_news");

const GROUPS = {
  portal_kontakter: "5f86cf0d-b664-4f18-9f6c-60ed4f9fd0e7",
  portal_kontakteradmin: "34c9c625-939c-4500-b370-f23d3e6cc6ae"
};
const LOG_SET = "crd52_lch_kontaktlogs";
const mailbox = () => String(process.env.KONTAKTER_MAILBOX || "kontakter@lcherrup.dk").trim();
const text = v => String(v ?? "").trim();
const json = N.json;

// ── Adgang ──────────────────────────────────────────────────────────────────
const accessCache = new Map();

async function access(me) {
  const hit = accessCache.get(me.userId);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.value;

  const roles = new Set((await N.lookupRoles(me)).map(r => String(r).toLowerCase()));
  const isPortalAdmin = roles.has("portal_admin") || roles.has("portal_herrup_portal_admin");
  if (!isPortalAdmin) {
    const token = await N.graphToken();
    const j = await N.graphJson(token, `users/${encodeURIComponent(me.userId)}/checkMemberGroups`, {
      method: "POST",
      body: JSON.stringify({ groupIds: Object.values(GROUPS) })
    });
    for (const [role, id] of Object.entries(GROUPS)) if ((j.value || []).includes(id)) roles.add(role);
  }
  const admin = isPortalAdmin || roles.has("portal_kontakteradmin");
  const value = { portalAdmin: isPortalAdmin, admin, bruger: admin || roles.has("portal_kontakter") };
  if (accessCache.size > 500) accessCache.clear();
  accessCache.set(me.userId, { at: Date.now(), value });
  return value;
}

// Returnerer { email, portalAdmin, admin, bruger } eller sætter 401/403/500 og returnerer null.
async function requireAccess(context, req, { admin = false, portalAdmin = false } = {}) {
  const me = N.getPrincipal(req);
  if (!me) { json(context, 401, { error: "Ikke logget ind" }); return null; }
  let a;
  try { a = await access(me); }
  catch (e) { json(context, 500, { error: `Kunne ikke slå roller op: ${e.message}` }); return null; }
  if (!a.bruger) { json(context, 403, { error: "Kræver rollen portal_kontakter" }); return null; }
  if (admin && !a.admin) { json(context, 403, { error: "Kræver rollen portal_kontakteradmin" }); return null; }
  if (portalAdmin && !a.portalAdmin) { json(context, 403, { error: "Kræver rollen portal_admin" }); return null; }
  return { ...a, email: me.email };
}

// ── Token + Graph + Dataverse ───────────────────────────────────────────────
const tokens = new Map();
async function token(scope) {
  const hit = tokens.get(scope);
  if (hit && Date.now() < hit.exp) return hit.token;
  const missing = ["DV_TENANT_ID", "KONTAKTER_CLIENT_ID", "KONTAKTER_CLIENT_SECRET"].filter(k => !process.env[k]);
  if (missing.length) throw new Error("Manglende miljøvariabler: " + missing.join(", "));
  const r = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(process.env.DV_TENANT_ID)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: process.env.KONTAKTER_CLIENT_ID,
      client_secret: process.env.KONTAKTER_CLIENT_SECRET,
      scope
    })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Token-fejl ${r.status}: ${j.error_description || j.error || ""}`);
  tokens.set(scope, { token: j.access_token, exp: Date.now() + (Number(j.expires_in || 3600) - 120) * 1000 });
  return j.access_token;
}

async function call(url, scope, method, body, headers, label) {
  const r = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${await token(scope)}`, "Content-Type": "application/json; charset=utf-8", Accept: "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const raw = await r.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!r.ok) {
    const e = new Error(`${label} ${r.status}: ${data?.error?.message || raw || ""}`);
    e.status = r.status;
    throw e;
  }
  return data;
}

const GRAPH = "https://graph.microsoft.com/v1.0";
function graph(method, path, body) {
  return call(path.startsWith("http") ? path : GRAPH + path, "https://graph.microsoft.com/.default", method, body, {}, "Graph");
}

async function graphAll(path) {
  const out = [];
  for (let guard = 0; path && guard < 50; guard++) {
    const page = await graph("GET", path);
    out.push(...(page?.value || []));
    path = page?.["@odata.nextLink"] || null;
  }
  return out;
}

function dv(method, path, body) {
  const base = text(process.env.KONTAKTER_DATAVERSE_URL).replace(/\/$/, "");
  if (!base) throw new Error("Miljøvariablen KONTAKTER_DATAVERSE_URL mangler");
  return call(`${base}/api/data/v9.2/${path}`, `${base}/.default`, method, body,
    { "OData-Version": "4.0", "OData-MaxVersion": "4.0" }, "Dataverse");
}

// ── Kontaktmodel ────────────────────────────────────────────────────────────
// Samme felter bruges hele vejen: formular ↔ API ↔ Outlook ↔ Entra ID.
//   model        Outlook           Entra ID
//   firmanavn    givenName         givenName
//   kontaktnavn  surname           surname
//   kundenr      companyName       companyName
//   omraade      jobTitle          state (gæst) / department (medarbejder)
//   adr1         businessAddress   streetAddress + postalCode + city
//   adr2         homeAddress       officeLocation
//   adr3         otherAddress      country
const LABELS = {
  displayName: "Visningsnavn", firmanavn: "Firmanavn", kundenr: "Kundenummer", kontaktnavn: "Kontaktnavn",
  email: "E-mail", tlf: "Primær telefon", mobil: "Mobil", omraade: "Område",
  adr1: "Primæradresse", adr2: "2. adresse", adr3: "3. adresse"
};
const FIELDS = Object.keys(LABELS);
const CONTACT_SELECT = "id,displayName,givenName,companyName,surname,jobTitle,mobilePhone,businessPhones,emailAddresses,businessAddress,homeAddress,otherAddress";
const USER_SELECT = "id,displayName,givenName,surname,userPrincipalName,mail,otherMails,companyName,department,state,userType,mobilePhone,businessPhones,officeLocation,streetAddress,city,postalCode,country";

const phone = v => text(v).replace(/[^0-9+]/g, "");
const isInternalEmail = m => text(m).toLowerCase().endsWith("@lcherrup.dk");

function formatAddress(street, postalCode, city) {
  return [text(street), [text(postalCode), text(city)].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

// "Engvej 4B, 8870 Langå" → dele. Alt før ", <postnr> <by>" er gaden, så
// "Engvej 4B, 1. tv., 8870 Langå" også bevares.
function parseAddress(line) {
  const raw = text(line);
  if (!raw) return null;
  const m = raw.match(/^(.*?)\s*,\s*(?:DK-?\s*)?(\d{4})\b[\s,-]*(.*)$/i);
  if (m) return { street: m[1], postalCode: m[2], city: m[3].trim() };
  const i = raw.indexOf(",");
  return i < 0 ? { street: raw, postalCode: "", city: "" }
               : { street: raw.slice(0, i).trim(), postalCode: "", city: raw.slice(i + 1).trim() };
}

// Medarbejdere (@lcherrup.dk eller "Lely Center Herrup" i kontaktnavn): Firmanavn Kontaktnavn.
// Alle andre: Kontaktnavn Firmanavn. SKAL svare til displayName() i assets/kontakter/common.js.
function autoDisplayName(m) {
  const herrup = isInternalEmail(m.email) || text(m.kontaktnavn).toLowerCase().includes("lely center herrup");
  return (herrup ? [m.firmanavn, m.kontaktnavn] : [m.kontaktnavn, m.firmanavn]).map(text).filter(Boolean).join(" ");
}

function fromContact(c) {
  const adr = a => formatAddress(a?.street, a?.postalCode, a?.city);
  return {
    displayName: text(c?.displayName), firmanavn: text(c?.givenName), kundenr: text(c?.companyName),
    kontaktnavn: text(c?.surname),
    email: (c?.emailAddresses || []).map(e => text(e?.address)).find(Boolean) || "",
    tlf: (c?.businessPhones || []).map(text).find(Boolean) || "",
    mobil: text(c?.mobilePhone), omraade: text(c?.jobTitle),
    adr1: adr(c?.businessAddress), adr2: adr(c?.homeAddress), adr3: adr(c?.otherAddress)
  };
}

function userEmail(u) {
  return text(u?.mail) || text((u?.otherMails || [])[0]) || text(u?.userPrincipalName);
}

function fromUser(u) {
  const email = userEmail(u);
  const guest = text(u?.userType).toLowerCase() === "guest";
  return {
    displayName: text(u?.displayName), firmanavn: text(u?.givenName), kundenr: text(u?.companyName),
    kontaktnavn: text(u?.surname), email,
    tlf: (u?.businessPhones || []).map(text).find(Boolean) || "",
    mobil: text(u?.mobilePhone),
    omraade: isInternalEmail(email) || !guest ? text(u?.department) : text(u?.state),
    adr1: formatAddress(u?.streetAddress, u?.postalCode, u?.city),
    adr2: text(u?.officeLocation), adr3: text(u?.country)
  };
}

// Formularens data → ren model (ukendte felter smides væk)
function fromBody(body) {
  const m = {};
  for (const f of FIELDS) m[f] = text(body?.[f]);
  m.tlf = phone(m.tlf);
  m.mobil = phone(m.mobil);
  return m;
}

function same(field, a, b) {
  return field === "tlf" || field === "mobil" ? phone(a) === phone(b) : text(a) === text(b);
}

// Outlook-værdi for ét felt. Tomme felter ryddes aktivt – ellers ville den gamle
// værdi blive stående i Outlook. Adresser skal altid sendes med alle felter.
function contactPatch(field, value) {
  const adr = v => {
    const a = parseAddress(v) || {};
    return { street: a.street || null, postalCode: a.postalCode || null, city: a.city || null, state: null, countryOrRegion: null };
  };
  switch (field) {
    case "displayName": return { displayName: value };
    case "firmanavn":   return { givenName: value || null };
    case "kundenr":     return { companyName: value || null };
    case "kontaktnavn": return { surname: value || null };
    case "email":       return { emailAddresses: value ? [{ address: value }] : [] };
    case "tlf":         return { businessPhones: value ? [value] : [] };
    case "mobil":       return { mobilePhone: value || null };
    case "omraade":     return { jobTitle: value || null };
    case "adr1":        return { businessAddress: adr(value) };
    case "adr2":        return { homeAddress: adr(value) };
    case "adr3":        return { otherAddress: adr(value) };
  }
  return {};
}

const contactsPath = (id = "") => `/users/${encodeURIComponent(mailbox())}/contacts${id ? `/${encodeURIComponent(id)}` : ""}`;

async function hentKontakter(select = CONTACT_SELECT) {
  return graphAll(`${contactsPath()}?$top=999&$select=${select}`);
}

async function findUserByEmail(email) {
  const m = text(email).toLowerCase();
  if (!m) return null;
  const q = m.replace(/'/g, "''");
  const filter = `mail eq '${q}' or userPrincipalName eq '${q}' or otherMails/any(x:x eq '${q}')`;
  const r = await graph("GET", `/users?$top=10&$select=${USER_SELECT}&$filter=${encodeURIComponent(filter)}`);
  return (r?.value || []).find(u =>
    [u.mail, u.userPrincipalName, ...(u.otherMails || [])].some(x => text(x).toLowerCase() === m)) || null;
}

// ── Log (Dataverse) ─────────────────────────────────────────────────────────
// Må aldrig få en gemning/sletning til at fejle. Returnerer fejlteksten eller "".
async function writeLog(context, req, { action, contactName, outlookId, entraId, status = "Success", details, changes }) {
  try {
    const me = N.getPrincipal(req);
    const now = new Date();
    await dv("POST", LOG_SET, {
      crd52_lch_key: `LOG-${now.toISOString()}-${Math.random().toString(36).slice(2, 8)}`,
      crd52_lch_name: `${action} - ${contactName || "Ukendt kontakt"}`,
      crd52_lch_action: action,
      crd52_lch_contactname: contactName || "",
      crd52_lch_outlookid: outlookId || "",
      crd52_lch_entraid: entraId || "",
      crd52_lch_performedat: now.toISOString(),
      crd52_lch_performedby: me?.email || "Ukendt bruger",
      crd52_lch_performedbyupn: me?.email || "",
      crd52_lch_sessionid: req.headers["x-ms-client-principal-id"] || "",
      crd52_lch_source: "HerrupPortal",
      crd52_lch_status: status,
      crd52_lch_useragent: req.headers["user-agent"] || "",
      crd52_lch_details: JSON.stringify(details || {}, null, 2),
      crd52_lch_changes: JSON.stringify(changes || {}, null, 2)
    });
    return "";
  } catch (e) {
    context.log("kontaktlog fejlede:", e.message);
    return e.message;
  }
}

function buildChanges(before, after) {
  const out = {};
  for (const f of FIELDS) {
    if (!same(f, before?.[f], after?.[f])) out[f] = { label: LABELS[f], before: text(before?.[f]), after: text(after?.[f]) };
  }
  return out;
}

function fail(context, name, e) {
  context.log(`${name} fejlede:`, e.message);
  return json(context, e.status || 500, { error: e.message });
}

module.exports = {
  json, text, phone, mailbox, requireAccess, graph, graphAll, dv, LOG_SET, LABELS, FIELDS, CONTACT_SELECT, USER_SELECT,
  isInternalEmail, parseAddress, formatAddress, autoDisplayName, fromContact, fromUser, fromBody, userEmail,
  contactPatch, contactsPath, hentKontakter, findUserByEmail, writeLog, buildChanges, fail
};
