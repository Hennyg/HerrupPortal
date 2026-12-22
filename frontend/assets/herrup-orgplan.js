// assets/herrup-orgplan.js
// "Ny organisation" (org. plan) i herrup.html + fanen "Org. plan" på personkortet.
// Kun synligt for portal_admin / portal_herrup_portal_admin / portal_hp_nyheder_redaktør.
//
// Data: /api/org-plan (rækker, placeringer, personflag, Ledelse- og AMR-grupper).
// Titler kommer altid fra Entra (jobTitle). Valg-kolonnernes betydning findes ud fra
// teksten på valgmuligheden (fx "Grå boks", "Produktboks", "Ingen boks", "Fri liste",
// "Øst", "Venstre kolonne", "Hele rækken", "Sektionsleder", "Teamleder").
(function () {
  "use strict";

  const ALLOWED = ["portal_admin", "portal_herrup_portal_admin", "portal_hp_nyheder_redaktør", "portal_hp_nyheder_redaktor"];
  const AREAS = [
    { key: "ost",  label: "ØST",  color: "#fff47a" },
    { key: "vest", label: "VEST", color: "#a2d78b" },
    { key: "nord", label: "NORD", color: "#7fd3f5" },
    { key: "midt", label: "MIDT", color: "#eccce3" }
  ];
  const PRODUCTS = {
    milking:     { name: "Milking",      border: "#12b2ea", bg: "#bfe9f9", text: "#0fa3dc", cap: "#3a9be0" },
    manure:      { name: "Manure",       border: "#8a4a12", bg: "#dcbc90", text: "#8a4a12", cap: "#8a4a12" },
    feedingcalf: { name: "Feeding Calf", border: "#d4202a", bg: "#e4a6c8", text: "#d4202a", cap: "#d4202a" },
    feedingcow:  { name: "Feeding Cow",  border: "#3fb34a", bg: "#cfe8c4", text: "#2fa83a", cap: "#3fb34a" },
    consumables: { name: "Consumables",  border: "#f39124", bg: "#fde0c4", text: "#f39124", cap: "#f39124" },
    feedbarn:    { name: "Feed & Barn",  border: "#3fb34a", bg: "#cfe8c4", text: "#2fa83a", cap: "#3fb34a" }
  };

  // Standard for produktrækker, der oprettes fra personkortet: [produktnøgle, produkttekst]
  const PRODUCT_ROWS = [
    ["milking", "Astronaut"], ["manure", "Discovery - Collector - Sphere"], ["feedingcalf", "Calm - Milktrolley"],
    ["feedingcow", "Vector - Juno - Exos"], ["consumables", "Meteor"], ["feedbarn", "Discovery - Collector - Juno - Vector - Exos - Sphere"]
  ];

  let allowed = false;
  let data = null;          // svar fra /api/org-plan
  let loading = null;
  let editRows = false;

  // ── Hjælpere ──────────────────────────────────────────────────────────────
  const esc = s => String(s ?? "").replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  const low = s => String(s || "").trim().toLowerCase();
  const $ = id => document.getElementById(id);

  function users() {
    try { return typeof allUsers !== "undefined" && Array.isArray(allUsers) ? allUsers : []; } catch { return []; }
  }
  function currentUser() {
    try { return typeof currentModalUser !== "undefined" ? currentModalUser : null; } catch { return null; }
  }
  function userByMail() {
    const m = new Map();
    for (const u of users()) {
      if (u.mail) m.set(low(u.mail), u);
      if (u.userPrincipalName) m.set(low(u.userPrincipalName), u);
    }
    return m;
  }
  const mailOf = u => low(u?.mail || u?.userPrincipalName);

  function optLabel(set, v) {
    const o = (data?.options?.[set]?.options || []).find(x => x.value === v);
    return o ? o.label : "";
  }
  function optionsHtml(set, selected, { empty = true } = {}) {
    const opts = data?.options?.[set]?.options || [];
    return (empty ? `<option value="">–</option>` : "") +
      opts.map(o => `<option value="${o.value}"${o.value === selected ? " selected" : ""}>${esc(o.label)}</option>`).join("");
  }

  // Betydning ud fra valgmulighedens tekst
  function areaKey(v) {
    const t = low(optLabel("area", v));
    if (!t) return "";
    if (/venstre|left/.test(t)) return "left";
    if (/hele|alle|all|fælles|faelles/.test(t)) return "all";
    if (/øst|oest|^ost|east/.test(t)) return "ost";
    if (/vest|west/.test(t)) return "vest";
    if (/nord|north/.test(t)) return "nord";
    if (/midt|mid|center/.test(t)) return "midt";
    return "all";
  }
  function rolleKey(v) {
    const t = low(optLabel("rolle", v));
    if (/sektion|header|hoved|manager|chef/.test(t)) return "head";
    if (/team/.test(t)) return "team";
    return "member";
  }
  function productKey(label) {
    const t = low(label);
    if (!t) return "";
    if (/barn/.test(t)) return "feedbarn";
    if (/milk/.test(t)) return "milking";
    if (/manure|gylle/.test(t)) return "manure";
    if (/calf|kalv/.test(t)) return "feedingcalf";
    if (/cow|ko\b/.test(t)) return "feedingcow";
    if (/consum|meteor/.test(t)) return "consumables";
    return "";
  }
  function rowTypeKey(r) {
    const t = low(optLabel("rowtype", r.rowtype));
    if (/ingen|uden|none/.test(t)) return "none";
    if (/produkt|product|farve/.test(t)) return "product";
    if (/grå|graa|gray|grey/.test(t)) return "grey";
    return productKey(optLabel("rowProdukt", r.produktgruppe)) ? "product" : "grey";
  }
  const layoutKey = r => /fri|liste|free/.test(low(optLabel("layout", r.layout))) ? "free" : "area";

  function sortedRows() {
    const rows = (data?.rows || []).slice();
    const secOrder = new Map();
    for (const r of rows) {
      const k = r.sektion || "";
      const o = r.sektionOrder ?? 9999;
      secOrder.set(k, Math.min(secOrder.get(k) ?? 9999, o));
    }
    return rows.sort((a, b) =>
      (secOrder.get(a.sektion || "") - secOrder.get(b.sektion || "")) ||
      String(a.sektion).localeCompare(String(b.sektion), "da") ||
      ((a.rowOrder ?? 9999) - (b.rowOrder ?? 9999)) ||
      String(a.createdon).localeCompare(String(b.createdon)));
  }
  function rowName(r) {
    const prod = optLabel("rowProdukt", r.produktgruppe);
    return `${r.sektion || "(uden sektion)"} › ${r.rowtext || prod || optLabel("rowtype", r.rowtype) || "række"}`;
  }

  // ── API ───────────────────────────────────────────────────────────────────
  async function api(path, method = "GET", body) {
    const r = await fetch(`/api/org-plan${path}`, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Fejl ${r.status}`);
    return j;
  }
  function load(force, refreshLists) {
    if (data && !force) return Promise.resolve(data);
    if (loading) return loading;
    loading = api(refreshLists ? "?refresh=1" : "").then(j => { data = j; return j; }).finally(() => { loading = null; });
    return loading;
  }

  // Valglister for produktgruppe, der mangler i Dataverse
  function problemHtml(...sets) {
    const p = [...new Set(sets.map(s => data?.options?.[s]?.problem).filter(Boolean))];
    return p.length ? `<div class="op-warn">${p.map(esc).join("<br>")}<br>Tilføj valgene Milking, Manure, Feeding Calf, Feeding Cow og Consumables på kolonnen i Dataverse, hvis de mangler, udgiv tabellen, og klik 🔄 Opdater på "Ny organisation".</div>` : "";
  }

  // Finder produktrækken i samme sektion – eller opretter den
  async function productRow(baseRow, produkt) {
    const pk = productKey(optLabel("rowProdukt", produkt));
    const sec = sortedRows().filter(r => r.sektion === baseRow.sektion);
    const same = sec.filter(r => r.produktgruppe === produkt && rowTypeKey(r) === "product");
    // En række med anden tekst til venstre (fx Installation) er ikke selve produktrækken,
    // men en række, der hedder det samme som produktet (Feed & Barn), er
    const hit = same.find(r => !r.rowtext) || same.find(r => pk && productKey(r.rowtext) === pk);
    if (hit) return hit.id;
    const opt = (set, re) => (data.options[set]?.options || []).find(o => re.test(low(o.label)))?.value ?? null;
    const barn = pk === "feedbarn";   // Feed & Barn: tekst til venstre og folk på én linje
    const std = PRODUCT_ROWS.findIndex(([k]) => k === pk);
    const optaget = sec.filter(r => rowTypeKey(r) !== "grey" || r.rowtext).map(r => r.rowOrder ?? 0);
    const nr = std >= 0 && !optaget.includes(std + 1) ? std + 1 : Math.max(0, ...sec.map(r => r.rowOrder ?? 0)) + 1;
    const r = await api("/row", "POST", {
      sektion: baseRow.sektion, sektionOrder: baseRow.sektionOrder, rowOrder: nr, rowtext: barn ? "Feed & Barn" : null,
      rowtype: opt("rowtype", /produkt|product|farve/), layout: opt("layout", barn ? /fri|liste|free/ : /omr|area/),
      produktgruppe: produkt, produkttekst: PRODUCT_ROWS[std]?.[1] || null
    });
    return r.id;
  }

  // ── CSS ───────────────────────────────────────────────────────────────────
  const CSS = `
    /* Siden er låst til skærmhøjden, så planen ruller selv. Knapperne ligger uden for rullefeltet */
    #orgPlanView { display:none; flex-direction:column; flex:1; min-height:0; overflow:hidden; }
    #orgPlanBody { flex:1; min-height:0; overflow:auto; }
    .op-toolbar { flex-shrink:0; display:flex; gap:.5rem; align-items:center; flex-wrap:wrap; margin-bottom:1rem; }
    .op-toolbar .muted { color:#6b7280; font-size:.9rem; }
    .op-grid { display:grid; grid-template-columns: 300px repeat(4, minmax(130px,1fr)) 210px; column-gap:12px; row-gap:10px;
      position:relative; min-width:1100px; font-family: "Ubuntu Condensed", "Arial Narrow", Arial, sans-serif; font-size:13px; color:#222; }
    .op-areahead { text-align:center; font-weight:700; font-size:20px; line-height:1.1; align-self:end; padding-bottom:4px; font-family:Arial, sans-serif; z-index:5; }
    .op-sec { background:#b5b5b5; border-radius:16px; z-index:1; }
    .op-sechead { background:#9a9898; border-radius:14px; z-index:2; }
    .op-sechead-c { z-index:6; display:flex; align-items:center; gap:28px; padding:8px 16px; color:#fff;
      font-family:Arial, sans-serif; min-height:42px; }
    .op-sechead-c .nm { color:#222; font-weight:700; width:120px; flex:0 0 120px; font-size:14px; }
    .op-sechead-c .ld { display:flex; align-items:center; gap:8px; font-size:14px; line-height:1.25; cursor:pointer; }
    .op-sechead-c .ld b { font-weight:700; display:block; }
    .op-sechead-c .lds { display:flex; flex-wrap:wrap; gap:8px 28px; }
    /* Sektioner med områdesøjler: lederne holdes i venstre kolonne, så de ikke står oven på farverne */
    .op-sechead-c.lanes { gap:10px; padding-right:4px; }
    .op-sechead-c.lanes .nm { width:90px; flex-basis:90px; }
    .op-sechead-c.lanes .lds { flex-direction:column; min-width:0; }
    .op-lane { z-index:3; border:3px solid #111; border-radius:22px; margin:0 -2px; }
    .op-label { z-index:5; padding:6px 0 6px 16px; align-self:center; font-family:Arial, sans-serif; }
    .op-label .rt { font-weight:700; font-size:14px; }
    .op-label .left { margin:6px 0 0 70px; }
    .op-box { z-index:4; display:grid; grid-template-columns:subgrid; border:3px solid #222; border-radius:14px; padding:6px 0; min-height:52px; align-items:stretch; }
    .op-box.grey { background:#8a8888; border-color:#262626; }
    .op-cell { z-index:5; text-align:center; padding:4px 4px; display:flex; flex-direction:column; gap:6px; align-items:center; justify-content:flex-start; box-sizing:border-box; }  /* alle områder starter på første linje */
    .op-box.area.full .op-cell.a { border-left:2px dashed rgba(0,0,0,.35); border-right:2px dashed rgba(0,0,0,.35); }
    .op-cell.op-free { flex-direction:row; align-items:flex-start; }
    .op-free { display:flex; flex-wrap:wrap; gap:6px 22px; align-items:flex-start; justify-content:flex-start; padding:2px 18px; }
    .op-free.center { justify-content:space-around; }
    .op-prod { padding:0 10px 0 4px; display:flex; gap:8px; align-items:center; font-family:Arial, sans-serif; }
    .op-prod .pn { font-weight:800; font-size:17px; letter-spacing:.3px; }
    .op-prod .pt { font-size:14px; line-height:1.25; }
    .op-p { text-align:center; line-height:1.3; }
    .op-p .t { font-weight:700; display:flex; align-items:center; justify-content:center; gap:4px; }
    .op-p .n { cursor:pointer; }
    .op-p .n:hover, .op-sechead-c .ld:hover b { text-decoration:underline; }
    .op-p .x { font-size:12px; }
    .op-ico { width:18px; height:18px; flex:0 0 auto; }
    .op-cap { width:28px; height:20px; transform:rotate(-14deg); vertical-align:-4px; margin:-3px 0; }
    .op-amr { width:16px; height:16px; vertical-align:-3px; margin-left:3px; }
    .op-legend { display:grid; grid-template-columns: auto auto; gap:6px 60px; justify-content:start; margin:28px 0 8px 10px; font-family:Arial, sans-serif; font-size:13px; }
    .op-legend div { display:flex; align-items:center; gap:10px; }
    .op-warn { background:#fff7e6; border:1px solid #f3c77a; border-radius:8px; padding:.6rem .8rem; margin:.5rem 0 1rem; font-size:.9rem; }
    .op-warn summary { cursor:pointer; font-weight:600; }
    .op-edit table { border-collapse:collapse; width:100%; font-size:.88rem; margin-bottom:.6rem; }
    .op-edit th, .op-edit td { border-bottom:1px solid #e5e7eb; padding:4px 5px; text-align:left; vertical-align:middle; }
    .op-edit input, .op-edit select { font:inherit; padding:3px 5px; border:1px solid #cbd5e1; border-radius:6px; width:100%; box-sizing:border-box; }
    .op-edit input.num { width:64px; }
    .op-edit button, .op-tab button.small { font:inherit; font-size:.85rem; padding:3px 9px; border-radius:6px; border:1px solid #cbd5e1; background:#fff; cursor:pointer; }
    .op-edit button.save, .op-tab button.save { background:#850c18; color:#fff; border-color:#850c18; }
    .op-edit button.del, .op-tab button.del { color:#b91c1c; }
    .op-tab .facts { display:grid; grid-template-columns:auto 1fr; gap:4px 14px; margin-bottom:1rem; font-size:.92rem; }
    .op-tab .facts span:nth-child(odd) { color:#6b7280; }
    .op-tab .flags { display:flex; gap:1rem; align-items:center; flex-wrap:wrap; margin-bottom:1rem; }
    .op-tab table { border-collapse:collapse; width:100%; font-size:.88rem; }
    .op-tab th, .op-tab td { border-bottom:1px solid #e5e7eb; padding:4px 4px; text-align:left; }
    .op-tab input, .op-tab select { font:inherit; padding:3px 5px; border:1px solid #cbd5e1; border-radius:6px; width:100%; box-sizing:border-box; }
    .op-tab input.num { width:60px; }
    .op-tab input[type=checkbox] { width:auto; margin-right:4px; }
    .op-msg { font-size:.85rem; margin-left:.5rem; }
    .op-help-bg { position:fixed; inset:0; background:rgba(15,23,42,.45); z-index:3000; display:flex; align-items:flex-start; justify-content:center; padding:4vh 1rem; overflow:auto; }
    .op-help { background:#fff; border-radius:12px; max-width:860px; width:100%; box-shadow:0 20px 50px rgba(0,0,0,.3); font-size:.93rem; line-height:1.5; color:#1f2937; }
    .op-help header { display:flex; justify-content:space-between; align-items:center; padding:1rem 1.3rem; border-bottom:1px solid #e5e7eb; position:sticky; top:0; background:#fff; border-radius:12px 12px 0 0; }
    .op-help header h2 { margin:0; font-size:1.2rem; }
    .op-help header button { border:0; background:none; font-size:1.4rem; cursor:pointer; color:#6b7280; }
    .op-help .bd { padding:1rem 1.3rem 1.5rem; }
    .op-help h3 { color:#850c18; font-size:1.02rem; margin:1.3rem 0 .4rem; }
    .op-help h3:first-child { margin-top:0; }
    .op-help table { border-collapse:collapse; width:100%; margin:.4rem 0 .6rem; font-size:.87rem; }
    .op-help th, .op-help td { border:1px solid #e5e7eb; padding:4px 7px; text-align:left; vertical-align:top; }
    .op-help th { background:#f8fafc; }
    .op-help ul, .op-help ol { margin:.3rem 0 .6rem; padding-left:1.3rem; }
    .op-help .tip { background:#f1f5f9; border-left:4px solid #850c18; padding:.5rem .8rem; border-radius:6px; margin:.6rem 0; }
    .op-help code { background:#f1f5f9; padding:0 4px; border-radius:4px; font-size:.85em; }
    .op-msg.err { color:#b91c1c; } .op-msg.ok { color:#15803d; }
  `;
  function injectCss() {
    if ($("orgPlanCss")) return;
    const st = document.createElement("style");
    st.id = "orgPlanCss";
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ── Ikoner ────────────────────────────────────────────────────────────────
  const icoPerson = (c = "#4d6b2f") => `<svg class="op-ico" viewBox="0 0 24 24"><circle cx="12" cy="7" r="5" fill="${c}"/><path d="M2 23c0-6 4.5-9 10-9s10 3 10 9z" fill="${c}"/></svg>`;
  const icoAmr = () => `<svg class="op-amr" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11.5" fill="#22a33a"/><path d="M12 4.2l2.1 5h5.2l-4.2 3.2 1.6 5.1L12 14.4l-4.7 3.1 1.6-5.1-4.2-3.2h5.2z" fill="#fff"/></svg>`;
  const icoCap = c => `<svg class="op-ico op-cap" viewBox="0 0 32 22"><path d="M2 18C2 8 8 2 16 2c6 0 10 4 11 10l4 1c-2 3-6 4-10 4H4z" fill="${c}"/><path d="M8 4c2 4 2 10 1 14M15 2.5c1 5 1 10 0 15" stroke="#fff" stroke-width="1.4" fill="none" opacity=".7"/></svg>`;

  function personFlags(u) {
    const id = u?.id;
    const isLed = !!(id && data?.ledelse?.includes(id));
    const amrTxt = String(u?.employeeType || "");
    const isAmr = !!(id && data?.amr?.includes(id)) || /arbejdsmilj|\(AM[RL]\)/i.test(amrTxt);
    return { isLed, isAmr };
  }

  // Titlen på planen: Entra-titlen uden tilføjelsen efter " / " ("Salgskonsulent / Øst" → "Salgskonsulent")
  const planTitle = u => String(u?.jobTitle || "").split(/\s+\/\s+/)[0].trim();

  // ── Plan ──────────────────────────────────────────────────────────────────
  function visiblePlacements() {
    const um = userByMail();
    const out = [];
    for (const p of data?.placements || []) {
      if (data.people?.[p.mail]?.visPaaOrgPlan === false) continue;
      const u = um.get(p.mail);
      if (!u) continue;
      out.push({ ...p, user: u, ak: areaKey(p.area), rk: rolleKey(p.rolle) });
    }
    out.sort((a, b) =>
      ((a.sortering ?? 9999) - (b.sortering ?? 9999)) ||
      String(a.user.jobTitle || "").localeCompare(String(b.user.jobTitle || ""), "da") ||
      String(a.user.displayName).localeCompare(String(b.user.displayName), "da"));

    // Kasketten vises ét sted pr. person: i rækken med samme produkt som kasketten,
    // ellers ved personens første placering. En teamlederplads går forud.
    const order = new Map(sortedRows().map((r, i) => [r.id, { i, pk: productKey(optLabel("rowProdukt", r.produktgruppe)) }]));
    const best = new Map();
    for (const p of out) {
      const pk = productKey(optLabel("medProdukt", data.people?.[p.mail]?.produktgruppe));
      if (!pk || p.rk === "head") continue;
      const row = order.get(p.rowId);
      const score = (row?.pk === pk ? 0 : 10000) + (row?.i ?? 999) * 2 + (p.rk === "team" ? 0 : 1);
      if (!best.has(p.mail) || score < best.get(p.mail).score) best.set(p.mail, { score, p, pk });
    }
    for (const { p, pk } of best.values()) p.cap = PRODUCTS[pk].cap;
    return out;
  }

  function nameLine(p, i) {
    const f = personFlags(p.user);
    return `<div class="n" data-uid="${esc(p.user.id)}">${i && p.cap ? icoCap(p.cap) + " " : ""}${esc(p.user.displayName)}${p.procent ? ` (${p.procent}%)` : ""}${f.isAmr ? icoAmr() : ""}</div>` +
      (p.ekstra ? `<div class="x">${esc(p.ekstra)}</div>` : "");
  }
  // Personer i samme felt med samme titel samles under én titel
  function peopleHtml(list, { group = true } = {}) {
    const groups = [];
    for (const p of list) {
      const t = planTitle(p.user);
      const g = group ? groups.find(x => x.t === t) : null;
      g ? g.items.push(p) : groups.push({ t, items: [p] });
    }
    return groups.map(g => {
      const f = personFlags(g.items[0].user);
      const ico = (g.items[0].cap ? icoCap(g.items[0].cap) : "") + (f.isLed ? icoPerson() : "");
      return `<div class="op-p"><div class="t">${ico}${esc(g.t)}</div>${g.items.map(nameLine).join("")}</div>`;
    }).join("");
  }

  function renderPlan() {
    const host = $("orgPlanBody");
    if (!host) return;
    if (editRows) { renderRowEditor(host); return; }

    const rows = sortedRows();
    const pls = visiblePlacements();
    const byRow = new Map();
    for (const p of pls) { if (!byRow.has(p.rowId)) byRow.set(p.rowId, []); byRow.get(p.rowId).push(p); }

    // Sektioner i rækkefølge
    const sections = [];
    for (const r of rows) {
      let s = sections.find(x => x.name === (r.sektion || ""));
      if (!s) sections.push(s = { name: r.sektion || "", rows: [] });
      s.rows.push(r);
    }

    const items = [];
    let line = 1;
    let laneStart = 0;
    const lastLine = { ost: 0, vest: 0, nord: 0, midt: 0 };
    const usesAreas = s => s.rows.some(r => (byRow.get(r.id) || []).some(p => AREAS.some(a => a.key === p.ak)));

    for (const s of sections) {
      if (!laneStart && usesAreas(s)) {
        // "Område"-overskrifterne står lige før den første sektion, der bruger områderne
        AREAS.forEach((a, i) => items.push(`<div class="op-areahead" style="grid-row:${line};grid-column:${i + 2}">Område<br>${a.label}</div>`));
        laneStart = ++line;
      }
      const secStart = line;
      const usedHere = new Set();
      // Områder i brug i sektionen – stiplede linjer vises i rækker, der bruger dem alle
      const secAreas = AREAS.filter(a => s.rows.some(r => (byRow.get(r.id) || []).some(p => p.ak === a.key && p.rk !== "head")));
      const heads = [];
      s.rows.forEach(r => (byRow.get(r.id) || []).filter(p => p.rk === "head").forEach(p => heads.push(p)));
      const headLine = line++;
      items.push(`<div class="op-sechead" style="grid-row:${headLine};grid-column:1/-1"></div>`);
      items.push(`<div class="op-sechead-c${laneStart ? " lanes" : ""}" style="grid-row:${headLine};grid-column:${laneStart ? "1" : "1/-1"}">
        <span class="nm">${esc(s.name)}</span>
        <div class="lds">${heads.map(p => { const f = personFlags(p.user); return `<span class="ld" data-uid="${esc(p.user.id)}">${f.isLed ? icoPerson("#4d6b2f") : ""}<span><b>${esc(planTitle(p.user))}</b>${esc(p.user.displayName)}${p.procent ? ` (${p.procent}%)` : ""}${f.isAmr ? icoAmr() : ""}</span></span>`; }).join("")}</div>
      </div>`);

      for (const r of s.rows) {
        const list = (byRow.get(r.id) || []).filter(p => p.rk !== "head");
        const type = rowTypeKey(r);
        const layout = layoutKey(r);
        const left = list.filter(p => p.ak === "left");
        const inner = list.filter(p => p.ak !== "left");
        if (!inner.length && !left.length && !r.rowtext && type === "none") continue;
        const L = line++;

        items.push(`<div class="op-label" style="grid-row:${L};grid-column:1">${r.rowtext ? `<div class="rt">${esc(r.rowtext)}</div>` : ""}${left.length ? `<div class="left">${peopleHtml(left)}</div>` : ""}</div>`);
        for (const p of inner) if (lastLine[p.ak] !== undefined) usedHere.add(p.ak);

        const pk = productKey(optLabel("rowProdukt", r.produktgruppe));
        const full = secAreas.length > 1 && secAreas.every(a => inner.some(p => p.ak === a.key)) ? " full" : "";
        const P = type === "product" ? (PRODUCTS[pk] || PRODUCTS.milking) : null;
        let cells = "";
        if (layout === "free" || inner.every(p => p.ak === "all")) {
          cells = `<div class="op-cell op-free${inner.length > 2 ? " center" : ""}" style="grid-column:1/5">${peopleHtml(inner, { group: false })}</div>`;
        } else {
          AREAS.forEach((a, i) => {
            const inA = inner.filter(p => p.ak === a.key);
            cells += `<div class="op-cell${secAreas.includes(a) ? " a" : ""}" style="grid-column:${i + 1}">${peopleHtml(inA)}</div>`;
          });
          const all = inner.filter(p => p.ak === "all");
          if (all.length) cells += `<div class="op-cell op-free" style="grid-column:1/5">${peopleHtml(all, { group: false })}</div>`;
        }

        if (type === "none") {
          // Ingen boks: personerne står direkte i områdesøjlerne
          items.push(`<div class="op-box" style="grid-row:${L};grid-column:2/6;border:0;background:none">${cells}</div>`);
        } else if (P) {
          items.push(`<div class="op-box ${layout}${full}" style="grid-row:${L};grid-column:2/7;background:${P.bg};border-color:${P.border}">${cells}
            <div class="op-prod" style="grid-column:5;color:${P.text}"><div><div class="pn">${esc(optLabel("rowProdukt", r.produktgruppe) || P.name)}</div><div class="pt">${esc(r.produkttekst)}</div></div></div></div>`);
        } else {
          items.push(`<div class="op-box grey ${layout}${full}" style="grid-row:${L};grid-column:2/6">${cells}</div>`);
        }
      }
      // En søjle går bag alle sektionens rækker, når nogen i sektionen står i området
      usedHere.forEach(k => { lastLine[k] = line - 1; });
      items.push(`<div class="op-sec" style="grid-row:${secStart}/${line};grid-column:1/-1"></div>`);
      line++; // luft mellem sektioner
    }

    AREAS.forEach((a, i) => {
      if (!lastLine[a.key] || !laneStart) return;
      items.push(`<div class="op-lane" style="grid-row:${laneStart - 1}/${lastLine[a.key] + 1};grid-column:${i + 2};background:${a.color};margin-top:46px"></div>`);
    });

    // Personer uden placering
    const placedMails = new Set((data?.placements || []).map(p => p.mail));
    const missing = users().filter(u => u.accountEnabled !== false && !placedMails.has(mailOf(u)) && data?.people?.[mailOf(u)]?.visPaaOrgPlan !== false)
      .sort((a, b) => a.displayName.localeCompare(b.displayName, "da"));
    const um = userByMail();
    const unknown = [...new Set((data?.placements || []).map(p => p.mail).filter(m => !um.has(m)))];

    const legend = `<div class="op-legend">
      <div>${icoPerson()} Ledergruppe</div><div>${icoCap(PRODUCTS.milking.cap)} Produktgruppe Milking</div>
      <div>${icoAmr()} Arbejdsmiljørepræsentanter</div><div>${icoCap(PRODUCTS.manure.cap)} Produktgruppe Manure</div>
      <div></div><div>${icoCap(PRODUCTS.feedingcalf.cap)} Produktgruppe Feeding Calf</div>
      <div></div><div>${icoCap(PRODUCTS.feedingcow.cap)} Produktgruppe Feeding Cow</div>
      <div></div><div>${icoCap(PRODUCTS.consumables.cap)} Produktgruppe Consumable</div>
    </div>`;

    host.innerHTML =
      (missing.length ? `<details class="op-warn"><summary>${missing.length} medarbejdere har ingen placering</summary>
        <div style="margin-top:.4rem">${missing.map(u => `<a href="#" data-uid="${esc(u.id)}">${esc(u.displayName)}</a>`).join(" · ")}</div>
        <div class="muted" style="margin-top:.3rem">Placér dem på fanen "Org. plan" på personkortet, eller fjern fluebenet "Vis på org. plan".</div></details>` : "") +
      (unknown.length ? `<div class="op-warn">Placeringer for mails der ikke findes i Entra-listen: ${unknown.map(esc).join(", ")}</div>` : "") +
      (rows.length ? `<div class="op-wrap"><div class="op-grid" id="orgPlanGrid">${items.join("")}</div>${legend}</div>`
                   : `<div class="op-warn">Der er ingen rækker endnu. Klik "Rediger rækker" for at oprette sektioner og rækker.</div>`);
  }

  // ── Række-editor ──────────────────────────────────────────────────────────
  function renderRowEditor(host) {
    const rows = sortedRows();
    const ro = data.hasRowOrder;
    const tr = r => `<tr data-id="${r ? esc(r.id) : ""}">
      <td><input data-f="sektion" value="${esc(r?.sektion || "")}" placeholder="Sales & Marketing"></td>
      <td><input class="num" type="number" data-f="sektionOrder" value="${r?.sektionOrder ?? ""}"></td>
      ${ro ? `<td><input class="num" type="number" data-f="rowOrder" value="${r?.rowOrder ?? ""}"></td>` : ""}
      <td><input data-f="rowtext" value="${esc(r?.rowtext || "")}" placeholder="(tom = ingen tekst)"></td>
      <td><select data-f="rowtype">${optionsHtml("rowtype", r?.rowtype ?? null)}</select></td>
      <td><select data-f="layout">${optionsHtml("layout", r?.layout ?? null)}</select></td>
      <td><select data-f="produktgruppe">${optionsHtml("rowProdukt", r?.produktgruppe ?? null)}</select></td>
      <td><input data-f="produkttekst" value="${esc(r?.produkttekst || "")}" placeholder="Astronaut - Calm - Milktrolley"></td>
      <td style="white-space:nowrap"><button class="save" data-act="saveRow">${r ? "Gem" : "Opret"}</button>${r ? ` <button class="del" data-act="delRow">Slet</button>` : ""}<span class="op-msg"></span></td>
    </tr>`;
    host.innerHTML = `<div class="op-edit">${problemHtml("rowProdukt")}
      ${ro ? "" : `<div class="op-warn">Tip: Tilføj kolonnen <b>cr1eb_lch_row_order</b> (Heltal) på lch_medarbejder_org_rows for at styre rækkefølgen inden for en sektion. Indtil da sorteres efter oprettelsestidspunkt.</div>`}
      <table><thead><tr><th>Sektion</th><th>Sektion nr.</th>${ro ? "<th>Række nr.</th>" : ""}<th>Tekst (venstre)</th><th>Type</th><th>Layout</th><th>Produktgruppe</th><th>Produkttekst</th><th></th></tr></thead>
      <tbody>${rows.map(tr).join("")}${tr(null)}</tbody></table></div>`;
  }

  async function saveRow(trEl) {
    const msg = trEl.querySelector(".op-msg");
    const body = {};
    trEl.querySelectorAll("[data-f]").forEach(el => { body[el.dataset.f] = el.value === "" ? null : (el.tagName === "SELECT" ? Number(el.value) : el.value); });
    msg.className = "op-msg"; msg.textContent = "Gemmer…";
    try {
      const id = trEl.dataset.id;
      await api(id ? `/row/${id}` : "/row", id ? "PATCH" : "POST", body);
      await load(true);
      renderPlan();
    } catch (e) { msg.className = "op-msg err"; msg.textContent = e.message; }
  }
  async function delRow(trEl) {
    if (!confirm("Slet rækken?")) return;
    const msg = trEl.querySelector(".op-msg");
    try { await api(`/row/${trEl.dataset.id}`, "DELETE"); await load(true); renderPlan(); }
    catch (e) { msg.className = "op-msg err"; msg.textContent = e.message; }
  }

  // ── Udskrift ──────────────────────────────────────────────────────────────
  function printPlan() {
    const grid = $("orgPlanGrid");
    if (!grid) return;
    const legend = grid.parentElement.querySelector(".op-legend")?.outerHTML || "";
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Organisationsplan</title>
      <style>${CSS} body{margin:10mm;-webkit-print-color-adjust:exact;print-color-adjust:exact} .op-grid{min-width:0}
      @page{size:A3 portrait;margin:8mm}</style></head><body>${grid.outerHTML}${legend}</body></html>`);
    w.document.close();
    setTimeout(() => { w.focus(); w.print(); }, 300);
  }


  // ── Hjælp ─────────────────────────────────────────────────────────────────
  const HELP_HTML = `
    <h3>Kort fortalt</h3>
    <p>Organisationsplanen bygges af to ting:</p>
    <ol>
      <li><b>Rækker</b> – selve skabelonen: hvilke sektioner og bokse planen har, og i hvilken rækkefølge. Rettes under <b>✏️ Rediger rækker</b>.</li>
      <li><b>Placeringer</b> – hvor hver person står. Rettes på personkortet under fanen <b>Org. plan</b> (klik på et navn).</li>
    </ol>
    <p>Alt andet beregnes automatisk: titler, ikoner, farver, områdesøjler og stiplede linjer.</p>

    <h3>Hvad kommer automatisk?</h3>
    <table>
      <tr><th>På planen</th><th>Kommer fra</th></tr>
      <tr><td>Titel (fx "Servicetekniker")</td><td>Feltet <i>Jobtitel</i> i Entra ID. Rettes i Entra, ikke her. Tekst efter " / " vises ikke ("Salgskonsulent / Øst" bliver til "Salgskonsulent").</td></tr>
      <tr><td>Grønt person-ikon (Ledergruppe)</td><td>Medlem af gruppen <i>Alle - Ledelsen</i></td></tr>
      <tr><td>Grøn stjerne (Arbejdsmiljørepræsentant)</td><td>Medlem af <i>alle_arbejdsmiljo@lcherrup.dk</i> eller "Arbejdsmiljø" i Entra-feltet <i>Employee type</i></td></tr>
      <tr><td>Kasket i farve (produktgruppe)</td><td>"Produktgruppe (kasket)" på personens fane Org. plan. Vises ét sted: i rækken med samme produkt, ellers ved personens første placering</td></tr>
      <tr><td>Områdesøjlerne ØST/VEST/NORD/MIDT</td><td>Starter ved første sektion, hvor nogen står i et område, og går til bunden af den sidste sektion, hvor nogen står i området</td></tr>
    </table>

    <h3>1. Rækker (✏️ Rediger rækker)</h3>
    <p>Hver linje i tabellen er én række (én boks) på planen. Rækker med samme <b>Sektion</b> samles i samme grå sektion.</p>
    <table>
      <tr><th>Felt</th><th>Betydning</th></tr>
      <tr><td>Sektion</td><td>Navnet i det mørkegrå bånd, fx <i>Sales &amp; Marketing</i>. Skal staves ens på alle rækker i sektionen.</td></tr>
      <tr><td>Sektion nr.</td><td>Sektionens plads på planen (1 øverst). Sæt samme tal på alle rækker i sektionen.</td></tr>
      <tr><td>Række nr.</td><td>Rækkens plads inden for sektionen (1 øverst).</td></tr>
      <tr><td>Tekst (venstre)</td><td>Fed tekst i venstre side, fx <i>Installation</i>. Må være tom.</td></tr>
      <tr><td>Type</td><td><b>Grå boks</b> = mørkegrå boks · <b>Produktboks</b> = farvet boks med produktnavn til højre · <b>Ingen boks</b> = folk står direkte i områdesøjlerne (fx Teamleder Service)</td></tr>
      <tr><td>Layout</td><td><b>Per område</b> = folk står under ØST/VEST/NORD/MIDT (stiplede skillelinjer i rækker, der bruger alle sektionens områder) · <b>Fri liste</b> = folk står bare på række ved siden af hinanden</td></tr>
      <tr><td>Produktgruppe</td><td>Bestemmer farven på en produktboks (Milking = blå, Manure = brun, Feeding Calf = rød, Feeding Cow / Feed &amp; Barn = grøn, Consumables = orange)</td></tr>
      <tr><td>Produkttekst</td><td>Linjen under produktnavnet, fx <i>Astronaut - Calm - Milktrolley</i></td></tr>
    </table>
    <div class="tip">En række kan ikke slettes, så længe der står personer på den. Flyt eller slet deres placeringer først.</div>

    <h3>2. Placeringer (personkort → fanen Org. plan)</h3>
    <p>Én person kan stå flere steder. Hver linje i tabellen er ét sted på planen.</p>
    <table>
      <tr><th>Felt</th><th>Betydning</th></tr>
      <tr><td>Række</td><td>Hvilken række personen står i (vises som "Sektion › tekst/produkt").</td></tr>
      <tr><td>Produkt</td><td>Milking, Manure, Feeding Calf osv. Vælg først en række i den rigtige sektion og derefter produktet. Personen flyttes til sektionens produktrække, som oprettes automatisk, hvis den mangler.</td></tr>
      <tr><td>Område</td><td><b>Øst/Vest/Nord/Midt</b> = i den søjle · <b>Venstre kolonne</b> = i venstre side under rækkens tekst (fx Teamleder Montage) · <b>Hele rækken</b> = ikke bundet til et område</td></tr>
      <tr><td>Rolle</td><td><b>Sektionsleder</b> = vises i det mørkegrå sektionsbånd (fx Manager) · <b>Teamleder</b> / <b>Medarbejder</b> = vises i selve rækken</td></tr>
      <tr><td>%</td><td>Vises efter navnet, fx "Bjarne Hansen (60%)". Tom = intet vises.</td></tr>
      <tr><td>Ekstra linje</td><td>Lille tekst under navnet, fx "Calm og Consumable (50%)".</td></tr>
    </table>
    <p>Øverst på fanen findes også:</p>
    <ul>
      <li><b>Vis på org. plan</b> – fjern fluebenet for at skjule personen helt (placeringerne bevares).</li>
      <li><b>Produktgruppe (kasket)</b> – giver den farvede kasket foran titlen. Har sin egen Gem-knap lige ved siden af.</li>
    </ul>
    <p>Husk at klikke <b>Gem</b> på den linje, du har rettet. Nye placeringer oprettes på den tomme linje nederst med <b>Tilføj</b>.</p>

    <h3>Eksempler fra planen</h3>
    <table>
      <tr><th>Sådan ser det ud</th><th>Sådan sættes det op</th></tr>
      <tr><td><b>LC Herrup</b>: Center Manager + COO i båndet, Working Board Member + HR i grå boks</td>
          <td>Række: Sektion "LC Herrup", Type Grå boks, Layout Fri liste.<br>Flemming og Johan: Område Hele rækken, Rolle <b>Sektionsleder</b>.<br>Jens og Jannie: Område Hele rækken, Rolle Medarbejder.</td></tr>
      <tr><td><b>Salgskonsulenter i Milking, Manure og Feeding Calf</b> med 60/20/20 %</td>
          <td>Tre rækker i "Sales &amp; Marketing" med Type Produktboks, Layout Per område og hver sin produktgruppe.<br>Bjarne får tre placeringer: Område Vest, 60 / 20 / 20.</td></tr>
      <tr><td><b>Manager i en sektion</b> (fx Johan i Sales &amp; Marketing)</td>
          <td>En placering på en vilkårlig række i sektionen med Rolle <b>Sektionsleder</b>. Johan har derfor to placeringer: én i LC Herrup og én i Sales &amp; Marketing.</td></tr>
      <tr><td><b>Installation</b>: Teamleder Montage i venstre side, montører i ØST/VEST, projektledere i NORD</td>
          <td>Række med Tekst "Installation", Produktboks Milking, Per område.<br>Thomas: Område <b>Venstre kolonne</b>, Rolle Teamleder.<br>Montører: Øst eller Vest.</td></tr>
      <tr><td><b>Teamleder Service</b> stående direkte i de tre søjler</td>
          <td>Række i "Project &amp; Service" med Type <b>Ingen boks</b>, Per område. Hver teamleder: sit område, Rolle Teamleder.</td></tr>
      <tr><td><b>Feed &amp; Barn</b>: syv serviceteknikere på række</td>
          <td>Række med Tekst "Feed &amp; Barn", Produktboks Feed &amp; Barn, Layout <b>Fri liste</b>. Teknikerne: Område Hele rækken.</td></tr>
    </table>

    <h3>Gode at vide</h3>
    <ul>
      <li>I layoutet <i>Per område</i> samles personer med samme titel i samme felt under én titel (fx "Servicetekniker" med syv navne). I <i>Fri liste</i> står hver person for sig.</li>
      <li>Den gule boks øverst på planen viser, hvem der endnu ikke har en placering. Klik på et navn for at åbne kortet.</li>
      <li>Ændringer i Entra (titel, grupper) kan være op til 5 minutter om at slå igennem. Klik <b>🔄 Opdater</b> for at hente planen igen.</li>
      <li><b>🖨️ Udskriv</b> åbner planen i et nyt vindue sat op til A3.</li>
      <li>Kun <i>portal_admin</i> og <i>nyhedsredaktører</i> kan se planen og fanen Org. plan.</li>
    </ul>`;

  function openHelp() {
    if ($("opHelpBg")) return;
    const bg = document.createElement("div");
    bg.className = "op-help-bg";
    bg.id = "opHelpBg";
    bg.innerHTML = `<div class="op-help" role="dialog" aria-modal="true" aria-labelledby="opHelpTitle">
      <header><h2 id="opHelpTitle">Sådan virker organisationsplanen</h2><button type="button" aria-label="Luk">✕</button></header>
      <div class="bd">${HELP_HTML}</div></div>`;
    const close = () => { bg.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = e => { if (e.key === "Escape") close(); };
    bg.addEventListener("click", e => { if (e.target === bg || e.target.closest("header button")) close(); });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(bg);
  }

  // ── Visning / fane på siden ───────────────────────────────────────────────
  function addPageTab() {
    const tabChart = $("tabChart");
    const chartView = $("chartView");
    if (!tabChart || !chartView || $("tabOrgPlan")) return;
    injectCss();

    const btn = document.createElement("button");
    btn.className = "tab";
    btn.id = "tabOrgPlan";
    btn.type = "button";
    btn.textContent = "🗂️ Ny organisation";
    btn.onclick = () => window.switchTab("orgplan");
    tabChart.after(btn);

    const view = document.createElement("div");
    view.className = "panel";
    view.id = "orgPlanView";
    view.innerHTML = `<div class="op-toolbar">
        <button type="button" class="tab" id="opPrint">🖨️ Udskriv</button>
        <button type="button" class="tab" id="opEditRows">✏️ Rediger rækker</button>
        <button type="button" class="tab" id="opReload">🔄 Opdater</button>
        <button type="button" class="tab" id="opHelp">❓ Hjælp</button>
        <span class="muted" id="opStatus"></span>
      </div><div id="orgPlanBody"></div>`;
    chartView.after(view);

    const orig = window.switchTab;
    window.switchTab = function switchTabOrgPlan(tab) {
      if (tab === "orgplan") {
        ["listView", "orgView", "chartView"].forEach(id => { const el = $(id); if (el) el.style.display = "none"; });
        ["tabList", "tabOrg", "tabChart"].forEach(id => $(id)?.classList.remove("active"));
        view.style.display = "flex";
        btn.classList.add("active");
        showPlan(false);
        return;
      }
      view.style.display = "none";
      btn.classList.remove("active");
      orig(tab);
    };

    $("opPrint").onclick = () => { if (editRows) { editRows = false; renderPlan(); } printPlan(); };
    $("opEditRows").onclick = () => { editRows = !editRows; $("opEditRows").textContent = editRows ? "👁️ Vis plan" : "✏️ Rediger rækker"; renderPlan(); };
    $("opReload").onclick = () => showPlan(true);
    $("opHelp").onclick = openHelp;

    view.addEventListener("click", e => {
      const a = e.target.closest("[data-uid]");
      if (a && typeof window.openModal === "function") { e.preventDefault(); window.openModal(a.dataset.uid); return; }
      const b = e.target.closest("button[data-act]");
      if (!b) return;
      const tr = b.closest("tr");
      if (b.dataset.act === "saveRow") saveRow(tr);
      if (b.dataset.act === "delRow") delRow(tr);
    });
  }

  async function showPlan(force) {
    const st = $("opStatus");
    if (st) st.textContent = "Henter…";
    try {
      await load(force, force);
      if (st) st.textContent = "";
      renderPlan();
    } catch (e) {
      if (st) st.textContent = "";
      $("orgPlanBody").innerHTML = `<div class="op-warn">Kunne ikke hente org. plan: ${esc(e.message)}</div>`;
    }
  }

  // ── Fane "Org. plan" på personkortet ──────────────────────────────────────
  let mBtn = null, mPanel = null;

  function addModalTab() {
    const tabs = document.querySelector(".modal-tabs");
    const body = document.querySelector(".modal-body");
    if (!tabs || !body || $("mtOrgPlan")) return;
    injectCss();

    mBtn = document.createElement("button");
    mBtn.className = "modal-tab";
    mBtn.id = "mtOrgPlan";
    mBtn.type = "button";
    mBtn.textContent = "Org. plan";
    tabs.appendChild(mBtn);

    mPanel = document.createElement("div");
    mPanel.className = "modal-tab-panel op-tab";
    mPanel.id = "panelOrgPlan";
    body.appendChild(mPanel);

    const original = window.switchModalTab;
    if (typeof original === "function" && !window.__opSwitchWrapped) {
      window.__opSwitchWrapped = true;
      window.switchModalTab = function switchModalTabOrgPlan(tab) {
        mPanel.classList.remove("active");
        mBtn.classList.remove("active");
        original(tab);
      };
    }

    mBtn.addEventListener("click", () => {
      document.querySelectorAll(".modal-tab, .herrup-vf-tab-btn").forEach(t => t.classList.remove("active"));
      document.querySelectorAll(".modal-tab-panel").forEach(p => p.classList.remove("active"));
      mBtn.classList.add("active");
      mPanel.classList.add("active");
      renderPersonTab(true);
    });

    mPanel.addEventListener("click", e => {
      const b = e.target.closest("button[data-act]");
      if (!b) return;
      if (b.dataset.act === "savePerson") savePerson(b);
      if (b.dataset.act === "savePl") savePlacement(b.closest("tr"));
      if (b.dataset.act === "delPl") delPlacement(b.closest("tr"));
    });
    // Skiftes rækken, følger Produkt med. Vælges "–", vises rækkens eget produkt igen.
    mPanel.addEventListener("change", e => {
      const isRow = e.target.matches('[data-f="rowId"]');
      if (!isRow && !(e.target.matches("[data-produkt]") && e.target.value === "")) return;
      const trEl = e.target.closest("tr");
      const r = data.rows.find(x => x.id === trEl.querySelector('[data-f="rowId"]').value);
      trEl.querySelector("[data-produkt]").value = r?.produktgruppe ?? "";
    });
  }

  async function renderPersonTab(force) {
    const u = currentUser();
    if (!u) { mPanel.innerHTML = "Ingen person valgt."; return; }
    mPanel.innerHTML = `<div class="stateMsg" style="padding:1.5rem 0"><div class="spinner"></div><div>Henter…</div></div>`;
    try { await load(force); } catch (e) { mPanel.innerHTML = `<div class="op-warn">${esc(e.message)}</div>`; return; }
    if (currentUser()?.id !== u.id) return;

    const mail = mailOf(u);
    const pers = data.people?.[mail] || {};
    const f = personFlags(u);
    const mine = (data.placements || []).filter(p => p.mail === mail);
    const rows = sortedRows();
    const rowOpts = sel => `<option value="">– vælg række –</option>` + rows.map(r => `<option value="${esc(r.id)}"${r.id === sel ? " selected" : ""}>${esc(rowName(r))}</option>`).join("");
    const so = data.hasSortering;
    const prodOf = id => rows.find(r => r.id === id)?.produktgruppe ?? null;
    const tr = p => `<tr data-id="${p ? esc(p.id) : ""}">
      <td><select data-f="rowId">${rowOpts(p?.rowId || "")}</select></td>
      <td><select data-produkt aria-label="Produkt">${optionsHtml("rowProdukt", prodOf(p?.rowId))}</select></td>
      <td><select data-f="area">${optionsHtml("area", p?.area ?? null)}</select></td>
      <td><select data-f="rolle">${optionsHtml("rolle", p?.rolle ?? null)}</select></td>
      <td><input class="num" type="number" min="1" max="100" data-f="procent" value="${p?.procent ?? ""}"></td>
      <td><input data-f="ekstra" value="${esc(p?.ekstra || "")}"></td>
      ${so ? `<td><input class="num" type="number" data-f="sortering" value="${p?.sortering ?? ""}"></td>` : ""}
      <td style="white-space:nowrap"><button class="small save" data-act="savePl">${p ? "Gem" : "Tilføj"}</button>${p ? ` <button class="small del" data-act="delPl">Slet</button>` : ""}<span class="op-msg"></span></td>
    </tr>`;

    mPanel.innerHTML = `
      <div class="facts">
        <span>Titel (Entra)</span><span>${esc(u.jobTitle || "–")}</span>
        <span>Ledergruppe</span><span>${f.isLed ? "Ja (Alle - Ledelsen)" : "Nej"}</span>
        <span>Arbejdsmiljø</span><span>${f.isAmr ? "Ja" : "Nej"}</span>
      </div>
      <div class="flags">
        <label><input type="checkbox" id="opVis" ${pers.visPaaOrgPlan === false ? "" : "checked"}> Vis på org. plan</label>
        <label>Produktgruppe (kasket) <select id="opProdukt" style="width:auto">${optionsHtml("medProdukt", pers.produktgruppe ?? null)}</select></label>
        <button class="small save" data-act="savePerson">Gem</button><span class="op-msg" id="opPersonMsg"></span>
      </div>
      ${problemHtml("rowProdukt", "medProdukt")}
      <table><thead><tr><th>Række</th><th>Produkt</th><th>Område</th><th>Rolle</th><th>%</th><th>Ekstra linje</th>${so ? "<th>Sort.</th>" : ""}<th></th></tr></thead>
      <tbody>${mine.map(tr).join("")}${tr(null)}</tbody></table>
      <p class="muted">Vælg Milking, Manure m.fl. under Produkt. Findes produktrækken ikke i sektionen, oprettes den, når du gemmer.</p>`;
  }

  // Planen bag kortet skal følge med, når kortet gemmes (ikke midt i "Rediger rækker")
  function refreshPlan() {
    if (!editRows && $("orgPlanView")?.style.display === "flex") renderPlan();
  }

  async function savePerson(btn) {
    const u = currentUser();
    const msg = $("opPersonMsg");
    msg.className = "op-msg"; msg.textContent = "Gemmer…";
    try {
      const v = $("opProdukt").value;
      await api(`/person/${encodeURIComponent(mailOf(u))}`, "PATCH", { visPaaOrgPlan: $("opVis").checked, produktgruppe: v === "" ? null : Number(v) });
      await load(true);
      renderPersonTab(false);
      refreshPlan();
    } catch (e) { msg.className = "op-msg err"; msg.textContent = e.message; }
  }

  async function savePlacement(trEl) {
    const u = currentUser();
    const msg = trEl.querySelector(".op-msg");
    const body = { navn: u.displayName };
    trEl.querySelectorAll("[data-f]").forEach(el => {
      const v = el.value;
      body[el.dataset.f] = v === "" ? null : (["area", "rolle", "procent", "sortering"].includes(el.dataset.f) ? Number(v) : v);
    });
    if (!body.rowId) { msg.className = "op-msg err"; msg.textContent = "Vælg en række"; return; }
    msg.className = "op-msg"; msg.textContent = "Gemmer…";
    const btns = trEl.querySelectorAll("button");
    btns.forEach(b => { b.disabled = true; });
    try {
      const id = trEl.dataset.id;
      const base = data.rows.find(r => r.id === body.rowId);
      const produkt = trEl.querySelector("[data-produkt]").value;
      if (base && produkt !== "" && Number(produkt) !== base.produktgruppe) {
        body.rowId = await productRow(base, Number(produkt));
        // Rækken kan være nyoprettet – hent den, så et nyt forsøg ikke opretter en til
        await load(true);
      }
      if (id) await api(`/placering/${id}`, "PATCH", body);
      else await api("/placering", "POST", { ...body, mail: mailOf(u) });
      await load(true);
      renderPersonTab(false);
      refreshPlan();
    } catch (e) { msg.className = "op-msg err"; msg.textContent = e.message; btns.forEach(b => { b.disabled = false; }); }
  }

  async function delPlacement(trEl) {
    if (!confirm("Slet placeringen?")) return;
    const msg = trEl.querySelector(".op-msg");
    try { await api(`/placering/${trEl.dataset.id}`, "DELETE"); await load(true); renderPersonTab(false); refreshPlan(); }
    catch (e) { msg.className = "op-msg err"; msg.textContent = e.message; }
  }

  // ── Start ─────────────────────────────────────────────────────────────────
  async function checkRoles() {
    try {
      const me = await getMe();
      const roles = expandRoles(rolesFromMe(me)).map(r => String(r).toLowerCase());
      return roles.some(r => ALLOWED.includes(r));
    } catch { return false; }
  }

  document.addEventListener("DOMContentLoaded", async () => {
    allowed = await checkRoles();
    if (!allowed) return;
    addPageTab();
    addModalTab();
    // Modalens markup kan blive genopbygget - sørg for at fanen altid findes
    new MutationObserver(() => { addModalTab(); }).observe(document.documentElement, { childList: true, subtree: true });
  });
})();
