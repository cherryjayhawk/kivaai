export const PERMISSIONS = [
  "organization.read",
  "organization.update",
  "team.read",
  "team.invite",
  "team.update",
  "team.remove",
  "roles.read",
  "roles.manage",
  "audit.read",
  "products.read",
  "products.create",
  "products.update",
  "products.delete",
  "products.import",
  "documents.read",
  "documents.create",
  "documents.update",
  "documents.delete",
  "conversations.read",
  "conversations.reply",
  "conversations.export",
  "contacts.read",
  "contacts.create",
  "contacts.update",
  "contacts.delete",
  "contacts.import",
  "orders.read",
  "orders.update",
  "analytics.read",
  "carts.read",
  "carts.remind",
  "billing.read",
  "billing.manage",
  "settings.read",
  "settings.update",
  "api_keys.manage",
] as const;

export function requiredPermission(
  method: string,
  path: string,
): string | null {
  const parts = path
    .replace(/^\/v1\/dashboard\/?/, "")
    .split("/")
    .filter(Boolean);
  const [resource, ...rest] = parts;
  const read = method === "GET" || method === "HEAD";
  if (resource === "settings") {
    if (rest[0] === "team") return read ? "team.read" : "team.invite";
    if (rest[0] === "rotate-key") return "api_keys.manage";
    if (rest[0] === "webhook-logs") return "audit.read";
    return read ? "settings.read" : "settings.update";
  }
  if (resource === "billing") return read ? "billing.read" : "billing.manage";
  if (resource === "analytics") return read ? "analytics.read" : null;
  if (resource === "carts")
    return read
      ? "carts.read"
      : rest.at(-1) === "remind"
        ? "carts.remind"
        : null;
  if (resource === "orders")
    return read ? "orders.read" : method === "PATCH" ? "orders.update" : null;
  if (resource === "conversations")
    return read
      ? "conversations.read"
      : rest.at(-1) === "export"
        ? "conversations.export"
        : rest.at(-1) === "reply"
          ? "conversations.reply"
          : null;
  if (["products", "documents", "contacts"].includes(resource)) {
    const action = read
      ? "read"
      : method === "DELETE"
        ? "delete"
        : method === "PATCH"
          ? "update"
          : method === "POST"
            ? rest.at(-1) === "import"
              ? "import"
              : rest.at(-1) === "embed"
                ? "update"
                : "create"
            : null;
    return action ? `${resource}.${action}` : null;
  }
  return null;
}
export function hasPermission(
  permissions: string[],
  permission: string | null,
) {
  return Boolean(
    permission &&
    (permissions.includes("*") || permissions.includes(permission)),
  );
}
