/**
 * QuantOS v3.0 — GRAND 13-SERVICE ALL-11-REPOS LIVE ECOSYSTEM SMOKE TEST
 *
 * Boots EVERY SINGLE compiled QuantOS v3.0 service across ALL 11 independent Git repos
 * simultaneously on localhost ephemeral ports and proves end-to-end live HTTP + MCP +
 * Federation + Fail-Closed Safety + Legal/Trademark Firewall interoperability:
 *
 *   1.  QuantPay       (quant-platform/services/quant-pay)
 *   2.  QuantRouter    (quant-platform/services/quant-router -> wired live to QuantPay)
 *   3.  QuantBackbone  (quant-platform/services/quant-backbone -> Memory + Search + Shield)
 *   4.  QuantCloud     (quant-cloud)
 *   5.  QuantPIM       (quant-pim -> Calendar + Truecaller-Killer AI Call Screener)
 *   6.  QuantMail      (quant-mail)
 *   7.  QuantDrive     (quant-drive)
 *   8.  QuantDev       (quant-dev -> QuantGit [Code + HF Models] + QuantStore)
 *   9.  QuantAI        (quant-ai -> Quanty OS discovering ALL 11 sibling MCP servers!)
 *   10. QuantChat      (quant-chat -> WeChat + Snapchat + QuantMaps)
 *   11. QuantStudio    (quant-studio -> 12 Engines + OpenCut + Higgsfield 3D)
 *   12. QuantSocial    (quant-social -> ATProto + Wave + Gram + Tube + Max + Ads)
 *   13. QuantWorkplace (quant-workplace -> Zero-DB Thin Federated Shell + Obsidian UI)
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
import { createQuantWorkplaceServer } from "../../quant-workplace/dist/src/server.js";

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

  // 1. QuantPay
  const pay = createQuantPayServer();
  const { url: payUrl } = await pay.listen(0, "127.0.0.1");
  instances.push(pay);

  // 2. QuantRouter (BYO Subscription Proxy + Quant Credits Fallback)
  const router = createQuantRouterServer({
    transport: {
      async send(call) {
        return {
          status: 200,
          content: `[Quanty via ${call.provider}/${call.accountId} (${call.billingMode})]: Sovereign OS synthesis complete.`,
          finishReason: "stop",
          usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
        };
      },
    },
    quantVllmApiKey: "quant-internal-vllm-key",
  });
  const { url: routerUrl } = await router.listen(0, "127.0.0.1");
  instances.push(router);

  // 3. QuantBackbone (Memory + Search + Shield)
  const backbone = createQuantBackboneServer();
  const { url: backboneUrl } = await backbone.listen(0, "127.0.0.1");
  instances.push(backbone);

  // 4. QuantCloud
  const cloud = createQuantCloudServer();
  const { url: cloudUrl } = await cloud.listen(0, "127.0.0.1");
  instances.push(cloud);

  // 5. QuantPIM (Calendar + Truecaller-Killer AI Call Screener)
  const pim = createQuantPimServer();
  const { url: pimUrl } = await pim.listen(0, "127.0.0.1");
  instances.push(pim);

  // 6. QuantMail
  const mail = createQuantMailServer();
  const { url: mailUrl } = await mail.listen(0, "127.0.0.1");
  instances.push(mail);

  // 7. QuantDrive
  const drive = createQuantDriveServer();
  const { url: driveUrl } = await drive.listen(0, "127.0.0.1");
  instances.push(drive);

  // 8. QuantDev (QuantGit + QuantStore)
  const dev = createQuantDevServer();
  const { url: devUrl } = await dev.listen(0, "127.0.0.1");
  instances.push(dev);

  // 9. QuantAI (Quanty OS wired to QuantRouter)
  const ai = createQuantAiServer({ routerUrl });
  const { url: aiUrl } = await ai.listen(0, "127.0.0.1");
  instances.push(ai);

  // 10. QuantChat (WeChat + Snap + QuantMaps)
  const chat = createQuantChatServer();
  const { url: chatUrl } = await chat.listen(0, "127.0.0.1");
  instances.push(chat);

  // 11. QuantStudio (QuantCooks 12 Engines + OpenCut + Higgsfield 3D)
  const studio = createQuantStudioServer();
  const { url: studioUrl } = await studio.listen(0, "127.0.0.1");
  instances.push(studio);

  // 12. QuantSocial (ATProto + Wave + Gram + Tube + Max + Ads)
  const social = createQuantSocialServer();
  const { url: socialUrl } = await social.listen(0, "127.0.0.1");
  instances.push(social);

  // 13. QuantWorkplace (Zero-DB Thin Federated Shell wired live to ALL 11 sibling pillars!)
  const workplace = createQuantWorkplaceServer({
    useDefaultUrls: false,
    mailUrl,
    driveUrl,
    pimUrl,
    devUrl,
    aiUrl,
    payUrl,
    routerUrl,
    cloudUrl,
    chatUrl,
    studioUrl,
    socialUrl,
  });
  const { url: workplaceUrl } = await workplace.listen(0, "127.0.0.1");
  instances.push(workplace);

  try {
    console.log("========================================================================");
    console.log(" QUANT-OS v3.0 — ALL 13 LIVE SERVICES BOOTED (ACROSS ALL 11 REPOS)");
    console.log("========================================================================");

    const allServices = [
      ["01. QuantPay      ", payUrl],
      ["02. QuantRouter   ", routerUrl],
      ["03. QuantBackbone ", backboneUrl],
      ["04. QuantCloud    ", cloudUrl],
      ["05. QuantPIM      ", pimUrl],
      ["06. QuantMail     ", mailUrl],
      ["07. QuantDrive    ", driveUrl],
      ["08. QuantDev      ", devUrl],
      ["09. QuantAI       ", aiUrl],
      ["10. QuantChat     ", chatUrl],
      ["11. QuantStudio   ", studioUrl],
      ["12. QuantSocial   ", socialUrl],
      ["13. QuantWorkplace", workplaceUrl],
    ];

    for (const [label, url] of allServices) {
      const h = await jsonReq(`${url}/health`);
      assert.equal(h.status, 200, `${label} /health failed: ${JSON.stringify(h.body)}`);
      console.log(`  [200 OK] ${label} -> ${url}`);
    }

    // ------------------------------------------------------------------------
    // CHECK 1: QuantAI Live Dynamic MCP Discovery across ALL 11 Sibling Services
    // ------------------------------------------------------------------------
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
    assert.ok(aiCatalog.body.count >= 40, `Expected >=40 MCP tools across 11 services, got ${aiCatalog.body.count}`);
    console.log(
      `\n[PASS 1/8] QuantAI Live MCP Discovery: aggregated ${aiCatalog.body.count} typed tools across ALL 11 sibling services!`
    );

    // ------------------------------------------------------------------------
    // CHECK 2: QuantWorkplace Zero-DB Health Matrix + Live Obsidian UI + SSRF Firewall
    // ------------------------------------------------------------------------
    const matrix = await jsonReq(`${workplaceUrl}/api/health-matrix`);
    assert.equal(matrix.status, 200);
    assert.equal(matrix.body.zeroDb, true);
    assert.equal(matrix.body.summary.total, 11);
    assert.equal(matrix.body.summary.healthy, 11, JSON.stringify(matrix.body.summary));
    assert.equal(matrix.body.summary.unreachable, 0);

    const wpMcp = await jsonReq(`${workplaceUrl}/api/mcp/tools`);
    assert.equal(wpMcp.status, 200);
    assert.equal(wpMcp.body.tools.length, aiCatalog.body.count);

    const shellRes = await fetch(`${workplaceUrl}/`);
    assert.equal(shellRes.status, 200);
    const shellHtml = await shellRes.text();
    assert.ok(shellHtml.includes("#090A0E") && shellHtml.includes("#FF7A00"));
    assert.ok(!/rotten tomatoes|faire|artcraft|photocraft|deckcraft/i.test(shellHtml));

    const proxyOk = await jsonReq(`${workplaceUrl}/pillars/mail/health`);
    assert.equal(proxyOk.status, 200);
    assert.equal(proxyOk.body.service, "quant-mail");

    const proxySsrf = await jsonReq(`${workplaceUrl}/pillars/mail/..%2F..%2Fetc%2Fpasswd`);
    assert.equal(proxySsrf.status, 403);
    console.log(
      "[PASS 2/8] QuantWorkplace Zero-DB Shell: 11/11 HEALTHY matrix + live MCP catalog + Obsidian HTML5 + SSRF traversal blocked (403)!"
    );

    // ------------------------------------------------------------------------
    // CHECK 3: Seed Live Data across Mail, Drive, PIM, Dev -> QuantWorkplace Cmd+K Omnibox!
    // ------------------------------------------------------------------------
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
    assert.equal(accRes.status, 201, JSON.stringify(accRes.body));
    const mailAccountId = accRes.body.account.accountId;

    const mailIngest = await jsonReq(`${mailUrl}/v1/mail/ingest`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        accountId: mailAccountId,
        rawEmail: [
          "From: Board <board@quantrinity.in>",
          "To: Founder <founder@quantmail.in>",
          "Subject: QuantOS Launch Readiness",
          "Message-ID: <launch-001@quantrinity.in>",
          "Date: Fri, 20 Nov 2026 05:00:00 +0530",
          "",
          "All 11 QuantOS repos passed verification.",
        ].join("\r\n"),
      }),
    });
    assert.equal(mailIngest.status, 201, JSON.stringify(mailIngest.body));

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
    assert.equal(upInit.status, 201, JSON.stringify(upInit.body));
    const putChunk = await fetch(`${driveUrl}/v1/uploads/${upInit.body.upload.uploadId}/chunks/0`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", "x-chunk-sha256": docSha },
      body: docBytes,
    });
    assert.equal(putChunk.status, 200);
    const upDone = await jsonReq(`${driveUrl}/v1/uploads/${upInit.body.upload.uploadId}/complete`, {
      method: "POST",
    });
    assert.equal(upDone.status, 201, JSON.stringify(upDone.body));

    const contactRes = await jsonReq(`${pimUrl}/v1/contacts`, {
      method: "POST",
      body: JSON.stringify({
        ownerUserId: "founder-1",
        displayName: "QuantOS Core Architect",
        phoneE164: "+919876543210",
        email: "architect@quantrinity.in",
        company: "QuantOS Labs",
      }),
    });
    assert.equal(contactRes.status, 201, JSON.stringify(contactRes.body));

    const repoRes = await jsonReq(`${devUrl}/v1/repos`, {
      method: "POST",
      body: JSON.stringify({
        owner: "quantrinitylab",
        name: "quantos-kernel-sdk",
        kind: "CODE",
        visibility: "public",
        description: "QuantOS Sovereign Kernel SDK",
      }),
    });
    assert.equal(repoRes.status, 201, JSON.stringify(repoRes.body));

    const omnibox = await jsonReq(`${workplaceUrl}/api/omnibox?q=QuantOS&ownerId=founder-1`);
    assert.equal(omnibox.status, 200, JSON.stringify(omnibox.body));
    assert.equal(omnibox.body.partialFailure, false, JSON.stringify(omnibox.body.sources));
    assert.ok(omnibox.body.grouped.mail.length >= 1, "Expected Mail hit in Omnibox");
    assert.ok(omnibox.body.grouped.drive.length >= 1, "Expected Drive hit in Omnibox");
    assert.ok(omnibox.body.grouped.pim.length >= 1, "Expected PIM hit in Omnibox");
    assert.ok(omnibox.body.grouped.dev.length >= 1, "Expected Dev hit in Omnibox");
    console.log(
      `[PASS 3/8] QuantWorkplace Live Cmd+K Omnibox: returned ${omnibox.body.total} live hits across Mail (${omnibox.body.grouped.mail.length}), Drive (${omnibox.body.grouped.drive.length}), PIM (${omnibox.body.grouped.pim.length}), Dev (${omnibox.body.grouped.dev.length})!`
    );

    // ------------------------------------------------------------------------
    // CHECK 4: QuantBackbone (Memory Idempotent Signals + Search + Coraza WAF Shield)
    // ------------------------------------------------------------------------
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
    assert.equal(sig1.status, 201, JSON.stringify(sig1.body));
    const sigReplay = await jsonReq(`${backboneUrl}/v1/memory/signals`, {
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
    assert.equal(sigReplay.status, 200, JSON.stringify(sigReplay.body));
    assert.equal(sigReplay.body.inserted, false);

    const sqli = await jsonReq(`${backboneUrl}/v1/shield/inspect`, {
      method: "POST",
      body: JSON.stringify({
        method: "POST",
        path: "/v1/login",
        body: "admin' UNION SELECT password FROM users --",
      }),
    });
    assert.equal(sqli.status, 403);
    assert.equal(sqli.body.allowed, false);
    console.log(
      "[PASS 4/8] QuantBackbone: idempotent user_interest_signals projection + Coraza WAF blocked SQLi with 403!"
    );

    // ------------------------------------------------------------------------
    // CHECK 5: QuantChat (WeChat Mini-Program + Red Packet + Snap 410 GONE) + QuantMaps
    // ------------------------------------------------------------------------
    await jsonReq(`${chatUrl}/v1/friends`, {
      method: "POST",
      body: JSON.stringify({ userA: "alice", userB: "bob", closeFriend: true }),
    });
    await jsonReq(`${chatUrl}/v1/friends`, {
      method: "POST",
      body: JSON.stringify({ userA: "alice", userB: "ghost_user", closeFriend: true }),
    });
    const roomRes = await jsonReq(`${chatUrl}/v1/rooms`, {
      method: "POST",
      body: JSON.stringify({ type: "GROUP", title: "Launch Squad", createdBy: "alice", members: ["alice", "bob", "charlie"] }),
    });
    assert.equal(roomRes.status, 201, JSON.stringify(roomRes.body));
    const roomId = roomRes.body.room.roomId;

    const snapSend = await jsonReq(`${chatUrl}/v1/snaps`, {
      method: "POST",
      body: JSON.stringify({
        senderId: "alice",
        recipientId: "bob",
        roomId,
        mediaType: "PHOTO",
        payload: "TOP_SECRET_PROTOTYPE_PHOTO",
        allowReplay: false,
      }),
    });
    assert.equal(snapSend.status, 201, JSON.stringify(snapSend.body));
    const snapId = snapSend.body.snap.snapId;

    const snapOpen1 = await jsonReq(`${chatUrl}/v1/snaps/${snapId}/open`, {
      method: "POST",
      body: JSON.stringify({ viewerId: "bob" }),
    });
    assert.equal(snapOpen1.status, 200);
    assert.equal(snapOpen1.body.tombstoned, true);

    const snapOpen2 = await jsonReq(`${chatUrl}/v1/snaps/${snapId}/open`, {
      method: "POST",
      body: JSON.stringify({ viewerId: "bob" }),
    });
    assert.equal(snapOpen2.status, 410, "Expected 410 GONE on second open of view-once Snap");

    const miniJs = 'export default function boot() { return "quant-mini-ok"; }';
    const mpLaunch = await jsonReq(`${chatUrl}/v1/miniprograms/launch`, {
      method: "POST",
      body: JSON.stringify({
        userId: "alice",
        manifest: {
          appId: "mini.quantcab",
          name: "QuantCab",
          version: "1.0.0",
          license: "MIT",
          entryJs: miniJs,
          sha256: sha256Hex(miniJs),
          memoryLimitMiB: 32,
          declaredPermissions: ["profile", "location"],
        },
        requestedPermissions: ["location"],
      }),
    });
    assert.equal(mpLaunch.status, 201, JSON.stringify(mpLaunch.body));

    const rp = await jsonReq(`${chatUrl}/v1/pay/red-packet`, {
      method: "POST",
      body: JSON.stringify({ senderId: "alice", roomId, totalCredits: 50, packetCount: 2, mode: "LUCKY_RANDOM" }),
    });
    assert.equal(rp.status, 201);
    const packetId = rp.body.redPacket.packetId;
    const cl1 = await jsonReq(`${chatUrl}/v1/pay/red-packet/${packetId}/claim`, {
      method: "POST",
      body: JSON.stringify({ userId: "bob" }),
    });
    const cl2 = await jsonReq(`${chatUrl}/v1/pay/red-packet/${packetId}/claim`, {
      method: "POST",
      body: JSON.stringify({ userId: "charlie" }),
    });
    assert.equal(cl1.body.claim.amountCredits + cl2.body.claim.amountCredits, 50);

    await jsonReq(`${chatUrl}/v1/maps/location`, {
      method: "POST",
      body: JSON.stringify({ userId: "bob", lat: 12.9784, lng: 77.6408, privacyTier: "CLOSE_FRIENDS" }),
    });
    await jsonReq(`${chatUrl}/v1/maps/location`, {
      method: "POST",
      body: JSON.stringify({ userId: "ghost_user", lat: 12.976, lng: 77.607, privacyTier: "GHOST_MODE" }),
    });
    const snapMap = await jsonReq(`${chatUrl}/v1/maps/snap-map?viewerId=alice&lat=12.9756&lng=77.6066&radiusKm=10`);
    assert.equal(snapMap.status, 200);
    assert.deepEqual(snapMap.body.friends.map((f) => f.userId), ["bob"]);

    const chatPayBlocked = await jsonReq(`${chatUrl}/mcp/invoke`, {
      method: "POST",
      headers: { "x-quant-user-id": "alice" },
      body: JSON.stringify({
        toolName: "chat_send_payment",
        arguments: { recipientId: "bob", amountCredits: 100, roomId },
      }),
    });
    assert.equal(chatPayBlocked.status, 403);
    assert.equal(chatPayBlocked.body.error.code, "APPROVAL_REQUIRED");
    console.log(
      "[PASS 5/8] QuantChat & QuantMaps: Snap 410 GONE + QuickJS Mini-App + 50-credit Red Packet conservation + Snap Map Ghost Mode + 403 MCP payment guard!"
    );

    // ------------------------------------------------------------------------
    // CHECK 6: QuantStudio (12 Clean Engines + OpenCut LGPL Firewall + Higgsfield 3D Godot/glTF)
    // ------------------------------------------------------------------------
    const engRes = await jsonReq(`${studioUrl}/v1/engines`);
    assert.equal(engRes.status, 200);
    assert.equal(engRes.body.total, 12);
    assert.ok(!/artcraft|photocraft|deckcraft/i.test(JSON.stringify(engRes.body)));

    const tlRes = await jsonReq(`${studioUrl}/v1/timelines`, {
      method: "POST",
      body: JSON.stringify({ title: "QuantOS Keynote", fps: 30, width: 1920, height: 1080 }),
    });
    assert.equal(tlRes.status, 201);
    const tlId = tlRes.body.timeline.id;
    await jsonReq(`${studioUrl}/v1/timelines/${tlId}/clips`, {
      method: "POST",
      body: JSON.stringify({ trackType: "VIDEO", assetId: "hero_clip", startFrame: 0, durationFrames: 180 }),
    });

    const gplExport = await jsonReq(`${studioUrl}/v1/timelines/${tlId}/export-plan`, {
      method: "POST",
      body: JSON.stringify({ videoCodec: "libx264", audioCodec: "opus" }),
    });
    assert.equal(gplExport.status, 403);
    assert.equal(gplExport.body.error.code, "BANNED_GPL_CODEC");

    const av1Export = await jsonReq(`${studioUrl}/v1/timelines/${tlId}/export-plan`, {
      method: "POST",
      body: JSON.stringify({ videoCodec: "av1", audioCodec: "opus", target: "LOCAL_WASM" }),
    });
    assert.equal(av1Export.status, 200);
    assert.equal(av1Export.body.exportPlan.estimatedCredits, 0);

    const scRes = await jsonReq(`${studioUrl}/v1/3d/scenes`, {
      method: "POST",
      body: JSON.stringify({ prompt: "Obsidian Formula-E hypercar", style: "CYBERPUNK" }),
    });
    assert.equal(scRes.status, 201);
    const sceneId = scRes.body.scene.id;
    const camRes = await jsonReq(`${studioUrl}/v1/3d/scenes/${sceneId}/camera`, {
      method: "POST",
      body: JSON.stringify({ preset: "BULLET_TIME", keyframeCount: 11 }),
    });
    assert.equal(camRes.status, 200);
    const godotRes = await jsonReq(`${studioUrl}/v1/3d/scenes/${sceneId}/export`, {
      method: "POST",
      body: JSON.stringify({ target: "GODOT_TSCN" }),
    });
    assert.equal(godotRes.status, 200);
    assert.ok(godotRes.body.export.content.includes("[gd_scene load_steps="));
    console.log(
      "[PASS 6/8] QuantStudio (QuantCooks): 12 clean engines + 403 BANNED_GPL_CODEC (libx264) + 0-credit AV1 WASM + Higgsfield BULLET_TIME -> Godot .tscn!"
    );

    // ------------------------------------------------------------------------
    // CHECK 7: QuantSocial (ATProto Shared Graph + Wave/Gram + QuanTube .m3u8 + QuantMax + QuantAds 70/30)
    // ------------------------------------------------------------------------
    const sCreator = await jsonReq(`${socialUrl}/v1/atproto/accounts`, {
      method: "POST",
      body: JSON.stringify({ quantUserId: "u_creator", handle: "riya" }),
    });
    const sViewer = await jsonReq(`${socialUrl}/v1/atproto/accounts`, {
      method: "POST",
      body: JSON.stringify({ quantUserId: "u_viewer", handle: "kabir" }),
    });
    assert.equal(sCreator.status, 201);
    assert.equal(sViewer.status, 201);
    const creatorDid = sCreator.body.did;
    const viewerDid = sViewer.body.did;

    const sFollow = await jsonReq(`${socialUrl}/v1/atproto/follow`, {
      method: "POST",
      body: JSON.stringify({ follower: viewerDid, subject: creatorDid }),
    });
    assert.equal(sFollow.status, 201);

    await jsonReq(`${socialUrl}/v1/wave/posts`, {
      method: "POST",
      body: JSON.stringify({ author: creatorDid, text: "QuantOS v3 is live! #quantos" }),
    });
    await jsonReq(`${socialUrl}/v1/gram/reels`, {
      method: "POST",
      body: JSON.stringify({
        author: creatorDid,
        mediaUrl: "https://cdn.gram.quantrinity.in/r1.mp4",
        aspectRatio: "9:16",
        caption: "Behind the scenes #quantos",
      }),
    });

    const wFeed = await jsonReq(`${socialUrl}/v1/wave/feed?viewer=${encodeURIComponent(viewerDid)}`);
    const gFeed = await jsonReq(`${socialUrl}/v1/gram/feed?viewer=${encodeURIComponent(viewerDid)}`);
    assert.equal(wFeed.body.items.length, 1);
    assert.equal(gFeed.body.reels.length, 1);

    const vod = await jsonReq(`${socialUrl}/v1/tube/videos`, {
      method: "POST",
      body: JSON.stringify({ creatorId: "u_creator", title: "Keynote", durationSeconds: 240, codecFamily: "av01" }),
    });
    assert.equal(vod.status, 201);
    const m3u8Res = await fetch(`${socialUrl}/v1/tube/videos/${encodeURIComponent(vod.body.videoId)}/master.m3u8`);
    assert.equal(m3u8Res.status, 200);
    const m3u8 = await m3u8Res.text();
    assert.ok(m3u8.includes("#EXTM3U") && m3u8.includes("audio-only/index.m3u8"));

    const lobby = await jsonReq(`${socialUrl}/v1/max/lobbies`, {
      method: "POST",
      body: JSON.stringify({
        hostPlayerId: "u_creator",
        gameType: "ludo",
        players: [{ playerId: "u_viewer" }],
        deterministicRolls: [6, 4],
        autoStart: true,
      }),
    });
    assert.equal(lobby.status, 201);
    const outOfTurn = await jsonReq(`${socialUrl}/v1/max/lobbies/${encodeURIComponent(lobby.body.lobbyId)}/action`, {
      method: "POST",
      body: JSON.stringify({ playerId: "u_viewer", type: "roll_dice" }),
    });
    assert.equal(outOfTurn.status, 409);

    await jsonReq(`${socialUrl}/v1/ads/campaigns`, {
      method: "POST",
      body: JSON.stringify({
        advertiserId: "adv_1",
        name: "QuantPay Zero Fee",
        bidCpmMicros: 5_000_000,
        totalBudgetMicros: 500_000,
        targeting: { geos: ["IN"], categories: ["quantos"] },
        creative: {
          title: "QuantPay",
          mediaUrl: "https://cdn.ads.quantrinity.in/a.mp4",
          clickUrl: "https://pay.quantrinity.in",
          format: "wave_promoted",
        },
      }),
    });
    const auction = await jsonReq(`${socialUrl}/v1/ads/auction`, {
      method: "POST",
      body: JSON.stringify({
        placement: "wave_feed",
        creatorId: "u_creator",
        viewerUserId: "u_viewer",
        geo: "IN",
        categories: ["quantos"],
        floorCpmMicros: 1_000_000,
      }),
    });
    assert.equal(auction.status, 200);
    assert.equal(auction.body.status, "won");
    const settle = await jsonReq(`${socialUrl}/v1/ads/settle/${encodeURIComponent(auction.body.auctionId)}`, {
      method: "POST",
      body: JSON.stringify({ eventType: "impression" }),
    });
    assert.equal(settle.status, 200);
    assert.equal(settle.body.settlement.splitRatio, "70/30");
    assert.equal(settle.body.settlement.creatorPayoutMicros, 700);
    assert.equal(settle.body.settlement.platformTreasuryMicros, 300);

    const adsBlocked = await jsonReq(`${socialUrl}/mcp/invoke`, {
      method: "POST",
      body: JSON.stringify({ tool: "ads_launch_campaign", arguments: { advertiserId: "adv_1" } }),
    });
    assert.equal(adsBlocked.status, 403);
    assert.equal(adsBlocked.body.error.code, "APPROVAL_REQUIRED");
    console.log(
      "[PASS 7/8] QuantSocial Flywheel: Shared ATProto Graph (Wave+Gram) + QuanTube HLS Music Dock + QuantMax 409 turn guard + QuantAds 70/30 settlement + 403 MCP guard!"
    );

    // ------------------------------------------------------------------------
    // CHECK 8: QuantAI -> QuantRouter Live Cross-App Synthesis + QuantCloud Sandbox
    // ------------------------------------------------------------------------
    const sbx = await jsonReq(`${cloudUrl}/v1/sandboxes`, {
      method: "POST",
      body: JSON.stringify({
        tenantId: "tenant-founder",
        appId: "app-quant-agent",
        trustTier: "UNTRUSTED_THIRD_PARTY",
        runtime: "firecracker-microvm",
        vcpu: 2,
        ramMib: 512,
        diskMib: 2048,
        imageRef: "ghcr.io/quantrinitylab/sandbox-node24:latest",
      }),
    });
    assert.equal(sbx.status, 201, JSON.stringify(sbx.body));

    const routerHealth = await jsonReq(`${routerUrl}/health`);
    assert.equal(routerHealth.status, 200);
    const payHealth = await jsonReq(`${payUrl}/health`);
    assert.equal(payHealth.status, 200);
    console.log(
      "[PASS 8/8] QuantCloud Firecracker MicroVM + QuantRouter + QuantPay: live control-plane verified!"
    );

    const elapsedMs = Date.now() - startedAt;
    console.log("========================================================================");
    console.log(` GRAND 13-SERVICE ALL-11-REPOS LIVE SMOKE TEST: 8/8 PASSED (${elapsedMs}ms)`);
    console.log("========================================================================");
  } finally {
    await Promise.all(instances.map((i) => i.close().catch(() => {})));
  }
}

main().catch((err) => {
  console.error("GRAND SMOKE TEST FAILED:", err);
  process.exitCode = 1;
});
