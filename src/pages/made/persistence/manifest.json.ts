import type { APIRoute } from "astro";
import icon192 from "./assets/icon-192x192.png";
import icon512 from "./assets/icon-512x512.png";

export const prerender = true;

export const GET: APIRoute = () => {
  const manifest = {
    name: "Persistence of Memory",
    short_name: "Persistence",
    start_url: "/made/persistence/",
    scope: "/made/persistence/",
    icons: [
      {
        src: icon192.src,
        sizes: `${icon192.width}x${icon192.height}`,
        type: "image/png",
        purpose: "any",
      },
      {
        src: icon512.src,
        sizes: `${icon512.width}x${icon512.height}`,
        type: "image/png",
        purpose: "any",
      },
    ],
    theme_color: "#e0ebeb",
    background_color: "#e0ebeb",
    display: "standalone",
    orientation: "portrait",
  };

  return new Response(JSON.stringify(manifest, null, 2), {
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
    },
  });
};
