/*
 Our Days background job. Runs every few minutes on GitHub Actions.
 1. Pulls each person's Google or Outlook calendar (private iCal links) into Firestore.
 2. Sends the notifications each person switched on in Settings.
 Needs two repository secrets: FIREBASE_SERVICE_ACCOUNT (the JSON key) and VAPID_PRIVATE_KEY.
*/
const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const webpush = require("web-push");
const ical = require("node-ical");

const VAPID_PUBLIC = "BMUJsWU9rc_xiWa16ujIUeNcvlDAot-lPoFYKX3hVAjALmPRWXrAgNU8OvTkbmKEdpuBKVUbeOGlO63qk_Gqv24";
const APP_URL = "https://juniorspaniel11.github.io/our-days/";
const LOOKBACK_MIN = 75;   // runs can start late or leave gaps between them; the sent log stops repeats, so a wide window only means nothing is missed
const AHEAD_MIN = 2;
const CAL_REFRESH_MIN = 30;
const CAL_DAYS = 21;

/* ---------- time helpers ---------- */
const pad = n => String(n).padStart(2, "0");
const keyOf = (y, m, d) => y + "-" + pad(m) + "-" + pad(d);
function parts(ms, tz) {
  const p = {};
  new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(ms)).forEach(x => p[x.type] = x.value);
  return { key: keyOf(+p.year, +p.month, +p.day), min: (+p.hour % 24) * 60 + (+p.minute), y: +p.year, mo: +p.month, d: +p.day };
}
function offsetMin(ms, tz) { const p = parts(ms, tz); return Math.round((Date.UTC(p.y, p.mo - 1, p.d, Math.floor(p.min / 60), p.min % 60) - Math.floor(ms / 60000) * 60000) / 60000); }
/* local wall clock in tz -> epoch ms (handles daylight saving by checking the offset at that moment) */
function wallToMs(key, min, tz) {
  const [y, m, d] = key.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, Math.floor(min / 60), min % 60);
  let t = guess - offsetMin(guess, tz) * 60000;
  t = guess - offsetMin(t, tz) * 60000;
  return t;
}
const addDays = (k, n) => { const [y, m, d] = k.split("-").map(Number); const x = new Date(Date.UTC(y, m - 1, d + n)); return keyOf(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate()); };
const dow = k => { const [y, m, d] = k.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const daysBetween = (a, b) => Math.round((Date.UTC(...b.split("-").map((v, i) => i === 1 ? v - 1 : +v)) - Date.UTC(...a.split("-").map((v, i) => i === 1 ? v - 1 : +v))) / 864e5);
const toMin = s => { if (!s) return null; const [a, b] = s.split(":").map(Number); return a * 60 + b; };
function fmt(m) { let h = Math.floor(m / 60), mi = m % 60, ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12; return h + ":" + pad(mi) + " " + ap; }
const validTz = tz => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch (e) { return false; } };

/* ---------- plan helpers (same rules as the app) ---------- */
function itemsFor(person, cal, dayDoc, k) {
  const w = dow(k);
  const r = (person.routine || []).filter(x => (x.days || []).includes(w)).map(x => ({ ...x, kind: "rep" }));
  const e = (person.events || []).filter(x => x.date === k).map(x => ({ ...x, kind: "one" }));
  const c = ((cal && cal.events) || []).filter(x => x.date === k && !x.allDay).map(x => ({ ...x, kind: "cal" }));
  const skip = (dayDoc && dayDoc.skip) || [], done = (dayDoc && dayDoc.done) || [];
  return r.concat(e, c).map(x => ({ ...x, s: toMin(x.start), skipped: skip.includes(x.id), isDone: done.includes(x.id) }))
    .filter(x => x.s != null).sort((a, b) => a.s - b.s);
}
function countdownsFor(person, shared) {
  const own = (person.countdowns || []).map(c => ({ title: c.title, date: c.date, checkpoints: c.checkpoints || [] }));
  const visits = ((shared && shared.countdowns) || []).map(c => ({ title: c.title, date: c.date, checkpoints: c.checkpoints || [] }));
  const proj = (person.projects || []).filter(p => p.target && !p.done).map(p => ({ title: p.title, date: p.target, checkpoints: [] }));
  return own.concat(visits, proj).filter(c => c.date).sort((a, b) => a.date.localeCompare(b.date));
}

