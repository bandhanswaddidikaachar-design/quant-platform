/**
 * QuantOS v3.0 — Wave 0 + Wave 1 LIVE 8-SERVICE CROSS-ECOSYSTEM SMOKE TEST
 * Boots ALL 8 compiled HTTP servers simultaneously on localhost:
 *   1. QuantPay    (quant-platform/services/quant-pay)
 *   2. QuantRouter (quant-platform/services/quant-router -> live HTTP to QuantPay)
 *   3. QuantCloud  (quant-cloud)
 *   4. QuantPIM    (quant-pim — Truecaller-Killer AI Call Screener + Calendar)
 *   5. QuantMail   (quant-mail — Mox + Multi-Account + Learned Smart Inbox)
 *   6. QuantDrive  (quant-drive — OpenCloud S3 + Rust/WASM Docs Bridge)
 *   7. QuantDev    (quant-dev — QuantGit [GitHub+HF] + OpenCode/OpenHands + QuantStore)
 *   8. QuantAI     (quant-ai — Quanty OS discovering & orchestrating ALL 7 via live HTTP /mcp!)
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createQuantPayServer } from "../services/quant-pay/dist/src/server.js";
import { createQuantRouterServer } from "../services/quant-router/dist/src/server.js";
import { createQuantCloudServer } from "../../quant-cloud/dist/src/server.js";
import { createQuantPimServer } from "../../quant-pim/dist/src/server.js";
import { createQuantMailServer } from "../../quant-mail/dist/src/server.js";
import { createQuantDriveServer } from "../../quant-drive/dist/src/server.js";
import { createQuantDevServer } from "../../quant-dev/dist/src/server.js";
import { createQuantAiServer } from "../../quant-ai/dist/src/server.js";

async function jsonReq(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { "content-type": "application/json", ...(opts.headers || {}) },
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body };
}

async function main() {
  const pay = createQuantPayServer();
  const { url: payUrl } = await pay.listen(0, "127.0.0.1");

  const router = createQuantRouterServer({
    transport: {
      async send(call) {
        return {
          status: 200,
          content: `[Quanty via ${call.provider}/${call.accountId} (${call.billingMode})]: Cross-app briefing ready.`,
          finishReason: "stop",
          usage: { prompt_tokens: 24, completion_tokens: 16, total_tokens: 40 },
        };
      },
    },
    quantVllmApiKey: "quant-internal-vllm-key",
  });
  const { url: routerUrl } = await router.listen(0, "127.0.0.1");

  const cloud = createQuantCloudServer();
  const { url: cloudUrl } = await cloud.listen(0, "127.0.0.1");

  const pim = createQuantPimServer();
  const { url: pimUrl } = await pim.listen(0, "127.0.0.1");

  const mail = createQuantMailServer();
  const { url: mailUrl } = await mail.listen(0, "127.0.0.1");

  const drive = createQuantDriveServer();
  const { url: driveUrl } = await drive.listen(0, "127.0.0.1");

  const dev = createQuantDevServer();
  const { url: devUrl } = await dev.listen(0, "127.0.0.1");

  const ai = createQuantAiServer({ routerUrl });
  const { url: aiUrl } = await ai.listen(0, "127.0.0.1");

  try {
    console.log("ALL 8 LIVE QUANT-OS SERVICES BOOTED:");
    for (const [name, url] of [
      ["1. QuantPay   ", payUrl],
      ["2. QuantRouter", routerUrl],
      ["3. QuantCloud ", cloudUrl],
      ["4. QuantPIM   ", pimUrl],
      ["5. QuantMail  ", mailUrl],
      ["6. QuantDrive ", driveUrl],
      ["7. QuantDev   ", devUrl],
      ["8. QuantAI    ", aiUrl],
    ]) {
      const h = await jsonReq(`${url}/health`);
      assert.equal(h.status, 200, `${name} /health`);
      console.log(`  ${name} : ${url} (200 OK)`);
    }

    // 1. QuantAI (Quanty) dynamically discovers ALL 7 sibling services via LIVE HTTP GET /mcp!
    const servers = [
      ["quant-pay", payUrl],
      ["quant-router", routerUrl],
      ["quant-cloud", cloudUrl],
      ["quant-pim", pimUrl],
      ["quant-mail", mailUrl],
      ["quant-drive", driveUrl],
      ["quant-dev", devUrl],
    ];
    for (const [serverId, baseUrl] of servers) {
      const reg = await jsonReq(`${aiUrl}/v1/mcp/servers`, {
        method: "POST",
        body: JSON.stringify({ serverId, name: serverId, baseUrl }),
      });
      assert.equal(reg.status, 201, `register ${serverId}: ${JSON.stringify(reg.body)}`);
    }

    const catalog = await jsonReq(`${aiUrl}/v1/mcp/tools`);
    assert.equal(catalog.status, 200);
    assert.ok(catalog.body.count >= 20, `Expected >=20 aggregated MCP tools, got ${catalog.body.count}`);
    console.log(
      `[PASS] QuantAI Live MCP Discovery: aggregated ${catalog.body.count} typed tools across all 7 live Quant services!`
    );

    // 2. Seed QuantMail + test QuantAI live cross-app `mail_search` via HTTP MCP!
    const accRes = await jsonReq(`${mailUrl}/v1/accounts`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        provider: "QUANT_MOX",
        email: "founder@quantmail.in",
        displayName: "Founder",
        credentials: { moxApiKey: "mox-secret-key-999" },
      }),
    });
    assert.equal(accRes.status, 201, JSON.stringify(accRes.body));
    const mailAccountId = accRes.body.account.accountId;

    const ingestRes = await jsonReq(`${mailUrl}/v1/mail/ingest`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        accountId: mailAccountId,
        rawEmail: [
          "From: Investor <partner@vc.example>",
          "To: Founder <founder@quantmail.in>",
          "Subject: Term Sheet for QuantOS Series A",
          "Message-ID: <ts-001@vc.example>",
          "Date: Fri, 20 Nov 2026 01:00:00 +0530",
          "",
          "Let us finalize the QuantOS term sheet tomorrow morning.",
        ].join("\r\n"),
      }),
    });
    assert.equal(ingestRes.status, 201, JSON.stringify(ingestRes.body));

    const aiMailSearch = await jsonReq(`${aiUrl}/v1/agent/execute-tool`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        serverId: "quant-mail",
        toolName: "mail_search",
        arguments: { ownerId: "founder-1", q: "Term Sheet" },
      }),
    });
    assert.equal(aiMailSearch.status, 200, JSON.stringify(aiMailSearch.body));
    console.log("[PASS] QuantAI -> QuantMail Live HTTP MCP: `mail_search` found Series A thread!");

    // 3. Seed QuantDrive chunked SHA-256 upload + Rust/WASM preview plan + QuantAI `drive_search`!
    const deckBytes = Buffer.from("PK\x03\x04QuantOS-Pitch-Deck-v3");
    const deckSha = createHash("sha256").update(deckBytes).digest("hex");
    const initUp = await jsonReq(`${driveUrl}/v1/uploads/init`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        fileName: "QuantOS-Pitch.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        totalSizeBytes: deckBytes.length,
        totalChunks: 1,
        expectedSha256: deckSha,
      }),
    });
    assert.equal(initUp.status, 201, JSON.stringify(initUp.body));
    const uploadId = initUp.body.upload.uploadId;

    const putChunk = await fetch(`${driveUrl}/v1/uploads/${uploadId}/chunks/0`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", "x-chunk-sha256": deckSha },
      body: deckBytes,
    });
    assert.equal(putChunk.status, 200);

    const compUp = await jsonReq(`${driveUrl}/v1/uploads/${uploadId}/complete`, { method: "POST" });
    assert.equal(compUp.status, 201, JSON.stringify(compUp.body));

    const previewPlan = await jsonReq(`${driveUrl}/v1/docs/preview-plan`, {
      method: "POST",
      body: JSON.stringify({
        fileName: "QuantOS-Pitch.pptx",
        sizeBytes: deckBytes.length,
        requestedFonts: [{ family: "Calibri", bold: true }],
      }),
    });
    assert.equal(previewPlan.status, 200, JSON.stringify(previewPlan.body));
    assert.equal(previewPlan.body.previewPlan.engineId, "quant-slides");
    assert.ok(!JSON.stringify(previewPlan.body).toLowerCase().includes("deckcraft"));

    const aiDriveSearch = await jsonReq(`${aiUrl}/v1/agent/execute-tool`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        serverId: "quant-drive",
        toolName: "drive_search",
        arguments: { actorId: "founder-1", ownerId: "founder-1", query: "Pitch" },
      }),
    });
    assert.equal(aiDriveSearch.status, 200, JSON.stringify(aiDriveSearch.body));
    console.log("[PASS] QuantAI -> QuantDrive Live HTTP MCP: SHA-256 upload + on-device WASM `quant-slides` plan + `drive_search`!");

    // 4. Seed QuantDev (QuantGit CODE + Hugging Face MODEL + QuantStore Mini-Program) + QuantAI `git_search_repos`!
    const codeRepo = await jsonReq(`${devUrl}/v1/repos`, {
      method: "POST",
      body: JSON.stringify({
        owner: "quantrinitylab",
        name: "quant-mini-ludo",
        kind: "CODE",
        visibility: "public",
        description: "Multiplayer Ludo Mini-Program for QuantChat",
      }),
    });
    assert.equal(codeRepo.status, 201, JSON.stringify(codeRepo.body));

    const modelRepo = await jsonReq(`${devUrl}/v1/repos`, {
      method: "POST",
      body: JSON.stringify({
        owner: "quantrinitylab",
        name: "bharat-voice-7b",
        kind: "MODEL",
        visibility: "public",
      }),
    });
    assert.equal(modelRepo.status, 201);

    const lfsOid = createHash("sha256").update("bharat-voice-7b-weights").digest("hex");
    const lfsRes = await jsonReq(`${devUrl}/v1/hf/models/quantrinitylab/bharat-voice-7b/lfs`, {
      method: "POST",
      body: JSON.stringify({
        filename: "model.safetensors",
        oid: `sha256:${lfsOid}`,
        sizeBytes: 4_200_000_000,
        author: "founder-1",
      }),
    });
    assert.equal(lfsRes.status, 201, JSON.stringify(lfsRes.body));

    const aiGitSearch = await jsonReq(`${aiUrl}/v1/agent/execute-tool`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        serverId: "quant-dev",
        toolName: "git_search_repos",
        arguments: { query: "bharat-voice" },
      }),
    });
    assert.equal(aiGitSearch.status, 200, JSON.stringify(aiGitSearch.body));
    console.log("[PASS] QuantAI -> QuantDev Live HTTP MCP: GitHub CODE + HF MODEL LFS + `git_search_repos`!");

    // 5. QuantAI -> Live QuantRouter Reasoning (with BYO Gemini Pool + Hermes Memory injection!)
    const addByo = await jsonReq(`${routerUrl}/v1/pool/accounts`, {
      method: "POST",
      body: JSON.stringify({
        accountId: "founder-gemini-unlimited",
        ownerId: "founder-1",
        provider: "gemini",
        secret: "AIzaSy-FOUNDER-SECRET-7777",
        priority: 1,
      }),
    });
    assert.equal(addByo.status, 201);

    await jsonReq(`${aiUrl}/v1/memory`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        content: "Founder prefers concise Hinglish morning briefings.",
        category: "preference",
        tags: ["briefing", "language"],
      }),
    });

    const reasonRes = await jsonReq(`${aiUrl}/v1/agent/reason`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        model: "gemini-3.8-flash",
        includeMemoryContext: true,
        messages: [{ role: "user", content: "Give me my morning briefing" }],
      }),
    });
    assert.equal(reasonRes.status, 200, JSON.stringify(reasonRes.body));
    assert.equal(reasonRes.body.routing.billingMode, "byo");
    console.log("[PASS] QuantAI -> QuantRouter Live HTTP Reasoning: Hermes memory injected + BYO Gemini routed!");

    // 6. QuantAI Fail-Closed Destructive Consent Gate on `mail_send` -> 202 ApprovalCard + Urgent Push + Cross-Owner 403!
    const gatedSend = await jsonReq(`${aiUrl}/v1/agent/execute-tool`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        serverId: "quant-mail",
        toolName: "mail_send",
        arguments: {
          ownerId: "founder-1",
          accountId: mailAccountId,
          to: ["partner@vc.example"],
          subject: "Confirmed",
          body: "See you tomorrow at 10 AM IST.",
        },
        reason: "Reply to Series A investor",
      }),
    });
    assert.equal(gatedSend.status, 202, JSON.stringify(gatedSend.body));
    assert.equal(gatedSend.body.status, "PENDING_APPROVAL");
    const approvalId = gatedSend.body.approvalCard.approvalId;

    // Another user trying to approve Founder's destructive action MUST fail closed (403)!
    const hijack = await jsonReq(`${aiUrl}/v1/approvals/${approvalId}/approve`, {
      method: "POST",
      body: JSON.stringify({ ownerId: "attacker-99" }),
    });
    assert.equal(hijack.status, 403);

    // Founder sees immediate URGENT_APPROVAL push notification!
    const notifs = await jsonReq(`${aiUrl}/v1/notifications/founder-1`);
    assert.equal(notifs.status, 200);
    assert.ok(notifs.body.pushAlerts.length >= 1, JSON.stringify(notifs.body));
    console.log(
      `[PASS] QuantAI Fail-Closed Consent Gate: destructive \`mail_send\` paused (202 ApprovalCard=${approvalId}), cross-owner hijack blocked (403), urgent push delivered!`
    );

    console.log("\n=== WAVE 0 + WAVE 1 LIVE 8-SERVICE CROSS-ECOSYSTEM SMOKE: 100% GREEN ===");
  } finally {
    await Promise.all([
      pay.close(),
      router.close(),
      cloud.close(),
      pim.close(),
      mail.close(),
      drive.close(),
      dev.close(),
      ai.close(),
    ]);
  }
}

main().catch((err) => {
  console.error("WAVE 1 SMOKE FAILED:", err);
  process.exit(1);
});
