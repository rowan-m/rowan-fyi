import type { APIRoute } from "astro";
import icon192 from "./assets/android-chrome-192x192.png";
import icon512 from "./assets/android-chrome-512x512.png";

export const prerender = true;

export const GET: APIRoute = () => {
  const manifest = {
    name: "Not wheely",
    short_name: "NotWheely",
    start_url: "/made/not-wheely/",
    scope: "/made/not-wheely/",
    icons: [
      {
        src: icon192.src,
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: icon512.src,
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
    ],
    theme_color: "#8a8a8a",
    background_color: "#8a8a8a",
    display: "standalone",
    orientation: "any",
  };

  return new Response(JSON.stringify(manifest, null, 2), {
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
    },
  });
};
