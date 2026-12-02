export function organizationFetch(
  input: string | URL | Request,
  init: RequestInit = {},
) {
  const headers = new Headers(init.headers);
  const id = document.cookie
    .split("; ")
    .find((c) => c.startsWith("kiva_organization="))
    ?.split("=")[1];
  if (id) headers.set("X-Organization-ID", decodeURIComponent(id));
  return fetch(input, { ...init, headers, cache: "no-store" });
}
