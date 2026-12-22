// assets/kontakter/common.js – fælles for kontakter.html, kontakter_entra.html og kontakter_log.html
window.KT = (() => {
  const $ = id => document.getElementById(id);
  const txt = v => String(v ?? "").trim();
  const esc = s => String(s ?? "").replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));

  const FIELDS = [
    ["displayName", "Visningsnavn"], ["firmanavn", "Firmanavn"], ["kontaktnavn", "Kontaktnavn"], ["email", "E-mail"],
    ["tlf", "Primær telefon"], ["mobil", "Mobil"], ["kundenr", "Kundenummer"], ["omraade", "Område"],
    ["adr1", "Primæradresse"], ["adr2", "2. adresse"], ["adr3", "3. adresse"]
  ];

  async function api(url, body) {
    const r = await fetch(url, {
      method: body ? "POST" : "GET",
      cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || data === null) {
      const e = new Error(data?.error || `Serveren svarede ${r.status}`);
      e.status = r.status;
      throw e;
    }
    return data;
  }

  // Samme regel som autoDisplayName() i api/_kontakter.js
  function displayName(m) {
    const herrup = txt(m.email).toLowerCase().endsWith("@lcherrup.dk") || txt(m.kontaktnavn).toLowerCase().includes("lely center herrup");
    return (herrup ? [m.firmanavn, m.kontaktnavn] : [m.kontaktnavn, m.firmanavn]).map(txt).filter(Boolean).join(" ");
  }

  const hay = m => FIELDS.map(([f]) => txt(m?.[f])).join(" | ").toLowerCase();

  // Gemmer i Outlook og derefter i Entra ID. Fejler Entra-delen, er Outlook stadig gemt –
  // det skal fremgå af beskeden, så man ikke tror, at alt gik tabt.
  // → { id, tekst, type: "ok" | "warn" }
  async function save(model, { id = null, entraId = null, kunOutlook = false } = {}) {
    const o = await api("/api/kontakter-save", { ...model, id });
    let tekst = !id ? "Oprettet i Outlook." : o.uaendret ? "Ingen ændringer i Outlook." : "Gemt i Outlook.";
    let type = "ok";
    if (!kunOutlook) {
      try {
        const e = await api("/api/kontakter-entra-save", { ...model, displayName: o.displayName, email: o.email, cleared: o.cleared, entraId });
        tekst += " " + e.message;
      } catch (e) {
        type = "warn";
        tekst += ` Entra ID blev IKKE opdateret: ${e.message}`;
      }
    }
    if (o.logFejl) { type = "warn"; tekst += " Ændringen kunne ikke skrives i loggen."; }
    return { id: o.id, email: o.email, tekst, type };
  }

  function msg(el, tekst, type = "") {
    el.className = "kMsg" + (type ? " " + type : "");
    el.textContent = tekst || "";
  }

  // Søgefelt med ryd-kryds
  function search(input, onChange) {
    const wrap = input.closest(".clearable");
    const run = () => { wrap.classList.toggle("hasText", !!input.value); onChange(); };
    input.addEventListener("input", run);
    wrap.querySelector(".x").addEventListener("click", () => { input.value = ""; run(); input.focus(); });
  }

  function popup(id) {
    const el = $(id);
    const close = () => { el.hidden = true; };
    el.addEventListener("click", e => { if (e.target === el || e.target.closest("[data-luk]")) close(); });
    document.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
    return { open: () => { el.hidden = false; }, close, isOpen: () => !el.hidden };
  }

  // Tjekker adgang på serveren og viser enten #app eller #noAccess.
  // need: false | "admin" (kontakteradmin) | "portalAdmin" (portal_admin)
  async function init(need, start) {
    try {
      const me = await api("/api/kontakter-adgang");
      $("userLine").textContent = me.email;
      if (need && !me[need]) throw Object.assign(new Error(), { status: 403 });
      document.querySelectorAll("[data-admin]").forEach(e => { e.hidden = !me.admin; });
      document.querySelectorAll("[data-portaladmin]").forEach(e => { e.hidden = !me.portalAdmin; });
      $("app").hidden = false;
      start(me);
    } catch (e) {
      $("noAccess").hidden = false;
      if (e.status === 403 || e.status === 401) return;
      console.error(e);
      $("noAccess").innerHTML = `<h2>Siden kunne ikke hentes</h2><div class="muted">${esc(e.message)}</div>`;
    }
  }

  return { $, txt, esc, FIELDS, api, displayName, hay, save, msg, search, popup, init };
})();
