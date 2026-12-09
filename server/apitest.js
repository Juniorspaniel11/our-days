/* checks free, keyless opportunity sources for the life-wide radar: status, item count, fields, one sample title */
const T = [
  ["remotive", "https://remotive.com/api/remote-jobs?search=biomedical&limit=5", j => j.jobs],
  ["remotive-hosp", "https://remotive.com/api/remote-jobs?search=hospitality&limit=5", j => j.jobs],
  ["jobicy", "https://jobicy.com/api/v2/remote-jobs?count=5&tag=hospitality", j => j.jobs],
  ["jobicy-geo", "https://jobicy.com/api/v2/remote-jobs?count=5&geo=anywhere", j => j.jobs],
  ["arbeitnow", "https://www.arbeitnow.com/api/job-board-api", j => j.data],
  ["himalayas", "https://himalayas.app/jobs/api?limit=5", j => j.jobs],
  ["himalayas-search", "https://himalayas.app/jobs/api/search?q=customer%20support&worldwide=true", j => j.jobs],
  ["remoteok", "https://remoteok.com/api", j => Array.isArray(j) ? j.slice(1) : null],
  ["devpost", "https://devpost.com/api/hackathons?status[]=upcoming&page=1", j => j.hackathons],
  ["usajobs-pub", "https://data.usajobs.gov/api/search?Keyword=biomedical", j => j],
  ["nsf-rss", "https://www.nsf.gov/rss/rss_www_funding_pgm_annc_inf.xml", null],
  ["grants-hosp", "https://api.grants.gov/v1/api/search2", null, { keyword: "tourism", oppStatuses: "forecasted|posted", rows: 5 }],
];
(async () => { for (const [n, u, pick, body] of T) { try {
  const r = await fetch(u, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { headers: { "user-agent": "our-days-radar-test" } });
  const t = await r.text(); let line = `${n}: ${r.status} cors=${r.headers.get("access-control-allow-origin")} len=${t.length}`;
  if (pick) { try { const a = pick(JSON.parse(t)) || []; line += ` items=${a.length}`; if (a[0]) line += ` keys=${Object.keys(a[0]).slice(0, 14).join(",")} | first=${String(a[0].title || a[0].position || a[0].name || "").slice(0, 70)}` } catch (e) { line += " notjson " + t.slice(0, 80).replace(/\s+/g, " ") } }
  else if (n === "grants-hosp") { const j = JSON.parse(t); line += " hits=" + j.data.hitCount + " | " + (j.data.oppHits || []).slice(0, 3).map(x => x.title.slice(0, 50)).join(" ; ") }
  else line += " items=" + (t.match(/<item>/g) || []).length;
  console.log(line) } catch (e) { console.log(n + ": ERR " + e.message) } } })();
