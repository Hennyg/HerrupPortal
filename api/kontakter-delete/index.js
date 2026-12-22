// POST /api/kontakter-delete  { id?, entraId? }  → { outlook: {...}, entra: {...} }
//
// Sletter kontakten i Outlook og den tilhørende GÆST i Entra ID. Brugertypen slås
// altid op i Graph – en medarbejder kan aldrig slettes herfra.
const K = require("../_kontakter");

module.exports = async function (context, req) {
  const me = await K.requireAccess(context, req);
  if (!me) return;
  try {
    const id = K.text(req.body?.id);
    const entraId = me.admin ? K.text(req.body?.entraId) : "";
    if (!id && !entraId) return K.json(context, 400, { error: "Vælg en kontakt først" });

    const contact = id ? K.fromContact(await K.graph("GET", `${K.contactsPath(id)}?$select=${K.CONTACT_SELECT}`)) : null;
    const user = entraId
      ? await K.graph("GET", `/users/${encodeURIComponent(entraId)}?$select=${K.USER_SELECT}`)
      : await K.findUserByEmail(contact.email);

    const outlook = { slettet: false, besked: "Ingen Outlook-kontakt" };
    if (id) {
      try { await K.graph("DELETE", K.contactsPath(id)); outlook.slettet = true; outlook.besked = "Outlook-kontakt slettet"; }
      catch (e) { outlook.fejl = true; outlook.besked = `Outlook-kontakten blev ikke slettet: ${e.message}`; }
    }

    const entra = { slettet: false, besked: "Ingen gæst i Entra ID" };
    if (user && K.text(user.userType).toLowerCase() !== "guest") {
      entra.besked = "Medarbejder – ikke slettet i Entra ID";
    } else if (user && !outlook.fejl) {
      try { await K.graph("DELETE", `/users/${encodeURIComponent(user.id)}`); entra.slettet = true; entra.besked = "Gæst slettet i Entra ID"; }
      catch (e) { entra.fejl = true; entra.besked = `Gæsten blev ikke slettet i Entra ID: ${e.message}`; }
    }

    const before = contact || K.fromUser(user);
    if (outlook.slettet || entra.slettet) {
      await K.writeLog(context, req, {
        action: "Delete", contactName: before.displayName, outlookId: id, entraId: user?.id,
        status: outlook.fejl || entra.fejl ? "Partial" : "Success",
        details: { message: "Kontakt slettet", before, outlook, entra },
        changes: { deleted: { label: "Sletning", before: before.displayName, after: "" } }
      });
    }
    return K.json(context, outlook.fejl ? 502 : 200, { outlook, entra, ...(outlook.fejl ? { error: outlook.besked } : {}) });
  } catch (e) { return K.fail(context, "kontakter-delete", e); }
};
