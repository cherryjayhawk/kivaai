import {
  beforeAll,
  beforeEach,
  afterAll,
  describe,
  test,
  expect,
} from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { Hono } from "hono";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  checkoutQRIS,
  ensureCharge,
  reconcilePayment,
  midtransTime,
  getQRUrl,
  type PaymentDB,
} from "../src/lib/payments";
import { createQRISRoutes } from "../src/routes/v1/qris";
import { createCheckoutRoutes } from "../src/routes/v1/checkout";
import {
  createClientWebhook,
  createSaasWebhook,
} from "../src/routes/v1/webhooks";
import { createBillingRoutes } from "../src/routes/v1/billing";
import { checkoutTool } from "../src/agent/tools/checkout";
import { createQRISCharge, verifySignature } from "../src/lib/midtrans";
import { addToCartTool } from "../src/agent/tools/addToCart";
import { removeFromCartTool } from "../src/agent/tools/removeFromCart";
import { createWidgetCartRoutes } from "../src/routes/v1/widget-cart";

const pg = new PGlite();
const tenant = "10000000-0000-4000-8000-000000000001";
const product = "20000000-0000-4000-8000-000000000001";
const cart = "30000000-0000-4000-8000-000000000001";
// Sandbox also accepts merchant keys without the SB- prefix.
const key = "Mid-server-local-simulation-only";
const originalFetch = globalThis.fetch;
const originalKey = process.env.MIDTRANS_SERVER_KEY;
const originalProduction = process.env.MIDTRANS_IS_PRODUCTION;
let transactions = new Map<string, any>();
let charges: any[] = [];
let loseChargeResponse = false;
let rejectCharge = false;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const db = {
  async rpc(name: string, args: Record<string, unknown>) {
    try {
      const keys = Object.keys(args);
      const result = await pg.query<{ result: any }>(
        "select " +
          name +
          "(" +
          keys.map((k, i) => k + " => $" + (i + 1)).join(",") +
          ") as result",
        Object.values(args),
      );
      return { data: result.rows[0].result, error: null };
    } catch (error: any) {
      return {
        data: null,
        error: { code: error.code, message: error.message },
      };
    }
  },
  from(table: string) {
    if (
      !["orders", "products", "carts", "subscriptions", "tenants"].includes(
        table,
      )
    )
      throw Error("Unexpected test table");
    const clauses: string[] = [];
    const values: unknown[] = [];
    const query: any = {
      async insert(row: Record<string, unknown>) {
        const columns = Object.keys(row);
        try {
          await pg.query(
            "insert into " +
              table +
              "(" +
              columns.join(",") +
              ") values(" +
              columns.map((_, i) => "$" + (i + 1)).join(",") +
              ")",
            Object.values(row),
          );
          return { error: null };
        } catch (error) {
          return { error };
        }
      },
      select() {
        return query;
      },
      eq(column: string, value: unknown) {
        values.push(value);
        clauses.push(column + " = $" + values.length);
        return query;
      },
      contains(column: string, value: unknown) {
        values.push(JSON.stringify(value));
        clauses.push(column + " @> $" + values.length + "::jsonb");
        return query;
      },
      async single() {
        const result = await pg.query(
          "select * from " +
            table +
            (clauses.length ? " where " + clauses.join(" and ") : ""),
          values,
        );
        return result.rows.length === 1
          ? { data: result.rows[0], error: null }
          : { data: null, error: { message: "Not found" } };
      },
    };
    return query;
  },
} as unknown as PaymentDB;
function app(session = "session-a", tenantId = tenant) {
  const app = new Hono();
  app.route(
    "/v1/webhooks",
    createClientWebhook(() => db),
  );
  app.use("/v1/*", async (c, next) => {
    c.set("tenantId", tenantId);
    c.set("sessionId", session);
    await next();
  });
  app.route(
    "/v1/webhooks",
    createSaasWebhook(() => db),
  );
  app.route(
    "/v1/dashboard/billing",
    createBillingRoutes(() => db),
  );
  app.route(
    "/v1/checkout",
    createCheckoutRoutes(() => db),
  );
  app.route(
    "/v1/qris",
    createQRISRoutes(() => db),
  );
  app.route(
    "/v1/cart",
    createWidgetCartRoutes(() => db),
  );
  app.onError((error, c) =>
    c.json(
      { message: error.message },
      "status" in error ? (error as any).status : 500,
    ),
  );
  return app;
}
async function order() {
  return (
    await pg.query<any>("select * from orders order by created_at desc limit 1")
  ).rows[0];
}
async function stock() {
  return Number(
    (
      await pg.query<any>("select stock_quantity from products where id=$1", [
        product,
      ])
    ).rows[0].stock_quantity,
  );
}
function webhook(tx: any, extra: Record<string, unknown> = {}) {
  const body = { ...tx, ...extra };
  body.signature_key = createHash("sha512")
    .update(body.order_id + body.status_code + body.gross_amount + key)
    .digest("hex");
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}
beforeAll(async () => {
  process.env.MIDTRANS_SERVER_KEY = key;
  process.env.MIDTRANS_IS_PRODUCTION = "false";
  await pg.exec(`create role anon; create role authenticated; create role service_role;
    create table tenants(id uuid primary key,name text default 'Test tenant',slug text default 'test',plan text default 'free',message_quota integer default 100,agent_action_quota integer default 50,midtrans_subscription_id text,updated_at timestamptz default now());
    create table contacts(id uuid primary key,tenant_id uuid,session_id text);
    create function update_updated_at() returns trigger language plpgsql as $$ begin new.updated_at=now(); return new; end $$;`);
  // Execute the actual commerce schema without the unrelated vector extension/indexes.
  let schema = await readFile(
    new URL(
      "../../../packages/db/supabase/migrations/00003_commerce_tables.sql",
      import.meta.url,
    ),
    "utf8",
  );
  schema = schema
    .replace(/embedding extensions.vector\(1536\),/g, "")
    .replace(
      /create index if not exists idx_(?:products|chunks)_tenant_embedding[\s\S]*?;/g,
      "",
    );
  await pg.exec(schema);
  await pg.exec(
    await readFile(
      new URL(
        "../../../packages/db/supabase/migrations/00004_qris_payment_integrity.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await pg.exec(
    await readFile(
      new URL(
        "../../../packages/db/supabase/migrations/00005_widget_cart_integrity.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await pg.exec(
    await readFile(
      new URL(
        "../../../packages/db/supabase/migrations/00006_subscription_payment_integrity.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await pg.exec(`create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create table chat_sessions(id uuid primary key,tenant_id uuid,status text);
    create table messages(id uuid primary key default gen_random_uuid(),tenant_id uuid,session_id uuid,role text,content text);`);
  await pg.exec(await readFile(new URL('../../../packages/db/supabase/migrations/00007_organizations.sql',import.meta.url),'utf8'));
});
beforeEach(async () => {
  await pg.exec(
    "truncate orders,carts,products,usage_logs,contacts,tenants cascade",
  );
  await pg.query("insert into tenants(id) values($1)", [tenant]);
  await pg.query(
    "insert into products(id,tenant_id,sku,name,price,stock_quantity) values($1,$2,'SKU-1','Kopi',75000,5)",
    [product, tenant],
  );
  await pg.query(
    "insert into carts(id,tenant_id,session_id,items) values($1,$2,'session-a',$3)",
    [
      cart,
      tenant,
      JSON.stringify([
        { product_id: product, name: "Tampered price", price: 1, quantity: 2 },
      ]),
    ],
  );
  charges = [];
  transactions = new Map();
  loseChargeResponse = false;
  rejectCharge = false;
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = new URL(String(input));
    // No network is ever used: unrecognized destinations fail the test.
    if (
      url.origin === "https://app.sandbox.midtrans.com" &&
      url.pathname === "/snap/v1/transactions"
    ) {
      const body = JSON.parse(String(init?.body));
      const id = body.transaction_details.order_id;
      transactions.set(id, {
        status_code: "201",
        order_id: id,
        transaction_id: crypto.randomUUID(),
        gross_amount: body.transaction_details.gross_amount.toFixed(2),
        payment_type: "qris",
        transaction_status: "pending",
        currency: "IDR",
        fraud_status: "accept",
      });
      return json({
        token: "simulated-snap-token",
        redirect_url:
          "https://app.sandbox.midtrans.com/snap/v2/vtweb/simulation",
      });
    }
    expect(url.origin).toBe("https://api.sandbox.midtrans.com");
    expect((init?.headers as any).Authorization).toBe(
      "Basic " + btoa(key + ":"),
    );
    if (url.pathname === "/v2/charge") {
      const body = JSON.parse(String(init?.body));
      charges.push(body);
      if (rejectCharge)
        return json({ status_code: "400", status_message: "Invalid request" });
      const id = body.transaction_details.order_id;
      if (transactions.has(id)) return json({ status_code: "406" });
      const tx = {
        status_code: "201",
        transaction_id: crypto.randomUUID(),
        order_id: id,
        gross_amount: body.transaction_details.gross_amount.toFixed(2),
        payment_type: "qris",
        currency: "IDR",
        transaction_status: "pending",
        fraud_status: "accept",
        actions: [
          {
            name: "generate-qr-code",
            method: "GET",
            url: "https://api.sandbox.midtrans.com/v2/qris/" + id + "/qr-code",
          },
          {
            name: "generate-qr-code-v2",
            method: "GET",
            url: "https://api.sandbox.midtrans.com/v4/qris/" + id + "/qr-code",
          },
        ],
      };
      transactions.set(id, tx);
      if (loseChargeResponse)
        throw new TypeError(
          "Simulated response lost after provider accepted charge",
        );
      return json(tx);
    }
    const id = decodeURIComponent(url.pathname.split("/")[2]);
    return transactions.has(id)
      ? json(transactions.get(id))
      : json({ status_code: "404" });
  }) as typeof fetch;
});
afterAll(async () => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.MIDTRANS_SERVER_KEY;
  else process.env.MIDTRANS_SERVER_KEY = originalKey;
  if (originalProduction === undefined)
    delete process.env.MIDTRANS_IS_PRODUCTION;
  else process.env.MIDTRANS_IS_PRODUCTION = originalProduction;
  await pg.close();
});

describe("Dynamic QRIS contract and commerce transaction simulation", () => {
  test("Snap token leaves subscription pending; verified duplicate webhooks activate once", async () => {
    const api = app();
    const checkout = await api.request("/v1/dashboard/billing/checkout", {
      method: "POST",
      body: JSON.stringify({ plan: "starter" }),
    });
    expect(checkout.status).toBe(200);
    const result = await checkout.json();
    let subscription = (await pg.query<any>("select * from subscriptions"))
      .rows[0];
    expect(subscription.status).toBe("pending");
    expect(Number(subscription.expected_amount)).toBe(299000);
    expect((await pg.query<any>("select plan from tenants")).rows[0].plan).toBe(
      "free",
    );
    const tx = transactions.get(result.orderId);
    expect(
      (
        await api.request(
          "/v1/webhooks/midtrans/saas",
          webhook(tx, { transaction_status: "settlement" }),
        )
      ).status,
    ).toBe(200);
    expect(
      (await pg.query<any>("select status from subscriptions")).rows[0].status,
    ).toBe("pending");
    const paid = {
      ...tx,
      status_code: "200",
      transaction_status: "settlement",
    };
    transactions.set(result.orderId, paid);
    const responses = await Promise.all([
      api.request("/v1/webhooks/midtrans/saas", webhook(paid)),
      api.request("/v1/webhooks/midtrans/saas", webhook(paid)),
    ]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(
      (await pg.query<any>("select plan,message_quota from tenants")).rows[0],
    ).toEqual({ plan: "starter", message_quota: 1000 });
    expect(
      (await pg.query<any>("select count(*) from usage_logs")).rows[0].count,
    ).toBe(1);
    subscription = (await pg.query<any>("select * from subscriptions")).rows[0];
    expect(subscription.status).toBe("active");
    expect(subscription.payment_applied_at).toBeTruthy();
    transactions.set(result.orderId, {
      ...tx,
      transaction_status: "expire",
      status_code: "202",
    });
    await api.request("/v1/webhooks/midtrans/saas", webhook(tx));
    expect(
      (await pg.query<any>("select status from subscriptions")).rows[0].status,
    ).toBe("active");
  });
  test("SaaS amount and fraud mismatches never activate a plan", async () => {
    const api = app();
    const result = await (
      await api.request("/v1/dashboard/billing/checkout", {
        method: "POST",
        body: JSON.stringify({ plan: "starter" }),
      })
    ).json();
    const tx = transactions.get(result.orderId);
    expect(
      (
        await api.request(
          "/v1/webhooks/midtrans/saas",
          webhook(tx, { gross_amount: "1.00" }),
        )
      ).status,
    ).toBe(400);
    transactions.set(result.orderId, {
      ...tx,
      status_code: "200",
      transaction_status: "capture",
      payment_type: "credit_card",
      fraud_status: "challenge",
    });
    expect(
      (await api.request("/v1/webhooks/midtrans/saas", webhook(tx))).status,
    ).toBe(500);
    expect((await pg.query<any>("select plan from tenants")).rows[0].plan).toBe(
      "free",
    );
  });
  test("late older subscription payment cannot downgrade a newer verified plan", async () => {
    const api = app();
    const older = await (
      await api.request("/v1/dashboard/billing/checkout", {
        method: "POST",
        body: JSON.stringify({ plan: "starter" }),
      })
    ).json();
    const newer = await (
      await api.request("/v1/dashboard/billing/checkout", {
        method: "POST",
        body: JSON.stringify({ plan: "pro" }),
      })
    ).json();
    for (const result of [newer, older]) {
      const tx = {
        ...transactions.get(result.orderId),
        status_code: "200",
        transaction_status: "settlement",
      };
      transactions.set(result.orderId, tx);
      expect(
        (await api.request("/v1/webhooks/midtrans/saas", webhook(tx))).status,
      ).toBe(200);
    }
    expect((await pg.query<any>("select plan from tenants")).rows[0].plan).toBe(
      "pro",
    );
  });
  test("uncreated charges release reservations only after deadline and authoritative 404", async () => {
    rejectCharge = true;
    await expect(checkoutQRIS(db, tenant, "session-a")).rejects.toThrow();
    expect(await stock()).toBe(3);
    await expect(reconcilePayment(db, await order())).rejects.toThrow();
    expect(await stock()).toBe(3);
    await pg.exec(
      "update orders set qris_expires_at=now()-interval '2 minutes'",
    );
    const result = await reconcilePayment(db, await order());
    expect(result.status).toBe("cancelled");
    expect(await stock()).toBe(5);
    await reconcilePayment(db, await order());
    expect(await stock()).toBe(5);
  });
  test("missing merchant configuration fails before reserving inventory", async () => {
    delete process.env.MIDTRANS_SERVER_KEY;
    try {
      expect(
        (await app().request("/v1/checkout", { method: "POST", body: "{}" }))
          .status,
      ).toBe(503);
      expect(await stock()).toBe(5);
      expect(
        (await pg.query<any>("select count(*) from orders")).rows[0].count,
      ).toBe(0);
    } finally {
      process.env.MIDTRANS_SERVER_KEY = key;
    }
  });
  test("status polling is limited across requests and database payment functions are private", async () => {
    const result = await checkoutQRIS(db, tenant, "session-a");
    expect(
      (await app().request("/v1/qris/status/" + result.orderId)).status,
    ).toBe(200);
    const limited = await app().request("/v1/qris/status/" + result.orderId);
    expect(limited.status).toBe(429);
    const privileges = await pg.query<any>(
      "select has_function_privilege('anon','apply_qris_status(text,jsonb)','execute') as anon, has_function_privilege('authenticated','prepare_qris_checkout(uuid,text)','execute') as authenticated, has_function_privilege('service_role','apply_qris_status(text,jsonb)','execute') as service",
    );
    expect(privileges.rows[0]).toEqual({
      anon: false,
      authenticated: false,
      service: true,
    });
  });
  test("refund status does not replay fulfillment or automatically restock shipped goods", async () => {
    const result = await checkoutQRIS(db, tenant, "session-a");
    const tx = transactions.get(result.orderId);
    transactions.set(result.orderId, {
      ...tx,
      transaction_status: "settlement",
      status_code: "200",
    });
    await reconcilePayment(db, await order());
    await pg.exec("update orders set status='shipped'");
    await reconcilePayment(db, await order());
    expect((await order()).status).toBe("shipped");
    transactions.set(result.orderId, {
      ...tx,
      transaction_status: "refund",
      status_code: "200",
    });
    await reconcilePayment(db, await order());
    expect((await order()).status).toBe("refunded");
    expect(await stock()).toBe(3);
    expect(
      (await pg.query<any>("select count(*) from usage_logs")).rows[0].count,
    ).toBe(1);
  });
  test("cart add, quantity edit, remove and checkout use the same session cart", async () => {
    const ctx = { tenantId: tenant, sessionId: "session-a", supabase: db };
    await removeFromCartTool.handler({}, ctx);
    const added: any = await addToCartTool.handler(
      { productName: "SKU-1", quantity: 2 },
      ctx,
    );
    expect(added.cart.total).toBe(150000);
    expect(added.cart.items[0].sku).toBe("SKU-1");
    const over: any = await addToCartTool.handler(
      { productName: "SKU-1", quantity: 4 },
      ctx,
    );
    expect(over.success).toBe(false);
    const edit = await app().request("/v1/cart", {
      method: "PATCH",
      body: JSON.stringify({ sku: "SKU-1", quantity: 3 }),
    });
    expect(edit.status).toBe(200);
    expect((await edit.json()).cart.total).toBe(225000);
    const checkout = await checkoutQRIS(db, tenant, "session-a");
    expect(checkout.amount).toBe(225000);
    const locked: any = await removeFromCartTool.handler({}, ctx);
    expect(locked.success).toBe(false);
  });
  test("AI and HTTP checkout share real charge contract, catalogue price and reusable order", async () => {
    const result: any = await checkoutTool.handler(
      { paymentMethod: "qris" },
      { tenantId: tenant, sessionId: "session-a", supabase: db },
    );
    expect(result.amount).toBe(150000);
    expect(result.snapToken).toBeUndefined();
    expect(result.qrUrl).toContain("/v4/qris/");
    expect(charges[0].payment_type).toBe("qris");
    expect(charges[0].qris).toEqual({ acquirer: "gopay" });
    expect(charges[0].item_details[0].price).toBe(75000);
    expect(charges[0].custom_expiry).toMatchObject({
      expiry_duration: 15,
      unit: "minute",
    });
    expect(charges[0].custom_expiry.order_time).toEndWith(" +0700");
    const again = await (
      await app().request("/v1/checkout", { method: "POST", body: "{}" })
    ).json();
    expect(again.orderId).toBe(result.orderId);
    expect(charges.length).toBe(1);
    expect(await stock()).toBe(3);
  });
  test("parallel checkouts reuse one order and reserve inventory only once", async () => {
    const results = await Promise.all([
      checkoutQRIS(db, tenant, "session-a"),
      checkoutQRIS(db, tenant, "session-a"),
    ]);
    expect(results[0].orderId).toBe(results[1].orderId);
    expect(
      (await pg.query<any>("select count(*) from orders")).rows[0].count,
    ).toBe(1);
    expect(await stock()).toBe(3);
    expect(transactions.size).toBe(1);
  });
  test("settlement through concurrent poll and duplicate webhooks fulfills exactly once", async () => {
    const result = await checkoutQRIS(db, tenant, "session-a");
    const tx = {
      ...transactions.get(result.orderId),
      transaction_status: "settlement",
      status_code: "200",
    };
    transactions.set(result.orderId, tx);
    const api = app();
    const responses = await Promise.all([
      api.request("/v1/qris/status/" + result.orderId),
      api.request("/v1/webhooks/midtrans/client", webhook(tx)),
      api.request("/v1/webhooks/midtrans/client", webhook(tx)),
    ]);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect((await order()).status).toBe("paid");
    expect(await stock()).toBe(3);
    expect(
      (
        await pg.query<any>(
          "select count(*) from usage_logs where resource_type='order_payment'",
        )
      ).rows[0].count,
    ).toBe(1);
    expect(
      (await pg.query<any>("select status from carts")).rows[0].status,
    ).toBe("converted");
    // Even an authoritative stale pending response cannot regress local fulfillment.
    transactions.set(result.orderId, {
      ...tx,
      transaction_status: "pending",
      status_code: "201",
    });
    await api.request("/v1/webhooks/midtrans/client", webhook(tx));
    expect((await order()).status).toBe("paid");
    expect(await stock()).toBe(3);
  });
  test("forged and mutated notifications do not mark orders paid", async () => {
    const result = await checkoutQRIS(db, tenant, "session-a");
    const tx = transactions.get(result.orderId);
    const forged = webhook(tx);
    forged.body = JSON.stringify({
      ...JSON.parse(forged.body),
      signature_key: "0".repeat(128),
    });
    expect(
      (await app().request("/v1/webhooks/midtrans/client", forged)).status,
    ).toBe(403);
    expect(
      (
        await app().request(
          "/v1/webhooks/midtrans/client",
          webhook(tx, { transaction_status: "settlement" }),
        )
      ).status,
    ).toBe(200);
    expect((await order()).status).toBe("pending");
  });
  test("provider amount, currency, transaction identity and fraud mismatches fail closed", async () => {
    const result = await checkoutQRIS(db, tenant, "session-a");
    const tx = transactions.get(result.orderId);
    for (const invalid of [
      { gross_amount: "1.00" },
      { currency: "USD" },
      { transaction_id: "another-tx" },
      { transaction_status: "capture" },
      { transaction_status: "settlement", fraud_status: "challenge" },
    ]) {
      await pg.exec("update orders set qris_polled_at=null");
      transactions.set(result.orderId, { ...tx, ...invalid });
      expect(
        (await app().request("/v1/qris/status/" + result.orderId)).status,
      ).toBe(500);
      expect((await order()).status).toBe("pending");
    }
  });
  test("sessions and tenants cannot read or regenerate another buyer QR", async () => {
    const result = await checkoutQRIS(db, tenant, "session-a");
    expect(
      (await app("session-b").request("/v1/qris/status/" + result.orderId))
        .status,
    ).toBe(404);
    expect(
      (
        await app("session-a", crypto.randomUUID()).request(
          "/v1/qris/status/" + result.orderId,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await app("session-b").request("/v1/qris/generate", {
          method: "POST",
          body: JSON.stringify({ orderId: result.orderId }),
        })
      ).status,
    ).toBe(404);
  });
  test("expiry releases inventory once and explicit checkout creates a new dynamic QR", async () => {
    const result = await checkoutQRIS(db, tenant, "session-a");
    const tx = {
      ...transactions.get(result.orderId),
      transaction_status: "expire",
      status_code: "202",
    };
    transactions.set(result.orderId, tx);
    const response = await (
      await app().request("/v1/qris/status/" + result.orderId)
    ).json();
    expect(response.status).toBe("expired");
    expect(response.qrUrl).toBeNull();
    expect(await stock()).toBe(5);
    await app().request("/v1/webhooks/midtrans/client", webhook(tx));
    expect(await stock()).toBe(5);
    const next = await checkoutQRIS(db, tenant, "session-a");
    expect(next.orderId).not.toBe(result.orderId);
    expect(await stock()).toBe(3);
  });
  test("a lost charge response recovers the same transaction", async () => {
    loseChargeResponse = true;
    const result = await checkoutQRIS(db, tenant, "session-a");
    expect(result.status).toBe("pending");
    expect(result.qrUrl).toBeTruthy();
    expect(transactions.size).toBe(1);
    expect((await checkoutQRIS(db, tenant, "session-a")).orderId).toBe(
      result.orderId,
    );
  });
  test("HTTP 200 business error never produces a fake QR and preserves retry identity", async () => {
    rejectCharge = true;
    await expect(checkoutQRIS(db, tenant, "session-a")).rejects.toThrow();
    const id = (await order()).midtrans_order_id;
    expect((await order()).status).toBe("pending");
    rejectCharge = false;
    expect((await checkoutQRIS(db, tenant, "session-a")).orderId).toBe(id);
  });
  test("invalid quantities and aggregate oversell roll back the entire checkout", async () => {
    for (const items of [
      [{ product_id: product, quantity: -1 }],
      [{ product_id: product, quantity: 1.5 }],
      [
        { product_id: product, quantity: 3 },
        { product_id: product, quantity: 3 },
      ],
    ]) {
      await pg.query("update carts set items=$1 where id=$2", [
        JSON.stringify(items),
        cart,
      ]);
      await expect(checkoutQRIS(db, tenant, "session-a")).rejects.toThrow();
      expect(await stock()).toBe(5);
      expect(
        (await pg.query<any>("select count(*) from orders")).rows[0].count,
      ).toBe(0);
    }
  });
  test("issued QR locks its cart snapshot against edits", async () => {
    await checkoutQRIS(db, tenant, "session-a");
    await expect(
      pg.query("update carts set items='[]' where id=$1", [cart]),
    ).rejects.toThrow();
  });
  test("failed database fulfillment rolls back paid status and is retryable", async () => {
    const result = await checkoutQRIS(db, tenant, "session-a");
    transactions.set(result.orderId, {
      ...transactions.get(result.orderId),
      transaction_status: "settlement",
      status_code: "200",
    });
    await pg.exec(
      "create function fail_payment_log() returns trigger language plpgsql as $$ begin raise exception 'Simulated database failure'; end $$; create trigger fail_payment_log before insert on usage_logs for each row execute function fail_payment_log()",
    );
    expect(
      (await app().request("/v1/qris/status/" + result.orderId)).status,
    ).toBe(500);
    expect((await order()).status).toBe("pending");
    await pg.exec(
      "drop trigger fail_payment_log on usage_logs; drop function fail_payment_log()",
    );
    await pg.exec("update orders set qris_polled_at=null");
    expect(
      (await app().request("/v1/qris/status/" + result.orderId)).status,
    ).toBe(200);
    expect((await order()).status).toBe("paid");
  });
  test("timestamp, URL, method and signature validation", async () => {
    expect(midtransTime("2026-09-15 12:15:00")).toBe(
      "2026-09-15T05:15:00.000Z",
    );
    expect(() => midtransTime("invalid")).toThrow();
    expect(() =>
      getQRUrl({
        actions: [
          {
            name: "generate-qr-code",
            method: "GET",
            url: "https://attacker.invalid/qr",
          },
        ],
      } as any),
    ).toThrow();
    expect(await verifySignature("x", "200", "1.00", "bad")).toBe(false);
    await expect(
      createQRISCharge("x", 100, [
        { id: "x", name: "x", price: 99, quantity: 1 },
      ]),
    ).rejects.toThrow();
    expect(
      (
        await app().request("/v1/checkout", {
          method: "POST",
          body: '{"paymentType":"bank_transfer"}',
        })
      ).status,
    ).toBe(400);
  });
});
