import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import {
  SankaPartnerAgent,
  SankaPartnerVendor,
  buildSankaRefSetCookieHeader,
  extractSankaRefFromUrl,
  parseSankaRefFromCookieHeader,
} from "../esm/partner.js";

function startStubServer() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      calls.push({
        method: req.method,
        url: req.url,
        auth: req.headers["authorization"] ?? null,
        body: rawBody ? JSON.parse(rawBody) : null,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          success: true,
          data: {
            id: "conv-1",
            program_id: "prog-1",
            partner_workspace_id: "ws-1",
            link_code: "demo-ref",
            click_id: null,
            external_event_id: "stripe:evt_1",
            event_type: "subscription_paid",
            amount_cents: 4900,
            currency: "USD",
            status: "recorded",
            occurred_at: "2026-12-06T00:00:00Z",
            created_at: "2026-12-06T00:00:00Z",
            idempotent_replay: false,
            short_url: "https://sanka.com/r/demo-ref",
          },
        }),
      );
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        calls,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test("1st-party attribution helpers extract, serialize, and parse sanka_ref cleanly", () => {
  assert.equal(
    extractSankaRefFromUrl("https://vendor.ai/pricing?sk_cid=agent-42&utm=x"),
    "agent-42",
  );
  assert.equal(extractSankaRefFromUrl("https://vendor.ai/?sk_cid=../bad"), null);

  const setCookie = buildSankaRefSetCookieHeader("agent-42");
  assert.match(setCookie, /^sanka_ref=agent-42; Path=\/; Max-Age=7776000; SameSite=Lax; Secure$/);
  assert.equal(parseSankaRefFromCookieHeader("foo=1; sanka_ref=agent-42; bar=2"), "agent-42");
});

test("SankaPartnerVendor.handleStripeEvent posts idempotent conversion with Bearer skv_live_ key", async () => {
  const stub = await startStubServer();
  try {
    const vendor = new SankaPartnerVendor({
      apiKey: "skv_live_vendor_secret_1234567890",
      baseUrl: stub.baseUrl,
    });
    const result = await vendor.handleStripeEvent({
      id: "evt_1",
      type: "invoice.paid",
      created: 1765000000,
      data: {
        object: {
          amount_paid: 4900,
          currency: "usd",
          customer: "cus_123",
          subscription_details: { metadata: { sanka_ref: "demo-ref" } },
        },
      },
    });

    assert.ok(result);
    assert.equal(result.id, "conv-1");
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].url, "/api/v2/partner-vendor/conversions");
    assert.equal(stub.calls[0].auth, "Bearer skv_live_vendor_secret_1234567890");
    assert.deepEqual(stub.calls[0].body, {
      link_code: "demo-ref",
      external_event_id: "stripe:evt_1",
      event_type: "subscription_paid",
      amount_cents: 4900,
      currency: "USD",
      customer_ref: "cus_123",
      metadata: { stripe_event_type: "invoice.paid", stripe_event_id: "evt_1" },
      occurred_at: new Date(1765000000 * 1000).toISOString(),
    });

    const ignored = await vendor.handleStripeEvent({
      id: "evt_2",
      type: "invoice.paid",
      data: { object: { amount_paid: 1000, currency: "usd" } },
    });
    assert.equal(ignored, null);
    assert.equal(stub.calls.length, 1);
  } finally {
    await stub.close();
  }
});

test("SankaPartnerAgent searches public catalog without key and sends Bearer key on apply", async () => {
  const stub = await startStubServer();
  try {
    const publicAgent = new SankaPartnerAgent({ baseUrl: stub.baseUrl });
    await publicAgent.searchPrograms({ q: "sanka", minRate: 20 });
    assert.equal(stub.calls[0].url, "/api/v2/public/partner-directory/programs?q=sanka&min_rate=20");
    assert.equal(stub.calls[0].auth, null);

    const authedAgent = new SankaPartnerAgent({
      apiKey: "skp_live_agent_secret_1234567890",
      baseUrl: stub.baseUrl,
    });
    const applied = await authedAgent.applyToProgram("sanka", { pitchNote: "AI Newsletter" });
    assert.equal(applied["short_url"], "https://sanka.com/r/demo-ref");
    assert.equal(stub.calls[1].url, "/api/v2/partner-agent/programs/sanka/apply");
    assert.equal(stub.calls[1].auth, "Bearer skp_live_agent_secret_1234567890");
  } finally {
    await stub.close();
  }
});
