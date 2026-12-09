/* Checks candidate real sources for the opportunity radar. */
(async () => {
  const q = async (kw) => { try { const r = await fetch("https://api.grants.gov/v1/api/search2", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keyword: kw, oppStatuses: "forecasted|posted", rows: 8 }) });
      const j = await r.json(); const h = (j.data && j.data.oppHits) || []; console.log(`\ngrants.gov "${kw}": ${r.status}, ${j.data ? j.data.hitCount : "?"} hits`); h.forEach(x => console.log(" -", x.closeDate || "no date", "|", x.agencyCode, "|", x.number, "|", (x.title || "").slice(0, 110))); } catch (e) { console.log(kw, "ERR", e.message) } };
  for (const kw of ["predoctoral fellowship cardiovascular", "Ruth L. Kirschstein F31", "induced pluripotent stem cell cardiomyocyte", "tissue engineering", "hospitality", "tourism research", "dissertation research grant"]) await q(kw);
  for (const [n, u] of [["NIH guide RSS", "https://grants.nih.gov/grants/guide/newsfeed/fundingopps.xml"], ["NSF funding RSS", "https://www.nsf.gov/rss/rss_www_funding_pgm_annc_inf.xml"]]) {
    try { const r = await fetch(u); const t = await r.text(); const items = (t.match(/<item>[\s\S]*?<\/item>/g) || []); console.log(`\n${n}: ${r.status}, ${items.length} items`); items.slice(0, 5).forEach(i => console.log(" -", ((i.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "").replace(/<!\[CDATA\[|\]\]>/g, "").slice(0, 110))); } catch (e) { console.log(n, "ERR", e.message) } }
})();
