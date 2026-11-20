/**
 * QuantRouter — Standalone BYO-Subscription AI Proxy & Model Pool Console UI (Port: 4003)
 */

export function renderQuantRouterHtml(): string {
  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#090A0E" />
  <title>QuantRouter — Universal BYO-Subscription AI Proxy</title>
  <style>
    :root { --bg:#090A0E; --panel:#111318; --elev:#161922; --bd:#1C1F26; --bds:#2A2F3D; --acc:#FF7A00; --txt:#F3F4F6; --mut:#9CA3AF; --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; }
    * { box-sizing:border-box; margin:0; padding:0; }
    html, body { min-height:100%; background:var(--bg); color:var(--txt); font-family:ui-sans-serif,system-ui,sans-serif; font-size:13px; line-height:1.5; }
    button, input, select { font-family:inherit; color:inherit; }
    .top { height:52px; padding:0 16px; background:var(--panel); border-bottom:1px solid var(--bd); display:flex; align-items:center; justify-content:space-between; }
    .brand { display:flex; align-items:center; gap:9px; font-weight:700; }
    .mark { width:28px; height:28px; border-radius:7px; background:linear-gradient(135deg,#FF7A00,#C45300); color:#090A0E; font-weight:800; display:grid; place-items:center; }
    .shell { max-width:1320px; margin:0 auto; padding:16px; display:grid; grid-template-columns:380px minmax(0,1fr); gap:16px; }
    @media (max-width:860px) { .shell { grid-template-columns:1fr; } }
    .card { background:var(--panel); border:1px solid var(--bd); border-radius:10px; overflow:hidden; }
    .head { padding:11px 14px; border-bottom:1px solid var(--bd); background:rgba(22,25,34,0.6); display:flex; align-items:center; justify-content:space-between; font-weight:700; }
    .body { padding:14px; display:flex; flex-direction:column; gap:10px; }
    .in, .sel { width:100%; height:34px; padding:0 10px; border-radius:7px; border:1px solid var(--bds); background:var(--bg); outline:none; }
    .btn { height:33px; padding:0 12px; border-radius:7px; border:1px solid var(--bds); background:var(--elev); font-weight:600; cursor:pointer; }
    .btn.pri { background:var(--acc); color:#090A0E; border-color:var(--acc); font-weight:700; }
    .badge { font-family:var(--mono); font-size:10px; padding:2px 7px; border-radius:4px; border:1px solid rgba(16,185,129,0.4); color:#34D399; background:rgba(16,185,129,0.12); }
    .mono { font-family:var(--mono); font-size:11px; color:var(--mut); white-space:pre-wrap; word-break:break-all; }
  </style>
</head>
<body data-app="quant-router">
  <header class="top">
    <div class="brand"><div class="mark">Q</div><span>QuantRouter BYO AI Proxy</span></div>
    <span class="badge" id="rt-badge">AES-256-GCM VAULT</span>
  </header>
  <main class="shell">
    <section class="card">
      <div class="head"><span>Add BYO Subscription Account</span></div>
      <div class="body">
        <input class="in" id="rt-owner" value="founder-1" placeholder="ownerId" />
        <select class="sel" id="rt-provider">
          <option value="gemini">Google Gemini (BYO Subscription / Key)</option>
          <option value="anthropic">Anthropic Claude (BYO)</option>
          <option value="openai">OpenAI (BYO)</option>
          <option value="deepseek">DeepSeek (BYO)</option>
          <option value="ollama">Local Ollama</option>
        </select>
        <input class="in" id="rt-secret" type="password" placeholder="API Key / OAuth Token (encrypted immediately, never echoed)" />
        <button class="btn pri" id="rt-add" type="button">Add Encrypted BYO Key</button>
      </div>
    </section>
    <section class="card">
      <div class="head"><span>Live Models &amp; Redacted Pool Health (Zero Leaked Secrets)</span></div>
      <div class="body"><pre class="mono" id="rt-out">Loading live QuantRouter pool...</pre></div>
    </section>
  </main>
  <script>
    (function () {
      async function req(u, o) {
        const r = await fetch(u, Object.assign({ headers: { 'content-type': 'application/json' } }, o || {}));
        return { status: r.status, data: await r.json().catch(() => ({})) };
      }
      async function load() {
        const m = await req('/v1/models');
        const p = await req('/v1/pool/status');
        document.getElementById('rt-badge').textContent = (m.data.data || []).length + ' models · ' + ((p.data.accounts || []).length) + ' BYO keys';
        document.getElementById('rt-out').textContent = JSON.stringify({ pool: p.data, models: m.data.data }, null, 2);
      }
      document.getElementById('rt-add').addEventListener('click', async () => {
        const secret = document.getElementById('rt-secret').value.trim();
        if (!secret) return;
        await req('/v1/pool/accounts', { method: 'POST', body: JSON.stringify({ ownerId: document.getElementById('rt-owner').value.trim(), provider: document.getElementById('rt-provider').value, secret }) });
        document.getElementById('rt-secret').value = '';
        load();
      });
      load();
    })();
  </script>
</body>
</html>`;
}