/* Work out which notifications are due for one person at time `now` */
function dueNotifications(ctx) {
  const { now, uid, person, partner, days, shared, cal } = ctx;
  const tz = validTz(person.tz) ? person.tz : "America/Chicago";
  const nf = Object.assign({ morning: true, morningAt: "07:30", evening: true, eveningAt: "21:00", countdown: true, meeting: true, prayer: false, prayerAt: "23:00" }, (person.settings && person.settings.notif) || {});
  const out = [];
  const lo = now - LOOKBACK_MIN * 60000, hi = now + AHEAD_MIN * 60000;
  const inWin = t => t > lo && t <= hi;
  const today = parts(now, tz).key;
  // check yesterday too so a 12:10 AM run still catches an 11:55 PM reminder
  for (const k of [addDays(today, -1), today]) {
    const dd = days[k] || {};
    const items = itemsFor(person, cal, dd, k);
    const tasks = (dd.tasks || []).filter(t => t.t && !t.d);
    const cds = countdownsFor(person, shared).map(c => ({ ...c, left: daysBetween(k, c.date) })).filter(c => c.left >= 0);

    if (nf.morning) {
      const t = wallToMs(k, toMin(nf.morningAt) ?? 450, tz);
      if (inWin(t)) {
        const first = items.filter(x => !x.skipped).slice(0, 2).map(x => x.title + " at " + fmt(x.s));
        const bits = [];
        if (first.length) bits.push(first.join(", ")); else bits.push("Nothing scheduled");
        bits.push(tasks.length ? tasks.length + " task" + (tasks.length > 1 ? "s" : "") + " open" : "add your tasks for today");
        if (cds[0]) bits.push(cds[0].left === 0 ? cds[0].title + " is today" : cds[0].left + " days to " + cds[0].title);
        out.push({ key: "morning:" + k, at: t, title: "Good morning, " + (person.name || ""), body: bits.join(" · ") });
      }
    }
    if (partner && partner.bigdays) {
      const t = wallToMs(k, (toMin(nf.morningAt) ?? 450) + 2, tz);
      const bs = Object.entries(partner.bigdays).filter(([, b]) => b && b.date === k);
      if (inWin(t) && bs.length) out.push({ key: "bigday:" + k, at: t, title: "⭐ " + (partner.name || "Your partner") + "'s big day today",
        body: bs.map(([, b]) => b.title + (b.time ? " at " + fmt(toMin(b.time)) + " their time" : "")).join(" · ") + ". Send some love and a prayer 🙏" });
    }
    if (nf.countdown) {
      const t = wallToMs(k, (toMin(nf.morningAt) ?? 450) + 1, tz);
      if (inWin(t)) {
        const lines = [];
        cds.forEach(c => {
          if ([30, 14, 7, 3, 1, 0].includes(c.left)) lines.push(c.left === 0 ? c.title + " is today" : c.title + ": " + c.left + " day" + (c.left > 1 ? "s" : "") + " left");
          (c.checkpoints || []).forEach(cp => { if (!cp.d && addDays(c.date, -(cp.offset || 0)) === k) lines.push(cp.t + " for " + c.title + " is due today"); });
        });
        if (lines.length) out.push({ key: "countdown:" + k, at: t, title: "Coming up", body: lines.slice(0, 4).join(" · ") });
      }
    }
    if (nf.evening) {
      const t = wallToMs(k, toMin(nf.eveningAt) ?? 1260, tz);
      if (inWin(t)) {
        const tm = days[addDays(k, 1)] || {};
        const planned = (tm.tasks || []).filter(x => x.t).length;
        out.push({ key: "evening:" + k, at: t, title: "Plan tomorrow", body: planned ? planned + " task" + (planned > 1 ? "s" : "") + " set for tomorrow. Anything else?" : "Pick tomorrow's tasks, then you're done for the day." + (tasks.length ? " " + tasks.length + " open today will carry over." : "") });
      }
    }
    if (nf.meeting) {
      items.filter(x => !x.skipped && !x.isDone && (x.agenda || x.cat === "meeting" || x.kind === "cal")).forEach(x => {
        const start = wallToMs(k, x.s, tz), t = start - 10 * 60000;
        if (inWin(t) && now < start) {
          const ag = ((person.agenda || {})[x.id] || []).filter(a => !a.d).length;
          out.push({ key: "meeting:" + k + ":" + x.id, at: t, title: x.title + " in 10 min", body: "At " + fmt(x.s) + (x.agenda ? (ag ? " · " + ag + " item" + (ag > 1 ? "s" : "") + " on your agenda" : " · agenda is empty") : "") });
        }
      });
    }
    if (nf.prayer && partner) {
      const pm = toMin(nf.prayerAt) ?? 1380;
      const dateKey = pm < 240 ? addDays(k, 1) : k;  // a 12:30 AM reminder belongs to the night of k
      const t = wallToMs(dateKey, pm, tz);
      const log = (shared && shared.prayer && shared.prayer.log) || {};
      if (inWin(t) && !log[k]) out.push({ key: "prayer:" + k, at: t, title: "Prayer together", body: "10 minutes with " + (partner.name || "your partner") + " tonight." });
    }
  }
  return out;
}

