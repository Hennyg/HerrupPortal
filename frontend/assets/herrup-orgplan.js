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
  function load(force) {
    if (data && !force) return Promise.resolve(data);
    if (loading) return loading;
    loading = api("").then(j => { data = j; return j; }).finally(() => { loading = null; });
    return loading;
  }

  // ── CSS ───────────────────────────────────────────────────────────────────
  const CSS = `
    #orgPlanView { display:none; }
    .op-toolbar { display:flex; gap:.5rem; align-items:center; flex-wrap:wrap; margin-bottom:1rem; }
    .op-toolbar .muted { color:#6b7280; font-size:.9rem; }
    .op-wrap { overflow-x:auto; }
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
    .op-lane { z-index:3; border:3px solid #111; border-radius:22px; margin:0 -2px; }
    .op-label { z-index:5; padding:6px 0 6px 16px; align-self:center; font-family:Arial, sans-serif; }
    .op-label .rt { font-weight:700; font-size:14px; }
    .op-label .left { margin:6px 0 0 70px; }
    .op-box { z-index:4; display:grid; grid-template-columns:subgrid; border:3px solid #222; border-radius:14px; padding:6px 0; min-height:52px; align-items:center; }
    .op-box.grey { background:#8a8888; border-color:#262626; }
    .op-cell { z-index:5; text-align:center; padding:4px 4px; display:flex; flex-direction:column; gap:6px; align-items:center; justify-content:center; height:100%; box-sizing:border-box; }
    .op-box.area .op-cell.a { border-left:2px dashed rgba(0,0,0,.35); border-right:2px dashed rgba(0,0,0,.35); }
    .op-cell.op-free { flex-direction:row; }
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
  const icoCap = c => `<svg class="op-ico" viewBox="0 0 32 22"><path d="M2 18C2 8 8 2 16 2c6 0 10 4 11 10l4 1c-2 3-6 4-10 4H4z" fill="${c}"/><path d="M8 4c2 4 2 10 1 14M15 2.5c1 5 1 10 0 15" stroke="#fff" stroke-width="1.4" fill="none" opacity=".7"/></svg>`;

  function personFlags(u) {
    const id = u?.id;
    const isLed = !!(id && data?.ledelse?.includes(id));
    const amrTxt = String(u?.employeeType || "");
    const isAmr = !!(id && data?.amr?.includes(id)) || /arbejdsmilj|\(AM[RL]\)/i.test(amrTxt);
    const pg = data?.people?.[mailOf(u)]?.produktgruppe;
    const pk = productKey(optLabel("medProdukt", pg));
    return { isLed, isAmr, cap: pk ? PRODUCTS[pk].cap : "" };
  }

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
    return out.sort((a, b) =>
      ((a.sortering ?? 9999) - (b.sortering ?? 9999)) ||
      String(a.user.jobTitle || "").localeCompare(String(b.user.jobTitle || ""), "da") ||
      String(a.user.displayName).localeCompare(String(b.user.displayName), "da"));
  }

  function nameLine(p) {
    const f = personFlags(p.user);
    return `<div class="n" data-uid="${esc(p.user.id)}">${esc(p.user.displayName)}${p.procent ? ` (${p.procent}%)` : ""}${f.isAmr ? icoAmr() : ""}</div>` +
      (p.ekstra ? `<div class="x">${esc(p.ekstra)}</div>` : "");
  }
  // Personer i samme felt med samme titel samles under én titel
  function peopleHtml(list, { group = true } = {}) {
    const groups = [];
    for (const p of list) {
      const t = p.user.jobTitle || "";
      const g = group ? groups.find(x => x.t === t) : null;
      g ? g.items.push(p) : groups.push({ t, items: [p] });
    }
    return groups.map(g => {
      const f = personFlags(g.items[0].user);
      const ico = (f.cap ? icoCap(f.cap) : "") + (f.isLed ? icoPerson() : "");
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
      const heads = [];
      s.rows.forEach(r => (byRow.get(r.id) || []).filter(p => p.rk === "head").forEach(p => heads.push(p)));
      const headLine = line++;
      items.push(`<div class="op-sechead" style="grid-row:${headLine};grid-column:1/-1"></div>`);
      items.push(`<div class="op-sechead-c" style="grid-row:${headLine};grid-column:1/-1">
        <span class="nm">${esc(s.name)}</span>
        ${heads.map(p => { const f = personFlags(p.user); return `<span class="ld" data-uid="${esc(p.user.id)}">${f.isLed ? icoPerson("#4d6b2f") : ""}<span><b>${esc(p.user.jobTitle || "")}</b>${esc(p.user.displayName)}${p.procent ? ` (${p.procent}%)` : ""}${f.isAmr ? icoAmr() : ""}</span></span>`; }).join("")}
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
        for (const p of inner) if (lastLine[p.ak] !== undefined) lastLine[p.ak] = Math.max(lastLine[p.ak], L);

        const pk = productKey(optLabel("rowProdukt", r.produktgruppe));
        const P = type === "product" ? (PRODUCTS[pk] || PRODUCTS.milking) : null;
        let cells = "";
        if (layout === "free" || inner.every(p => p.ak === "all")) {
          cells = `<div class="op-cell op-free${inner.length > 2 ? " center" : ""}" style="grid-column:1/5">${peopleHtml(inner, { group: false })}</div>`;
        } else {
          AREAS.forEach((a, i) => {
            const inA = inner.filter(p => p.ak === a.key);
            cells += `<div class="op-cell a" style="grid-column:${i + 1}">${peopleHtml(inA)}</div>`;
          });
          const all = inner.filter(p => p.ak === "all");
          if (all.length) cells += `<div class="op-cell op-free" style="grid-column:1/5">${peopleHtml(all, { group: false })}</div>`;
        }

        if (type === "none") {
          // Ingen boks: personerne står direkte i områdesøjlerne
          items.push(`<div class="op-box" style="grid-row:${L};grid-column:2/6;border:0;background:none">${cells}</div>`);
        } else if (P) {
          items.push(`<div class="op-box ${layout}" style="grid-row:${L};grid-column:2/7;background:${P.bg};border-color:${P.border}">${cells}
            <div class="op-prod" style="grid-column:5;color:${P.text}"><div><div class="pn">${esc(optLabel("rowProdukt", r.produktgruppe) || P.name)}</div><div class="pt">${esc(r.produkttekst)}</div></div></div></div>`);
        } else {
          items.push(`<div class="op-box grey ${layout}" style="grid-row:${L};grid-column:2/6">${cells}</div>`);
        }
      }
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
    host.innerHTML = `<div class="op-edit">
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
        <span class="muted" id="opStatus"></span>
      </div><div id="orgPlanBody"></div>`;
    chartView.after(view);

    const orig = window.switchTab;
    window.switchTab = function switchTabOrgPlan(tab) {
      if (tab === "orgplan") {
        ["listView", "orgView", "chartView"].forEach(id => { const el = $(id); if (el) el.style.display = "none"; });
        ["tabList", "tabOrg", "tabChart"].forEach(id => $(id)?.classList.remove("active"));
        view.style.display = "block";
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
      await load(force);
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
    const tr = p => `<tr data-id="${p ? esc(p.id) : ""}">
      <td><select data-f="rowId">${rowOpts(p?.rowId || "")}</select></td>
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
      <table><thead><tr><th>Række</th><th>Område</th><th>Rolle</th><th>%</th><th>Ekstra linje</th>${so ? "<th>Sort.</th>" : ""}<th></th></tr></thead>
      <tbody>${mine.map(tr).join("")}${tr(null)}</tbody></table>`;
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
    try {
      const id = trEl.dataset.id;
      if (id) await api(`/placering/${id}`, "PATCH", body);
      else await api("/placering", "POST", { ...body, mail: mailOf(u) });
      await load(true);
      renderPersonTab(false);
    } catch (e) { msg.className = "op-msg err"; msg.textContent = e.message; }
  }

  async function delPlacement(trEl) {
    if (!confirm("Slet placeringen?")) return;
    const msg = trEl.querySelector(".op-msg");
    try { await api(`/placering/${trEl.dataset.id}`, "DELETE"); await load(true); renderPersonTab(false); }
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
