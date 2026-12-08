/* Restore from a weekly backup.
   node restore.js                      -> lists the backups
   node restore.js <backupId>           -> shows what is in it (changes nothing)
   node restore.js <backupId> <prefix> --apply
       -> writes back every document whose path starts with <prefix>,
          e.g. couples/ABC/people/UID/extra/papers  (one document)
          or   couples/ABC/people/UID               (that person, all of it)
   Before writing, the current version of each document is saved to backups/<backupId>/before/... so a restore can be undone. */
const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const [id, prefix, flag] = process.argv.slice(2);
(async () => {
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || "{}");
  initializeApp({ credential: cert(sa) });
  const db = getFirestore();
  if (!id) {
    const L = (await db.collection("backups").get()).docs.filter(d => d.data().complete);
    L.sort((a, b) => b.data().at - a.data().at).forEach(d => console.log(d.id, "·", d.data().docs, "documents"));
    return;
  }
  const docs = (await db.collection(`backups/${id}/docs`).get()).docs.map(d => d.data()).filter(x => !prefix || x.path.startsWith(prefix));
  if (flag !== "--apply") { docs.forEach(x => console.log(x.path)); console.log(docs.length, "documents. Add --apply to write them back."); return; }
  if (!prefix) throw new Error("Give a path prefix with --apply, so a restore never overwrites everything by accident.");
  const stamp = Date.now();
  for (const x of docs) {
    const cur = await db.doc(x.path).get();
    if (cur.exists) await db.doc(`backups/${id}/before/${stamp}|${x.path.replace(/\//g, "|")}`).set({ path: x.path, data: cur.data() });
    await db.doc(x.path).set(x.data);
    console.log("restored", x.path);
  }
  console.log("done,", docs.length, "documents restored");
})().catch(e => { console.error(e.message); process.exit(1); });
