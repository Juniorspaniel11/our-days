/* Checks free public APIs the app wants to use from the browser: status, CORS header, and a sample field. */
const O = "https://juniorspaniel11.github.io";
const T = [
  ["wiki search", "https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=Inception%20film&srlimit=3&format=json&origin=*", j => j.query.search.map(x => x.title).join(" | ")],
  ["wiki summary", "https://en.wikipedia.org/api/rest_v1/page/summary/Inception", j => j.title + " · " + j.description + " · thumb: " + (j.thumbnail && j.thumbnail.source)],
  ["wiki summary Ghanaian film", "https://en.wikipedia.org/api/rest_v1/page/summary/Beasts_of_No_Nation_(film)", j => j.title + " · thumb: " + !!j.thumbnail],
];
(async () => { for (const [n, u, f] of T) { try { const r = await fetch(u, { headers: { origin: O, "user-agent": "OurDays/1.0 (private couple app)" } }); const j = await r.json(); console.log(n, r.status, "CORS:", r.headers.get("access-control-allow-origin"), "→", f(j)); } catch (e) { console.log(n, "ERR", e.message); } } })();
