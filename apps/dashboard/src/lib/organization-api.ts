import { cookies } from "next/headers";

export async function organizationFetch(
  input: string | URL | Request,
  init: RequestInit = {},
) {
  const headers = new Headers(init.headers);
  const id = (await cookies()).get("kiva_organization")?.value;
  if (id) headers.set("X-Organization-ID", id);
  return fetch(input, { ...init, headers, cache: "no-store" });
}
