/**
 * QuantOS v3.0 — Wave 0 Live Multi-Service End-to-End HTTP Verification
 * Boots REAL compiled servers for QuantPay, QuantRouter (wired over live HTTP to QuantPay!),
 * QuantCloud (Firecracker/E2B), and QuantPIM (Truecaller-Killer AI Call Screener)
 * on ephemeral localhost ports, executes live HTTP flows across all 4 services,
 * asserts every invariant, and shuts down cleanly.
 */
import assert from "node:assert/strict";
import { createQuantPayServer } from "../services/quant-pay/dist/src/server.js";
import { createQuantRouterServer } from "../services/quant-router/dist/src/server.js";
import { createQuantCloudServer } from "../../quant-cloud/dist/src/server.js";
import { createQuantPimServer } from "../../quant-pim/dist/src/server.js";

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
  // 1. Boot QuantPay on ephemeral localhost port
  const pay = createQuantPayServer();
  const { url: payUrl } = await pay.listen(0, "127.0.0.1");

  // 2. Boot QuantRouter wired over REAL HTTP to live QuantPay UsageGate!
  const httpUsageGate = {
    async reserve(input) {
      const r = await jsonReq(`${payUrl}/v1/usage/reserve`, {
        method: "POST",
        body: JSON.stringify({
          ownerId: input.ownerId,
          actionKey: input.actionKey,
          kind: "ai.inference",
          estimatedCredits: input.estimatedCredits,
        }),
      });
      if (r.status >= 400) {
        const err = new Error(r.body?.error?.message || "UsageGate reserve failed");
        err.statusCode = r.status;
        throw err;
      }
      return {
        reservationId: r.body.reservation.id,
        estimatedCredits: r.body.reservation.estimatedCost,
      };
    },
    async settle(input) {
      const r = await jsonReq(`${payUrl}/v1/usage/settle`, {
        method: "POST",
        body: JSON.stringify({
          reservationId: input.reservationId,
          actualCost: input.actualCredits,
        }),
      });
      assert.equal(r.status, 200);
    },
    async release(input) {
      await jsonReq(`${payUrl}/v1/usage/release`, {
        method: "POST",
        body: JSON.stringify({ reservationId: input.reservationId, reason: input.reason }),
      });
    },
  };

  let byoHits = 0;
  const routerTransport = {
    async send(call) {
      if (call.billingMode === "byo" && call.accountId === "gem-primary") {
        return { status: 429, retryAfterMs: 60_000, errorMessage: "Upstream rate limit" };
      }
      if (call.billingMode === "byo" && call.accountId === "gem-backup") {
        byoHits++;
        if (byoHits > 1) {
          return { status: 429, retryAfterMs: 60_000, errorMessage: "Backup exhausted" };
        }
      }
      return {
        status: 200,
        content: `Live QuantOS response via ${call.provider}/${call.accountId} (${call.billingMode})`,
        finishReason: "stop",
        usage: { prompt_tokens: 18, completion_tokens: 12, total_tokens: 30 },
      };
    },
  };

  const router = createQuantRouterServer({
    transport: routerTransport,
    usageGate: httpUsageGate,
    vaultOptions: { masterKey: "smoke-wave0-local-dev-vault-key-32b!" },
    quantVllmApiKey: "quant-internal-vllm-token",
  });
  const { url: routerUrl } = await router.listen(0, "127.0.0.1");

  // 3. Boot QuantCloud on ephemeral localhost port
  const cloud = createQuantCloudServer();
  const { url: cloudUrl } = await cloud.listen(0, "127.0.0.1");

  // 4. Boot QuantPIM (Truecaller-Killer AI Call Screener + Calendar) on ephemeral localhost port
  const pim = createQuantPimServer();
  const { url: pimUrl } = await pim.listen(0, "127.0.0.1");

  try {
    console.log("LIVE WAVE 0 SERVICES BOOTED:");
    console.log("  QuantPay   :", payUrl);
    console.log("  QuantRouter:", routerUrl);
    console.log("  QuantCloud :", cloudUrl);
    console.log("  QuantPIM   :", pimUrl);

    // --- PROOF 1: QuantPay Top-up + QuantStore 85/15 Atomic Split ---
    const topup = await jsonReq(`${payUrl}/v1/wallets/topup`, {
      method: "POST",
      body: JSON.stringify({
        ownerId: "founder-1",
        amount: 500,
        bucket: "PURCHASED",
        idempotencyKey: "smoke-topup-1",
      }),
    });
    assert.equal(topup.status, 200);
    assert.equal(topup.body.balance.total, 500);

    const purchase = await jsonReq(`${payUrl}/v1/marketplace/purchase`, {
      method: "POST",
      body: JSON.stringify({
        purchaseId: "smoke-order-1",
        buyerId: "founder-1",
        sellerId: "dev-creator-1",
        listingId: "mini-app-ludo-pro",
        priceCredits: 100,
        channel: "quantstore",
      }),
    });
    assert.equal(purchase.status, 200);
    assert.equal(purchase.body.creatorEarnings, 85);
    assert.equal(purchase.body.buyerBalance, 400);
    console.log("[PASS] QuantPay: Top-up (500) + QuantStore 85/15 atomic split verified (creator=85, buyer=400)");

    // --- PROOF 2: QuantRouter BYO Pool (Encrypted) -> 429 Failover -> Live HTTP QuantPay Credits Fallback ---
    const addAcc1 = await jsonReq(`${routerUrl}/v1/pool/accounts`, {
      method: "POST",
      body: JSON.stringify({
        accountId: "gem-primary",
        ownerId: "founder-1",
        provider: "gemini",
        secret: "AIzaSy-PRIMARY-SECRET-9999",
        priority: 1,
      }),
    });
    assert.equal(addAcc1.status, 201);
    assert.ok(!JSON.stringify(addAcc1.body).includes("PRIMARY-SECRET"));

    const addAcc2 = await jsonReq(`${routerUrl}/v1/pool/accounts`, {
      method: "POST",
      body: JSON.stringify({
        accountId: "gem-backup",
        ownerId: "founder-1",
        provider: "gemini",
        secret: "AIzaSy-BACKUP-SECRET-8888",
        priority: 2,
      }),
    });
    assert.equal(addAcc2.status, 201);

    // Call 1: Primary 429s -> Instant Failover to Backup BYO account (billingMode = byo)
    const chat1 = await jsonReq(`${routerUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "x-quant-owner-id": "founder-1" },
      body: JSON.stringify({
        model: "gemini-3.8-flash",
        messages: [{ role: "user", content: "Hello QuantOS" }],
      }),
    });
    assert.equal(chat1.status, 200);
    assert.equal(chat1.headers.get("x-quant-billing-mode"), "byo");
    assert.equal(chat1.headers.get("x-quant-account-id"), "gem-backup");
    assert.equal(chat1.headers.get("x-quant-failover-attempts"), "1");

    // Call 2: Both BYO accounts on cooldown -> Seamless live HTTP fallback to QuantPay Credits!
    const chat2 = await jsonReq(`${routerUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "x-quant-owner-id": "founder-1" },
      body: JSON.stringify({
        model: "gemini-3.8-flash",
        messages: [{ role: "user", content: "Fallback test" }],
      }),
    });
    assert.equal(chat2.status, 200);
    assert.equal(chat2.headers.get("x-quant-billing-mode"), "quant-credits");

    const walletAfter = await jsonReq(`${payUrl}/v1/wallets/founder-1`);
    assert.equal(walletAfter.status, 200);
    assert.ok(walletAfter.body.balance.total < 400, "QuantPay wallet should reflect settled fallback credits");
    console.log(
      `[PASS] QuantRouter <-> QuantPay: BYO 429 failover + live Quant Credits fallback verified (wallet remaining: ${walletAfter.body.balance.total})`
    );

    // --- PROOF 3: QuantCloud Firecracker Hardware Isolation + Crypto-Miner Auto-Quarantine ---
    const badDocker = await jsonReq(`${cloudUrl}/v1/sandboxes`, {
      method: "POST",
      body: JSON.stringify({
        tenantId: "public-user-7",
        appId: "demo-public-app",
        trustTier: "UNTRUSTED_PUBLIC",
        runtime: "shared-docker",
        vcpu: 1,
        ramMib: 256,
        diskMib: 1024,
        imageRef: "ghcr.io/quantrinitylab/sample:sha256-test",
      }),
    });
    assert.equal(badDocker.status, 403);

    const goodVm = await jsonReq(`${cloudUrl}/v1/sandboxes`, {
      method: "POST",
      body: JSON.stringify({
        tenantId: "public-user-7",
        appId: "demo-public-app",
        trustTier: "UNTRUSTED_PUBLIC",
        runtime: "firecracker-microvm",
        vcpu: 2,
        ramMib: 512,
        diskMib: 2048,
        imageRef: "ghcr.io/quantrinitylab/sample:sha256-test",
      }),
    });
    assert.equal(goodVm.status, 201);
    assert.equal(goodVm.body.sandbox.firecrackerConfig.machine_config.vcpu_count, 2);

    const quarantine = await jsonReq(
      `${cloudUrl}/v1/sandboxes/${goodVm.body.sandbox.id}/quarantine`,
      {
        method: "POST",
        body: JSON.stringify({
          anomaly: {
            type: "CRYPTO_MINER_SIGNATURE",
            cpuUtilizationPct: 99,
            signature: "xmrig stratum detected",
          },
        }),
      }
    );
    assert.equal(quarantine.status, 200);
    assert.equal(quarantine.body.sandbox.state, "QUARANTINED");
    console.log("[PASS] QuantCloud: Shared-Docker rejected (403) + Firecracker MicroVM booted (201) + Crypto-Miner auto-quarantined");

    // --- PROOF 4: QuantPIM Truecaller-Killer Live AI Call Screener + 1-Tap User Takeover ---
    const incoming = await jsonReq(`${pimUrl}/v1/calls/incoming`, {
      method: "POST",
      body: JSON.stringify({
        ownerUserId: "founder-1",
        userDisplayName: "Founder",
        fromPhone: "+919876543210",
        toPhone: "+919000011111",
      }),
    });
    assert.equal(incoming.status, 201);
    assert.equal(incoming.body.call.state, "AI_SCREENING");
    const callId = incoming.body.call.callId;

    const turn = await jsonReq(`${pimUrl}/v1/calls/${callId}/transcript`, {
      method: "POST",
      body: JSON.stringify({
        speaker: "CALLER",
        text: "Hello sir, Amazon parcel delivery at your gate, please come down.",
      }),
    });
    assert.equal(turn.status, 200);
    assert.equal(turn.body.call.detectedIntent, "DELIVERY");

    const takeover = await jsonReq(`${pimUrl}/v1/calls/${callId}/takeover`, {
      method: "POST",
    });
    assert.equal(takeover.status, 200);
    assert.equal(takeover.body.call.state, "USER_TAKEOVER");
    assert.equal(takeover.body.liveKitDirective.muteAgent, true);
    assert.equal(takeover.body.liveKitDirective.unmuteUserTrack, true);
    console.log(
      `[PASS] QuantPIM AI Call Screener: Unknown call screened -> intent=${turn.body.call.detectedIntent} -> 1-tap User Takeover (muteAgent=true) | Summary: "${takeover.body.handoffSummary}"`
    );

    // --- PROOF 5: All 4 Live Services Expose Typed Quanty MCP Endpoints ---
    for (const [label, url] of [
      ["QuantPay", payUrl],
      ["QuantRouter", routerUrl],
      ["QuantCloud", cloudUrl],
      ["QuantPIM", pimUrl],
    ]) {
      const mcp = await jsonReq(`${url}/mcp`);
      assert.equal(mcp.status, 200);
      assert.ok(Array.isArray(mcp.body.tools) && mcp.body.tools.length >= 3, `${label} /mcp tools`);
    }
    console.log("[PASS] All 4 Services expose live /mcp endpoints for Quanty AI!");
    console.log("\n=== WAVE 0 END-TO-END LIVE 4-SERVICE SMOKE: 100% GREEN ===");
  } finally {
    await Promise.all([pay.close(), router.close(), cloud.close(), pim.close()]);
  }
}

main().catch((err) => {
  console.error("SMOKE FAILED:", err);
  process.exit(1);
});
