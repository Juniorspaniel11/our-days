(async () => {
  const r = await fetch("https://api.grants.gov/v1/api/search2", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keyword: "Ruth L. Kirschstein F31", oppStatuses: "forecasted|posted", rows: 2 }) });
  const j = await r.json(); console.log("hit keys:", Object.keys(j.data.oppHits[0]).join(",")); console.log(JSON.stringify(j.data.oppHits[0]).slice(0, 600));
  const id = j.data.oppHits[0].id;
  const f = await fetch("https://api.grants.gov/v1/api/fetchOpportunity", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opportunityId: Number(id) }) });
  const fj = await f.json(); const sy = fj.data && fj.data.synopsis; console.log("fetch:", f.status, "synopsis keys:", sy ? Object.keys(sy).slice(0, 25).join(",") : JSON.stringify(fj).slice(0, 300));
  if (sy) console.log("desc:", String(sy.synopsisDesc || "").replace(/<[^>]+>/g, " ").slice(0, 300), "| award ceiling:", sy.awardCeiling, "| eligibility:", String(sy.applicantEligibilityDesc || "").slice(0, 150));
  const page = await fetch("https://www.grants.gov/search-results-detail/" + id); console.log("detail page:", page.status);
})();
