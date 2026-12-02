import { Hono } from "hono";
import { corsMiddleware } from "./middleware/cors";
import { errorHandler, notFoundHandler } from "./middleware/error";
import { widgetAuth } from "./middleware/auth";
import { accountAuth, organizationAuth, dashboardPermission } from "./middleware/organization-auth";
import organizations from "./routes/organizations";
import { tenantContext } from "./middleware/tenant";
import { usageQuota } from "./middleware/usage";
import { security } from "./middleware/security";
import { audit } from "./middleware/audit";
import { fingerprint } from "./middleware/fingerprint";
import health from "./routes/health";
import session from "./routes/v1/session";
import chat from "./routes/v1/chat";
import documents from "./routes/v1/documents";
import contacts from "./routes/v1/contacts";
import conversations from "./routes/v1/conversations";
import analytics from "./routes/v1/analytics";
import products from "./routes/v1/products";
import checkout from "./routes/v1/checkout";
import qris from "./routes/v1/qris";
import webhooks from "./routes/v1/webhooks";
import orders from "./routes/v1/orders";
import cartsRoute from "./routes/v1/carts";
import widgetCart from "./routes/v1/widget-cart";
import billing from "./routes/v1/billing";
import settingsRoute from "./routes/v1/settings";

const app = new Hono();

// ─── Global Middleware ─────────────────────────────────────
app.use("*", corsMiddleware());
app.use("*", security);

// ─── Public Routes ─────────────────────────────────────────
app.route("/health", health);
app.route("/v1/session", session);
app.route("/v1/webhooks", webhooks);
app.route("/v1/organizations", organizations);

// ─── Dashboard Routes (Supabase Auth) ──────────────────────
// IMPORTANT: Mount before widget routes — '/v1' catch-all would
// otherwise intercept '/v1/dashboard/*' with widgetAuth.
const dashboardV1 = new Hono();
dashboardV1.use("*", accountAuth);
dashboardV1.use("*", organizationAuth);
dashboardV1.use("*", dashboardPermission);
dashboardV1.use("*", tenantContext);
dashboardV1.use("*", audit);
dashboardV1.route("/documents", documents);
dashboardV1.route("/contacts", contacts);
dashboardV1.route("/conversations", conversations);
dashboardV1.route("/analytics", analytics);
dashboardV1.route("/products", products);
dashboardV1.route("/orders", orders);
dashboardV1.route("/carts", cartsRoute);
dashboardV1.route("/billing", billing);
dashboardV1.route("/settings", settingsRoute);
app.route("/v1/dashboard", dashboardV1);

// ─── Authenticated Widget Routes ───────────────────────────
const authenticatedV1 = new Hono();
authenticatedV1.use("*", fingerprint);
authenticatedV1.use("*", widgetAuth);
authenticatedV1.use("*", tenantContext);
authenticatedV1.use("*", audit);
authenticatedV1.use("/chat", usageQuota);
authenticatedV1.use("/chat/*", usageQuota);
authenticatedV1.route("/chat", chat);
authenticatedV1.route("/checkout", checkout);
authenticatedV1.route("/qris", qris);
authenticatedV1.route("/cart", widgetCart);
app.route("/v1", authenticatedV1);

// ─── Error Handling ────────────────────────────────────────
app.onError(errorHandler);
app.notFound(notFoundHandler);

// ─── Bun Server Export ─────────────────────────────────────
const port = parseInt(process.env.API_PORT || "3001", 10);

console.log(`\n  🔥 Kiva API running on http://localhost:${port}\n`);

export default {
  port,
  fetch: app.fetch,
};
