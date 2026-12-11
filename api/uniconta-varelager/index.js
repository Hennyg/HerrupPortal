// /api/uniconta-varelager/index.js
// GET /api/uniconta/varelager?q=<varenr, stregkode, varenavn eller lokation>
// Slår først op på præcist varenummer (Item), dernæst på stregkode (EAN).
// Findes der ikke et præcist match, søges der i alle varer (varenr., navn,
// lager, lokation, varegruppe, EAN). Flere ord = alle ord skal findes.
// Varerne hentes fra Uniconta og caches i hukommelsen i 10 min, så søgningen
// ikke afhænger af, hvilke OData-funktioner Uniconta understøtter.
const A = require("../_unicontaAccess");
const { unicontaFetch } = require("../_uniconta");

const ENTITY = process.env.UNICONTA_INVITEM_ENTITY || "InvItemClient";

// Kostpris og avance må ikke vises i portalen – felterne fjernes fra de rå
// Uniconta-data, inden de sendes til browseren ("Vis alle data").
const SKJULT_FELT = /cost|kost|margin|profit|dækning|contrib/i;
function utenKost(row) {
  if (!row || typeof row !== "object") return row;
  return Object.fromEntries(Object.entries(row).filter(([k]) => !SKJULT_FELT.test(k)));
}

function esc(v) { return String(v || "").replace(/'/g, "''"); }

function firstValue(row, names) {
  for (const n of names) {
    const v = row?.[n];
    if (v !== undefined && v !== null && String(v).trim() !== "") return v;
  }
  return null;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalize(row) {
  const qty = num(firstValue(row, ["Qty", "QtyOnStock", "OnStock"]));
  const reserved = num(firstValue(row, ["QtyReserved", "Reserved"]));
  let available = num(firstValue(row, ["Available", "QtyAvailable"]));
  if (available === null && qty !== null) available = qty - (reserved || 0);
  return {
    item: String(firstValue(row, ["Item", "ItemNumber"]) ?? ""),
    name: String(firstValue(row, ["Name", "ItemName", "Description"]) ?? ""),
    group: String(firstValue(row, ["Group", "ItemGroup"]) ?? ""),
    unit: String(firstValue(row, ["Unit", "UnitText"]) ?? ""),
    ean: String(firstValue(row, ["EAN", "Ean", "Barcode"]) ?? ""),
    warehouse: String(firstValue(row, ["Warehouse", "WarehouseName"]) ?? ""),
    location: String(firstValue(row, ["Location", "LocationName"]) ?? ""),
    qty,
    reserved,
    ordered: num(firstValue(row, ["QtyOrdered", "Ordered"])),
    available,
    salesPrice: num(firstValue(row, ["SalesPrice1", "SalesPrice", "Price"])),
    blocked: Boolean(firstValue(row, ["Blocked"])),
    raw: utenKost(row)
  };
}

async function query(path) {
  const r = await unicontaFetch(path);
  const data = await r.json();
  return Array.isArray(data) ? data : (data.value || []);
}

// En kolonne der ikke findes (fx EAN) giver fejl hos Uniconta – det behandles som "intet fundet".
async function tryQuery(path, context) {
  try { return await query(path); }
  catch (e) { context.log.warn("uniconta-varelager opslag fejlede:", path, e.message); return []; }
}

// ── Fritekstsøgning ───────────────────────────────────────────────────────
const CACHE_MS = 10 * 60 * 1000;
const MAX_ITEMS = parseInt(process.env.UNICONTA_INVITEM_CACHE_MAX || "50000", 10);
const MAX_RESULTS = 50;
let cache = { at: 0, items: null, loading: null };

const norm = v => String(v ?? "").toLowerCase().replace(/\s+/g, " ").trim();

async function loadAllItems() {
  const pageSize = 1000;
  const rows = [];
  let next = `${ENTITY}?$orderby=Item asc&$top=${pageSize}`;
  while (next && rows.length < MAX_ITEMS) {
    const r = await unicontaFetch(next);
    const data = await r.json();
    const page = Array.isArray(data) ? data : (data.value || []);
    rows.push(...page);
    const link = data["@odata.nextLink"] || data["odata.nextLink"];
    if (link) next = link;
    else if (page.length === pageSize) next = `${ENTITY}?$orderby=Item asc&$top=${pageSize}&$skip=${rows.length}`;
    else next = null;
  }
  return rows.map(normalize).map(({ raw, ...x }) => ({
    ...x,
    _text: norm([x.item, x.name, x.warehouse, x.location, x.group, x.ean].join(" ")),
    _item: norm(x.item),
    _name: norm(x.name),
    _loc: norm([x.warehouse, x.location].join(" "))
  }));
}

async function allItems() {
  if (cache.items && Date.now() - cache.at < CACHE_MS) return cache.items;
  if (!cache.loading) {
    cache.loading = loadAllItems()
      .then(items => { cache = { at: Date.now(), items, loading: null }; return items; })
      .catch(e => { cache.loading = null; throw e; });
  }
  return cache.loading;
}

// Rangering: varenr. starter med søgningen → navn starter med → lokation
// indeholder → resten. Derefter varenr.
function search(items, q) {
  const words = norm(q).split(" ").filter(Boolean);
  const whole = norm(q);
  const hits = items.filter(it => words.every(w => it._text.includes(w)));
  const rank = it => it._item.startsWith(whole) ? 0 : it._name.startsWith(whole) ? 1 : it._loc.includes(whole) ? 2 : 3;
  hits.sort((a, b) => rank(a) - rank(b) || a.item.localeCompare(b.item, "da", { numeric: true }));
  return hits;
}
const clean = ({ _text, _item, _name, _loc, ...x }) => x;

module.exports = async function (context, req) {
  const user = await A.requireUniconta(context, req, "varelager");
  if (!user) return;

  const q = String(req.query.q || "").trim().slice(0, 100);
  if (!q) return A.json(context, 400, { error: "Skriv et varenummer, en stregkode, et varenavn eller en lokation" });

  try {
    let rows = await query(`${ENTITY}?$filter=${encodeURIComponent(`Item eq '${esc(q)}'`)}&$top=5`);
    let matchedOn = "item";

    if (!rows.length) {
      rows = await tryQuery(`${ENTITY}?$filter=${encodeURIComponent(`EAN eq '${esc(q)}'`)}&$top=5`, context);
      matchedOn = "ean";
    }

    if (rows.length) {
      return A.json(context, 200, { q, matchedOn, items: rows.map(normalize) });
    }

    const hits = search(await allItems(), q);
    return A.json(context, 200, {
      q,
      matchedOn: null,
      items: [],
      total: hits.length,
      suggestions: hits.slice(0, MAX_RESULTS).map(clean)
    });
  } catch (e) {
    context.log.error("uniconta-varelager:", e);
    return A.json(context, 502, { error: "Uniconta-fejl: " + e.message });
  }
};



