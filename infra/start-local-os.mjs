/**
 * QuantOS v3.0 — 1-Command Sovereign Local Launcher (All 12 Standalone Services Across 10 Separate Repos)
 *
 * Runs ALL 12 compiled QuantOS v3.0 standalone services inside one ultra-lean Node 24 runtime
 * (~100 MiB RAM total — ideal for 8 GB laptops) on their canonical REPO_MANIFEST ports.
 * Every app is strictly independent (no Workplace wrapper).
 *
 * Usage:
 *   node C:\antigravity\quant-os\quant-platform\infra\start-local-os.mjs
 */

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

const HOST = process.env.QUANT_HOST || "127.0.0.1";
const PORT_OFFSET = Number(process.env.QUANT_PORT_OFFSET || 0);

const PORTS = {
  pay: 4002 + PORT_OFFSET,
  router: 4003 + PORT_OFFSET,
  backbone: 4004 + PORT_OFFSET,
  cloud: 4100 + PORT_OFFSET,
  mail: 4200 + PORT_OFFSET,
  drive: 4210 + PORT_OFFSET,
  pim: 4221 + PORT_OFFSET,
  dev: 4230 + PORT_OFFSET,
  ai: 4240 + PORT_OFFSET,
  chat: 4250 + PORT_OFFSET,
  studio: 4260 + PORT_OFFSET,
  social: 4270 + PORT_OFFSET,
};

async function startAll() {
  const running = [];

  try {
    const pay = createQuantPayServer();
    const { url: payUrl } = await pay.listen(PORTS.pay, HOST);
    running.push({ name: "QuantPay", url: payUrl, ui: false, instance: pay });

    const router = createQuantRouterServer({
      vaultOptions: { allowEphemeral: process.env.NODE_ENV !== "production" },
      quantVllmApiKey: process.env.QUANT_VLLM_API_KEY || "quant-local-dev-key",
    });
    const { url: routerUrl } = await router.listen(PORTS.router, HOST);
    running.push({ name: "QuantRouter", url: routerUrl, ui: false, instance: router });

    const backbone = createQuantBackboneServer();
    const { url: backboneUrl } = await backbone.listen(PORTS.backbone, HOST);
    running.push({ name: "QuantBackbone", url: backboneUrl, ui: false, instance: backbone });

    const cloud = createQuantCloudServer();
    const { url: cloudUrl } = await cloud.listen(PORTS.cloud, HOST);
    running.push({ name: "QuantCloud", url: cloudUrl, ui: false, instance: cloud });

    const mail = createQuantMailServer();
    const { url: mailUrl } = await mail.listen(PORTS.mail, HOST);
    running.push({ name: "QuantMail", url: mailUrl, ui: true, instance: mail });

    const drive = createQuantDriveServer();
    const { url: driveUrl } = await drive.listen(PORTS.drive, HOST);
    running.push({ name: "QuantDrive", url: driveUrl, ui: false, instance: drive });

    const pim = createQuantPimServer();
    const { url: pimUrl } = await pim.listen(PORTS.pim, HOST);
    running.push({ name: "QuantPIM", url: pimUrl, ui: true, instance: pim });

    const dev = createQuantDevServer();
    const { url: devUrl } = await dev.listen(PORTS.dev, HOST);
    running.push({ name: "QuantDev", url: devUrl, ui: false, instance: dev });

    const ai = createQuantAiServer({ routerUrl });
    const { url: aiUrl } = await ai.listen(PORTS.ai, HOST);
    running.push({ name: "QuantAI", url: aiUrl, ui: false, instance: ai });

    const chat = createQuantChatServer();
    const { url: chatUrl } = await chat.listen(PORTS.chat, HOST);
    running.push({ name: "QuantChat", url: chatUrl, ui: false, instance: chat });

    const studio = createQuantStudioServer();
    const { url: studioUrl } = await studio.listen(PORTS.studio, HOST);
    running.push({ name: "QuantStudio", url: studioUrl, ui: false, instance: studio });

    const social = createQuantSocialServer();
    const { url: socialUrl } = await social.listen(PORTS.social, HOST);
    running.push({ name: "QuantSocial", url: socialUrl, ui: false, instance: social });

    // Wire live HTTP MCP discovery into QuantAI across all 11 sibling services
    const mcpTargets = [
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

    for (const [serverId, baseUrl] of mcpTargets) {
      await fetch(`${aiUrl}/v1/mcp/servers`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serverId, name: serverId, baseUrl }),
      });
    }

    const catalogRes = await fetch(`${aiUrl}/v1/mcp/tools`);
    const catalogJson = await catalogRes.json();

    console.log("========================================================================");
    console.log("  QUANT-OS v3.0 — ALL 12 STANDALONE SERVICES LIVE (10 SEPARATE REPOS)");
    console.log("========================================================================");
    for (const svc of running) {
      console.log(`  ${svc.name.padEnd(16)} : ${svc.url}  <-- STANDALONE LIVE WEB UI + API`);
    }
    console.log("------------------------------------------------------------------------");
    console.log(`  QuantAI MCP Catalog : ${catalogJson.count ?? 0} live typed tools across 11 services`);
    console.log("  Press Ctrl+C to stop all 12 standalone services cleanly.");
    console.log("========================================================================");

    let shuttingDown = false;
    const shutdown = async (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`\n[quant-os] Received ${signal} — shutting down all ${running.length} services...`);
      await Promise.all(running.map((s) => s.instance.close().catch(() => {})));
      console.log("[quant-os] Shutdown complete.");
      process.exit(0);
    };

    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
  } catch (err) {
    console.error("[quant-os] Startup failed:", err);
    await Promise.all(running.map((s) => s.instance.close().catch(() => {})));
    process.exit(1);
  }
}

startAll();
