"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getOrganizations } from "@/lib/organizations";

export async function selectOrganization(id: string) {
  const { organizations } = await getOrganizations();
  if (!organizations.some((o) => o.id === id))
    throw new Error("Organization access denied");
  (await cookies()).set("kiva_organization", id, {
    httpOnly: false,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  redirect("/dashboard");
}
