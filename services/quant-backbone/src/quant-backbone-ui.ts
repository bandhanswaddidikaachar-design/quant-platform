/**
 * QuantBackbone (QuantMemory + QuantSearch + QuantShield) — Standalone Luxury Obsidian Console UI (Port: 4004)
 */

export function renderQuantBackboneHtml(): string {
  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#090A0E" />
  <title>QuantBackbone — QuantMemory, QuantSearch &amp; QuantShield WAF</title>
  <style>
    :root { --bg:#090A0E; --panel:#111318; --elev:#161922; --bd:#1C1F26; --bds:#2A2F3D; --acc:#FF7A00; --txt:#F3F4F6; --mut:#9CA3AF; --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; }
    * { box-sizing:border-box; margin:0; padding:0; }
    html, body { min-height:100%; background:var(--bg); color:var(--txt); font-family:ui-sans-serif,system-ui,sans-serif; font-size:13px; line-height:1.5; }
    button, input { font-family:inherit; color:inherit; }
    .top { height:52px; padding:0 16px; background:var(--panel); border-bottom:1px solid var(--bd); display:flex; align-items:center; justify-content:space-between; }
    .brand { display:flex; align-items:center; gap:9px; font-weight:700; }
    .mark { width:28px; height:28px; border-radius:7px; background:linear-gradient(135deg,#FF7A00,#C45300); color:#090A0E; font-weight:800; display:grid; place-items:center; }
    .shell { max-width:1320px; margin:0 auto; padding:16px; display:grid; grid-template-columns:380px minmax(0,1fr); gap:16px; }
    @media (max-width:860px) { .shell { grid-template-columns:1fr; } }
    .card { background:var(--panel); border:1px solid var(--bd); border-radius:10px; overflow:hidden; }
    .head { padding:11px 14px; border-bottom:1px solid var(--bd); background:rgba(22,25,34,0.6); display:flex; align-items:center; justify-content:space-between; font-weight:700; }
    .body { padding:14px; display:flex; flex-direction:column; gap:10px; }
    .in { width:100%; height:34px; padding:0 10px; border-radius:7px; border:1px solid var(--bds); background:var(--bg); outline:none; }
    .btn { height:33px; padding:0 12px; border-radius:7px; border:1px solid var(--bds); background:var(--elev); font-weight:600; cursor:pointer; }
    .btn.pri { background:var(--acc); color:#090A0E; border-color:var(--acc); font-weight:700; }
    .btn.red { background:rgba(239,68,68,0.16); border-color:rgba(239,68,68,0.5); color:#FCA5A5; }
    .badge { font-family:var(--mono); font-size:10px; padding:2px 7px; border-radius:4px; border:1px solid rgba(16,185,129,0.4); color:#34D399; background:rgba(16,185,129,0.12); }
    .mono { font-family:var(--mono); font-size:11px; color:var(--mut); white-space:pre-wrap; word-break:break-all; }
  </style>
</head>
<body data-app="quant-backbone">
  <header class="top">
    <div class="brand"><div class="mark">Q</div><span>QuantBackbone (Memory · Search · Shield)</span></div>
    <span class="badge">CORAZA WAF ACTIVE</span>
  </header>
  <main class="shell">
    <section class="card">
      <div class="head"><span>QuantShield WAF &amp; QuantMemory Tester</span></div>
      <div class="body">
        <input class="in" id="waf-payload" value="admin' UNION SELECT password FROM users --" />
        <button class="btn red" id="waf-btn" type="button">Inspect Payload via QuantShield (Expect 403)</button>
        <button class="btn pri" id="sig-btn" type="button">Project Idempotent Interest Signal</button>
      </div>
    </section>
    <section class="card">
      <div class="head"><span>Live Backbone Telemetry</span></div>
      <div class="body"><pre class="mono" id="bb-out">Loading live QuantBackbone status...</pre></div>
    </section>
  </main>
  <script>
    (function () {
      async function req(u, o) {
        const r = await fetch(u, Object.assign({ headers: { 'content-type': 'application/json' } }, o || {}));
        return { status: r.status, data: await r.json().catch(() => ({})) };
      }
      req('/health').then((h) => { document.getElementById('bb-out').textContent = JSON.stringify(h.data, null, 2); });
      document.getElementById('waf-btn').addEventListener('click', async () => {
        const r = await req('/v1/shield/inspect', { method: 'POST', body: JSON.stringify({ method: 'POST', path: '/v1/login', body: document.getElementById('waf-payload').value }) });
        document.getElementById('bb-out').textContent = 'HTTP ' + r.status + '\\n' + JSON.stringify(r.data, null, 2);
      });
      document.getElementById('sig-btn').addEventListener('click', async () => {
        const r = await req('/v1/memory/signals', { method: 'POST', body: JSON.stringify({ eventId: 'evt_ui_' + Date.now(), userId: 'founder-1', app: 'quant-studio', eventType: 'scene.export', category: '3d-cinema', weight: 2 }) });
        const prof = await req('/v1/memory/signals/founder-1');
        document.getElementById('bb-out').textContent = JSON.stringify({ projected: r.data, profile: prof.data }, null, 2);
      });
    })();
  </script>
</body>
</html>`;
}
