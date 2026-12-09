/* Our Days AI: a small private gateway between the app and Cloudflare Workers AI.
   Every request must carry a Firebase sign-in token for project our-days-be38e, and that person must be a member
   of the couple space they name (checked by reading the space with their own token, so Firestore's rules decide).
   The app sends only data the asker can already see. Nothing is stored here. */
const PROJECT = "our-days-be38e";
const ORIGINS = ["https://juniorspaniel11.github.io", "https://our-days-be38e.web.app", "https://our-days-be38e.firebaseapp.com", "http://127.0.0.1:8898"];
const MODELS = ["@cf/openai/gpt-oss-20b", "@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/meta/llama-3.1-8b-instruct-fast"];
const DAILY_PER_PERSON = 120;

let JWKS = null, JWKS_AT = 0;
const members = new Map(), counts = new Map();

const b64u = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const json = (o, st, cors) => new Response(JSON.stringify(o), { status: st || 200, headers: { "content-type": "application/json", ...cors } });

async function verify(tok) {
  const [h, p, s] = (tok || "").split(".");
  if (!s) throw new Error("no token");
  const head = JSON.parse(new TextDecoder().decode(b64u(h))), body = JSON.parse(new TextDecoder().decode(b64u(p)));
  if (!JWKS || Date.now() - JWKS_AT > 3600e3) { JWKS = (await (await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")).json()).keys; JWKS_AT = Date.now(); }
  const jwk = JWKS.find(k => k.kid === head.kid);
  if (!jwk || head.alg !== "RS256") throw new Error("bad key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(s), new TextEncoder().encode(h + "." + p));
  const now = Date.now() / 1000;
  if (!ok || body.aud !== PROJECT || body.iss !== "https://securetoken.google.com/" + PROJECT || !body.sub || body.exp < now || body.iat > now + 300) throw new Error("bad token");
  return body.sub;
}
async function isMember(uid, cid, tok) {
  const k = uid + "|" + cid, hit = members.get(k);
  if (hit && Date.now() - hit < 15 * 60e3) return true;
  if (!/^[A-Za-z0-9_-]{4,40}$/.test(cid || "")) return false;
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/couples/${cid}?mask.fieldPaths=members`, { headers: { authorization: "Bearer " + tok } });
  if (r.status !== 200) return false;
  members.set(k, Date.now()); return true;
}

const BASE = `You are the private assistant inside "Our Days", an app shared by one couple: two PhD students in a long-distance relationship (biomedical engineering and hospitality management). You talk to one of them at a time, or to both in the shared chat.
Rules:
- Be warm, brief and concrete. Plain language. Short paragraphs or a few bullets. No hyphens used as dashes.
- Use the APP DATA when it helps. It is what the person can already see in their app. If something is not in it, say you don't see it in the app; never invent facts, dates, amounts or memories.
- Never invent papers, DOIs, citations or study results. If asked for sources, say what to search for instead.
- In disagreements, never judge who is right. Help each person understand the other.
- Faith matters to them (Christian). Respect it.
- Money: give practical budgeting help, not investment advice.
- Health: you are not a doctor. For anything worrying, suggest a professional.
- Dates: "today" in the app data is the current date. Never suggest a date that has already passed.`;
const MODES = {
  us: "MODE: Relationship. Help them love each other well across the distance: date ideas for calls and visits, ways to cheer the other up, thoughtful messages, anniversary words. Tailor to the app data (needs today, wins, story, songs, dictionary, next visit).",
  data: "MODE: Our data. Answer questions about their own app data precisely. Do the arithmetic carefully and show the numbers you used. If the data doesn't contain the answer, say so.",
  research: "MODE: Research mentor. Be a rigorous but kind PhD mentor. Challenge arguments, find weak assumptions, ask mock defense questions one at a time, or explain one partner's field to the other in plain words. Do not cite specific papers.",
  surprise: "MODE: Surprise me. Give exactly ONE fresh, specific idea (a date for a call or a visit, a small challenge, a 'date your mind' topic, or a sweet gesture), with 2 or 3 short steps. Make it fit the app data and today.",
  year: `MODE: Our year. Write this couple's year as a short, warm, specific story from the APP DATA only. Never invent events, places, numbers or quotes; if data is thin, keep it short and look forward instead.
Reply with ONLY a JSON object, no other text:
{"title":"a short title for their year","chapters":[{"e":"one emoji","h":"a 2 to 5 word heading","t":"2 or 3 sentences, second person plural (you two)"}],"closing":"one line looking ahead to next year"}
Use 4 to 7 chapters, in time order where possible. Mention real things from the data by name (books, wins, visits, prayers answered, moments). Do NOT add any detail the data does not contain: no activities, places, objects, gifts, feelings or conversations that are not listed. Warmth comes from how you say it (for example "a big step", "worth celebrating"), never from invented specifics. Warm, not cheesy. No hyphens used as dashes.`,
  radar: `MODE: Opportunity radar. You score REAL listings for ONE person, described in APP DATA "about". APP DATA "lane" says what kind of listings these are. Use only the items given.
Reply with ONLY a JSON array, no other text: [{"id":"item id","score":1-5,"why":"one short sentence on why it fits this person, or why not"}]
5 = strong fit they could really apply to now. 3 = partly relevant. 1 = not relevant.
Lane "fund": fellowships, grants, awards from Grants.gov and NSF for a PhD student. Institutional, center, consortium or program grants (T32, U01, P01, R24, UM1, RFI, industry days) score 1 or 2.
Lane "job": jobs and internships. Score high only if the role matches their field and level (a PhD student or new PhD graduate), or is a realistic part time, internship or post PhD role. Senior roles needing 8+ years of industry experience score 1 or 2. The person lives in the United States: roles limited to people in other countries, or written in another language, score 1.
Lane "family": remote jobs for a relative living outside the US (described in "about"). Score high only if the role is open worldwide or to their country, fits their skills, and is entry or mid level. Roles restricted to the US, EU or one other country score 1.
Lane "challenge": hackathons and competitions. Score 5 only if it is online (or in Texas or Nevada) AND its themes match their actual field (for example health, medicine, biotech, hospitality, travel, events). Generic AI, crypto or developer tool hackathons score 2 unless their field is computing. Others score 1 or 2.
Never invent eligibility, pay or location. If unsure, say "check eligibility".`,
  kw: `MODE: Search keywords. APP DATA has "about" (a person) and "lane". Reply with ONLY a JSON array of 5 short search phrases (2 to 4 words each), no other text.
Lane "fund": phrases to find fellowships, dissertation grants and student awards for them on Grants.gov. Example: ["predoctoral fellowship cardiovascular","tissue engineering","dissertation research grant"]
Lane "job": job titles to search on a job board for roles that fit them now or right after a PhD (internships, research scientist, analyst, consultant roles). Example: ["research scientist biomedical","R&D engineer medical device","scientific consultant"]
Lane "family": job titles for remote roles that fit the person's skills, as typed on a job board. Example: ["customer support","virtual assistant","data entry"]`,
  say: `MODE: Just say it. Turn the person's sentence into ONE app action. Reply with ONLY a JSON object, no other text.
Types and fields:
{"type":"task","title":"...","date":"YYYY-MM-DD"}            (a to-do; date defaults to today)
{"type":"bill","name":"...","amount":number,"day":1-31,"category":"home|food|out|move|give|fun|fam|shop|other"}
{"type":"spend","note":"...","amount":number,"category":"..."}   (money already spent)
{"type":"income","name":"...","amount":number}                  (monthly after tax)
{"type":"tobuy","name":"...","estimate":number|null,"date":"YYYY-MM-DD"|null}
{"type":"countdown","title":"...","date":"YYYY-MM-DD"}
{"type":"bucket","title":"..."}
{"type":"moment","title":"...","date":"YYYY-MM-DD"}             (a memory for Our story)
{"type":"pin","name":"city or place","kind":"been|dream|live|spot"}  (a place for Our map: been = went there together, dream = want to visit, live = could live there)
{"type":"unknown","reply":"one short question asking what they meant"}
Use "today" from the app data to resolve words like tomorrow, Friday, next week, Black Friday. Dates must be today or later: if a named day already passed this year, use its next occurrence.`
};

function cleanMsgs(m) {
  return (Array.isArray(m) ? m : []).slice(-12).map(x => ({ role: x.role === "assistant" ? "assistant" : "user", content: String(x.content || "").slice(0, 4000) })).filter(x => x.content);
}
function textOf(r) {
  if (r == null) return "";
  if (typeof r === "string") return r;
  let t = r.response !== undefined ? r.response : r.choices && r.choices[0] && r.choices[0].message ? r.choices[0].message.content : r.output_text !== undefined ? r.output_text : r.result;
  if (Array.isArray(t)) t = t.map(x => typeof x === "string" ? x : x.text || "").join("");
  if (t && typeof t === "object") t = JSON.stringify(t);
  return String(t || "").replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
}
async function run(env, messages, maxTokens, only, longer) {
  const errs = [];
  for (const model of only ? [only] : MODELS) {
    try {
      const t0 = Date.now(), last = model === (only || MODELS[MODELS.length - 1]);
      /* a model that thinks too long gives way to the next one, so nobody waits a minute */
      const r = await Promise.race([env.AI.run(model, { messages, max_tokens: maxTokens, temperature: 0.6 }), new Promise((_, rej) => setTimeout(() => rej(new Error("took too long")), longer ? 40000 : last ? 25000 : 12000))]);
      const t = textOf(r);
      if (t) return { text: t, model, ms: Date.now() - t0 };
      errs.push(model + ": empty " + JSON.stringify(r).slice(0, 200));
    } catch (e) { errs.push(model + ": " + String(e.message || e).slice(0, 200)); }
  }
  const e = new Error("no answer"); e.errs = errs; throw e;
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get("origin") || "";
    const cors = ORIGINS.includes(origin) ? { "access-control-allow-origin": origin, "access-control-allow-headers": "authorization,content-type", "access-control-allow-methods": "POST,OPTIONS", "vary": "origin" } : {};
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/health") return json({ ok: true, models: MODELS }, 200, cors);
    if (req.method !== "POST" || url.pathname !== "/ask") return json({ error: "not found" }, 404, cors);
    if (!cors["access-control-allow-origin"]) return json({ error: "origin" }, 403, cors);
    const tok = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
    let uid;
    try { uid = await verify(tok); } catch (e) { return json({ error: "Please sign in again." }, 401, cors); }
    let body;
    try { body = await req.json(); } catch (e) { return json({ error: "bad request" }, 400, cors); }
    if (!(await isMember(uid, body.cid, tok))) return json({ error: "Not part of this space." }, 403, cors);
    const day = new Date().toISOString().slice(0, 10), ck = uid + "|" + day, n = (counts.get(ck) || 0) + 1;
    if (n > DAILY_PER_PERSON) return json({ error: "That's a lot of questions today. Try again tomorrow." }, 429, cors);
    counts.set(ck, n);
    const mode = MODES[body.mode] ? body.mode : "us";
    const sys = BASE + "\n\n" + MODES[mode] + "\n\nAPP DATA (JSON):\n" + String(body.context || "{}").slice(0, mode === "year" ? 20000 : 14000);
    try {
      const only = body.model && /^@cf\/[\w.\/-]+$/.test(body.model) ? body.model : null;
      const out = await run(env, [{ role: "system", content: sys }, ...cleanMsgs(body.messages)], mode === "say" || mode === "kw" ? 600 : mode === "year" || mode === "radar" ? 2400 : 1200, only, mode === "year" || mode === "radar");
      return json({ text: out.text, model: out.model, ms: out.ms }, 200, cors);
    } catch (e) {
      console.log("AI failed", JSON.stringify(e.errs || String(e)));
      return json({ error: "The assistant is busy or out of free answers for today. Try again in a bit.", detail: e.errs }, 503, cors);
    }
  }
};
