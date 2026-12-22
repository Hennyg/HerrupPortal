// /api/org-plan – data til "Ny organisation" (org. plan) i herrup.html
// Kun portal_admin / portal_herrup_portal_admin / portal_hp_nyheder_redaktør.
//
//   GET    /api/org-plan                  → valgmuligheder, rækker, placeringer, personflag, ledelse, AMR
//   PATCH  /api/org-plan/person/{mail}    → { visPaaOrgPlan, produktgruppe }  (opretter medarbejder-rækken hvis den mangler)
//   POST   /api/org-plan/placering        → { mail, rowId, area, rolle, procent, ekstra, sortering }
//   PATCH  /api/org-plan/placering/{id}   → samme felter (uden mail)
//   DELETE /api/org-plan/placering/{id}
//   POST   /api/org-plan/row              → { sektion, sektionOrder, rowOrder, rowtext, rowtype, layout, produktgruppe, produkttekst }
//   PATCH  /api/org-plan/row/{id}
//   DELETE /api/org-plan/row/{id}         (kun hvis ingen placeringer peger på rækken)
//
// Tabeller i DV_COREDATA:
//   cr1eb_lch_medarbejderes               (eksisterende: vis_paa_org_plan, produktgruppe)
//   cr1eb_lch_medarbejder_org_rowses      (rækker/skabelon)
//   cr1eb_lch_medarbejder_org_placerings  (placeringer)
// Valg-kolonnernes værdier og opslagenes navigation-navne læses fra metadata,
// så koden ikke gætter på tal eller store/små bogstaver.
// Titler kommer altid fra Entra (jobTitle). Ledelse = gruppen "Alle - Ledelsen",
// AMR = gruppen alle_arbejdsmiljo@lcherrup.dk (+ Employee type i browseren).

const N = require("../_news");
const M = require("../_medarbejder");

const ROLES = ["portal_admin", "portal_herrup_portal_admin", "portal_hp_nyheder_redaktør", "portal_hp_nyheder_redaktor"];

const MED = { logical: "cr1eb_lch_medarbejdere", set: "cr1eb_lch_medarbejderes", id: "cr1eb_lch_medarbejdereid",
  mail: "cr1eb_lch_mail", vis: "cr1eb_lch_vis_paa_org_plan", produkt: "cr1eb_lch_produktgruppe" };
const ROW = { logical: "cr1eb_lch_medarbejder_org_rows", set: "cr1eb_lch_medarbejder_org_rowses", id: "cr1eb_lch_medarbejder_org_rowsid",
  sektion: "cr1eb_lch_sektion", sektionOrder: "cr1eb_lch_sektion_order", rowOrder: "cr1eb_lch_row_order",
  rowtext: "cr1eb_lch_rowtext", rowtype: "cr1eb_lch_rowtype", layout: "cr1eb_lch_layout",
  produktgruppe: "cr1eb_lch_produktgruppe", produkttekst: "cr1eb_lch_produkttekst" };
const PL = { logical: "cr1eb_lch_medarbejder_org_placering", set: "cr1eb_lch_medarbejder_org_placerings", id: "cr1eb_lch_medarbejder_org_placeringid",
  name: "cr1eb_lch_name", medarbejder: "cr1eb_lch_medarbejder", orgrow: "cr1eb_lch_orgrow", area: "cr1eb_lch_area",
  rolle: "cr1eb_lch_rolle", procent: "cr1eb_lch_procent", ekstra: "cr1eb_lch_ekstra_linje", sortering: "cr1eb_lch_sortering" };

