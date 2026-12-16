// The browser the spike scripts launch: Playwright's Chromium with SwiftShader's WebGPU adapter (the container has no GPU).
const fs = require("node:fs");
const { chromium } = require("playwright");

const launchArgs = ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"];

/** CHROME, else Playwright's own Chromium, else the build this container ships. */
function chrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const own = chromium.executablePath();
  return fs.existsSync(own) ? own : "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
}

module.exports = { launchArgs, chrome };
