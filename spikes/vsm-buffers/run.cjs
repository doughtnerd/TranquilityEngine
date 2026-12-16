// Runs the spike (`spike.ts`) in headless Chromium on SwiftShader's WebGPU and prints its report.
// From the repository root: node spikes/vsm-buffers/run.cjs   (CHROME=/path/to/chrome to choose the browser)
const http = require("node:http");
const path = require("node:path");
const esbuild = require("esbuild");
const { chromium } = require("playwright");
const { launchArgs, chrome } = require("./browser.cjs");

(async () => {
  const built = await esbuild.build({ entryPoints: [path.join(__dirname, "spike.ts")], bundle: true, format: "esm", write: false, target: "es2022" });
  const script = built.outputFiles[0].text;
  const server = http
    .createServer((req, res) => {
      if (req.url === "/spike.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(script);
      res.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><body><script type="module" src="/spike.js"></script></body>');
    })
    .listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const browser = await chromium.launch({ headless: true, executablePath: chrome(), args: launchArgs });
  const page = await browser.newPage();
  page.on("console", (m) => console.error("[page]", m.type(), m.text()));
  page.on("pageerror", (e) => console.error("[pageerror]", e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.result !== undefined, null, { timeout: 40_000 }).catch(async (e) => console.log("step", await page.evaluate(() => window.step), e.message));
  console.log(JSON.stringify(await page.evaluate(() => window.result), null, 2));
  await browser.close();
  server.close();
})();
