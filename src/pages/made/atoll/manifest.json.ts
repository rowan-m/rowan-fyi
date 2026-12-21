import type { APIRoute } from "astro";
import { getImage } from "astro:assets";
import { ATOLL_DESCRIPTION } from "./_game";
import iconMaskableSrc from "./assets/icon-maskable.png";
import iconPngSrc from "./assets/icon.png";
import iconSvgUrl from "./assets/icon.svg?url&no-inline";
import screenshotNarrowImg from "./assets/screenshot-narrow.jpg";
import previewImg from "./preview.jpg";

export const prerender = true;

export const GET: APIRoute = async () => {
  const [icon192, maskable192] = await Promise.all([
    getImage({ src: iconPngSrc, width: 192, height: 192, format: "png" }),
    getImage({ src: iconMaskableSrc, width: 192, height: 192, format: "png" }),
  ]);

  const manifest = {
    id: "/made/atoll/",
    name: "Atoll",
    short_name: "Atoll",
    description: ATOLL_DESCRIPTION,
    dir: "ltr",
    lang: "en",
    start_url: "/made/atoll/",
    scope: "/made/atoll/",
    display: "standalone",
    orientation: "any",
    launch_handler: { client_mode: "focus-existing" },
    background_color: "#021026",
    theme_color: "#021026",
    categories: ["games", "puzzle"],
    icons: [
      { src: icon192.src, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: iconPngSrc.src, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: maskable192.src, sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: iconMaskableSrc.src, sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: iconSvgUrl, sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
    screenshots: [
      {
        src: previewImg.src,
        sizes: `${previewImg.width}x${previewImg.height}`,
        type: "image/jpeg",
        form_factor: "wide",
        label: "Atoll daily hexagonal lagoon puzzle board",
      },
      {
        src: screenshotNarrowImg.src,
        sizes: `${screenshotNarrowImg.width}x${screenshotNarrowImg.height}`,
        type: "image/jpeg",
        form_factor: "narrow",
        label: "Atoll daily hexagonal lagoon puzzle on mobile",
      },
    ],
  };

  return new Response(JSON.stringify(manifest), {
    headers: { "Content-Type": "application/manifest+json; charset=utf-8" },
  });
};
