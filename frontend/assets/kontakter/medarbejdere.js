// assets/kontakter/medarbejdere.js – kontakter_medarbejdere.html (kun portal_admin)
// Ren kontrolliste: siden viser, hvad der kan oprettes, og hvor Entra ID og
// Privat-kortet er forskellige. Den opretter og retter ingenting.
(() => {
  const { $, txt, esc, api } = KT;

  // Afdelingerne til de nye kontakter. "Service Øst" o.l. genkendes også.
  const MAAL = [["Øst", /^(service |afdeling |område )?øst$/i], ["Vest", /^(service |afdeling |område )?vest$/i],
    ["Nord", /^(service |afdeling |område )?nord$/i], ["Montage", /^(service |afdeling )?montage$/i],
    ["FogB", /^(service |afdeling )?(f ?og ?b|f ?& ?b|feed ?(&|and|og) ?barn)$/i]];

  const PLAN = { kan: ["Kan oprettes", "ok"], tjek: ["Tjek først", "diff"], findes: ["Findes allerede", "missEntra"], samme: ["Samme nummer", ""], kanikke: ["Kan ikke oprettes", "missOutlook"] };
  const KONTROL = { obs: ["Skal være skjult", "missOutlook"], forskel: ["Forskel", "diff"], ens: ["Ens", "ok"], tom: ["Ikke udfyldt", ""], ingen: ["Ingen kontakt", "missEntra"] };

  let alle = [];
  let fane = "plan";
  const valgt = { plan: new Set(), kontrol: new Set() };   // afdelinger pr. fane
  let status = { plan: "", kontrol: "" };

  const pill = (map, k) => `<span class="kPill ${map[k][1]}">${map[k][0]}</span>`;
  const koder = m => fane === "plan" ? [m.plan.arbejde.kode, m.plan.privat.kode] : [m.kontrol.tlf.kode, m.kontrol.adresse.kode, m.kontrol.kontakt.kode];
  const afd = m => m.afdeling || "(ingen afdeling)";

  function rows(medStatus) {
    const q = txt($("q").value).toLowerCase();
    return alle.filter(m => valgt[fane].has(afd(m)) &&
      (!q || [m.navn, m.mail, m.afdeling, m.titel, m.entra.tlf, m.entra.mobil, m.privat.tlf].join(" | ").toLowerCase().includes(q)) &&
      (!medStatus || !status[fane] || koder(m).includes(status[fane])));
  }

  const person = m => `<td><a href="/herrup.html?person=${encodeURIComponent(m.id)}&amp;tab=privat" target="_blank" rel="noopener">${esc(m.navn)}</a><div class="muted">${esc(afd(m))}</div></td>`;

  function planCelle(k) {
    return `<td><b>${esc(k.nummer) || "–"}</b><div class="muted">${esc(k.navn)}</div></td>
      <td>${pill(PLAN, k.kode)}<div class="muted">${k.kode === "kan" ? "" : esc(k.tekst)}${k.note ? ` ${esc(k.note)}` : ""}</div></td>`;
  }

  function render() {
    document.querySelectorAll("[data-fane]").forEach(b => b.classList.toggle("active", b.dataset.fane === fane));
    $("info").textContent = fane === "plan"
      ? "Forslag til to kontakter pr. medarbejder: én med nummeret fra Entra ID (Primær telefon, ellers Mobil) og én med nummeret fra Privat-kortet. Intet er oprettet."
      : "Entra ID og kontakten i kontakter@ holdt op mod medarbejderens eget Privat-kort. Skjulte oplysninger vises ikke her. Klik på navnet for at åbne kortet.";

    const antal = new Map();
    alle.forEach(m => antal.set(afd(m), (antal.get(afd(m)) || 0) + 1));
    $("afd").innerHTML = `<button type="button" class="newsChip" data-alle>${valgt[fane].size === antal.size ? "Fravælg alle" : "Vælg alle"}</button>` +
      [...antal].sort((a, b) => a[0].localeCompare(b[0], "da")).map(([n, c]) =>
        `<button type="button" class="newsChip${valgt[fane].has(n) ? " active" : ""}" aria-pressed="${valgt[fane].has(n)}" data-afd="${esc(n)}">${esc(n)} (${c})</button>`).join("");

    const mangler = fane === "plan" ? MAAL.filter(([, re]) => ![...antal.keys()].some(n => re.test(n))).map(([n]) => n) : [];
    $("advarsel").hidden = !mangler.length;
    $("advarsel").textContent = `Ingen medarbejdere har afdelingen ${mangler.join(", ")} i Entra ID. Vælg den rigtige afdeling herunder, hvis den hedder noget andet.`;

    const base = rows(false), map = fane === "plan" ? PLAN : KONTROL;
    const navne = fane === "plan" ? ["Entra-nummer", "Privat nummer"] : ["Telefon i Entra ID", "Adresse i Entra ID", "Adresse i Kontakter"];
    $("sum").innerHTML = `<tr><th></th>${Object.values(map).map(([t]) => `<th>${t}</th>`).join("")}</tr>` + navne.map((n, i) =>
      `<tr><th>${n}</th>${Object.keys(map).map(k => `<td>${base.filter(m => koder(m)[i] === k).length}</td>`).join("")}</tr>`).join("");
    $("status").innerHTML = [["", "Alle"], ...Object.entries(map).map(([k, [t]]) => [k, t])].map(([k, t]) =>
      `<option value="${k}"${status[fane] === k ? " selected" : ""}>${t}</option>`).join("");

    const vis = rows(true);
    $("count").textContent = `${vis.length} medarbejdere`;
    const skjult = '<span class="muted">Udfyldt, men skjult</span>';
    $("tabel").innerHTML = fane === "plan"
      ? `<thead><tr><th>Medarbejder</th><th>Kontakt med Entra-nummer</th><th></th><th>Kontakt med privat nummer</th><th></th></tr></thead><tbody>` +
        vis.map(m => `<tr>${person(m)}${planCelle(m.plan.arbejde)}${planCelle(m.plan.privat)}</tr>`).join("")
      : `<thead><tr><th>Medarbejder</th><th>Privat telefon</th><th>Entra ID telefon</th><th></th><th>Privat adresse</th><th>Entra ID adresse</th><th></th><th>Adresse i Kontakter</th><th></th></tr></thead><tbody>` +
        vis.map(m => `<tr>${person(m)}
          <td>${m.privat.tlfSkjult ? skjult : esc(m.privat.tlf) || "–"}</td>
          <td>${esc(m.entra.tlf) || "–"}${m.entra.mobil ? `<div class="muted">Mobil: ${esc(m.entra.mobil)}</div>` : ""}</td>
          <td>${pill(KONTROL, m.kontrol.tlf.kode)}<div class="muted">${esc(m.kontrol.tlf.tekst)}</div></td>
          <td>${m.privat.adresseSkjult ? skjult : esc(m.privat.adresse) || "–"}</td>
          <td>${esc(m.entra.adresse) || "–"}</td>
          <td>${pill(KONTROL, m.kontrol.adresse.kode)}<div class="muted">${esc(m.kontrol.adresse.tekst)}</div></td>
          <td>${(m.kontakt?.adresser || []).map(esc).join("<br>") || "–"}${m.kontakt ? `<div class="muted">${esc(m.kontakt.navn)}</div>` : ""}</td>
          <td>${pill(KONTROL, m.kontrol.kontakt.kode)}<div class="muted">${esc(m.kontrol.kontakt.tekst)}</div></td></tr>`).join("");
    $("tabel").innerHTML += vis.length ? "" : `<tbody><tr><td colspan="9" class="kEmpty">Ingen medarbejdere fundet</td></tr></tbody>`;
  }

  async function load(first) {
    KT.msg($("msg"), "Henter fra Entra ID, Privat-kort og Outlook…");
    $("btnReload").disabled = true;
    try {
      alle = (await api("/api/kontakter-medarbejdere")).medarbejdere;
      if (first) alle.forEach(m => {
        valgt.kontrol.add(afd(m));
        if (MAAL.some(([, re]) => re.test(m.afdeling))) valgt.plan.add(afd(m));
      });
      render();
      $("indhold").hidden = false;
      KT.msg($("msg"), "");
    } catch (e) { console.error(e); KT.msg($("msg"), `Fejl: ${e.message}`, "err"); }
    $("btnReload").disabled = false;
  }

  KT.init("portalAdmin", () => {
    KT.search($("q"), render);
    $("btnReload").addEventListener("click", () => load(!alle.length));
    $("status").addEventListener("change", e => { status[fane] = e.target.value; render(); });
    $("faner").addEventListener("click", e => { const b = e.target.closest("[data-fane]"); if (b) { fane = b.dataset.fane; render(); } });
    $("afd").addEventListener("click", e => {
      const s = valgt[fane], b = e.target.closest("button");
      if (!b) return;
      if ("alle" in b.dataset) {
        const navne = new Set(alle.map(afd));
        const on = s.size !== navne.size;
        s.clear();
        if (on) navne.forEach(n => s.add(n));
      } else if (!s.delete(b.dataset.afd)) s.add(b.dataset.afd);
      render();
    });
    load(true);
  });
})();
