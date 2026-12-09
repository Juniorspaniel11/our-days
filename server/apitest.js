/* Checks free public APIs the app wants to use from the browser: status, CORS header, and a sample field. */
const O = "https://juniorspaniel11.github.io";
(async () => {
  for (const st of ["liberty", "bright", "positron", "dark", "fiord"]) {
    try { const r = await fetch("https://tiles.openfreemap.org/styles/" + st, { headers: { origin: O } }); const j = r.ok ? await r.json() : null;
      console.log("style", st, r.status, "CORS:", r.headers.get("access-control-allow-origin"), j ? "layers " + j.layers.length + " sources " + Object.keys(j.sources).join(",") + " glyphs " + (j.glyphs || "").slice(0, 60) : "");
      if (j && st === "liberty") { const src = Object.values(j.sources).find(s => s.url); if (src) { const t = await fetch(src.url, { headers: { origin: O } }); const tj = await t.json(); console.log("  tilejson", t.status, (tj.tiles || [])[0]); const tile = await fetch(tj.tiles[0].replace("{z}", "4").replace("{x}", "3").replace("{y}", "6"), { headers: { origin: O } }); console.log("  tile", tile.status, tile.headers.get("content-type"), tile.headers.get("access-control-allow-origin")); } }
    } catch (e) { console.log("style", st, "ERR", e.message); }
  }
})();
