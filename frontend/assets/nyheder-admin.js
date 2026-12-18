// assets/nyheder-admin.js – opret og ret nyheder (nyheder-admin.html)
(function () {
  "use strict";
  const { esc, fmtDate, typeBadge, parseVideo, userLine } = window.NewsCommon;
  const $ = id => document.getElementById(id);

  const DEFAULT_COLOR = "#FFD400";

  let items = [];
  let currentId = null;
  let dirty = false;
  let currentStatus = "aktiv";
  let listFilter = "";

  // ── API ───────────────────────────────────────────────────────────────────
  async function api(method, path, body) {
    const r = await fetch(path, {
      method,
      cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    let data = null;
    try { data = await r.json(); } catch { data = null; }
    if (!r.ok) throw Object.assign(new Error(data?.error || `HTTP ${r.status}`), { status: r.status });
    return data;
  }

  function msg(text, kind = "") {
    $("msg").textContent = text || "";
    $("msg").className = "naMsg " + kind;
  }

  // Editor (Quill + billed-upload) kommer fra assets/newsEditor.js
  let editor = null;
  const editorHTML = () => editor.getHTML();
  const setEditorHTML = html => editor.setHTML(html);

  // ── Formular ──────────────────────────────────────────────────────────────
  function selectedType() {
    return document.querySelector('input[name="type"]:checked')?.value || "nyhed";
  }

  function toLocalInput(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    const p = n => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function currentBanner() {
    return {
      tekst: $("bannertekst").value.trim(),
      farve: $("bannercolor").value.toUpperCase(),
      tile: $("bannerTile").checked,
      navbar: $("bannerNavbar").checked,
      slut: $("bannerSlut").value ? new Date($("bannerSlut").value).toISOString() : null,
      max: $("bannerMax").value ? Number($("bannerMax").value) : null
    };
  }

  function updateBannerUI() {
    const b = currentBanner();
    document.querySelectorAll(".naSwatch").forEach(s => s.classList.toggle("active", s.dataset.color.toUpperCase() === b.farve));
    const off = !b.tekst;
    $("bannerTile").disabled = off;
    $("bannerNavbar").disabled = off;
    $("bannerPreviewEmpty").hidden = !!b.tekst;
    window.HerrupTicker?.preview($("bannerPreview"), b.tekst ? {
      ...b,
      overskrift: $("overskrift").value.trim() || "Overskrift",
      indhold: $("indhold").value.trim() || "Kort besked",
      hasBody: false
    } : null);
  }

  // Fortæl i klart sprog, hvad der sker, når man trykker Gem
  function updateSaveHint() {
    const vis = document.querySelector('input[name="visning"]:checked')?.value || "alle";
    const pending = currentStatus === "afventer" || currentStatus === "afvist";
    let t = "";
    if (pending) t = "";
    else if (!$("aktiv").checked) t = "🙈 Skjult – ingen kan se den, før du sætter flueben i “Vis nyheden”.";
    else if (vis === "mig") t = "🙋 Kun du kan se den.";
    else if (vis === "test") t = "🧪 Kun redaktører kan se den.";
    else t = currentId ? "👥 Alle medarbejdere kan se den." : "👥 Udgives til alle medarbejdere, når du gemmer.";
    $("saveHint").textContent = t;
  }

  function updateCounter() {
    const n = $("indhold").value.length;
    $("indholdCount").textContent = `${n} / 300`;
    $("indholdCount").classList.toggle("over", n > 300);
  }

  function updateTypeUI() {
    const type = selectedType();
    $("udlobRow").style.display = type === "tip" ? "none" : "";
    $("typenavnRow").hidden = type !== "andet";
  }

  // Standarddatoer for nye nyheder: forsiden i 7 dage, fjernes helt efter 2 måneder
  function isoDate(d) {
    const p = n => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  function defaultDates() {
    const front = new Date(); front.setDate(front.getDate() + 7);
    const end = new Date(); end.setMonth(end.getMonth() + 2);
    return { udlobsdato: isoDate(front), slutdato: isoDate(end) };
  }

  // Video-feltet: forhåndsvisning via /api/news-video (se newsCommon.js)
  let videoField = null;
  const updateVideoPreview = () => videoField?.refresh();

  function fillForm(it) {
    currentId = it?.id || null;
    const type = it?.type || "nyhed";
    document.querySelectorAll('input[name="type"]').forEach(r => { r.checked = r.value === type; });
    $("typenavn").value = it?.typenavn || "";
    $("overskrift").value = it?.overskrift || "";
    $("indhold").value = it?.indhold || "";
    setEditorHTML(it?.brodtekst || "");
    $("videourl").value = it?.videourl || "";
    currentStatus = it?.status || "aktiv";
    $("aktiv").checked = it ? currentStatus === "aktiv" : true;
    const pending = currentStatus === "afventer" || currentStatus === "afvist";
    $("approveBar").hidden = !pending;
    $("aktivRow").hidden = pending;
    $("approveText").innerHTML = currentStatus === "afvist"
      ? `❌ Afvist. Indsendt af <strong>${esc(it?.indsender || "ukendt")}</strong>.`
      : `⏳ Venter på godkendelse. Indsendt af <strong>${esc(it?.indsender || "ukendt")}</strong> ${esc(fmtDate(it?.createdon, true))}.`;
    $("rejectBtn").hidden = currentStatus === "afvist";
    // Samme knapper nederst ved Gem
    $("approveBtn2").hidden = !pending;
    $("rejectBtn2").hidden = !pending || currentStatus === "afvist";
    $("saveBtn").classList.toggle("primary", !pending);   // Godkend er hovedknappen, når den venter
    const defs = it ? {} : defaultDates();
    $("udlobsdato").value = it ? (it.udlobsdato || "") : defs.udlobsdato;
    $("slutdato").value = it ? (it.slutdato || "") : defs.slutdato;
    $("bannertekst").value = it?.banner?.tekst || "";
    $("bannercolor").value = /^#[0-9a-f]{6}$/i.test(it?.banner?.farve || "") ? it.banner.farve : DEFAULT_COLOR;
    // Kun ét sted ad gangen – ældre nyheder med begge sat vises som tip-tile
    const onNavbar = !!it?.banner?.navbar && !it?.banner?.tile;
    $("bannerTile").checked = !onNavbar;
    $("bannerNavbar").checked = onNavbar;
    $("bannerSlut").value = toLocalInput(it?.banner?.slut);
    $("bannerMax").value = it?.banner?.max || "";
    const vis = it?.visning || "alle";
    document.querySelectorAll('input[name="visning"]').forEach(r => { r.checked = r.value === vis; });
    $("resetSeenBtn").hidden = !currentId;

    $("deleteBtn").hidden = !currentId;
    $("viewBtn").hidden = !currentId || currentStatus !== "aktiv";
    if (currentId) $("viewBtn").href = `/nyhed.html?id=${encodeURIComponent(currentId)}`;

    const u = new URL(location.href);
    if (currentId) u.searchParams.set("id", currentId); else u.searchParams.delete("id");
    history.replaceState(null, "", u);

    // Overskrift + fold valgfrie afsnit ud, hvis de er i brug
    $("formTitle").textContent = currentId ? `Ret: ${it?.overskrift || "nyhed"}` : "Ny nyhed";
    $("datesDetails").open = !it || !!(it.udlobsdato || it.slutdato);
    $("bannerDetails").open = !!(it?.banner?.tekst);

    updateCounter(); updateTypeUI(); updateBannerUI(); updateVideoPreview(); updateSaveHint();
    renderList();
    dirty = false;
    msg("");
  }

  function confirmDiscard() {
    return !dirty || confirm("Du har ændringer, der ikke er gemt. Vil du fortsætte?");
  }

  // ── Liste ─────────────────────────────────────────────────────────────────
  // Venter = indsendt af en medarbejder og ikke godkendt endnu (status "Afventer"),
  // eller en kladde ("Kun mig"), som ikke er udløbet. Nyheder, der kun er synlige
  // for redaktører, ligger under "Alle nyheder" med mærket REDAKTØRER.
  const isWaiting = it => it.status === "afventer" ||
    (it.status === "aktiv" && !it.udlobet && it.visning === "mig");

  function itemHTML(it) {
    return `
      <button type="button" class="naItem${it.id === currentId ? " selected" : ""}${(it.status === "aktiv" || it.status === "afventer") && !it.udlobet ? "" : " inactive"}" data-id="${esc(it.id)}">
        <span class="naItemTitle">${esc(it.overskrift || it.indhold || "Uden overskrift")}</span>
        <span class="naItemMeta">
          ${typeBadge(it.type, it.typenavn)}
          <span>${esc(fmtDate(it.createdon))}</span>
          ${it.status === "afventer" ? '<span class="naPendingDot">AFVENTER</span>' : ""}
          ${it.status === "afvist" ? "<span>· Afvist</span>" : ""}
          ${it.status === "inaktiv" ? "<span>· Skjult</span>" : ""}
          ${it.udlobet ? "<span>· Udløbet</span>" : ""}
          ${it.indsender ? `<span>· ${esc(it.indsender.replace(/\s*<[^>]*>/, ""))}</span>` : ""}
          ${it.banner?.active ? `<span class="naBannerDot">${esc(it.banner.tekst)}</span>` : ""}
          ${it.visning === "test" ? '<span class="naVisDot">REDAKTØRER</span>' : (it.visning === "mig" ? '<span class="naVisDot">KLADDE</span>' : "")}
          ${it.videourl ? "<span>🎬</span>" : ""}
        </span>
      </button>`;
  }

  function renderList() {
    const q = $("listQ").value.trim().toLowerCase();
    $("listQx").style.visibility = q ? "visible" : "hidden";
    $("pendingChip").hidden = true;   // erstattet af "Venter"-sektionen øverst

    const match = it => !q || (it.overskrift + " " + it.indhold + " " + (it.indsender || "")).toLowerCase().includes(q);
    const waiting = items.filter(it => isWaiting(it) && match(it))
      // Indsendte først, så kladder
      .sort((a, b) => (a.status === "afventer" ? 0 : 1) - (b.status === "afventer" ? 0 : 1));
    const rest = items.filter(it => !isWaiting(it) && match(it));
    const pendingCount = items.filter(it => it.status === "afventer").length;

    let html = `
      <div class="naGroup naGroupWait">
        <div class="naGroupHead">⏳ Venter${waiting.length ? ` (${waiting.length})` : ""}
          ${pendingCount ? `<span class="naGroupHint">${pendingCount} til godkendelse</span>` : ""}</div>
        ${waiting.length ? waiting.map(itemHTML).join("") : `<div class="muted naGroupEmpty">${q ? "Ingen match" : "Intet venter 🎉"}</div>`}
      </div>
      <div class="naGroup">
        <div class="naGroupHead">📰 Alle nyheder</div>
        ${rest.length ? rest.map(itemHTML).join("") : `<div class="muted naGroupEmpty">${items.length ? "Ingen match" : "Ingen nyheder endnu"}</div>`}
      </div>`;
    $("items").innerHTML = html;
    $("items").querySelectorAll(".naItem").forEach(b => b.addEventListener("click", () => openItem(b.dataset.id)));
  }

  async function loadList() {
    const data = await api("GET", "/api/news-admin");
    items = data.items || [];
    renderList();
  }

  async function openItem(id) {
    if (id === currentId || !confirmDiscard()) return;
    msg("Henter…");
    try {
      const data = await api("GET", `/api/news-admin/${encodeURIComponent(id)}`);
      fillForm(data.item);
    } catch (e) {
      msg(`Kunne ikke hente: ${e.message}`, "err");
    }
  }

  // ── Gem / slet ────────────────────────────────────────────────────────────
  // Gem / godkend / afvis → tilbage til forsiden, når det lykkes.
  // Ctrl+S gemmer og bliver på siden (stay).
  async function save(statusOverride, { stay = false } = {}) {
    if (typeof statusOverride !== "string") statusOverride = "";
    const overskrift = $("overskrift").value.trim();
    const indhold = $("indhold").value.trim();
    if (!overskrift) { msg("Skriv en overskrift", "err"); $("overskrift").focus(); return; }
    if (!indhold) { msg("Skriv en kort besked", "err"); $("indhold").focus(); return; }
    const typenavn = $("typenavn").value.trim();
    if (selectedType() === "andet" && !typenavn) { msg("Skriv et navn til typen (fx Juleafslutning)", "err"); $("typenavn").focus(); return; }
    const udlob = selectedType() === "tip" ? "" : $("udlobsdato").value;
    const slut = $("slutdato").value;
    if (udlob && slut && udlob > slut) {
      msg("“Vis på forsiden til og med” kan ikke ligge efter udløbsdatoen", "err"); $("slutdato").focus(); return;
    }

    const btn = $("saveBtn");
    btn.disabled = true;
    try {
      const brodtekst = await editor.getHTMLWithUploads();

      const v = $("videourl").value.trim();
      const payload = {
        type: selectedType(),
        typenavn: selectedType() === "andet" ? typenavn : "",
        overskrift,
        indhold,
        brodtekst,
        videourl: v,  // serveren omsætter OneDrive-linket til integrering
        aktiv: $("aktiv").checked,
        status: statusOverride || ((currentStatus === "afventer" || currentStatus === "afvist") ? currentStatus : ($("aktiv").checked ? "aktiv" : "inaktiv")),
        udlobsdato: udlob || null,
        slutdato: slut || null,
        visning: document.querySelector('input[name="visning"]:checked')?.value || "alle",
        banner: currentBanner()
      };

      msg("Gemmer…");
      const r = await api(currentId ? "PUT" : "POST", currentId ? `/api/news-admin/${currentId}` : "/api/news-admin", payload);
      dirty = false;
      if (!stay && !r.imageWarning) {
        location.href = "/";
        return;
      }
      await loadList();
      const saved = r.id ? items.find(x => x.id === r.id) : null;
      if (r.id && r.id !== currentId) {
        currentId = null;
        const data = await api("GET", `/api/news-admin/${encodeURIComponent(r.id)}`);
        fillForm(data.item);
      } else if (saved) {
        renderList();
      }
      const doneText = statusOverride === "aktiv" && !r.imageWarning ? "Godkendt og udgivet ✓"
        : (statusOverride === "afvist" ? "Afvist" : "Gemt ✓");
      msg(r.imageWarning ? `Gemt – men: ${r.imageWarning}` : doneText, r.imageWarning ? "err" : "ok");
    } catch (e) {
      msg(`Kunne ikke gemme: ${e.message}`, "err");
    } finally {
      btn.disabled = false;
    }
  }

  // Tydelig besked øverst på siden, der bliver stående et par sekunder.
  function toast(text, kind = "ok") {
    let el = document.getElementById("naToast");
    if (!el) {
      el = document.createElement("div");
      el.id = "naToast";
      el.setAttribute("role", "status");
      el.style.cssText = [
        "position:fixed", "top:18px", "left:50%", "transform:translateX(-50%)", "z-index:9999",
        "max-width:min(92vw,560px)", "padding:14px 20px", "border-radius:12px",
        "font-weight:600", "font-size:1rem", "box-shadow:0 10px 30px rgba(0,0,0,.18)",
        "transition:opacity .3s ease", "opacity:0"
      ].join(";");
      document.body.appendChild(el);
    }
    const ok = kind === "ok";
    el.style.background = ok ? "#ecfdf5" : "#fef2f2";
    el.style.color = ok ? "#065f46" : "#991b1b";
    el.style.border = `1px solid ${ok ? "#a7f3d0" : "#fecaca"}`;
    el.textContent = text;
    el.style.opacity = "1";
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.style.opacity = "0"; }, ok ? 5000 : 9000);
  }

  async function remove() {
    if (!currentId) return;
    const title = $("overskrift").value.trim() || "(uden overskrift)";
    if (!confirm(`Vil du slette nyheden?\n\n"${title}"\n\nNyheden og dens billeder slettes permanent og kan ikke gendannes.`)) return;

    const btn = $("deleteBtn");
    const btnText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Sletter…";
    msg("Sletter nyheden…");

    try {
      await api("DELETE", `/api/news-admin/${currentId}`);
      dirty = false;
      await loadList();
      fillForm(null);
      msg(`🗑️ "${title}" er slettet`, "ok");
      toast(`🗑️ Nyheden "${title}" er slettet`, "ok");
    } catch (e) {
      msg(`Kunne ikke slette: ${e.message}`, "err");
      toast(`Kunne ikke slette "${title}": ${e.message}`, "err");
    } finally {
      btn.disabled = false;
      btn.textContent = btnText;
    }
  }

  // ── Opstart ───────────────────────────────────────────────────────────────
  async function init() {
    userLine();
    window.HerrupTicker?.load();

    try {
      await loadList();
    } catch (e) {
      if (e.status === 401 || e.status === 403) { $("noAccess").hidden = false; return; }
      $("noAccess").hidden = false;
      $("noAccess").innerHTML = `<div>Kunne ikke hente nyheder: ${esc(e.message)}</div>`;
      return;
    }
    $("app").hidden = false;

    editor = NewsEditor.create("#editor", {
      onMessage: msg,
      onChange: () => { dirty = true; }
    });

    ["overskrift", "typenavn", "indhold", "udlobsdato", "slutdato", "bannertekst", "bannerSlut", "bannerMax"].forEach(id =>
      $(id).addEventListener("input", () => { dirty = true; }));
    ["aktiv", "bannerTile", "bannerNavbar", "bannercolor"].forEach(id =>
      $(id).addEventListener("change", () => { dirty = true; }));
    document.querySelectorAll('input[name="visning"]').forEach(r => r.addEventListener("change", () => { dirty = true; updateSaveHint(); }));
    $("aktiv").addEventListener("change", updateSaveHint);

    $("resetSeenBtn").addEventListener("click", () => {
      if (!currentId) return;
      window.HerrupTicker?.resetSeen(currentId);
      msg("Bjælken vises igen for dig (hvis den er aktiv)", "ok");
    });

    // Vejledning til video + AI-oversigt til Kort besked
    $("videoHelpLink").addEventListener("click", NewsCommon.openVideoHelp);
    NewsCommon.wireAiSummary({
      button: $("aiBtn"),
      textarea: $("indhold"),
      getText: () => editor.quill.getText(),
      getTitle: () => $("overskrift").value,
      onMessage: msg,
      onDone: () => { dirty = true; }
    });

    $("indhold").addEventListener("input", () => { updateCounter(); updateBannerUI(); });
    $("overskrift").addEventListener("input", updateBannerUI);
    $("bannertekst").addEventListener("input", updateBannerUI);
    $("bannercolor").addEventListener("input", updateBannerUI);
    videoField = NewsCommon.wireVideoField({ input: $("videourl"), preview: $("videoPreview"), onChange: () => { dirty = true; } });
    document.querySelectorAll('input[name="type"]').forEach(r => r.addEventListener("change", () => {
      dirty = true; updateTypeUI();
      if (selectedType() === "andet" && !$("typenavn").value.trim()) $("typenavn").focus();
    }));
    document.querySelectorAll(".naPreset").forEach(b => b.addEventListener("click", () => {
      $("bannertekst").value = b.dataset.text; dirty = true; updateBannerUI();
    }));
    document.querySelectorAll(".naSwatch").forEach(s => s.addEventListener("click", () => {
      $("bannercolor").value = s.dataset.color; dirty = true; updateBannerUI();
    }));

    $("listQ").addEventListener("input", renderList);
    $("listQx").addEventListener("click", () => { $("listQ").value = ""; renderList(); });
    $("newBtn").addEventListener("click", () => { if (confirmDiscard()) fillForm(null); });
    $("saveBtn").addEventListener("click", () => save());
    const approve = () => save("aktiv");
    const reject = () => {
      if (confirm("Afvis nyheden? Den bliver ikke vist, men kan godkendes senere.")) save("afvist");
    };
    $("approveBtn").addEventListener("click", approve);
    $("rejectBtn").addEventListener("click", reject);
    $("approveBtn2").addEventListener("click", approve);
    $("rejectBtn2").addEventListener("click", reject);
    $("pendingChip").addEventListener("click", () => {
      listFilter = listFilter === "afventer" ? "" : "afventer";
      renderList();
    });
    if (new URLSearchParams(location.search).get("filter") === "afventer") listFilter = "afventer";
    $("deleteBtn").addEventListener("click", remove);
    window.addEventListener("beforeunload", e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });
    document.addEventListener("keydown", e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save("", { stay: true }); }
    });

    const startId = new URLSearchParams(location.search).get("id");
    if (startId) {
      try {
        const data = await api("GET", `/api/news-admin/${encodeURIComponent(startId)}`);
        fillForm(data.item);
      } catch (e) {
        fillForm(null);
        msg(`Kunne ikke hente nyheden: ${e.message}`, "err");
      }
    } else {
      fillForm(null);
    }
  }

  init();
})();
