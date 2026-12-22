// POST /api/kontakter-entra-save  { entraId?, cleared: [], ...model }  → { id, mode, message }
//
// Skriver en gemt Outlook-kontakt videre til Entra ID.
//  - Uden entraId findes brugeren på mailadressen. Findes den ikke, oprettes en gæst.
//  - Medarbejdere (ikke-gæster) rettes kun, når entraId er angivet, dvs. når en
//    kontakteradmin gemmer dem på siden Entra ID. Ellers er mode = "skipped".
//  - Tomme felter rører ikke Entra ID, medmindre brugeren selv har tømt dem ("cleared").
const K = require("../_kontakter");

const sleep = ms => new Promise(r => setTimeout(r, ms));

function userPatch(m, cleared, internal) {
  const clear = f => !m[f] && cleared.includes(f);
  const p = { displayName: K.autoDisplayName(m) || m.displayName };
  const set = (f, prop, value = m[f]) => {
    if (m[f]) p[prop] = value;
    else if (clear(f)) p[prop] = null;
  };
  set("firmanavn", "givenName");
  set("kontaktnavn", "surname");
  set("kundenr", "companyName");
  set("mobil", "mobilePhone");
  set("adr2", "officeLocation");
  set("adr3", "country");
  if (m.tlf) p.businessPhones = [m.tlf];
  else if (clear("tlf")) p.businessPhones = [];
  if (m.adr1 || clear("adr1")) {
    const a = K.parseAddress(m.adr1) || {};
    p.streetAddress = a.street || null;
    p.postalCode = a.postalCode || null;
    p.city = a.city || null;
  }
  // Medarbejdere: område i department ("Kunde", hvis kundenr. starter med 00800). Gæster: state.
  if (internal && m.kundenr.startsWith("00800")) p.department = "Kunde";
  else set("omraade", internal ? "department" : "state");
  return p;
}

module.exports = async function (context, req) {
  const me = await K.requireAccess(context, req);
  if (!me) return;
  try {
    const m = K.fromBody(req.body);
    const cleared = (Array.isArray(req.body?.cleared) ? req.body.cleared : []).filter(f => K.FIELDS.includes(f));
    const entraId = me.admin ? K.text(req.body?.entraId) : "";
    const internal = K.isInternalEmail(m.email);

    let user = null;
    if (entraId) user = await K.graph("GET", `/users/${encodeURIComponent(entraId)}?$select=${K.USER_SELECT}`);
    else user = await K.findUserByEmail(m.email);

    const guest = K.text(user?.userType).toLowerCase() === "guest";
    if (!entraId && ((user && !guest) || (!user && internal))) {
      return K.json(context, 200, {
        id: user?.id || null, mode: "skipped",
        message: "Medarbejder – Entra ID er ikke ændret."
      });
    }

    if (user) {
      await K.graph("PATCH", `/users/${encodeURIComponent(user.id)}`, userPatch(m, cleared, internal));
      return K.json(context, 200, { id: user.id, mode: "updated", message: "Entra ID opdateret." });
    }

    if (!m.email) return K.json(context, 400, { error: "En ny gæst i Entra ID kræver en e-mail" });
    const patch = userPatch(m, [], false);
    const inv = await K.graph("POST", "/invitations", {
      invitedUserEmailAddress: m.email,
      invitedUserDisplayName: patch.displayName,
      inviteRedirectUrl: "https://myapplications.microsoft.com/",
      sendInvitationMessage: false
    });
    const id = inv?.invitedUser?.id;
    if (!id) throw new Error("Gæsten blev oprettet, men Graph returnerede intet id");
    // En helt ny gæst kan være et øjeblik om at slå igennem i Graph (404)
    for (let i = 0; ; i++) {
      try { await K.graph("PATCH", `/users/${encodeURIComponent(id)}`, patch); break; }
      catch (e) { if (e.status !== 404 || i >= 4) throw e; await sleep(1500); }
    }
    return K.json(context, 200, { id, mode: "created", message: "Gæst oprettet i Entra ID." });
  } catch (e) { return K.fail(context, "kontakter-entra-save", e); }
};
