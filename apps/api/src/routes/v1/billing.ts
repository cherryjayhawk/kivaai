import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { getAdminClient } from "../../lib/supabase";
import { PLANS, getUsageStats, updateTenantPlan } from "../../lib/billing";
import { assertMidtransConfigured } from "../../lib/midtrans";

const SNAP_SANDBOX = "https://app.sandbox.midtrans.com/snap/v1/transactions";
const SNAP_PRODUCTION = "https://app.midtrans.com/snap/v1/transactions";

function getSnapUrl(): string {
  return process.env.MIDTRANS_IS_PRODUCTION === "true"
    ? SNAP_PRODUCTION
    : SNAP_SANDBOX;
}

function getServerKey(): string {
  const key = process.env.MIDTRANS_SERVER_KEY;
  if (!key) throw new Error("MIDTRANS_SERVER_KEY is required");
  return key;
}

export function createBillingRoutes(getDB = getAdminClient) {
  const billing = new Hono();

  /**
   * GET /v1/dashboard/billing
   *
   * Current plan, usage metrics, subscription status.
   */
  billing.get("/", async (c) => {
    const tenantId = c.get("tenantId") as string;
    const supabase = getDB();

    const stats = await getUsageStats(tenantId);
    if (!stats) {
      throw new HTTPException(404, { message: "Tenant tidak ditemukan." });
    }

    // Get subscription info
    const { data: subscription } = await (supabase as any)
      .from("subscriptions")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("status", "active")
      .order("created_at", { ascending: false })
      .limit(1)
      .single();

    // Get all available plans
    const { data: plans } = await (supabase as any)
      .from("subscription_plans")
      .select("*")
      .eq("is_active", true)
      .order("price_idr", { ascending: true });

    return c.json({
      ...stats,
      subscription: subscription || null,
      availablePlans: (plans || []).map((p: any) => ({
        id: p.id,
        name: p.name,
        priceIdr: parseFloat(p.price_idr),
        messageQuota: p.message_quota,
        agentActionQuota: p.agent_action_quota,
        maxProducts: p.max_products,
        maxDocuments: p.max_documents,
        features: p.features || [],
      })),
    });
  });

  /**
   * POST /v1/dashboard/billing/checkout
   *
   * Create Midtrans Snap token for plan upgrade.
   */
  billing.post("/checkout", async (c) => {
    try {
      assertMidtransConfigured();
    } catch {
      throw new HTTPException(503, {
        message: "Pembayaran belum dikonfigurasi.",
      });
    }
    const tenantId = c.get("tenantId") as string;
    const body = await c.req.json();
    const supabase = getDB();

    const planId = body.plan;
    const plan = PLANS[planId];

    if (!plan || plan.priceIdr <= 0) {
      throw new HTTPException(400, {
        message: "Paket tidak valid atau gratis.",
      });
    }

    // Get tenant info
    const { data: tenant } = await (supabase as any)
      .from("tenants")
      .select("id, name, slug, plan")
      .eq("id", tenantId)
      .single();

    if (!tenant) {
      throw new HTTPException(404, { message: "Tenant tidak ditemukan." });
    }

    if (tenant.plan === planId) {
      throw new HTTPException(400, {
        message: "Anda sudah menggunakan paket ini.",
      });
    }

    const orderId = `SUB-${crypto.randomUUID()}`;

    // Persist expected amount before requesting Snap; a token never activates a plan.
    const { error: subscriptionError } = await (supabase as any)
      .from("subscriptions")
      .insert({
        tenant_id: tenantId,
        plan: planId,
        midtrans_subscription_id: orderId,
        status: "pending",
        expected_amount: plan.priceIdr,
      });
    if (subscriptionError)
      throw new HTTPException(500, { message: "Gagal menyiapkan langganan." });

    // Create Snap token
    // Keep Snap's default payment methods for subscriptions. QRIS is selected
    // explicitly only by the widget buyer checkout through the Core API.
    const snapBody = {
      transaction_details: {
        order_id: orderId,
        gross_amount: plan.priceIdr,
      },
      item_details: [
        {
          id: plan.id,
          name: `Kiva ${plan.name} - Bulanan`,
          price: plan.priceIdr,
          quantity: 1,
        },
      ],
      customer_details: {
        first_name: tenant.name,
      },
      callbacks: {
        finish: `${process.env.DASHBOARD_URL || "http://localhost:3000"}/dashboard/billing?status=success`,
      },
    };

    const res = await fetch(getSnapUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${btoa(getServerKey() + ":")}`,
        Accept: "application/json",
      },
      body: JSON.stringify(snapBody),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      const error = await res.text();
      console.error("[Billing] Snap token failed:", res.status, error);
      throw new HTTPException(502, { message: "Gagal membuat pembayaran." });
    }

    const snapResult = (await res.json()) as {
      token: string;
      redirect_url: string;
    };

    if (!snapResult.token || !snapResult.redirect_url)
      throw new HTTPException(502, {
        message: "Respons pembayaran tidak valid.",
      });

    return c.json({
      snapToken: snapResult.token,
      redirectUrl: snapResult.redirect_url,
      orderId,
    });
  });

  /**
   * POST /v1/dashboard/billing/cancel
   *
   * Cancel subscription at period end.
   */
  billing.post("/cancel", async (c) => {
    const tenantId = c.get("tenantId") as string;
    const supabase = getDB();

    const { data: subscription } = await (supabase as any)
      .from("subscriptions")
      .select("id, current_period_end")
      .eq("tenant_id", tenantId)
      .eq("status", "active")
      .order("created_at", { ascending: false })
      .limit(1)
      .single();

    if (!subscription) {
      throw new HTTPException(404, { message: "Tidak ada langganan aktif." });
    }

    await (supabase as any)
      .from("subscriptions")
      .update({ cancel_at_period_end: true })
      .eq("id", subscription.id);

    return c.json({
      message: "Langganan akan dibatalkan pada akhir periode.",
      periodEnd: subscription.current_period_end,
    });
  });

  /**
   * POST /v1/dashboard/billing/reactivate
   *
   * Undo cancellation.
   */
  billing.post("/reactivate", async (c) => {
    const tenantId = c.get("tenantId") as string;
    const supabase = getDB();

    const { data: subscription } = await (supabase as any)
      .from("subscriptions")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("cancel_at_period_end", true)
      .order("created_at", { ascending: false })
      .limit(1)
      .single();

    if (!subscription) {
      throw new HTTPException(404, {
        message: "Tidak ada langganan yang dibatalkan.",
      });
    }

    await (supabase as any)
      .from("subscriptions")
      .update({ cancel_at_period_end: false })
      .eq("id", subscription.id);

    return c.json({ message: "Langganan berhasil diaktifkan kembali." });
  });

  return billing;
}
export default createBillingRoutes();
