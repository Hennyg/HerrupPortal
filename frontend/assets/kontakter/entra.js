// assets/kontakter/entra.js – kontakter_entra.html (kun kontakteradmin)
//
// Venstre kolonne er Entra ID (kun visning), højre kolonne er Outlook. Det er altid
// Outlook-kolonnen, der gemmes – i begge systemer. Er et Outlook-felt tomt, bruges
// værdien fra Entra ID (vises med gråt), medmindre man selv har tømt feltet.
(() => {
  const { $, txt, esc, api, FIELDS } = KT;
  const SHARED = ["firmanavn", "kundenr", "omraade", "adr1", "adr2", "adr3"];   // fælles for en kundes kontakter
  const STATUS = {
    missOutlook: "Mangler i Outlook", missEntra: "Mangler i Entra ID", diff: "Afvigelse", ok: "OK"
  };

  let rows = [];
  let current = null;   // rækken
  let form = {};        // Outlook-kolonnen, som den står på skærmen
  let filter = "all";
  let busy = false;

  const status = (t, type) => KT.msg($("status"), t, type);

  function norm(f, v) {
    if (f !== "tlf" && f !== "mobil") return txt(v).toLowerCase();
    let d = txt(v).replace(/\D/g, "");
    if (d.startsWith("0045")) d = d.slice(4);
    else if (d.length === 10 && d.startsWith("45")) d = d.slice(2);
    return d;
  }
  const differs = (f, e, o) => norm(f, e?.[f]) !== norm(f, o?.[f]);

  function compare(outlook, entra) {
    const byMail = new Map();
    for (const o of outlook) {
      const k = o.email.toLowerCase();
      if (k && !byMail.has(k)) byMail.set(k, o);
    }
    const used = new Set();
    const out = entra.map(e => {
      const o = byMail.get(e.email.toLowerCase()) || null;
      if (o) used.add(o.id);
      const status = !o ? "missOutlook" : FIELDS.some(([f]) => differs(f, e, o)) ? "diff" : "ok";
      return { key: "e:" + e.id, e, o, status };
    });
    for (const o of outlook) if (!used.has(o.id)) out.push({ key: "o:" + o.id, e: null, o, status: "missEntra" });
    const navn = r => (r.o || r.e).displayName;
    return out.sort((a, b) => navn(a).localeCompare(navn(b), "da"));
  }

  const erGaest = r => r.e?.userType.toLowerCase() === "guest";

  function renderList() {
    const q = txt($("q").value).toLowerCase();
    const type = $("type").value;
    const base = rows.filter(r =>
      (!q || (KT.hay(r.e) + KT.hay(r.o)).includes(q)) &&
      (!type || (r.e && erGaest(r) === (type === "guest"))));
    $("chips").innerHTML = [["all", "Alle"], ...Object.entries(STATUS)].map(([k, t]) =>
      `<button type="button" class="newsChip${filter === k ? " active" : ""}" data-f="${k}">${t} (${k === "all" ? base.length : base.filter(r => r.status === k).length})</button>`).join("");
    const vis = filter === "all" ? base : base.filter(r => r.status === filter);
    $("list").innerHTML = vis.map(r => {
      const c = r.o || r.e;
      return `<button type="button" class="kItem${current?.key === r.key ? " active" : ""}" data-key="${esc(r.key)}">
        <div class="t"><span>${esc(c.displayName || "(uden navn)")}</span><span class="kPill ${r.status}">${STATUS[r.status]}</span></div>
        <div class="s">${esc([c.email, c.kundenr].filter(Boolean).join(" · "))}</div>
      </button>`;
    }).join("") || `<div class="kEmpty">Ingen poster fundet</div>`;
  }

  function select(r) {
    current = r;
    form = Object.fromEntries(FIELDS.map(([f]) => [f, r?.o?.[f] || ""]));
    renderDetails();
  }

  function renderDetails() {
    const r = current;
    $("detail").hidden = !r;
    $("noDetail").hidden = !!r;
    if (!r) return;
    $("title").textContent = (r.o || r.e).displayName || "(uden navn)";
    $("pill").className = "kPill " + r.status;
    $("pill").textContent = STATUS[r.status];
    $("userType").textContent = !r.e ? "" : erGaest(r) ? "Gæst i Entra ID" : "Medarbejder i Entra ID";
    $("cmp").innerHTML = `<div class="h"></div><div class="h">Entra ID</div><div class="h"></div><div class="h">Outlook</div>` +
      FIELDS.map(([f, label]) => {
        const e = r.e?.[f] || "";
        return `<label class="l" for="o_${f}">${label}</label>
          <div class="e" id="e_${f}">${esc(e) || "–"}</div>
          <button type="button" class="kCopy" id="c_${f}" data-copy="${f}" title="Kopiér ${label} fra Entra ID til Outlook" aria-label="Kopiér ${label} til Outlook">→</button>
          <input class="field" id="o_${f}" data-f="${f}" value="${esc(form[f])}" placeholder="${esc(e)}">`;
      }).join("");
    FIELDS.forEach(([f]) => markDiff(f));
    $("btnSave").textContent = r.o ? "Gem i Outlook og Entra ID" : "Opret i Outlook";
    $("saveInfo").textContent = !r.o
      ? "Kontakten oprettes i Outlook med oplysningerne fra Entra ID (de grå værdier). Entra ID ændres ikke."
      : "Outlook-kolonnen gemmes begge steder. Er et Outlook-felt tomt, bruges den grå værdi fra Entra ID.";
  }

  // Opdaterer kun markeringen for ét felt, så markøren ikke hopper, mens man skriver
  function markDiff(f) {
    const e = current.e;
    const forskel = !!e && differs(f, e, form);
    $("e_" + f).classList.toggle("diff", forskel && !!current.o);
    $("o_" + f).classList.toggle("diff", forskel && !!current.o);
    $("c_" + f).style.visibility = forskel && e[f] ? "visible" : "hidden";
  }

  // Det, der faktisk gemmes: tomt felt → Entra-værdien, medmindre brugeren selv har tømt det
  function modelToSave(r) {
    return Object.fromEntries(FIELDS.map(([f]) =>
      [f, txt(form[f]) || (r.o?.[f] ? "" : txt(r.e?.[f]))]));
  }

  async function load(key = current?.key) {
    const [k, entra] = await Promise.all([api("/api/kontakter-data"), api("/api/kontakter-entra")]);
    rows = compare(k.contacts, entra);
    select(rows.find(r => r.key === key) || null);
    renderList();
  }

  async function run(tekst, fn) {
    if (busy) return;
    busy = true;
    const btns = [...document.querySelectorAll("#app button")];
    btns.forEach(b => { b.disabled = true; });
    status(tekst);
    try { await fn(); }
    catch (e) { console.error(e); status(`Fejl: ${e.message}`, "err"); }
    finally { busy = false; document.querySelectorAll("#app button").forEach(b => { b.disabled = false; }); }
  }

  function save() {
    const r = current;
    if (!r) return;
    const m = modelToSave(r);
    return run("Gemmer…", async () => {
      const res = await KT.save(m, { id: r.o?.id, entraId: r.e?.id, kunOutlook: !r.o });

      // Er fælles felter ændret, kan kundens øvrige kontakter rettes med
      const aendret = r.o ? SHARED.filter(f => txt(r.o[f]) !== m[f]) : [];
      const andre = m.kundenr && m.kundenr.toLowerCase() !== "lely center herrup"
        ? rows.filter(x => x.o && x.o.id !== r.o?.id && x.o.kundenr === m.kundenr) : [];
      if (aendret.length && andre.length && confirm(
        `Du har ændret: ${aendret.map(f => FIELDS.find(x => x[0] === f)[1]).join(", ")}.\n\n` +
        `${andre.length} andre kontakter har samme kundenummer. Skal de have samme ændring?`)) {
        const fejl = [];
        for (const [i, x] of andre.entries()) {
          status(`Opdaterer kundens øvrige kontakter (${i + 1} af ${andre.length})…`);
          const sm = { ...Object.fromEntries(FIELDS.map(([f]) => [f, x.o[f]])), ...Object.fromEntries(aendret.map(f => [f, m[f]])) };
          try { if ((await KT.save(sm, { id: x.o.id, entraId: x.e?.id })).type !== "ok") fejl.push(x.o.displayName); }
          catch (e) { console.error(e); fejl.push(x.o.displayName); }
        }
        res.tekst += ` ${andre.length - fejl.length} af ${andre.length} øvrige kontakter opdateret.`;
        if (fejl.length) { res.type = "warn"; res.tekst += ` Tjek: ${fejl.join(", ")}.`; }
      }
      try { await load(r.key); }
      catch (e) { res.type = "warn"; res.tekst += ` Listen kunne ikke genindlæses: ${e.message}`; }
      status(res.tekst, res.type);
    });
  }

  function del() {
    const r = current;
    if (!r) return;
    const hvad = [r.o && "kontakten i Outlook", erGaest(r) && "gæsten i Entra ID"].filter(Boolean);
    if (!hvad.length) return status("Medarbejdere kan ikke slettes i Entra ID herfra.", "err");
    if (!confirm(`Slet ${(r.o || r.e).displayName}?\n\nDet sletter ${hvad.join(" og ")}.`)) return;
    return run("Sletter…", async () => {
      const res = await api("/api/kontakter-delete", { id: r.o?.id, entraId: r.e?.id });
      await load(null);
      status(`${res.outlook.besked}. ${res.entra.besked}.`, res.entra.fejl ? "warn" : "ok");
    });
  }

  KT.init("admin", () => {
    KT.search($("q"), renderList);
    $("type").addEventListener("change", renderList);
    $("chips").addEventListener("click", e => {
      const b = e.target.closest("[data-f]");
      if (b) { filter = b.dataset.f; renderList(); }
    });
    $("list").addEventListener("click", e => {
      const b = e.target.closest("[data-key]");
      if (b) { select(rows.find(r => r.key === b.dataset.key)); status(""); renderList(); }
    });
    $("cmp").addEventListener("input", e => { form[e.target.dataset.f] = e.target.value; markDiff(e.target.dataset.f); });
    $("cmp").addEventListener("click", e => {
      const f = e.target.closest("[data-copy]")?.dataset.copy;
      if (f) { form[f] = current.e[f]; renderDetails(); }
    });
    $("btnSave").addEventListener("click", save);
    $("btnDelete").addEventListener("click", del);
    $("btnReset").addEventListener("click", () => { select(current); status(""); });
    $("btnReload").addEventListener("click", () => run("Henter…", async () => { await load(); status("Listen er opdateret.", "ok"); }));
    run("Henter kontakter fra Outlook og Entra ID…", async () => { await load(null); status(""); });
  });
})();
