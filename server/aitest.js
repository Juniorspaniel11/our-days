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
  { const db = getFirestore(), R = (await db.doc(`couples/${c.id}/us/radar`).get()).data() || {};
    for (const [i, u] of c.data().members.entries()) { const p = ((await db.doc(`couples/${c.id}/people/${u}`).get()).data() || {}).radar || {}; console.log(`RADARSTATUS member ${i + 1}: research line ${p.about ? "set" : "NOT set"}, career line ${p.career ? "set" : "not set"}`); }
    console.log("RADARSTATUS last scan:", R.lastRun ? new Date(R.lastRun).toISOString() : "never", "| items:", Object.values(R.items || {}).filter(x => !x.skip).length, "| family people:", (R.family || []).length);
    if (process.env.ONLY_STATUS) process.exit(0); }
  const ctx = JSON.stringify({ today: "2026-12-08", weekday: "Tuesday", asker: "Joel", partner: "Fiona", next_visit: { title: "Visit", date: "2027-01-14" } });
  /* radar dry run: generic sample profiles, prints only what it would show (writes nothing) */
  const N = require("./notify.js");
  const ask = async (mode, context, msg) => { const r = await fetch(URL0 + "/ask", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", authorization: "Bearer " + s.idToken }, body: JSON.stringify({ cid: c.id, mode, context: JSON.stringify(context), messages: [{ role: "user", content: msg }] }) }); const j = await r.json(); return JSON.parse((String(j.text || "null").match(/[\[{][\s\S]*[\]}]/) || ["null"])[0]); };
  const score = async (lane, about, cand) => { let sc = await ask("radar", { lane, about, items: cand.map(c => ({ id: c.id, title: c.title, org: c.agency, deadline: c.close || "none listed", description: c.desc })) }, "Score these.");
    if (sc && !Array.isArray(sc)) { console.log("  non-array:", JSON.stringify(sc).slice(0, 150)); sc = Object.values(sc).find(Array.isArray) || []; } console.log(" ", lane, "scored:", Array.isArray(sc) ? sc.length : typeof sc);
    (Array.isArray(sc) ? sc : []).filter(x => +x.score >= 4).sort((a, b) => b.score - a.score).slice(0, 4).forEach(x => { const c = cand.find(y => y.id === String(x.id)) || {}; console.log("   ", x.score, "|", (c.title || "?").slice(0, 70), "|", (c.agency || "").slice(0, 30), "|", x.why); }); };
  const P1 = "PhD candidate in biomedical engineering working on engineered heart tissue. Career: research scientist in biotech or medical devices after the PhD.";
  const P2 = "First-year PhD student in hospitality management. Career: hospitality analytics, revenue management, academic research.";
  const F1 = "Has a degree in information technology, lives in Ghana, wants entry level remote work.";
  for (const [lane, about, ww] of [["job", P1, false], ["job", P2, false], ["family", F1, true]]) { const t0 = Date.now();
    const kw = await ask("kw", { lane, about }, "Give me job search phrases."); console.log("\nLANE", lane, "keywords:", JSON.stringify(kw));
    const m = new Map(); for (const k of (kw || []).slice(0, 3)) for (const x of await N.himalayas(String(k), ww)) m.set(x.id, x);
    console.log("  candidates", m.size, "sample url:", ([...m.values()][0] || {}).url); await score(lane, about, [...m.values()].slice(0, 20)); console.log("  took", Date.now() - t0, "ms"); }
  const dc = (await N.devpost()).slice(0, 16); console.log("\nLANE challenge candidates", dc.length); await score("challenge", P1, dc);
  const bad = await fetch(URL0 + "/ask", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", authorization: "Bearer " + s.idToken }, body: JSON.stringify({ cid: "NOTOURS1", mode: "us", messages: [{ role: "user", content: "hi" }] }) });
  console.log("\nsomeone else's space:", bad.status, "(should be 403)");
})().catch(e => { console.error(e.message); process.exit(1); });
