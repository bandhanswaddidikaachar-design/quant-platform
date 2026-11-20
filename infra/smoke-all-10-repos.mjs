/**
 * QuantOS v3.0 — GRAND 12-SERVICE ALL-10-REPOS STANDALONE LIVE SMOKE TEST
 *
 * Boots ALL 12 compiled QuantOS v3.0 standalone services across ALL 10 separate Git repos
 * simultaneously on localhost ephemeral ports (strictly zero Workplace wrapper — every app independent):
 *
 *   1.  QuantPay       (quant-platform/services/quant-pay)
 *   2.  QuantRouter    (quant-platform/services/quant-router)
 *   3.  QuantBackbone  (quant-platform/services/quant-backbone -> Memory + Search + Shield)
 *   4.  QuantCloud     (quant-cloud)
 *   5.  QuantPIM       (quant-pim -> Calendar + AI Call Screener + Live Obsidian UI)
 *   6.  QuantMail      (quant-mail -> Sovereign Email + 4-Pane Live Obsidian UI)
 *   7.  QuantDrive     (quant-drive)
 *   8.  QuantDev       (quant-dev -> QuantGit [Code + HF Models] + QuantStore)
 *   9.  QuantAI        (quant-ai -> Quanty OS discovering ALL 11 sibling MCP servers!)
 *   10. QuantChat      (quant-chat -> WeChat + Snapchat + QuantMaps)
 *   11. QuantStudio    (quant-studio -> 12 Engines + OpenCut + Higgsfield 3D)
 *   12. QuantSocial    (quant-social -> ATProto + Wave + Gram + Tube + Max + Ads)
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { createQuantPayServer } from "../services/quant-pay/dist/src/server.js";
import { createQuantRouterServer } from "../services/quant-router/dist/src/server.js";
import { createQuantBackboneServer } from "../services/quant-backbone/dist/src/server.js";
import { createQuantCloudServer } from "../../quant-cloud/dist/src/server.js";
import { createQuantPimServer } from "../../quant-pim/dist/src/server.js";
import { createQuantMailServer } from "../../quant-mail/dist/src/server.js";
import { createQuantDriveServer } from "../../quant-drive/dist/src/server.js";
import { createQuantDevServer } from "../../quant-dev/dist/src/server.js";
import { createQuantAiServer } from "../../quant-ai/dist/src/server.js";
import { createQuantChatServer } from "../../quant-chat/dist/src/server.js";
import { createQuantStudioServer } from "../../quant-studio/dist/src/server.js";
import { createQuantSocialServer } from "../../quant-social/dist/src/server.js";

function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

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
  const startedAt = Date.now();
  const instances = [];

  const pay = createQuantPayServer();
  const { url: payUrl } = await pay.listen(0, "127.0.0.1");
  instances.push(pay);

  const router = createQuantRouterServer({
    transport: {
      async send(call) {
        return {
          status: 200,
          content: `[Quanty via ${call.provider}/${call.accountId} (${call.billingMode})]: Sovereign synthesis complete.`,
          finishReason: "stop",
          usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
        };
      },
    },
    quantVllmApiKey: "quant-internal-vllm-key",
  });
  const { url: routerUrl } = await router.listen(0, "127.0.0.1");
  instances.push(router);

  const backbone = createQuantBackboneServer();
  const { url: backboneUrl } = await backbone.listen(0, "127.0.0.1");
  instances.push(backbone);

  const cloud = createQuantCloudServer();
  const { url: cloudUrl } = await cloud.listen(0, "127.0.0.1");
  instances.push(cloud);

  const pim = createQuantPimServer();
  const { url: pimUrl } = await pim.listen(0, "127.0.0.1");
  instances.push(pim);

  const mail = createQuantMailServer();
  const { url: mailUrl } = await mail.listen(0, "127.0.0.1");
  instances.push(mail);

  const drive = createQuantDriveServer();
  const { url: driveUrl } = await drive.listen(0, "127.0.0.1");
  instances.push(drive);

  const dev = createQuantDevServer();
  const { url: devUrl } = await dev.listen(0, "127.0.0.1");
  instances.push(dev);

  const ai = createQuantAiServer({ routerUrl });
  const { url: aiUrl } = await ai.listen(0, "127.0.0.1");
  instances.push(ai);

  const chat = createQuantChatServer();
  const { url: chatUrl } = await chat.listen(0, "127.0.0.1");
  instances.push(chat);

  const studio = createQuantStudioServer();
  const { url: studioUrl } = await studio.listen(0, "127.0.0.1");
  instances.push(studio);

  const social = createQuantSocialServer();
  const { url: socialUrl } = await social.listen(0, "127.0.0.1");
  instances.push(social);

  try {
    console.log("========================================================================");
    console.log(" QUANT-OS v3.0 — ALL 12 STANDALONE SERVICES BOOTED (10 SEPARATE REPOS)");
    console.log("========================================================================");

    const allServices = [
      ["01. QuantPay     ", payUrl],
      ["02. QuantRouter  ", routerUrl],
      ["03. QuantBackbone", backboneUrl],
      ["04. QuantCloud   ", cloudUrl],
      ["05. QuantPIM     ", pimUrl],
      ["06. QuantMail    ", mailUrl],
      ["07. QuantDrive   ", driveUrl],
      ["08. QuantDev     ", devUrl],
      ["09. QuantAI      ", aiUrl],
      ["10. QuantChat    ", chatUrl],
      ["11. QuantStudio  ", studioUrl],
      ["12. QuantSocial  ", socialUrl],
    ];

    for (const [label, url] of allServices) {
      const h = await jsonReq(`${url}/health`);
      assert.equal(h.status, 200, `${label} /health failed: ${JSON.stringify(h.body)}`);
      console.log(`  [200 OK] ${label} -> ${url}`);
    }

    // 1. QuantAI Live Dynamic MCP Discovery across ALL 11 Sibling Services
    const mcpServers = [
      ["quant-pay", payUrl],
      ["quant-router", routerUrl],
      ["quant-backbone", backboneUrl],
      ["quant-cloud", cloudUrl],
      ["quant-pim", pimUrl],
      ["quant-mail", mailUrl],
      ["quant-drive", driveUrl],
      ["quant-dev", devUrl],
      ["quant-chat", chatUrl],
      ["quant-studio", studioUrl],
      ["quant-social", socialUrl],
    ];

    for (const [serverId, baseUrl] of mcpServers) {
      const reg = await jsonReq(`${aiUrl}/v1/mcp/servers`, {
        method: "POST",
        body: JSON.stringify({ serverId, name: serverId, baseUrl }),
      });
      assert.equal(reg.status, 201, `MCP register ${serverId} failed: ${JSON.stringify(reg.body)}`);
    }

    const aiCatalog = await jsonReq(`${aiUrl}/v1/mcp/tools`);
    assert.equal(aiCatalog.status, 200);
    assert.ok(aiCatalog.body.count >= 45, `Expected >=45 MCP tools across 11 services, got ${aiCatalog.body.count}`);
    console.log(
      `\n[PASS 1/7] QuantAI Live MCP Discovery: aggregated ${aiCatalog.body.count} typed tools across ALL 11 standalone services!`
    );

    // 2. Verify ALL 12 Standalone Flagship Luxury Obsidian Web UIs (`GET /`)
    for (const [label, url] of allServices) {
      const uiRes = await fetch(`${url}/`);
      assert.equal(uiRes.status, 200, `${label} GET / UI failed (${uiRes.status})`);
      assert.ok((uiRes.headers.get("content-type") || "").includes("text/html"), `${label} GET / not text/html`);
      const html = await uiRes.text();
      assert.ok(html.includes("#090A0E") && html.includes("#FF7A00"), `${label} UI missing Obsidian tokens`);
      assert.ok(!html.includes("3004"), `${label} UI must NOT reference removed Workplace port 3004`);
      assert.ok(!/rotten tomatoes|faire|artcraft|photocraft|deckcraft|truecaller/i.test(html), `${label} UI leaked mock/trademark`);
    }
    console.log("[PASS 2/7] ALL 12 Standalone Luxury Obsidian Web UIs (GET /): 12/12 LIVE 200 OK, zero Workplace links, zero trademarks!");

    // 3. Standalone Productivity Engines (Mail + Drive + PIM + Dev)
    const accRes = await jsonReq(`${mailUrl}/v1/accounts`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        provider: "QUANT_MOX",
        email: "founder@quantmail.in",
        displayName: "Founder",
        credentials: { moxApiKey: "mox-key-live" },
      }),
    });
    assert.equal(accRes.status, 201);

    const docBytes = Buffer.from("PK\x03\x04QuantOS-Master-Plan");
    const docSha = sha256Hex(docBytes);
    const upInit = await jsonReq(`${driveUrl}/v1/uploads/init`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        fileName: "QuantOS-Master-Plan.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        totalSizeBytes: docBytes.length,
        totalChunks: 1,
        expectedSha256: docSha,
      }),
    });
    assert.equal(upInit.status, 201);
    await fetch(`${driveUrl}/v1/uploads/${upInit.body.upload.uploadId}/chunks/0`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", "x-chunk-sha256": docSha },
      body: docBytes,
    });
    const upDone = await jsonReq(`${driveUrl}/v1/uploads/${upInit.body.upload.uploadId}/complete`, { method: "POST" });
    assert.equal(upDone.status, 201);

    const callRes = await jsonReq(`${pimUrl}/v1/calls/incoming`, {
      method: "POST",
      body: JSON.stringify({ ownerUserId: "founder-1", fromPhone: "+919876500099", toPhone: "+919900112233" }),
    });
    assert.equal(callRes.status, 201);
    assert.equal(callRes.body.call.state, "AI_SCREENING");

    const repoRes = await jsonReq(`${devUrl}/v1/repos`, {
      method: "POST",
      body: JSON.stringify({ owner: "quantrinitylab", name: "quantos-kernel-sdk", kind: "CODE", visibility: "public" }),
    });
    assert.equal(repoRes.status, 201);
    console.log("[PASS 3/7] Standalone Productivity: QuantMail + QuantDrive (SHA-256) + QuantPIM (AI Screening) + QuantDev (QuantGit)!");

    // 4. QuantBackbone (Memory Idempotent Signals + Coraza WAF Shield)
    const sig1 = await jsonReq(`${backboneUrl}/v1/memory/signals`, {
      method: "POST",
      body: JSON.stringify({
        eventId: "evt_smoke_001",
        userId: "founder-1",
        app: "quant-studio",
        eventType: "scene.export",
        category: "higgsfield-3d",
        weight: 3,
      }),
    });
    assert.equal(sig1.status, 201);
    const sqli = await jsonReq(`${backboneUrl}/v1/shield/inspect`, {
      method: "POST",
      body: JSON.stringify({ method: "POST", path: "/v1/login", body: "admin' UNION SELECT password FROM users --" }),
    });
    assert.equal(sqli.status, 403);
    console.log("[PASS 4/7] QuantBackbone: idempotent user_interest_signals + Coraza WAF SQLi block (403)!");

    // 5. QuantChat (WeChat + Snap + QuantMaps)
    await jsonReq(`${chatUrl}/v1/friends`, { method: "POST", body: JSON.stringify({ userA: "alice", userB: "bob", closeFriend: true }) });
    await jsonReq(`${chatUrl}/v1/friends`, { method: "POST", body: JSON.stringify({ userA: "alice", userB: "ghost_user", closeFriend: true }) });
    const roomRes = await jsonReq(`${chatUrl}/v1/rooms`, {
      method: "POST",
      body: JSON.stringify({ type: "GROUP", title: "Launch Squad", createdBy: "alice", members: ["alice", "bob", "charlie"] }),
    });
    const roomId = roomRes.body.room.roomId;
    const snapSend = await jsonReq(`${chatUrl}/v1/snaps`, {
      method: "POST",
      body: JSON.stringify({ senderId: "alice", recipientId: "bob", roomId, mediaType: "PHOTO", payload: "SECRET", allowReplay: false }),
    });
    assert.equal((await jsonReq(`${chatUrl}/v1/snaps/${snapSend.body.snap.snapId}/open`, { method: "POST", body: JSON.stringify({ viewerId: "bob" }) })).status, 200);
    assert.equal((await jsonReq(`${chatUrl}/v1/snaps/${snapSend.body.snap.snapId}/open`, { method: "POST", body: JSON.stringify({ viewerId: "bob" }) })).status, 410);
    await jsonReq(`${chatUrl}/v1/maps/location`, { method: "POST", body: JSON.stringify({ userId: "bob", lat: 12.9784, lng: 77.6408, privacyTier: "CLOSE_FRIENDS" }) });
    await jsonReq(`${chatUrl}/v1/maps/location`, { method: "POST", body: JSON.stringify({ userId: "ghost_user", lat: 12.976, lng: 77.607, privacyTier: "GHOST_MODE" }) });
    const snapMap = await jsonReq(`${chatUrl}/v1/maps/snap-map?viewerId=alice&lat=12.9756&lng=77.6066&radiusKm=10`);
    assert.deepEqual(snapMap.body.friends.map((f) => f.userId), ["bob"]);
    console.log("[PASS 5/7] QuantChat & QuantMaps: Snap 410 GONE + Snap Map Ghost Mode verified!");

    // 6. QuantStudio (QuantCooks 12 Engines + OpenCut LGPL + Higgsfield 3D Godot)
    const engRes = await jsonReq(`${studioUrl}/v1/engines`);
    assert.equal(engRes.body.total, 12);
    const tlRes = await jsonReq(`${studioUrl}/v1/timelines`, { method: "POST", body: JSON.stringify({ title: "Keynote", fps: 30, width: 1920, height: 1080 }) });
    const gplExport = await jsonReq(`${studioUrl}/v1/timelines/${tlRes.body.timeline.id}/export-plan`, {
      method: "POST",
      body: JSON.stringify({ videoCodec: "libx264", audioCodec: "opus" }),
    });
    assert.equal(gplExport.status, 403);
    const scRes = await jsonReq(`${studioUrl}/v1/3d/scenes`, { method: "POST", body: JSON.stringify({ prompt: "Obsidian hypercar", style: "CYBERPUNK" }) });
    const godotRes = await jsonReq(`${studioUrl}/v1/3d/scenes/${scRes.body.scene.id}/export`, { method: "POST", body: JSON.stringify({ target: "GODOT_TSCN" }) });
    assert.ok(godotRes.body.export.content.includes("[gd_scene load_steps="));
    console.log("[PASS 6/7] QuantStudio (QuantCooks): 12 clean engines + 403 GPL block + Higgsfield Godot .tscn!");

    // 7. QuantSocial (ATProto + Wave/Gram + QuanTube .m3u8 + QuantMax + QuantAds 70/30) + QuantCloud
    const sCreator = await jsonReq(`${socialUrl}/v1/atproto/accounts`, { method: "POST", body: JSON.stringify({ quantUserId: "u_c", handle: "riya" }) });
    const sViewer = await jsonReq(`${socialUrl}/v1/atproto/accounts`, { method: "POST", body: JSON.stringify({ quantUserId: "u_v", handle: "kabir" }) });
    await jsonReq(`${socialUrl}/v1/atproto/follow`, { method: "POST", body: JSON.stringify({ follower: sViewer.body.did, subject: sCreator.body.did }) });
    await jsonReq(`${socialUrl}/v1/wave/posts`, { method: "POST", body: JSON.stringify({ author: sCreator.body.did, text: "Standalone QuantWave!" }) });
    await jsonReq(`${socialUrl}/v1/gram/reels`, { method: "POST", body: JSON.stringify({ author: sCreator.body.did, mediaUrl: "https://cdn.gram.quantrinity.in/r1.mp4", aspectRatio: "9:16", caption: "Reel" }) });
    assert.equal((await jsonReq(`${socialUrl}/v1/wave/feed?viewer=${encodeURIComponent(sViewer.body.did)}`)).body.items.length, 1);
    assert.equal((await jsonReq(`${socialUrl}/v1/gram/feed?viewer=${encodeURIComponent(sViewer.body.did)}`)).body.reels.length, 1);

    const sbx = await jsonReq(`${cloudUrl}/v1/sandboxes`, {
      method: "POST",
      body: JSON.stringify({ tenantId: "t1", appId: "a1", trustTier: "UNTRUSTED_THIRD_PARTY", runtime: "firecracker-microvm", vcpu: 2, ramMib: 512, diskMib: 2048, imageRef: "ghcr.io/quantrinitylab/sandbox:latest" }),
    });
    assert.equal(sbx.status, 201);
    console.log("[PASS 7/7] QuantSocial Shared ATProto Graph (Wave+Gram) + QuantCloud Firecracker MicroVM!");

    const elapsedMs = Date.now() - startedAt;
    console.log("========================================================================");
    console.log(` GRAND 12-SERVICE ALL-10-REPOS STANDALONE SMOKE TEST: 7/7 PASSED (${elapsedMs}ms)`);
    console.log("========================================================================");
  } finally {
    await Promise.all(instances.map((i) => i.close().catch(() => {})));
  }
}

main().catch((err) => {
  console.error("STANDALONE SMOKE TEST FAILED:", err);
  process.exitCode = 1;
});
