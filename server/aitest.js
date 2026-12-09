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
  const facts = JSON.stringify({ year: 2026, today: "2026-12-08", couple: ["Joel", "Fiona"], together_since: "2025-04-12", days_together_this_year: 342,
    visits: [{ title: "Fiona visits Denton", date: "2026-06-20" }, { title: "Joel in Las Vegas", date: "2026-10-03" }],
    wins: [{ who: "Joel", what: "Paper accepted", note: "Biofabrication", date: "2026-09-14" }, { who: "Fiona", what: "Submitted it", note: "CHRIE abstract", date: "2026-11-02" }],
    bible: { chapters_read: { Joel: 25, Fiona: 27 }, books_finished: ["Philippians"] }, prayers_answered: ["Safe travel for mom"], letters_written: 4, times_held_hands: 12, focus_minutes_together: 410,
    our_story: [{ date: "2026-02-14", what: "Valentine's on FaceTime with matching dinners" }] });
  for (const model of ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/openai/gpt-oss-20b"]) {
    const t0 = Date.now(), r = await fetch(URL0 + "/ask", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", authorization: "Bearer " + s.idToken }, body: JSON.stringify({ cid: c.id, mode: "year", model, context: facts, messages: [{ role: "user", content: "Write our 2026." }] }) });
    const j = await r.json(); console.log(`[year] ${r.status} in ${Date.now() - t0} ms via ${j.model || "-"}\n${j.text || j.error + " " + JSON.stringify(j.detail || "")}`);
  }
  const bad = await fetch(URL0 + "/ask", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", authorization: "Bearer " + s.idToken }, body: JSON.stringify({ cid: "NOTOURS1", mode: "us", messages: [{ role: "user", content: "hi" }] }) });
  console.log("\nsomeone else's space:", bad.status, "(should be 403)");
})().catch(e => { console.error(e.message); process.exit(1); });
