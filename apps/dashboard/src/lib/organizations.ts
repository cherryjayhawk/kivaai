import { cookies } from "next/headers";
import { createClient } from "./supabase/server";
export type Organization = {
  id: string;
  name: string;
  plan: string;
  ownerId: string;
  permissions: string[];
};
export async function getOrganizations(): Promise<{
  organizations: Organization[];
  userId: string;
  permissionCatalog: string[];
  current?: Organization;
}> {
  const client = await createClient();
  const {
    data: { session },
  } = await client.auth.getSession();
  const response = await fetch(
    `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002"}/v1/organizations`,
    {
      headers: { Authorization: `Bearer ${session?.access_token}` },
      cache: "no-store",
    },
  );
  if (!response.ok)
    throw new Error("Unable to load your organizations. Please retry.");
  const data = await response.json();
  const id = (await cookies()).get("kiva_organization")?.value;
  return {
    ...data,
    current: data.organizations.find((o: Organization) => o.id === id),
  };
}
