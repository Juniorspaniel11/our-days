const g = async u => (await fetch(u, { headers: { "user-agent": "our-days-radar-test" } })).json();
(async () => {
  const h = await g("https://himalayas.app/jobs/api/search?q=hotel%20revenue%20management&worldwide=true"); console.log("him keys:", Object.keys(h.jobs[0] || {}).join(","), "| n", h.jobs.length, "| total", h.totalCount);
  console.log("him sample:", JSON.stringify(h.jobs[0] || {}).replace(/"description":"[^"]*"/, "").slice(0, 700));
  for (const q of ["biomedical engineer", "hospitality", "customer support", "data analyst"]) { const x = await g("https://himalayas.app/jobs/api/search?q=" + encodeURIComponent(q) + "&worldwide=true"); console.log("him", q, x.jobs.length, (x.jobs || []).slice(0, 3).map(j => j.title.slice(0, 40)).join(" ; ")) }
  const r = await g("https://remotive.com/api/remote-jobs?search=data%20analyst"); console.log("remotive search n", r.jobs.length, r.jobs.slice(0, 3).map(j => j.title.slice(0, 40)).join(" ; "));
  const j = await g("https://jobicy.com/api/v2/remote-jobs?count=3&tag=data%20analyst"); console.log("jobicy", j.jobs.length, JSON.stringify(j.jobs[0] || {}).replace(/"jobDescription":"[^"]*"/, "").slice(0, 500));
  const d = await g("https://devpost.com/api/hackathons?status[]=upcoming&status[]=open&search=health"); console.log("devpost", d.hackathons.length, JSON.stringify(d.hackathons[0] || {}).slice(0, 600));
})();
