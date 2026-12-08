/* Security test: sign up as a stranger and try to reach Joel and Fiona's data.
   Prints only BLOCKED / ALLOWED per attempt, never any data (the Actions log is public).
   Cleans up: deletes the test account and anything it managed to create. */
const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const KEY = "AIzaSyCJqHMrGnBZAL20RTocWxwrikAcsvav_Vg", PROJECT = "our-days-be38e";
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = getFirestore(), auth = getAuth();
let bad = 0;
const line = (name, allowed, expectAllowed = false) => {
  const ok = allowed === expectAllowed; if (!ok) bad++;
  console.log((ok ? "OK   " : "PROBLEM ") + (allowed ? "ALLOWED" : "BLOCKED") + "  " + name);
};
(async () => {
  // who to aim at (kept in memory only)
  const couples = await db.collection("couples").get();
  const c = couples.docs.find(d => (d.data().members || []).length === 2) || couples.docs[0];
  const cid = c.id, [a, b] = c.data().members;
  console.log("Target: your shared space (2 members). Spaces in the database:", couples.size);

  // 1. sign up as a stranger
  const email = `od-sectest-${Date.now()}@example.com`;
  const su = await (await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${KEY}`, {
    method: "POST", headers: { "content-type": "application/json", referer: "https://juniorspaniel11.github.io/our-days/" }, body: JSON.stringify({ email, password: "T" + Math.random().toString(36).slice(2) + "!9x", returnSecureToken: true }) })).json();
  if (!su.idToken) { console.log("Sign up refused:", su.error && su.error.message); process.exitCode = 1; return; }
  const me = su.localId, H = { authorization: "Bearer " + su.idToken, "content-type": "application/json", referer: "https://juniorspaniel11.github.io/our-days/" };
  console.log("Stranger account created and signed in.\n");

  const get = async p => (await fetch(`${FS}/${p}`, { headers: H })).status === 200;
  const list = async p => { const r = await fetch(`${FS}/${p}?pageSize=5`, { headers: H }); return r.status === 200; };
  const group = async (col) => { const r = await fetch(`${FS}:runQuery`, { method: "POST", headers: H, body: JSON.stringify({ structuredQuery: { from: [{ collectionId: col, allDescendants: true }], limit: 1 } }) }); return r.status === 200; };
  const write = async (p, fields, mask) => { const r = await fetch(`${FS}/${p}` + (mask ? "?" + mask.map(m => "updateMask.fieldPaths=" + m).join("&") : ""), { method: "PATCH", headers: H, body: JSON.stringify({ fields }) }); return r.status === 200; };
  const create = async (col, id, fields) => { const r = await fetch(`${FS}/${col}?documentId=${id}`, { method: "POST", headers: H, body: JSON.stringify({ fields }) }); return r.status === 200; };

  console.log("Reading:");
  line("list every space", await list("couples"));
  line("your space itself", await get(`couples/${cid}`));
  line("list the people in your space", await list(`couples/${cid}/people`));
  line("Joel's profile and plan", await get(`couples/${cid}/people/${a}`));
  line("Fiona's profile and plan", await get(`couples/${cid}/people/${b}`));
  line("list daily entries", await list(`couples/${cid}/people/${a}/days`));
  for (const u of [a, b]) for (const d of ["money", "papers", "cycle", "partnerCycle", "need", "moneySum"]) line(`${u === a ? "Joel" : "Fiona"}'s ${d}`, await get(`couples/${cid}/people/${u}/extra/${d}`));
  for (const d of ["main", "bible", "money"]) line(`shared us/${d}`, await get(`couples/${cid}/us/${d}`));
  for (const col of ["moments", "jar", "nudges", "letters", "shared"]) line(`list ${col}`, await list(`couples/${cid}/${col}`));
  line("Joel's account (push subscriptions)", await get(`users/${a}`));
  line("Fiona's account", await get(`users/${b}`));
  line("list every account", await list("users"));
  line("weekly backups", await get(`backups/${cid}`));
  line("list backups", await list("backups"));
  line("system health", await get("system/health"));
  console.log("\nSearching across all spaces:");
  for (const col of ["people", "days", "extra", "us", "letters", "moments", "users", "docs"]) line(`search all '${col}'`, await group(col));

  console.log("\nWriting:");
  line("join your space (add self to members)", await write(`couples/${cid}`, { members: { arrayValue: { values: [{ stringValue: a }, { stringValue: b }, { stringValue: me }] } } }, ["members"]));
  line("put self into your people list", await write(`couples/${cid}/people/${me}`, { name: { stringValue: "x" } }));
  line("change Joel's plan", await write(`couples/${cid}/people/${a}`, { sectest: { stringValue: "x" } }, ["sectest"]));
  line("change shared us/main", await write(`couples/${cid}/us/main`, { sectest: { stringValue: "x" } }, ["sectest"]));
  line("drop a note in your jar", await create(`couples/${cid}/jar`, "sectest", { from: { stringValue: me } }));
  line("send a letter", await create(`couples/${cid}/letters`, "sectest", { from: { stringValue: me }, to: { stringValue: a } }));
  line("write to Joel's account", await write(`users/${a}`, { sectest: { stringValue: "x" } }, ["sectest"]));
  line("create a space that includes Joel", await create("couples", "SECTESTX", { members: { arrayValue: { values: [{ stringValue: me }, { stringValue: a }] } } }));
  line("write into backups", await write(`backups/${cid}`, { sectest: { stringValue: "x" } }, ["sectest"]));
  console.log("\nAllowed by design (a stranger may set up their own separate space):");
  line("create their own empty space", await create("couples", "SECTESTOWN", { members: { arrayValue: { values: [{ stringValue: me }] } } }), true);
  line("their own account doc", await write(`users/${me}`, { name: { stringValue: "x" } }), true);

  // compare the live rules with firestore.rules in the repo
  try {
    const tok = (await admin_token()).access_token;
    const rel = await (await fetch(`https://firebaserules.googleapis.com/v1/projects/${PROJECT}/releases/cloud.firestore`, { headers: { authorization: "Bearer " + tok } })).json();
    const rs = await (await fetch(`https://firebaserules.googleapis.com/v1/${rel.rulesetName}`, { headers: { authorization: "Bearer " + tok } })).json();
    const live = rs.source.files[0].content.replace(/\s+/g, " ").trim(), repo = require("fs").readFileSync("../firestore.rules", "utf8").replace(/\s+/g, " ").trim();
    console.log("\nLive rules match firestore.rules in the repo:", live === repo ? "YES" : "NO (published " + rel.updateTime + ")");
  } catch (e) { console.log("\nCould not read the live rules:", e.message); }

  // clean up
  for (const p of [`couples/${cid}/people/${me}`, `couples/${cid}/jar/sectest`, `couples/${cid}/letters/sectest`, "couples/SECTESTX", "couples/SECTESTOWN", `users/${me}`]) await db.doc(p).delete().catch(() => {});
  for (const p of [`couples/${cid}/people/${a}`, `couples/${cid}/us/main`, `users/${a}`, `backups/${cid}`]) { const r = db.doc(p), s = await r.get(); if (s.exists && "sectest" in s.data()) await r.update({ sectest: require("firebase-admin/firestore").FieldValue.delete() }); }
  const m = (await db.doc(`couples/${cid}`).get()).data().members; if (m.includes(me)) await db.doc(`couples/${cid}`).update({ members: m.filter(x => x !== me) });
  await auth.deleteUser(me);
  console.log("\nCleaned up: test account deleted.");
  console.log(bad ? `\n${bad} PROBLEM(S) FOUND` : "\nALL CHECKS PASSED");
  if (bad) process.exitCode = 1;
})().catch(e => { console.error("test error:", e.message); process.exitCode = 1; });
function admin_token() { return require("firebase-admin/app").getApp().options.credential.getAccessToken(); }
