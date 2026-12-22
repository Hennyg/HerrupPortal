// POST /api/kontakter-save  { id?, ...model }
//   → { id, email, displayName, cleared, uaendret, logFejl }
//
// Opretter eller retter en kontakt i Outlook (kildepostkassen).
//  - Ved rettelse sendes KUN de felter, der er ændret. Ekstra mails/telefonnumre på
//    kontakten bevares derfor, når selve feltet ikke er rørt.
//  - Et felt, der er tømt, ryddes også i Outlook. "cleared" sendes videre til
//    kontakter-entra-save, så det samme felt ryddes i Entra ID.
//  - Visningsnavnet dannes efter reglen i autoDisplayName, medmindre det er skrevet i hånden.
const K = require("../_kontakter");

async function nextNixEmail() {
  let max = 0;
  for (const c of await K.hentKontakter("emailAddresses")) {
    for (const e of c.emailAddresses || []) {
      const m = /^nix(\d+)@nix\.dk$/i.exec(K.text(e?.address));
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
  }
  return `nix${max + 1}@nix.dk`;
}

function chooseDisplayName(after, before) {
  const auto = K.autoDisplayName(after);
  const typed = after.displayName;
  if (!typed) return auto;
  if (before && typed === before.displayName) {
    // Uændret visningsnavn, som systemet selv har dannet: dan det igen
    const generated = [[before.kontaktnavn, before.firmanavn], [before.firmanavn, before.kontaktnavn]]
      .map(p => p.filter(Boolean).join(" "));
    if (generated.includes(typed)) return auto || typed;
  }
  return typed;
}

module.exports = async function (context, req) {
  if (!await K.requireAccess(context, req)) return;
  try {
    const id = K.text(req.body?.id);
    const after = K.fromBody(req.body);

    let before = null;
    if (id) before = K.fromContact(await K.graph("GET", `${K.contactsPath(id)}?$select=${K.CONTACT_SELECT}`));

    after.displayName = chooseDisplayName(after, before);
    if (!after.displayName) return K.json(context, 400, { error: "Udfyld Firmanavn eller Kontaktnavn" });
    if (!after.email) after.email = await nextNixEmail();

    const changes = K.buildChanges(before, after);
    const patch = {};
    for (const f of Object.keys(changes)) Object.assign(patch, K.contactPatch(f, after[f]));

    let savedId = id;
    if (!id) {
      savedId = (await K.graph("POST", K.contactsPath(), patch))?.id || null;
    } else if (Object.keys(patch).length) {
      await K.graph("PATCH", K.contactsPath(id), patch);
    }

    const uaendret = !!id && !Object.keys(changes).length;
    const logFejl = uaendret ? "" : await K.writeLog(context, req, {
      action: id ? "Update" : "Create",
      contactName: after.displayName,
      outlookId: savedId,
      details: { message: id ? "Kontakt opdateret i Outlook" : "Kontakt oprettet i Outlook", ...(before ? { before } : {}), after },
      changes
    });

    return K.json(context, 200, {
      id: savedId,
      email: after.email,
      displayName: after.displayName,
      cleared: before ? Object.keys(changes).filter(f => !after[f]) : [],
      uaendret,
      logFejl
    });
  } catch (e) { return K.fail(context, "kontakter-save", e); }
};