const LEDELSE_GROUP = "Alle - Ledelsen";
const AMR_GROUP_MAIL = "alle_arbejdsmiljo@lcherrup.dk";

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status, userError: true });
const q = s => String(s).replace(/'/g, "''");

// ── Dataverse ───────────────────────────────────────────────────────────────
async function dv(path, { method = "GET", body, headers = {} } = {}) {
  const token = await M.dvToken();
  const r = await fetch(M.dvBase() + path.replace(/^\//, ""), {
    method,
    headers: {
      Authorization: `Bearer ${token}`, "OData-MaxVersion": "4.0", "OData-Version": "4.0",
      Accept: "application/json", "Content-Type": "application/json; charset=utf-8", ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) throw Object.assign(new Error(data?.error?.message || text || `Dataverse ${r.status}`), { status: r.status });
  if (!data && r.headers.get("OData-EntityId")) {
    const m = /\(([0-9a-f-]{36})\)/i.exec(r.headers.get("OData-EntityId"));
    return { id: m ? m[1] : null };
  }
  return data;
}

// ── Metadata (caches 10 min) ────────────────────────────────────────────────
let metaCache = { at: 0, data: null };

// Produktgrupper, når kolonnen er oprettet som almindelig tekst i stedet for Valg
const PRODUKTER = ["Milking", "Manure", "Feeding Calf", "Feeding Cow", "Consumables", "Feed & Barn"];

// Produktgruppe-kolonnerne må være Valg (én/flere) eller tekst. "problem" vises i browseren.
// En fejl her må kun ramme selve listen – ikke hele planen og personkortet.
async function produktliste(entity, attr) {
  let p, a;
  try {
    p = await picklist(entity, attr);
    if (p.options.length) return p;
    a = await dv(`EntityDefinitions(LogicalName='${entity}')/Attributes(LogicalName='${attr}')?$select=AttributeType`);
  } catch (e) {
    return { multi: false, options: [], problem: `Valgene i ${attr} på ${entity} kunne ikke læses: ${e.message}` };
  }
  if (["String", "Memo"].includes(a?.AttributeType)) {
    return { multi: false, text: true, options: PRODUKTER.map((label, i) => ({ value: i + 1, label })) };
  }
  return { ...p, problem: `Kolonnen ${attr} på ${entity} har ingen valgmuligheder i Dataverse (type: ${p.multi ? "Valg, flere" : a?.AttributeType || "ukendt"})` };
}

async function picklist(entity, attr) {
  for (const type of ["PicklistAttributeMetadata", "MultiSelectPicklistAttributeMetadata", "BooleanAttributeMetadata"]) {
    try {
      const expand = type === "BooleanAttributeMetadata" ? "OptionSet" : "OptionSet($select=Options),GlobalOptionSet($select=Options)";
      const j = await dv(`EntityDefinitions(LogicalName='${entity}')/Attributes(LogicalName='${attr}')/Microsoft.Dynamics.CRM.${type}?$select=LogicalName&$expand=${expand}`);
      if (type === "BooleanAttributeMetadata") return { multi: false, bool: true, options: [] };
      const opts = (j.OptionSet?.Options?.length ? j.OptionSet.Options : j.GlobalOptionSet?.Options) || [];
      return {
        multi: type.startsWith("MultiSelect"),
        options: opts.map(o => ({ value: o.Value, label: o.Label?.UserLocalizedLabel?.Label || o.Label?.LocalizedLabels?.[0]?.Label || String(o.Value) }))
      };
    } catch (e) { if (e.status && e.status !== 404 && e.status !== 400) throw e; }
  }
  return { multi: false, options: [], missing: true };
}

async function attributes(entity) {
  const j = await dv(`EntityDefinitions(LogicalName='${entity}')/Attributes?$select=LogicalName`);
  return new Set((j.value || []).map(a => a.LogicalName));
}

async function navProps(entity) {
  const j = await dv(`EntityDefinitions(LogicalName='${entity}')/ManyToOneRelationships?$select=ReferencingAttribute,ReferencingEntityNavigationPropertyName`);
  const m = {};
  for (const r of j.value || []) m[r.ReferencingAttribute] = r.ReferencingEntityNavigationPropertyName;
  return m;
}

async function meta() {
  if (metaCache.data && Date.now() - metaCache.at < 10 * 60 * 1000) return metaCache.data;
  const [rowtype, layout, rowProdukt, area, rolle, medProdukt, rowAttrs, plAttrs, plNav] = await Promise.all([
    picklist(ROW.logical, ROW.rowtype), picklist(ROW.logical, ROW.layout), produktliste(ROW.logical, ROW.produktgruppe),
    picklist(PL.logical, PL.area), picklist(PL.logical, PL.rolle), produktliste(MED.logical, MED.produkt),
    attributes(ROW.logical), attributes(PL.logical), navProps(PL.logical)
  ]);
  const data = {
    options: { rowtype, layout, rowProdukt, area, rolle, medProdukt },
    hasRowOrder: rowAttrs.has(ROW.rowOrder),
    hasSortering: plAttrs.has(PL.sortering),
    nav: { medarbejder: plNav[PL.medarbejder], orgrow: plNav[PL.orgrow] }
  };
  if (!data.nav.medarbejder || !data.nav.orgrow) throw new Error("Kunne ikke finde opslagene lch_medarbejder/lch_orgrow i metadata");
  metaCache = { at: Date.now(), data };
  return data;
}

// ── Graph: Ledelse og AMR (caches 5 min) ────────────────────────────────────
let groupCache = { at: 0, data: null };
async function groupMembers(token, filter) {
  const g = await N.graphJson(token, `groups?$filter=${encodeURIComponent(filter)}&$select=id`, { headers: { ConsistencyLevel: "eventual" } });
  const id = g.value?.[0]?.id;
  if (!id) return [];
  const ids = [];
  let url = `groups/${id}/transitiveMembers/microsoft.graph.user?$select=id&$top=999`;
  while (url) {
    const j = await N.graphJson(token, url);
    (j.value || []).forEach(u => ids.push(u.id));
    url = j["@odata.nextLink"] || null;
  }
  return ids;
}
async function groups() {
  if (groupCache.data && Date.now() - groupCache.at < 5 * 60 * 1000) return groupCache.data;
  const token = await N.graphToken();
  const [ledelse, amr] = await Promise.all([
    groupMembers(token, `displayName eq '${q(LEDELSE_GROUP)}'`).catch(() => []),
    groupMembers(token, `mail eq '${q(AMR_GROUP_MAIL)}'`).catch(() => [])
  ]);
  groupCache = { at: Date.now(), data: { ledelse, amr } };
  return groupCache.data;
}

// ── Hjælpere ────────────────────────────────────────────────────────────────
const intOrNull = v => (v === "" || v === null || v === undefined) ? null : (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
const txt = (v, max = 200) => { const s = String(v ?? "").trim(); return s ? s.slice(0, max) : null; };

function choice(opt, v) {
  if (v === "" || v === null || v === undefined) return null;
  const n = Number(v);
  if (!opt.options.some(o => o.value === n)) throw bad(`Ugyldig værdi: ${v}`);
  if (opt.text) return opt.options.find(o => o.value === n).label;
  return opt.multi ? String(n) : n;
}
function readChoice(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "string" && v.includes(",")) return Number(v.split(",")[0]);
  return Number(v);
}

function readProdukt(opt, v) {
  if (!opt.text) return readChoice(v);
  const t = String(v ?? "").trim().toLowerCase();
  return opt.options.find(o => o.label.toLowerCase() === t)?.value ?? null;
}

async function findEmployee(mail) {
  const j = await dv(`${MED.set}?$select=${MED.id},${MED.mail},${MED.vis}&$filter=${MED.mail} eq '${q(mail)}'&$top=1`);
  return j.value?.[0] || null;
}
async function ensureEmployee(mail) {
  const e = await findEmployee(mail);
  if (e) return e[MED.id];
  const r = await dv(MED.set, { method: "POST", body: { [MED.mail]: mail, [MED.vis]: true } });
  return r.id;
}

async function rowLabel(rowId) {
  const r = await dv(`${ROW.set}(${rowId})?$select=${ROW.sektion},${ROW.rowtext}`);
  return [r[ROW.sektion], r[ROW.rowtext]].filter(Boolean).join(" › ");
}

function placementBody(b, m, { creating }) {
  const o = m.options, out = {};
  if (b.rowId !== undefined) {
    if (!/^[0-9a-f-]{36}$/i.test(String(b.rowId))) throw bad("Vælg en række");
    out[`${m.nav.orgrow}@odata.bind`] = `/${ROW.set}(${b.rowId})`;
  } else if (creating) throw bad("Vælg en række");
  if (b.area !== undefined) out[PL.area] = choice(o.area, b.area);
  if (b.rolle !== undefined) out[PL.rolle] = choice(o.rolle, b.rolle);
  if (b.procent !== undefined) {
    const p = intOrNull(b.procent);
    if (p !== null && (p < 1 || p > 100)) throw bad("Procent skal være 1-100");
    out[PL.procent] = p;
  }
  if (b.ekstra !== undefined) out[PL.ekstra] = txt(b.ekstra);
  if (b.sortering !== undefined && m.hasSortering) out[PL.sortering] = intOrNull(b.sortering);
  return out;
}

function rowBody(b, m) {
  const o = m.options, out = {};
  if (b.sektion !== undefined) { out[ROW.sektion] = txt(b.sektion, 100); if (!out[ROW.sektion]) throw bad("Sektion skal udfyldes"); }
  if (b.sektionOrder !== undefined) out[ROW.sektionOrder] = intOrNull(b.sektionOrder);
  if (b.rowOrder !== undefined && m.hasRowOrder) out[ROW.rowOrder] = intOrNull(b.rowOrder);
  if (b.rowtext !== undefined) out[ROW.rowtext] = txt(b.rowtext, 100);
  if (b.rowtype !== undefined) out[ROW.rowtype] = choice(o.rowtype, b.rowtype);
  if (b.layout !== undefined) out[ROW.layout] = choice(o.layout, b.layout);
  if (b.produktgruppe !== undefined) out[ROW.produktgruppe] = choice(o.rowProdukt, b.produktgruppe);
  if (b.produkttekst !== undefined) out[ROW.produkttekst] = txt(b.produkttekst, 200);
  return out;
}

// ── GET ─────────────────────────────────────────────────────────────────────
async function getAll() {
  const m = await meta();
  const rowSel = [ROW.id, ROW.sektion, ROW.sektionOrder, ROW.rowtext, ROW.rowtype, ROW.layout, ROW.produktgruppe, ROW.produkttekst, "createdon"]
    .concat(m.hasRowOrder ? [ROW.rowOrder] : []).join(",");
  const plSel = [PL.id, `_${PL.medarbejder}_value`, `_${PL.orgrow}_value`, PL.area, PL.rolle, PL.procent, PL.ekstra, "createdon"]
    .concat(m.hasSortering ? [PL.sortering] : []).join(",");

  const [rows, pls, meds, grp] = await Promise.all([
    M.dvGetAll(`${ROW.set}?$select=${rowSel}&$filter=statecode eq 0`),
    M.dvGetAll(`${PL.set}?$select=${plSel}&$filter=statecode eq 0`),
    M.dvGetAll(`${MED.set}?$select=${MED.id},${MED.mail},${MED.vis},${MED.produkt}`),
    groups()
  ]);

  const medById = new Map(meds.map(e => [e[MED.id], e]));
  const people = {};
  for (const e of meds) {
    const mail = String(e[MED.mail] || "").toLowerCase();
    if (!mail) continue;
    people[mail] = { visPaaOrgPlan: e[MED.vis] === false ? false : (e[MED.vis] === true ? true : null), produktgruppe: readProdukt(m.options.medProdukt, e[MED.produkt]) };
  }

  return {
    options: m.options,
    hasRowOrder: m.hasRowOrder,
    hasSortering: m.hasSortering,
    rows: rows.map(r => ({
      id: r[ROW.id], sektion: r[ROW.sektion] || "", sektionOrder: r[ROW.sektionOrder] ?? null,
      rowOrder: m.hasRowOrder ? (r[ROW.rowOrder] ?? null) : null, createdon: r.createdon,
      rowtext: r[ROW.rowtext] || "", rowtype: readChoice(r[ROW.rowtype]), layout: readChoice(r[ROW.layout]),
      produktgruppe: readProdukt(m.options.rowProdukt, r[ROW.produktgruppe]), produkttekst: r[ROW.produkttekst] || ""
    })),
    placements: pls.map(p => {
      const e = medById.get(p[`_${PL.medarbejder}_value`]);
      return {
        id: p[PL.id], mail: String(e?.[MED.mail] || "").toLowerCase(), rowId: p[`_${PL.orgrow}_value`] || null,
        area: readChoice(p[PL.area]), rolle: readChoice(p[PL.rolle]), procent: p[PL.procent] ?? null,
        ekstra: p[PL.ekstra] || "", sortering: m.hasSortering ? (p[PL.sortering] ?? null) : null, createdon: p.createdon
      };
    }).filter(p => p.mail),
    people,
    ledelse: grp.ledelse,
    amr: grp.amr
  };
}

// ── Handler ─────────────────────────────────────────────────────────────────
module.exports = async function (context, req) {
  try {
    const user = N.getPrincipal(req);
    if (!user) return N.json(context, 401, { error: "Ikke logget ind" });
    user.roles = await N.lookupRoles(user);
    if (!user.roles.some(r => ROLES.includes(r))) return N.json(context, 403, { error: "Kun for portal_admin og nyhedsredaktører" });

    const method = req.method.toUpperCase();
    const kind = String(context.bindingData.kind || "").toLowerCase();
    const id = context.bindingData.id ? String(context.bindingData.id) : "";
    const b = req.body || {};

    // "Opdater" på siden henter også valglisterne forfra
    if (method === "GET" && req.query?.refresh === "1") metaCache = { at: 0, data: null };
    if (method === "GET" && !kind) return N.json(context, 200, await getAll());

    const m = await meta();

    if (kind === "person" && method === "PATCH") {
      const mail = decodeURIComponent(id).trim().toLowerCase();
      if (!mail.includes("@")) throw bad("Ugyldig mail");
      const empId = await ensureEmployee(mail);
      const body = {};
      if (b.visPaaOrgPlan !== undefined) body[MED.vis] = !!b.visPaaOrgPlan;
      if (b.produktgruppe !== undefined) body[MED.produkt] = choice(m.options.medProdukt, b.produktgruppe);
      if (Object.keys(body).length) await dv(`${MED.set}(${empId})`, { method: "PATCH", body });
      return N.json(context, 200, { ok: true });
    }

    if (kind === "placering") {
      if (method === "POST") {
        const mail = String(b.mail || "").trim().toLowerCase();
        if (!mail.includes("@")) throw bad("Ugyldig mail");
        const empId = await ensureEmployee(mail);
        const body = placementBody(b, m, { creating: true });
        body[`${m.nav.medarbejder}@odata.bind`] = `/${MED.set}(${empId})`;
        body[PL.name] = txt(`${b.navn || mail} – ${await rowLabel(b.rowId)}`, 100);
        const r = await dv(PL.set, { method: "POST", body });
        return N.json(context, 201, { ok: true, id: r.id });
      }
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw bad("Mangler id");
      if (method === "PATCH") {
        const body = placementBody(b, m, { creating: false });
        if (b.rowId !== undefined) body[PL.name] = txt(`${b.navn || ""} – ${await rowLabel(b.rowId)}`.replace(/^ – /, ""), 100);
        await dv(`${PL.set}(${id})`, { method: "PATCH", body });
        return N.json(context, 200, { ok: true });
      }
      if (method === "DELETE") {
        await dv(`${PL.set}(${id})`, { method: "DELETE" });
        return N.json(context, 200, { ok: true });
      }
    }

    if (kind === "row") {
      if (method === "POST") {
        const body = rowBody({ sektion: "", ...b }, m);
        const r = await dv(ROW.set, { method: "POST", body });
        return N.json(context, 201, { ok: true, id: r.id });
      }
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw bad("Mangler id");
      if (method === "PATCH") {
        await dv(`${ROW.set}(${id})`, { method: "PATCH", body: rowBody(b, m) });
        return N.json(context, 200, { ok: true });
      }
      if (method === "DELETE") {
        const used = await dv(`${PL.set}?$select=${PL.id}&$filter=_${PL.orgrow}_value eq ${id}&$top=1`);
        if (used.value?.length) throw bad("Rækken har stadig placeringer – flyt eller slet dem først");
        await dv(`${ROW.set}(${id})`, { method: "DELETE" });
        return N.json(context, 200, { ok: true });
      }
    }

    return N.json(context, 404, { error: "Ukendt kald" });
  } catch (e) {
    context.log.error?.("org-plan:", e);
    N.json(context, e.userError ? e.status : (e.status === 404 ? 404 : 500), { error: e.message });
  }
};
