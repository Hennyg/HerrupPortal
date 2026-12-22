// assets/kontakter/log.js – kontakter_log.html
(() => {
  const { $, txt, esc, api } = KT;
  const HANDLING = { create: "Oprettet", update: "Opdateret", delete: "Slettet", restore: "Gendannet" };
  let items = [];

  const parse = v => { try { return JSON.parse(v); } catch { return null; } };
  const tid = v => {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? txt(v) : d.toLocaleString("da-DK", { dateStyle: "short", timeStyle: "short" });
  };

  function render() {
    const q = txt($("q").value).toLowerCase();
    const vis = items.filter(x => !q || Object.values(x).join(" ").toLowerCase().includes(q));
    $("count").textContent = `${vis.length} loglinjer`;
    $("list").innerHTML = vis.map(x => {
      const ch = Object.values(parse(x.changes) || {}).filter(c => c && typeof c === "object" && c.label);
      const details = parse(x.details);
      return `<div class="kLog">
        <div class="kLogTop"><span>${esc(HANDLING[txt(x.action).toLowerCase()] || x.action)}: ${esc(x.contactName || "Ukendt kontakt")}</span>
          <span class="kPill ${x.status === "Success" ? "ok" : "diff"}">${esc(x.status === "Success" ? "OK" : x.status === "Partial" ? "Delvist" : x.status)}</span></div>
        <div class="muted">${esc([tid(x.performedAt), x.performedBy || x.performedByUpn, x.source].filter(Boolean).join(" · "))}</div>
        ${ch.length ? `<table><tr><th style="width:22%">Felt</th><th>Før</th><th>Efter</th></tr>${ch.map(c =>
          `<tr><td>${esc(c.label)}</td><td>${esc(c.before) || "–"}</td><td>${esc(c.after) || "–"}</td></tr>`).join("")}</table>` : ""}
        ${x.details ? `<details><summary>Vis detaljer</summary><pre>${esc(details ? JSON.stringify(details, null, 2) : x.details)}</pre></details>` : ""}
      </div>`;
    }).join("") || `<div class="kEmpty">Ingen loglinjer fundet</div>`;
  }

  async function load() {
    KT.msg($("status"), "Henter log…");
    try {
      items = (await api("/api/kontakter-log?top=300")).items;
      render();
      KT.msg($("status"), "");
    } catch (e) { KT.msg($("status"), `Fejl: ${e.message}`, "err"); }
  }

  KT.init(false, () => {
    KT.search($("q"), render);
    $("btnReload").addEventListener("click", load);
    load();
  });
})();
