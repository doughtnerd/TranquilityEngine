# B22: can a GPUDevice or GPUTexture be posted to a worker?

A probe page for Edge 159 and WebView2. It tries `postMessage` (structured clone) and `postMessage(obj, [obj])`
(transfer) for a `GPUDevice`, `GPUTexture`, `GPUBuffer`, `GPUAdapter` and a canvas's current texture, and runs two
controls that must work (a transferred `OffscreenCanvas` drawn to by the worker's own device; an `ImageBitmap`).
Expected: every GPU row `threw`, the controls `arrived`, the last line `PASS: device and texture cannot be posted`.

Run it both ways (from the repository root; Node is not on PATH, see the proof ground rules):

    node tools/render-core-proof/probes/device-to-worker/serve.mjs              # http://localhost:4790/
    node tools/render-core-proof/probes/device-to-worker/serve.mjs --isolated   # same, with COOP/COEP

`PORT=4791` changes the port. Open the URL in Edge 159, then in WebView2 (any WebView2 host window pointed at it).
The page runs on load and takes a few seconds (each wait is limited to 5 s).

Copy for the build log, per browser and per mode: the verdict line, plus the JSON in the `<pre id="result">` (or the
`B22_RESULT` console line). It carries `userAgent`, `crossOriginIsolated`, the adapter info and one row per
object and method. Stop the server with Ctrl+C.
