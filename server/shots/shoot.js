const { chromium } = require("playwright");
(async () => { const b = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  for (const mode of ["dark", "light"]) { const p = await b.newPage({ viewport: { width: 390, height: 420 } }); p.on("console", m => { if (m.type() === "error") console.log(mode, "console:", m.text().slice(0, 200)) });
    await p.goto("file://" + __dirname + "/map.html#" + mode);
    for (const st of ["globe", "fit", "3d"]) { await p.waitForFunction(s => window.__stage === s, st, { timeout: 30000 }).catch(() => console.log("timeout", st)); await p.screenshot({ path: __dirname + `/out-${mode}-${st}.png` }); console.log("shot", mode, st); }
    await p.close() } await b.close() })();
