// assets/kontakter/kontakter.js – kontakter.html
(() => {
  const { $, txt, esc, api } = KT;
  const INPUTS = KT.FIELDS.map(([f]) => f);
  const tal = v => txt(v).replace(/[^0-9+]/g, "");

  let contacts = [];
  let current = null;       // den valgte kontakt, som den er gemt
  let nyTilstand = false;   // "Gem som ny" er aktiv – mail og visningsnavn er tømt én gang
  let busy = false;

  const status = (t, type) => KT.msg($("status"), t, type);
  const read = () => Object.fromEntries(INPUTS.map(f => [f, txt($(f).value)]));

  function fill(m) {
    for (const f of INPUTS) $(f).value = m?.[f] || "";
    $("firmanavn").classList.remove("err");
    nyTilstand = false;
    refresh();
  }

  // Er både kontaktnavn og primær telefon ændret, er det en ny person på samme kunde
  function erNyPerson() {
    return !!current && txt($("kontaktnavn").value) !== current.kontaktnavn && tal($("tlf").value) !== tal(current.tlf);
  }

  function refresh() {
    const ny = erNyPerson();
    $("btnSave").textContent = ny ? "Gem som ny kontakt" : "Gem";
    if (ny && !nyTilstand) {
      // Kun felter, der stadig har den gamle kontakts værdi, tømmes
      const tomt = ["email", "displayName"].filter(f => current[f] && txt($(f).value).toLowerCase() === current[f].toLowerCase());
      tomt.forEach(f => { $(f).value = ""; });
      if (tomt.length) status("Ny kontakt: Visningsnavn dannes automatisk, og e-mail er tømt, så du kan skrive en ny. Lader du e-mail være tom, bruges en nix-mail.");
    } else if (!ny && nyTilstand && current) {
      // Ændringen er fortrudt: sæt den gamle kontakts værdier tilbage, så Gem ikke giver den en nix-mail
      ["email", "displayName"].forEach(f => { if (!txt($(f).value)) $(f).value = current[f]; });
      status("");
    }
    nyTilstand = ny;
    $("displayName").placeholder = KT.displayName(read()) || "Dannes automatisk";
    $("swap12").disabled = !$("adr1").value && !$("adr2").value;
    $("swap23").disabled = !$("adr2").value && !$("adr3").value;
    $("btnTransfer").disabled = $("btnDelete").disabled = !current;
  }

  function renderList() {
    const q = txt($("q").value).toLowerCase();
    const rows = q ? contacts.filter(c => KT.hay(c).includes(q)) : contacts;
    $("count").textContent = `${rows.length} kontakter`;
    $("list").innerHTML = rows.map(c => `
      <button type="button" class="kItem${current?.id === c.id ? " active" : ""}" data-id="${esc(c.id)}">
        <div class="t">${esc(c.displayName || "(uden navn)")}</div>
        <div class="s">${esc(c.email || c.tlf || c.mobil)}</div>
      </button>`).join("") || `<div class="kEmpty">Ingen kontakter fundet</div>`;
  }

  function select(c) {
    current = c;
    fill(c);
    status("");
    renderList();
  }

  async function load(id = current?.id) {
    contacts = (await api("/api/kontakter-data")).contacts;
    current = contacts.find(c => c.id === id) || null;
    fill(current);
    renderList();
  }

  function nyKontakt(besked) {
    current = null;
    fill(null);
    renderList();
    status(besked || "Ny kontakt – udfyld Firmanavn først.");
    $("firmanavn").classList.add("err");
    $("firmanavn").focus();
  }

  // Ét kald ad gangen; knapperne låses imens
  async function run(tekst, fn) {
    if (busy) return;
    busy = true;
    const btns = [...document.querySelectorAll("#app button")].filter(b => !b.disabled);
    btns.forEach(b => { b.disabled = true; });
    status(tekst);
    try { await fn(); }
    catch (e) { console.error(e); status(`Fejl: ${e.message}`, "err"); }
    finally { busy = false; btns.forEach(b => { b.disabled = false; }); refresh(); }
  }

  function save() {
    const m = read();
    const ny = erNyPerson();
    if (!m.firmanavn && !m.kontaktnavn) {
      $("firmanavn").classList.add("err");
      $("firmanavn").focus();
      return status("Udfyld Firmanavn eller Kontaktnavn.", "err");
    }
    if (m.kundenr && !m.omraade && !confirm("Område er ikke udfyldt. Vil du gemme alligevel?")) {
      $("omraade").focus();
      return status("Ikke gemt – udfyld Område og prøv igen.", "err");
    }
    const gammel = !ny && current?.email;
    return run("Gemmer…", async () => {
      const r = await KT.save(m, { id: ny ? null : current?.id });
      if (gammel && gammel.toLowerCase() !== r.email.toLowerCase()) {
        r.type = "warn";
        r.tekst += ` Mailen er ændret – en evt. gæst med den gamle mail (${gammel}) findes stadig i Entra ID.`;
      }
      // Kontakten ER gemt her – en fejl i genindlæsningen må ikke ligne en fejl i gemningen
      try { await load(r.id); }
      catch (e) { r.type = "warn"; r.tekst += ` Listen kunne ikke genindlæses: ${e.message}`; }
      status(r.tekst, r.type);
    });
  }

  function del() {
    if (!current || !confirm(`Slet ${current.displayName}?\n\nKontakten slettes i Outlook, og en tilhørende gæst slettes i Entra ID.`)) return;
    return run("Sletter…", async () => {
      const r = await api("/api/kontakter-delete", { id: current.id });
      await load(null);
      status(`${r.outlook.besked}. ${r.entra.besked}.`, r.entra.fejl ? "warn" : "ok");
    });
  }

  // ── Overfør til anden kunde ───────────────────────────────────────────────
  let transfer, kunder = [];

  function openTransfer() {
    // Én linje pr. kundenummer – den kontakt, der har flest adresser udfyldt
    const map = new Map();
    const n = c => [c.adr1, c.adr2, c.adr3].filter(Boolean).length;
    for (const c of contacts) {
      if (!c.kundenr || !c.firmanavn) continue;
      const key = c.kundenr.toLowerCase();
      if (!map.has(key) || n(c) > n(map.get(key))) map.set(key, c);
    }
    kunder = [...map.values()].sort((a, b) => a.kundenr.localeCompare(b.kundenr, "da", { numeric: true }));
    $("tq").value = "";
    $("tq").closest(".clearable").classList.remove("hasText");
    renderTransfer();
    transfer.open();
    $("tq").focus();
  }

  function renderTransfer() {
    const q = txt($("tq").value).toLowerCase();
    $("tList").innerHTML = kunder.filter(k => !q || `${k.kundenr} ${k.firmanavn}`.toLowerCase().includes(q)).map(k => `
      <button type="button" class="kItem" data-id="${esc(k.id)}">
        <div class="t">${esc(k.kundenr)} – ${esc(k.firmanavn)}</div>
        <div class="s">${esc([k.adr1, k.adr2, k.adr3].filter(Boolean).join(" · ") || "Ingen adresse registreret")}</div>
      </button>`).join("") || `<div class="kEmpty">Ingen kunder fundet</div>`;
  }

  function pickTransfer(k) {
    for (const f of ["firmanavn", "kundenr", "adr1", "adr2", "adr3"]) $(f).value = k[f];
    $("displayName").value = "";
    transfer.close();
    refresh();
    status(`Overført til ${k.kundenr} – ${k.firmanavn}. Tryk Gem for at gemme ændringen.`, "warn");
  }

  // ── Ny kontakt via billede (IFS) ──────────────────────────────────────────
  let ocr, shot = null;

  function openOcr() {
    nyKontakt("Ny kontakt via billede – indsæt et skærmbillede.");
    shot = null;
    $("shot").textContent = "Tryk Ctrl+V for at indsætte skærmbilledet";
    $("btnAnalyse").disabled = true;
    KT.msg($("ocrMsg"), "");
    ocr.open();
  }

  function onPaste(e) {
    if (!ocr.isOpen()) return;
    const file = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith("image/"))?.getAsFile();
    if (!file) return;
    e.preventDefault();
    const reader = new FileReader();
    reader.onload = () => {
      shot = reader.result;
      const img = new Image();
      img.alt = "Indsat skærmbillede";
      img.src = shot;
      $("shot").replaceChildren(img);
      $("btnAnalyse").disabled = false;
    };
    reader.readAsDataURL(file);
  }

  async function analyse() {
    $("btnAnalyse").disabled = true;
    KT.msg($("ocrMsg"), "Læser billedet – vent venligst…");
    try {
      const [, mimeType, image] = shot.match(/^data:([^;]+);base64,(.*)$/s);
      const d = await api("/api/kontakter-ocr", { image, mimeType });
      if (!ocr.isOpen()) return;   // popuppen er lukket imens
      const konto = txt(d["Konto"]).replace(/\s+/g, "");
      const person = txt(d["Kontaktperson"]);
      fill({
        firmanavn: txt(d["Kontonavn"]),
        kundenr: konto ? "00" + konto : "",
        kontaktnavn: person ? `${person} (ejer)` : "",
        tlf: txt(d["Mobiltelefon"]) || txt(d["Telefon"]),
        email: txt(d["E-mail til Kontaktperson"]),
        adr1: [txt(d["Adresse 1"]), [txt(d["Postnummer"]), txt(d["Bynavn"])].filter(Boolean).join(" ")].filter(Boolean).join(", ")
      });
      ocr.close();
      status("Felterne er udfyldt fra billedet. Kontrollér dem, og tryk Gem.", "warn");
    } catch (e) {
      KT.msg($("ocrMsg"), `Fejl: ${e.message}`, "err");
      $("btnAnalyse").disabled = false;
    }
  }

  function swap(a, b) {
    [$(a).value, $(b).value] = [$(b).value, $(a).value];
    refresh();
  }

  KT.init(false, () => {
    transfer = KT.popup("transferPop");
    ocr = KT.popup("ocrPop");
    KT.search($("q"), renderList);
    KT.search($("tq"), renderTransfer);
    $("list").addEventListener("click", e => {
      const b = e.target.closest("[data-id]");
      if (b) select(contacts.find(c => c.id === b.dataset.id));
    });
    $("tList").addEventListener("click", e => {
      const b = e.target.closest("[data-id]");
      if (b) pickTransfer(kunder.find(k => k.id === b.dataset.id));
    });
    $("form").addEventListener("input", e => { e.target.classList.remove("err"); refresh(); });
    $("form").addEventListener("submit", e => { e.preventDefault(); save(); });
    $("btnReload").addEventListener("click", () => run("Henter kontakter…", async () => { await load(); status("Listen er opdateret.", "ok"); }));
    $("btnNew").addEventListener("click", () => nyKontakt());
    $("btnReset").addEventListener("click", () => { fill(current); status(""); });
    $("btnDelete").addEventListener("click", del);
    $("btnTransfer").addEventListener("click", openTransfer);
    $("btnOcr").addEventListener("click", openOcr);
    $("btnAnalyse").addEventListener("click", analyse);
    $("btnExport").addEventListener("click", () => {
      const q = txt($("q").value);
      location.href = "/api/kontakter-export" + (q ? `?search=${encodeURIComponent(q)}` : "");
    });
    $("swap12").addEventListener("click", () => swap("adr1", "adr2"));
    $("swap23").addEventListener("click", () => swap("adr2", "adr3"));
    window.addEventListener("paste", onPaste);
    run("Henter kontakter…", async () => { await load(null); status(""); });
  });
})();
