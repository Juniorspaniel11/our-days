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
  /* radar dry run: generic sample profiles, prints only what it would show (writes nothing) */
  const N = require("./notify.js");
  const ask = async (mode, context, msg) => { const r = await fetch(URL0 + "/ask", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", authorization: "Bearer " + s.idToken }, body: JSON.stringify({ cid: c.id, mode, context: JSON.stringify(context), messages: [{ role: "user", content: msg }] }) }); const j = await r.json(); return JSON.parse((String(j.text || "null").match(/[\[{][\s\S]*[\]}]/) || ["null"])[0]); };
  for (const about of ["PhD candidate in biomedical engineering working on engineered heart tissue and stem-cell derived heart muscle cells. Looking for predoctoral fellowships, dissertation grants and travel awards.", "First-year PhD student in hospitality management studying guest experience and events. Looking for doctoral fellowships, dissertation grants and conference awards."]) {
    const t0 = Date.now(), kw = await ask("kw", { about }, "Give me search phrases."); console.log("\nRADAR for:", about.slice(0, 70), "\n keywords:", JSON.stringify(kw));
    const seen = new Map(), today = new Date().toISOString().slice(0, 10);
    for (const k of kw || []) for (const x of await N.grantsSearch(k)) { const close = N.gDate(x.closeDate); if (close && close < today) continue; if (!seen.has(x.id)) seen.set(x.id, { id: String(x.id), title: x.title, agency: x.agency, number: x.number, deadline: close || "none listed" }); }
    const cand = [...seen.values()].slice(0, 24); console.log(" candidates:", seen.size, "scoring", cand.length);
    const sc = await ask("radar", { about, items: cand }, "Score these for me.");
    console.log(" raw type:", Array.isArray(sc) ? "array " + sc.length : typeof sc, JSON.stringify(sc).slice(0, 300));
    (Array.isArray(sc) ? sc : []).filter(x => +x.score >= 3).sort((a, b) => b.score - a.score).slice(0, 6).forEach(x => { const c = cand.find(y => y.id === String(x.id)) || {}; console.log("  ", x.score, "|", (c.title || "?").slice(0, 90), "|", c.deadline, "|", x.why); });
    console.log(" took", Date.now() - t0, "ms");
  }
  const bad = await fetch(URL0 + "/ask", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", authorization: "Bearer " + s.idToken }, body: JSON.stringify({ cid: "NOTOURS1", mode: "us", messages: [{ role: "user", content: "hi" }] }) });
  console.log("\nsomeone else's space:", bad.status, "(should be 403)");
})().catch(e => { console.error(e.message); process.exit(1); });