/* ---------- calendar ---------- */
function wallOf(date, tz) { const p = parts(date.getTime(), tz); return p; }
async function fetchCalendar(urls, tz) {
  const from = Date.now() - 864e5, to = Date.now() + CAL_DAYS * 864e5, events = [], errors = [];
  for (let url of urls) {
    url = url.trim().replace(/^webcal:\/\//i, "https://");
    if (!/^https?:\/\//i.test(url)) continue;
    try {
      const data = await ical.async.fromURL(url);
      for (const ev of Object.values(data)) {
        if (!ev || ev.type !== "VEVENT" || !ev.start) continue;
        const allDay = ev.datetype === "date";
        const dur = ev.end ? ev.end - ev.start : 3600000;
        const evTz = ev.start.tz && validTz(ev.start.tz) ? ev.start.tz : tz;
        const add = (start, src) => {
          if (src.status === "CANCELLED") return;
          const s = new Date(start), e = new Date(s.getTime() + dur);
          if (e.getTime() < from || s.getTime() > to) return;
          if (allDay) {
            const k = keyOf(s.getUTCFullYear(), s.getUTCMonth() + 1, s.getUTCDate());
            events.push({ id: "cal-" + hash(src.uid + k), title: String(src.summary || "Busy"), date: k, allDay: true, cat: "personal" });
          } else {
            const ps = parts(s.getTime(), tz), pe = parts(e.getTime(), tz);
            events.push({ id: "cal-" + hash(src.uid + s.toISOString()), title: String(src.summary || "Busy"), date: ps.key, start: pad(Math.floor(ps.min / 60)) + ":" + pad(ps.min % 60),
              end: pe.key === ps.key ? pad(Math.floor(pe.min / 60)) + ":" + pad(pe.min % 60) : "23:59", location: src.location ? String(src.location) : "", cat: "meeting" });
          }
        };
        if (ev.rrule) {
          const w = wallOf(ev.start, evTz);
          const occ = ev.rrule.between(new Date(from - 2 * 864e5), new Date(to), true);
          const ex = ev.exdate ? Object.keys(ev.exdate).map(x => x.slice(0, 10)) : [];
          for (const o of occ) {
            // keep the original local start time in the event's own time zone, so daylight saving changes don't shift it
            const ok = allDay ? keyOf(o.getUTCFullYear(), o.getUTCMonth() + 1, o.getUTCDate()) : wallOf(o, evTz).key;
            if (ex.includes(ok)) continue;
            const ov = ev.recurrences && (ev.recurrences[ok] || Object.values(ev.recurrences).find(r => r.recurrenceid && wallOf(new Date(r.recurrenceid), evTz).key === ok));
            if (ov) { add(ov.start, ov); continue; }
            add(allDay ? o : new Date(wallToMs(ok, w.min, evTz)), ev);
          }
        } else add(ev.start, ev);
      }
    } catch (e) { errors.push(shortUrl(url) + ": " + (e.message || "could not load")); }
  }
  events.sort((a, b) => (a.date + (a.start || "")).localeCompare(b.date + (b.start || "")));
  return { events: events.slice(0, 400), errors };
}
const shortUrl = u => u.replace(/^https?:\/\//, "").slice(0, 40) + "…";
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

/* ---------- cycle heads ups: only if the owner turned tracking on, and partner ones only if she shares ---------- */
function cycCalc(c, today) {
  const st = (c.starts || []).slice().sort(); if (!st.length) return null;
  const gaps = []; for (let i = 1; i < st.length; i++) { const g = daysBetween(st[i - 1], st[i]); if (g >= 20 && g <= 45) gaps.push(g); }
  const g6 = gaps.slice(-6), len = g6.length ? Math.round(g6.reduce((a, b) => a + b, 0) / g6.length) : 28, last = st[st.length - 1];
  const plen = Math.min(10, Math.max(2, +c.plen || 5)), next = addDays(last, len), late = today >= next ? daysBetween(next, today) : 0;
  const win = S0 => { const O = addDays(S0, len - 14); return [["period", S0, addDays(S0, plen - 1)], ["follicular", addDays(S0, plen), addDays(O, -2)], ["ovulation", addDays(O, -1), addDays(O, 1)], ["luteal", addDays(O, 2), addDays(S0, len - 8)], ["pre", addDays(S0, len - 7), addDays(S0, len - 1)]].filter(w => w[1] <= w[2]); };
  return { len, last, next, late, day: daysBetween(last, today) + 1, preStart: addDays(last, len - 7), windows: [...win(last), ...win(next)] };
}
/* same shared view the app writes: phase only = next 7 days clipped, dates = full calendar, off = nothing */
function cyclePubFor(c, today) {
  const share = c.on ? (c.share || "off") : "off", R = c.on ? cycCalc(c, today) : null, wk = addDays(today, 6);
  const windows = !R || share === "off" ? [] : share === "dates" ? R.windows.filter(w => w[2] >= today).map(w => ({ p: w[0], from: w[1], to: w[2] }))
    : R.windows.filter(w => w[2] >= today && w[1] <= wk).map(w => ({ p: w[0], from: w[1] < today ? today : w[1], to: w[2] > wk ? wk : w[2] }));
  return { share, windows, next: R && share === "dates" ? R.next : null, late: R && share !== "off" ? R.late : 0, day: R && share === "dates" ? R.day : null, len: R && share === "dates" ? R.len : null, date: today, notifyPartner: c.notifyPartner !== false };
}
async function cycleEvents(db, cid, members, people, now) {
  const out = [], lo = now - LOOKBACK_MIN * 60000, hi = now + AHEAD_MIN * 60000;
  for (const u of members) {
    const snap = await db.doc(`couples/${cid}/people/${u}/extra/cycle`).get(); if (!snap.exists) continue;
    const c = snap.data(); if (!c.on) continue;
    const p = people[u] || {}, o = members.find(x => x !== u), op = people[o] || {}, nm = (p.name || "Your partner").replace(/[^\p{L}\p{M}\s'.-]/gu, "").trim() || "Your partner";
    const tz = validTz(p.tz) ? p.tz : "America/Chicago", otz = validTz(op.tz) ? op.tz : tz;
    const today = parts(now, tz).key, R = cycCalc(c, today); if (!R) continue;
    const pubRef = db.doc(`couples/${cid}/people/${u}/extra/cyclePub`), pub = (await pubRef.get()).data() || {};
    if (pub.date !== today && pubRef.set) await pubRef.set(cyclePubFor(c, today));
    const at9 = wallToMs(today, 540, tz);
    if (c.notifyMe !== false && at9 > lo && at9 <= hi && daysBetween(today, R.next) === 2)
      out.push({ to: u, key: "cyc:me:" + R.next, at: now, title: "Your period may start in about 2 days 🌸", body: "A gentle reminder from Our Days." });
    const share = c.share || "phase";
    if (!o || share === "off" || c.notifyPartner === false) continue;
    const otoday = parts(now, otz).key, oat9 = wallToMs(otoday, 540, otz);
    if (!(oat9 > lo && oat9 <= hi)) continue;
    if (otoday === R.preStart) out.push({ to: o, key: "cyc:pre:" + R.preStart, at: now, title: nm + "'s pre period week starts today 🌙", body: "A week to be extra gentle: patience, lighter plans, more reassurance." });
    if (otoday === R.next) out.push({ to: o, key: "cyc:per:" + R.next, at: now, title: nm + "'s period may start today", body: "Comfort helps: warmth, rest, easy plans and gentle check ins." });
  }
  /* a cycle one of you logs for the other (used only while she isn't sharing her own) */
  for (const u of members) {
    const snap = await db.doc(`couples/${cid}/people/${u}/extra/partnerCycle`).get(); if (!snap.exists) continue;
    const L = snap.data(), o = members.find(x => x !== u); if (!L.on || !o || !(L.starts || []).length) continue;
    const own = await db.doc(`couples/${cid}/people/${o}/extra/cycle`).get();
    if (own.exists && own.data().on && (own.data().share || "off") !== "off") continue;
    const p = people[u] || {}, op = people[o] || {}, tz = validTz(p.tz) ? p.tz : "America/Chicago", otz = validTz(op.tz) ? op.tz : tz;
    const nm = String(op.name || "Your partner").replace(/[^\p{L}\p{M}\s'.-]/gu, "").trim() || "Your partner";
    const R = cycCalc(L, parts(now, otz).key); if (!R) continue;
    const t = parts(now, tz).key, at9 = wallToMs(t, 540, tz); if (!(at9 > lo && at9 <= hi)) continue;
    if (t === R.preStart) out.push({ to: u, key: "cyc:pre:" + R.preStart, at: now, title: nm + "'s pre period week starts today 🌙", body: "A week to be extra gentle: patience, lighter plans, more reassurance." });
    if (t === R.next) out.push({ to: u, key: "cyc:per:" + R.next, at: now, title: nm + "'s period may start today", body: "Comfort helps: warmth, rest, easy plans and gentle check ins." });
  }
  return out;
}
/* ---------- heads up to the partner when one of you has a deadline close: 2 days before and on the day, 9 AM partner time ---------- */
function deadlineHeadsUps(members, people, now) {
  const out = [], lo = now - LOOKBACK_MIN * 60000, hi = now + AHEAD_MIN * 60000;
  for (const u of members) {
    const p = people[u], o = members.find(x => x !== u), op = people[o]; if (!p || !o || !op) continue;
    if (((op.settings && op.settings.notif) || {}).partner === false) continue;
    const tz = validTz(p.tz) ? p.tz : "America/Chicago", otz = validTz(op.tz) ? op.tz : tz, today = parts(now, tz).key, ot = parts(now, otz).key, at9 = wallToMs(ot, 540, otz);
    if (!(at9 > lo && at9 <= hi)) continue;
    const nm = String(p.name || "Your partner").replace(/[^\p{L}\p{M}\s'.-]/gu, "").trim() || "Your partner";
    const own = (p.countdowns || []).filter(c => c.date && c.kind !== "visit").concat((p.projects || []).filter(x => x.target && !x.done).map(x => ({ title: x.title, date: x.target })));
    for (const c of own) {
      const n = daysBetween(today, c.date);
      if (n === 2) out.push({ to: o, key: "hu:" + u + ":" + c.date + ":" + c.title + ":2", at: now, title: nm + " has " + c.title + " in 2 days ⏳", body: "Encouragement helps more than plans right now." });
      if (n === 0) out.push({ to: o, key: "hu:" + u + ":" + c.date + ":" + c.title + ":0", at: now, title: nm + "'s " + c.title + " is today", body: "Send some strength today 💪" });
    }
  }
  return out;
}

/* ---------- things one of you sent the other (Us tab) ---------- */
async function socialEvents(db, cid, members, people, now) {
  const lo = now - LOOKBACK_MIN * 60000, out = [];
  const other = u => members.find(x => x !== u);
  const name = u => (people[u] && people[u].name) || "Your partner";
  const recent = async n => (await db.collection(`couples/${cid}/${n}`).where("at", ">", lo).get()).docs.map(d => ({ id: d.id, ...d.data() }));
  for (const n of await recent("nudges")) if (other(n.from) && !(n.sendAt && n.sendAt > now)) out.push({ to: other(n.from), key: "nudge:" + n.id, at: n.at, title: n.kind ? String(n.title || "News from " + name(n.from)) : name(n.from) + " is thinking of you", body: n.kind ? String(n.body || "") : "Open Our Days to send a heart back." });
  for (const l of await recent("letters")) if (l.to) out.push({ to: l.to, key: "letter:" + l.id, at: l.at, title: "A letter from " + name(l.from), body: l.openWhen ? "Open when " + l.openWhen : "It's waiting in your letterbox." });
  for (const m of await recent("moments")) if (other(m.from)) out.push({ to: other(m.from), key: "moment:" + m.id, at: m.at,
    title: m.kind === "doodle" ? name(m.from) + " sent you a doodle" : m.kind === "paint" ? name(m.from) + " saved your painting" : m.kind === "daily" ? name(m.from) + " shared today's photo" : name(m.from) + " shared a moment",
    body: m.kind === "daily" ? "Share yours to see it." : "It's in the frame in your room." });
  /* a time-locked letter opens today */
  for (const d of (await db.collection(`couples/${cid}/letters`).where("openedAt", "==", 0).get()).docs) {
    const l = d.data(), tz = validTz((people[l.to] || {}).tz) ? people[l.to].tz : "America/Chicago";
    if (l.unlockAt && l.to && parts(now, tz).key >= l.unlockAt && parts(now, tz).min >= 8 * 60)
      out.push({ to: l.to, key: "letterunlock:" + d.id, at: now, title: "💌 A letter from " + name(l.from) + " just unlocked", body: l.openWhen ? "Open when " + l.openWhen : "It was sealed until today. Go read it." });
  }
  for (const j of await recent("jar")) if (other(j.from)) out.push({ to: other(j.from), key: "jar:" + j.id, at: j.at, title: name(j.from) + " added a note to your jar", body: "Pull it out whenever you need it." });
  const home = (await db.doc(`couples/${cid}/us/home`).get()).data() || {};
  for (const x of home.log || []) if (x && x.at > lo && other(x.by)) out.push({ to: other(x.by), key: "home:" + x.at + ":" + x.by, at: x.at, title: "Your dream home", body: name(x.by) + " " + x.text });
  const pr = (await db.doc(`couples/${cid}/us/prayer`).get()).data() || {};
  for (const x of pr.items || []) {
    if (x.at > lo && other(x.by)) out.push({ to: other(x.by), key: "pray:" + x.id, at: x.at, title: name(x.by) + " added a prayer request", body: x.text });
    if (x.answered && x.answeredAt > lo && other(x.answeredBy)) out.push({ to: other(x.answeredBy), key: "prayans:" + x.id, at: x.answeredAt, title: "Prayer answered 🙌", body: x.text });
  }
  const ev = (await db.doc(`couples/${cid}/us/evening`).get()).data() || {};
  for (const [k, pl] of Object.entries(ev)) {
    if (!pl || !pl.time) continue;
    const tz = validTz(pl.tz) ? pl.tz : "America/Chicago", labels = (pl.items || []).map(x => x.label).join(", then ");
    const when = k === parts(now, tz).key ? "tonight" : "an evening for " + new Date(k + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
    if (pl.at > lo && other(pl.by)) out.push({ to: other(pl.by), key: "evplan:" + k + ":" + pl.at, at: pl.at, title: name(pl.by) + " planned " + when + " 🌙", body: fmt(toMin(pl.time)) + " " + (people[pl.by] && people[pl.by].city ? "(" + people[pl.by].city + " time)" : "") + ": " + labels });
    const t = wallToMs(k, toMin(pl.time), tz);
    if (t > lo && t <= now + AHEAD_MIN * 60000) members.forEach(u => out.push({ to: u, key: "evstart:" + k + ":" + pl.time, at: t, title: "Your evening together starts now 🌙", body: labels }));
  }
  const ck = (await db.doc(`couples/${cid}/us/checkin`).get()).data() || {};
  for (const [mk, m] of Object.entries(ck)) for (const [u, v] of Object.entries(m || {})) {
    const o = other(u); if (!o || !v || !(v.at > lo)) continue;
    out.push({ to: o, key: "ck:" + mk + ":" + u, at: v.at, title: m[o] ? "Check-in unlocked" : name(u) + " finished the monthly check-in", body: m[o] ? "See how you both saw the month." : "Do yours to see each other's answers." });
  }
  const us = (await db.doc(`couples/${cid}/us/main`).get()).data() || {};
  for (const [id, a] of Object.entries(us.answers || {})) for (const [u, v] of Object.entries(a || {})) {
    const o = other(u); if (!o || !v || !(v.at > lo)) continue;
    const both = !!a[o];
    out.push({ to: o, key: "ans:" + id + ":" + u, at: v.at, title: both ? "Answers unlocked" : name(u) + " answered " + (id.startsWith("d:") ? "today's question" : "a question"),
      body: both ? "You both answered. See what " + name(u) + " said." : "Answer too and you'll both see each other's." });
  }
  const du = (await db.doc(`couples/${cid}/us/duel`).get()).data() || {};
  for (const [kind, label] of [["know", "Know me best"], ["trivia", "Trivia duel"]]) for (const [k, d] of Object.entries(du[kind] || {})) for (const [u, v] of Object.entries(d || {})) {
    const o = other(u); if (!o || !v || !(v.at > lo)) continue;
    const ov = d[o]; if (ov && ov.at > v.at) continue;
    out.push({ to: o, key: "duel:" + kind + ":" + k + ":" + u, at: v.at, title: ov && ov.at ? "Results are in 🏆" : name(u) + " played " + label,
      body: ov && ov.at ? name(u) + " finished " + label + ". See who won." : "Play today's " + label + " to see who wins." });
  }
  const c4 = du.c4;
  if (c4 && c4.at > lo && c4.id) {
    if (c4.by && other(c4.by)) out.push({ to: other(c4.by), key: "c4:" + c4.id + ":" + c4.moves, at: c4.at,
      title: c4.w ? (c4.w === "tie" ? "Connect Four: it's a tie 🤝" : name(c4.w) + " won Connect Four 🏆") : "Your move in Connect Four 🔴",
      body: c4.w ? "Open Our Days for a rematch." : name(c4.by) + " just dropped a disc." });
    else if (!c4.by && c4.moves === 0 && c4.turn && c4.starter && c4.turn !== c4.starter) out.push({ to: c4.turn, key: "c4:" + c4.id + ":0", at: c4.at, title: "New Connect Four game 🔴", body: name(other(c4.turn)) + " started a game. You go first." });
  }
  const GNAME = { likely: "Who's more likely to", wyr: "Would you rather", tot: "This or That", nhie: "Never have I ever", agree: "Agree or disagree", flirty: "Flirty picks" };
  for (const [gid, G] of Object.entries(us.games || {})) for (const [k, d] of Object.entries(G || {})) {
    if (k === "rounds" || !d || !d.done) continue;
    for (const [u, at] of Object.entries(d.done)) {
      const o = other(u); if (!o || !(at > lo)) continue;
      const both = Array.isArray(d[o]) && d[o].length === 5, gn = GNAME[gid] || "a game";
      if (both && (d.done[o] || 0) > at) continue;
      let m = 0; if (both) (d[u] || []).forEach((v, n) => { if (v === d[o][n]) m++; });
      out.push({ to: o, key: "game:" + gid + ":" + k + ":" + u, at, title: both ? "Results are in: " + m + " of 5 match" : name(u) + " played " + gn,
        body: both ? name(u) + " finished " + gn + ". See each other's picks." : "Play your 5 and you'll both see each other's picks." });
    }
  }
  return out;
}

/* ---------- main ---------- */
/* ---------- weekly backups ----------
   Every 7 days, copy every document of the space into backups/{cid}_{date}/docs.
   Nothing in the app can read or change backups (no security rule allows it), only this job and restore.js.
   The last 8 weekly copies are kept. Hourly safety snapshots (extra/hist-*) are left out: the backup already holds everything they hold. */
const BACKUP_EVERY = 7 * 864e5, BACKUP_KEEP = 8;
async function allDocs(ref, out) {
  for (const col of await ref.listCollections()) {
    for (const d of await col.listDocuments()) {
      if (/\/extra\/hist-/.test(d.path)) continue;
      const s = await d.get(); if (s.exists) out.push([d.path, s.data()]);
      await allDocs(d, out);
    }
  }
  return out;
}
async function backupCouple(db, cid, now) {
  const metaRef = db.doc(`backups/${cid}`), meta = (await metaRef.get()).data() || {};
  if (meta.lastAt && now - meta.lastAt < BACKUP_EVERY) return null;
  const root = db.doc(`couples/${cid}`), top = await root.get();
  const docs = await allDocs(root, top.exists ? [[root.path, top.data()]] : []);
  const date = new Date(now).toISOString().slice(0, 10), id = `${cid}_${date}`, ref = db.doc(`backups/${id}`);
  let bw = db.batch(), n = 0, bytes = 0;
  for (const [path, data] of docs) {
    bw.set(ref.collection("docs").doc(path.replace(/\//g, "|")), { path, data });
    bytes += JSON.stringify(data).length;
    if (++n % 400 === 0) { await bw.commit(); bw = db.batch(); }
  }
  await bw.commit();
  await ref.set({ cid, at: now, date, docs: docs.length, bytes, complete: true });
  const old = (await db.collection("backups").where("cid", "==", cid).get()).docs.filter(d => d.id !== cid).sort((a, b) => b.data().at - a.data().at).slice(BACKUP_KEEP);
  for (const d of old) await db.recursiveDelete(d.ref);
  await metaRef.set({ lastAt: now, lastId: id, lastDocs: docs.length });
  console.log("backup saved", id, docs.length, "documents");
  return { id, docs: docs.length };
}

/* ---------- health: one push to Joel if a pass fails (at most once a day), and a short "all good" every Sunday evening ---------- */
const HEALTH = { fails: 0, lastErr: "" };
function ownerOf(members, people) { return members.find(u => /^joel/i.test((people[u] || {}).name || "")) || members[0]; }
async function pushTo(db, uid, n) {
  const userRef = db.doc(`users/${uid}`), user = (await userRef.get()).data() || {};
  const logRef = db.doc(`users/${uid}/private/notifyLog`), log = ((await logRef.get()).data() || {}).sent || {};
  if (log[n.key]) return false;
  for (const [id, sub] of Object.entries(user.push || {})) {
    try { await webpush.sendNotification(sub, JSON.stringify({ title: n.title, body: n.body, tag: n.key, url: APP_URL })); }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await userRef.update({ ["push." + id]: FieldValue.delete() }); }
  }
  log[n.key] = Date.now(); await logRef.set({ sent: log }, { merge: true });
  return true;
}
async function healthCheck(db, pushOn, now) {
  if (!pushOn) return;
  const couples = await db.collection("couples").get();
  for (const c of couples.docs) {
    const members = c.data().members || [], people = {};
    for (const u of members) { const s = await db.doc(`couples/${c.id}/people/${u}`).get(); if (s.exists) people[u] = s.data(); }
    const uid = ownerOf(members, people); if (!uid) continue;
    const tz = validTz((people[uid] || {}).tz) ? people[uid].tz : "America/Chicago", p = parts(now, tz);
    await db.doc("system/health").set({ lastPassAt: now, fails: HEALTH.fails, lastErr: HEALTH.lastErr }, { merge: true });
    if (HEALTH.fails >= 2) await pushTo(db, uid, { key: "sys-down:" + p.key, title: "⚠️ Our Days needs a fix", body: "Reminders hit a problem: " + HEALTH.lastErr.slice(0, 90) + ". Tell Claude." });
    if (dow(p.key) === 0 && p.min >= 19 * 60) {
      const b = (await db.doc(`backups/${c.id}`).get()).data() || {};
      await pushTo(db, uid, { key: "sys-ok:" + p.key, title: "✅ Our Days weekly check", body: "Reminders and calendars are running." + (b.lastAt ? " Latest backup: " + new Date(b.lastAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: tz }) + ", " + b.lastDocs + " items." : "") });
    }
  }
}

/* ---------- 📡 opportunity radar: real listings from Grants.gov, fit-scored by our AI gateway, weekly or on request ---------- */
const AI_GW = "https://our-days-ai.joel-fiona.workers.dev", FB_KEY = "AIzaSyCJqHMrGnBZAL20RTocWxwrikAcsvav_Vg", APP_ORIGIN = "https://juniorspaniel11.github.io";
async function idTokenFor(uid) {
  const ct = await require("firebase-admin/auth").getAuth().createCustomToken(uid);
  const r = await (await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${FB_KEY}`, { method: "POST", headers: { "content-type": "application/json", referer: APP_ORIGIN + "/our-days/" }, body: JSON.stringify({ token: ct, returnSecureToken: true }) })).json();
  if (!r.idToken) throw new Error("sign-in for radar failed"); return r.idToken;
}
async function askAI(tok, cid, mode, context, msg) {
  const r = await fetch(AI_GW + "/ask", { method: "POST", headers: { origin: APP_ORIGIN, "content-type": "application/json", authorization: "Bearer " + tok }, body: JSON.stringify({ cid, mode, context: JSON.stringify(context), messages: [{ role: "user", content: msg }] }) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error || "ai " + r.status);
  return JSON.parse((String(j.text).match(/[\[{][\s\S]*[\]}]/) || ["null"])[0]);
}
const gDate = s => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(s || ""); return m ? `${m[3]}-${m[1]}-${m[2]}` : ""; };
async function grantsSearch(kw) {
  const r = await fetch("https://api.grants.gov/v1/api/search2", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keyword: kw, oppStatuses: "forecasted|posted", rows: 15 }) });
  const j = await r.json(); return ((j.data && j.data.oppHits) || []);
}
async function grantsDesc(id) {
  try { const r = await fetch("https://api.grants.gov/v1/api/fetchOpportunity", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opportunityId: Number(id) }) });
    const s = ((await r.json()).data || {}).synopsis || {}; return (String(s.synopsisDesc || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 500) + " | Eligibility: " + String(s.applicantEligibilityDesc || "").replace(/\s+/g, " ").slice(0, 200)); } catch (e) { return ""; }
}
/* ---------- life radar sources (free, keyless, verified in server/apitest.js) ---------- */
const hid = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); };
const clean = s => String(s || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
async function himalayas(q, worldwide) {
  q = String(q).replace(/\b(remote|virtual|online|work from home)\b/gi, " ").replace(/\s+/g, " ").trim();
  try { const get = async ww => (await (await fetch("https://himalayas.app/jobs/api/search?q=" + encodeURIComponent(q) + (ww ? "&worldwide=true" : ""), { headers: { "user-agent": "our-days-radar" } })).json()).jobs || [];
    let jobs = await get(worldwide); if (worldwide && jobs.length < 3) jobs = jobs.concat(await get(false));
    const j = { jobs }; return (j.jobs || []).slice(0, 12).map(x => { const url = x.applicationLink || x.guid || ("https://himalayas.app/companies/" + x.companySlug + "/jobs");
      return { id: "hm" + hid(url), title: String(x.title || "").slice(0, 120), agency: x.companyName || "", url, close: x.expiryDate ? new Date(x.expiryDate * (x.expiryDate < 1e12 ? 1000 : 1)).toISOString().slice(0, 10) : "",
        desc: clean(x.excerpt).slice(0, 300) + " | Where: " + ((x.locationRestrictions || []).join(", ") || "anywhere") + (x.minSalary ? " | Pay: " + x.minSalary + "-" + (x.maxSalary || "") + " " + (x.currency || "") : ""), src: "Himalayas" }; }); } catch (e) { return []; }
}
async function devpost() {
  const out = []; for (const pg of [1, 2, 3]) { try { const j = await (await fetch("https://devpost.com/api/hackathons?status[]=upcoming&status[]=open&page=" + pg, { headers: { "user-agent": "our-days-radar" } })).json();
    for (const x of j.hackathons || []) out.push({ id: "dp" + x.id, title: String(x.title || "").slice(0, 120), agency: "Devpost · " + ((x.displayed_location || {}).location || ""), url: x.url, close: "",
      desc: "Where: " + ((x.displayed_location || {}).location || "") + " | Dates: " + (x.submission_period_dates || "") + " | Themes: " + (x.themes || []).map(t => t.name).join(", ") + " | Prize: " + clean(x.prize_amount) + " | " + (x.time_left_to_submission || ""), src: "Devpost", when: x.submission_period_dates || "" }); } catch (e) {} }
  return out;
}
const LANES = { fund: "💰 Funding", job: "💼 Career", family: "👨‍👩‍👧 Family", challenge: "🏆 Challenge" };
async function scoreKeep(tok, cid, lane, about, cand) {
  if (!cand.length) return [];
  cand = cand.slice(0, 16);
  let scored = await askAI(tok, cid, "radar", { lane, about, items: cand.map(c => ({ id: c.id, title: c.title, org: c.agency, deadline: c.close || "none listed", description: c.desc })) }, "Score these.");
  if (scored && !Array.isArray(scored)) scored = Object.values(scored).find(Array.isArray) || [];
  return (Array.isArray(scored) ? scored : []).filter(s => s && +s.score >= 4).sort((a, b) => b.score - a.score).slice(0, lane === "fund" ? 6 : 4);
}
async function radarCouple(db, cid, members, people, now) {
  const ref = db.doc(`couples/${cid}/us/radar`), R = (await ref.get()).data() || {};
  const due = !R.lastRun || now - R.lastRun > 7 * 864e5 || (R.request && R.request > R.lastRun);
  if (!due) return;
  await ref.set({ lastRun: now }, { merge: true });
  const today = new Date(now).toISOString().slice(0, 10), have = R.items || {}, add = {}, fresh = {};
  const take = (lane, forU, cand, keep, extra) => { for (const s of keep) { const c = cand.find(x => x.id === String(s.id)); if (!c) continue;
      add[c.id] = Object.assign({ for: forU, lane, title: c.title, agency: c.agency, num: c.num || "", close: c.close || "", url: c.url, why: String(s.why || "").slice(0, 200), score: +s.score, at: now, src: c.src }, extra || {}); fresh[forU] = (fresh[forU] || 0) + 1; }
    for (const c of cand) if (!add[c.id]) add[c.id] = { for: forU, skip: true, at: now }; };
  let tok0 = null;
  for (const u of members) {
    const prof = (people[u] || {}).radar || {}; if (!prof.about) continue;
    try {
      const tok = await idTokenFor(u); tok0 = tok0 || tok;
      /* funding: Grants.gov */
      let kw = Array.isArray(prof.kw) && prof.kw.length ? prof.kw : await askAI(tok, cid, "kw", { lane: "fund", about: prof.about }, "Give me search phrases.");
      kw = (kw || []).map(String).slice(0, 6);
      if (!(prof.kw || []).length && kw.length) await db.doc(`couples/${cid}/people/${u}`).set({ radar: { kw } }, { merge: true });
      const seen = new Map();
      for (const k of kw) for (const x of await grantsSearch(k)) { const close = gDate(x.closeDate); if (close && close < today) continue; if (!seen.has(String(x.id))) seen.set(String(x.id), { id: String(x.id), title: x.title, agency: x.agency, num: x.number, close, url: "https://www.grants.gov/search-results-detail/" + x.id, src: "Grants.gov" }); }
      const fc = [...seen.values()].filter(x => !have[x.id]).slice(0, 16);
      for (const c of fc) c.desc = await grantsDesc(c.id);
      take("fund", u, fc, await scoreKeep(tok, cid, "fund", prof.about, fc));
      /* career: remote and US jobs, internships, postdoc-adjacent roles */
      const jobAbout = prof.about + (prof.career ? " | Career goals: " + prof.career : "");
      let jk = Array.isArray(prof.jkw) && prof.jkw.length ? prof.jkw : await askAI(tok, cid, "kw", { lane: "job", about: jobAbout }, "Give me job search phrases.");
      jk = (jk || []).map(String).slice(0, 4);
      if (!(prof.jkw || []).length && jk.length) await db.doc(`couples/${cid}/people/${u}`).set({ radar: { jkw: jk } }, { merge: true });
      const jm = new Map(); for (const k of jk) for (const x of await himalayas(k, false)) if (!have[x.id] && !add[x.id]) jm.set(x.id, x);
      const jc = [...jm.values()].slice(0, 16);
      take("job", u, jc, await scoreKeep(tok, cid, "job", jobAbout, jc));
    } catch (e) { console.warn("radar failed", e.message); }
  }
  if (tok0) {
    /* challenges: hackathons and competitions both of you could enter, scored against each of you */
    try { const dc = (await devpost()).filter(x => !have[x.id] && !add[x.id]).slice(0, 16), best = {};
      for (const u of members) { const prof = (people[u] || {}).radar || {}; if (!prof.about || !dc.length) continue;
        for (const k of await scoreKeep(tok0, cid, "challenge", prof.about, dc)) { const b = best[k.id]; best[k.id] = b ? { ...k, score: Math.max(b.score, +k.score), why: b.why, u: "us" } : { ...k, u }; } }
      const keep = Object.values(best).sort((a, b) => b.score - a.score).slice(0, 4);
      for (const k of keep) take("challenge", k.u, dc, [k]);
      for (const c of dc) if (!add[c.id]) add[c.id] = { for: "us", skip: true, at: now }; } catch (e) { console.warn("radar challenge", e.message); }
    /* family: remote jobs open worldwide for the people you're helping */
    for (const f of (R.family || []).slice(0, 4)) { if (!f || !f.about) continue;
      try { const fk = ((await askAI(tok0, cid, "kw", { lane: "family", about: f.about }, "Give me job search phrases.")) || []).map(String).slice(0, 3);
        const fm = new Map(); for (const k of fk) for (const x of await himalayas(k, true)) if (!have[x.id] && !add[x.id]) fm.set(x.id, x);
        const fc = [...fm.values()].slice(0, 16); take("family", "us", fc, await scoreKeep(tok0, cid, "family", f.about, fc), { fam: String(f.name || "").slice(0, 30) }); } catch (e) { console.warn("radar family", e.message); } }
  }
  if (Object.keys(add).length) await ref.set({ items: add }, { merge: true });
  for (const u of members) { const n = (fresh[u] || 0) + (fresh.us || 0); if (!n) continue;
    const list = Object.values(add).filter(x => !x.skip && (x.for === u || x.for === "us"));
    await pushTo(db, u, { key: "radar:" + cid + ":" + today, title: "📡 " + n + (n === 1 ? " new opportunity" : " new opportunities"), body: list.map(x => (LANES[x.lane] || "").split(" ")[0] + " " + x.title).slice(0, 2).join(" · "), url: APP_URL + "#projects" }).catch(() => {}); }
  console.log("radar kept", JSON.stringify(fresh));
}

async function main() {
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || "{}");
  if (!sa.project_id) throw new Error("FIREBASE_SERVICE_ACCOUNT secret is missing");
  initializeApp({ credential: cert(sa) });
  const db = getFirestore();
  const pushOn = !!process.env.VAPID_PRIVATE_KEY;
  if (pushOn) webpush.setVapidDetails(APP_URL, VAPID_PUBLIC, process.env.VAPID_PRIVATE_KEY);
  /* stay alive and check every few minutes, so notifications arrive within minutes even though GitHub starts this job about hourly */
  const loopMin = +process.env.LOOP_MIN || 0, endAt = Date.now() + loopMin * 60000, every = 3 * 60000;
  for (;;) {
    try { await runOnce(db, pushOn); HEALTH.fails = 0; } catch (e) { console.error("pass failed", e); HEALTH.fails++; HEALTH.lastErr = String(e.message || e); }
    try { await healthCheck(db, pushOn, Date.now()); } catch (e) { console.warn("health", e.message); }
    if (Date.now() + every > endAt) break;
    await new Promise(r => setTimeout(r, every));
  }
}
async function runOnce(db, pushOn) {
  const now = Date.now();
  const couples = await db.collection("couples").get();
  let sent = 0;
  for (const c of couples.docs) {
    const cid = c.id, members = c.data().members || [];
    try { await backupCouple(db, cid, now); } catch (e) { console.warn("backup failed", e.message); HEALTH.lastErr = "backup: " + e.message; }
    try { const ppl = {}; for (const u of members) { const s = await db.doc(`couples/${cid}/people/${u}`).get(); if (s.exists) ppl[u] = s.data(); } await radarCouple(db, cid, members, ppl, now); } catch (e) { console.warn("radar", e.message); }
    const sharedSnap = await db.doc(`couples/${cid}/shared/main`).get();
    const shared = sharedSnap.exists ? sharedSnap.data() : {};
    const people = {};
    for (const uid of members) { const s = await db.doc(`couples/${cid}/people/${uid}`).get(); if (s.exists) people[uid] = s.data(); }
    let social = [];
    try { social = await socialEvents(db, cid, members, people, now); } catch (e) { console.warn("us events", e.message); }
    let cyc = [];
    try { cyc = await cycleEvents(db, cid, members, people, now); } catch (e) { console.warn("cycle events", e.message); }
    try { cyc = cyc.concat(deadlineHeadsUps(members, people, now)); } catch (e) { console.warn("heads ups", e.message); }
    for (const uid of members) {
      const person = people[uid]; if (!person) continue;
      const tz = validTz(person.tz) ? person.tz : "America/Chicago";
      const partner = people[members.find(x => x !== uid)] || null;

      /* calendar */
      const calRef = db.doc(`couples/${cid}/people/${uid}/extra/calendar`);
      const calSnap = await calRef.get();
      let cal = calSnap.exists ? calSnap.data() : null;
      const urls = String((person.settings && person.settings.cal) || "").split(/[\s,]+/).filter(Boolean);
      const sig = hash(urls.join("|") + tz);
      if (!urls.length && cal && cal.events && cal.events.length) { await calRef.set({ events: [], errors: [], fetchedAt: now, sig }); cal = null; }
      else if (urls.length && (!cal || cal.sig !== sig || now - (cal.fetchedAt || 0) > CAL_REFRESH_MIN * 60000)) {
        const r = await fetchCalendar(urls, tz);
        cal = { events: r.events, errors: r.errors, fetchedAt: now, sig };
        await calRef.set(cal);
      }

      /* notifications */
      const userRef = db.doc(`users/${uid}`);
      const user = (await userRef.get()).data() || {};
      const subs = user.push || {};
      if (!pushOn || !Object.keys(subs).length) continue;
      const today = parts(now, tz).key;
      const days = {};
      for (const k of [addDays(today, -1), today, addDays(today, 1)]) { const s = await db.doc(`couples/${cid}/people/${uid}/days/${k}`).get(); if (s.exists) days[k] = s.data(); }
      const due = dueNotifications({ now, uid, person, partner, days, shared, cal });
      if (((person.settings && person.settings.notif) || {}).partner !== false) due.push(...social.filter(n => n.to === uid));
      due.push(...cyc.filter(n => n.to === uid));
      if (user.testPushAt && now - user.testPushAt < 60 * 60000) due.push({ key: "test:" + user.testPushAt, at: now, title: "Our Days", body: "Notifications are working on this device." });
      const logRef = db.doc(`users/${uid}/private/notifyLog`);
      const log = ((await logRef.get()).data() || {}).sent || {};
      const fresh = due.filter(n => !log[n.key]);
      for (const n of fresh) {
        for (const [id, sub] of Object.entries(subs)) {
          try { await webpush.sendNotification(sub, JSON.stringify({ title: n.title, body: n.body, tag: n.key, url: APP_URL })); sent++; }
          catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await userRef.update({ ["push." + id]: FieldValue.delete() }); else console.warn("push failed", e.statusCode || e.message); }
        }
        log[n.key] = now;
      }
      if (user.testPushAt) await userRef.update({ testPushAt: FieldValue.delete() });
      if (fresh.length) {
        for (const k of Object.keys(log)) if (now - log[k] > 4 * 864e5) delete log[k];
        await logRef.set({ sent: log });
      }
    }
  }
  console.log("done, notifications sent:", sent);
}

module.exports = { radarCouple, grantsSearch, gDate, himalayas, devpost, backupCouple, allDocs, healthCheck, socialEvents, cycleEvents, deadlineHeadsUps, cycCalc, cyclePubFor, dueNotifications, fetchCalendar, wallToMs, parts };
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
