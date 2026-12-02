// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

// https://astro.build/config
export default defineConfig({
  site: "https://docs.kiva.id",
  redirects: { "/": "/getting-started/" },
  integrations: [
    starlight({
      title: "Kiva Docs",
      customCss: ["./src/styles/custom.css"],
      components: { SiteTitle: "./src/components/SiteTitle.astro" },
      description: "Dokumentasi lengkap untuk Kiva — AI Commerce Assistant.",
      locales: { root: { label: "Bahasa Indonesia", lang: "id" } },
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/kiva-id/kiva",
        },
      ],
      sidebar: [
        {
          label: "Mulai",
          items: [{ label: "Panduan cepat", slug: "getting-started" }],
        },
        {
          label: "API Reference",
          items: [
            { label: "Session", slug: "api-reference/session" },
            { label: "Chat", slug: "api-reference/chat" },
            { label: "Products", slug: "api-reference/products" },
            { label: "Orders", slug: "api-reference/orders" },
          ],
        },
        {
          label: "Integrasi",
          items: [
            { label: "Widget", slug: "integration/widget" },
            { label: "QRIS Checkout", slug: "integration/qris" },
            { label: "Webhooks", slug: "integration/webhooks" },
          ],
        },
      ],
    }),
  ],
});
