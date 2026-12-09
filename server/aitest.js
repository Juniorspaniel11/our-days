/* Live check of the AI gateway: health, a refused unsigned request, and one real answer per mode.
   Signs in as the space's first member with a short-lived custom token. Prints only statuses and the AI's words. */
const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const URL0 = "https://our-days-ai.joel-fiona.workers.dev", KEY = "AIzaSyCJqHMrGnBZAL20RTocWxwrikAcsvav_Vg", ORIGIN = "https://juniorspaniel11.github.io";
initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
(async () => {
  const h = await fetch(URL0 + "/health"); console.log("health:", h.status, await h.text());
  const n = await fetch(URL0 + "/ask", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: "{}" }); console.log("no sign-in:", n.status, "(should be 401)");
  const c = (await getFirestore().collection("couples").get()).docs.find(d => (d.data().members || []).length === 2);
  const uid = c.data().members[0], ct = await getAuth().createCustomToken(uid);
  const s = await (await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${KEY}`, { method: "POST", headers: { "content-type": "application/json", referer: ORIGIN + "/our-days/" }, body: JSON.stringify({ token: ct, returnSecureToken: true }) })).json();
  if (!s.idToken) { console.log("sign-in failed", s.error && s.error.message); process.exit(1); }
  const ctx = JSON.stringify({ today: "2026-12-08", weekday: "Tuesday", asker: "Joel", partner: "Fiona", next_visit: { title: "Visit", date: "2027-01-14" } });
  const MODELS = [undefined];
  for (const model of MODELS) for (const [mode, q] of [["us", "Give me one idea for a sweet FaceTime date this Friday. Two sentences."], ["say", "GTA 6 around $70 on Black Friday"], ["say", "Rent 1200 on the 1st"], ["say", "call mom tomorrow"], ["data", "When is our next visit and how many days away?"]]) {
    const t0 = Date.now(), r = await fetch(URL0 + "/ask", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", authorization: "Bearer " + s.idToken }, body: JSON.stringify({ cid: c.id, mode, context: ctx, messages: [{ role: "user", content: q }] }) });
    const j = await r.json(); console.log(`\n[${j.model || "-"} · ${mode}] ${r.status} total ${Date.now() - t0} ms, model ${j.ms || "-"} ms\n${(j.text || j.error + " " + JSON.stringify(j.detail || "")).slice(0, 400)}`);
  }
  const bad = await fetch(URL0 + "/ask", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", authorization: "Bearer " + s.idToken }, body: JSON.stringify({ cid: "NOTOURS1", mode: "us", messages: [{ role: "user", content: "hi" }] }) });
  console.log("\nsomeone else's space:", bad.status, "(should be 403)");
})().catch(e => { console.error(e.message); process.exit(1); });
