"use client";
import { createContext, useContext } from "react";
import { usePathname } from "next/navigation";
import type { Organization } from "@/lib/organizations";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { LinkButton } from "@/components/ui/button";
const Context = createContext<Organization | null>(null);
export const useOrganization = () => useContext(Context);
export function pagePermission(path: string): string | null {
  if (path === "/dashboard") return "analytics.read";
  if (path.includes("/settings/team")) return "team.read";
  if (path.includes("/settings/security")) return "api_keys.manage";
  if (path.includes("/settings") || path.includes("/onboarding"))
    return "settings.read";
  if (path.includes("/payments/abandoned")) return "carts.read";
  if (path.includes("/payments/orders")) return "orders.read";
  for (const resource of [
    "products",
    "documents",
    "contacts",
    "conversations",
    "analytics",
    "billing",
  ]) {
    if (path.includes("/" + resource))
      return `${resource}.${path.endsWith("/new") ? "create" : path.endsWith("/import") ? "import" : "read"}`;
  }
  return null;
}
export function allowed(org: Organization | null, permission: string | null) {
  return Boolean(
    org &&
    (!permission ||
      org.permissions.includes("*") ||
      org.permissions.includes(permission)),
  );
}
export function OrganizationProvider({
  organization,
  children,
}: {
  organization: Organization;
  children: React.ReactNode;
}) {
  return <Context.Provider value={organization}>{children}</Context.Provider>;
}
export function RequirePermission({
  permission,
  children,
}: {
  permission: string;
  children: React.ReactNode;
}) {
  const org = useOrganization();
  return allowed(org, permission) ? children : null;
}
export function WorkspaceAccess({ children }: { children: React.ReactNode }) {
  const org = useOrganization();
  const path = usePathname();
  if (!allowed(org, pagePermission(path)))
    return (
      <Alert>
        <AlertTitle>Your workspace is ready</AlertTitle>
        <AlertDescription>
          Your role does not include access to this page. Choose an available
          section from the sidebar, or ask your organization administrator to
          update your permissions.
        </AlertDescription>
        <LinkButton href="/organizations" variant="outline" className="mt-4">
          Switch organization
        </LinkButton>
      </Alert>
    );
  return children;
}
