// GET /api/kontakter-data → { mailbox, contacts: [{ id, ...model }] }
// Alle Outlook-kontakter i kildepostkassen. Søgning sker i browseren.
const K = require("../_kontakter");

module.exports = async function (context, req) {
  if (!await K.requireAccess(context, req)) return;
  try {
    const rows = await K.hentKontakter();
    const contacts = rows.map(c => ({ id: c.id, ...K.fromContact(c) }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName, "da"));
    return K.json(context, 200, { mailbox: K.mailbox(), contacts });
  } catch (e) { return K.fail(context, "kontakter-data", e); }
};
