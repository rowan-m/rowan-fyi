import type { APIRoute } from "astro";
import icon72 from "./assets/icon-72x72.png";
import icon96 from "./assets/icon-96x96.png";
import icon128 from "./assets/icon-128x128.png";
import icon144 from "./assets/icon-144x144.png";
import icon152 from "./assets/icon-152x152.png";
import icon192 from "./assets/icon-192x192.png";
import icon384 from "./assets/icon-384x384.png";
import icon512 from "./assets/icon-512x512.png";
import shotNarrow1 from "./assets/Screenshot_20230416-131203.jpg";
import shotWide1 from "./assets/screenshot-wide-1.jpg";
import shotWide2 from "./assets/screenshot-wide-2.jpg";
import shotNarrow2 from "./assets/Screenshot_20230416-131338.jpg";
import shotNarrow3 from "./assets/Screenshot_20230416-133508.jpg";

export const prerender = true;

const PNG_MIME = "image/png";
const JPEG_MIME = "image/jpeg";

export const GET: APIRoute = () => {
  const manifest = {
    dir: "ltr",
    lang: "en",
    name: "Fractious",
    short_name: "Fractious",
    scope: "/made/fractious/",
    display: "standalone",
    start_url: "/made/fractious/",
    id: "/made/fractious/",
    background_color: "#3e5c89",
    theme_color: "#3e5c89",
    description:
      "Explore infinite fractals in the Mandelbrot set. Discover beautiful downloadable images and share locations with friends—all with simple, fun controls.",
    categories: ["education", "entertainment"],
    orientation: "any",
    related_applications: [],
    prefer_related_applications: false,
    icons: [
      {
        src: icon72.src,
        sizes: `${icon72.width}x${icon72.height}`,
        type: PNG_MIME,
        purpose: "any",
      },
      {
        src: icon96.src,
        sizes: `${icon96.width}x${icon96.height}`,
        type: PNG_MIME,
        purpose: "any",
      },
      {
        src: icon128.src,
        sizes: `${icon128.width}x${icon128.height}`,
        type: PNG_MIME,
        purpose: "any",
      },
      {
        src: icon144.src,
        sizes: `${icon144.width}x${icon144.height}`,
        type: PNG_MIME,
        purpose: "maskable",
      },
      {
        src: icon152.src,
        sizes: `${icon152.width}x${icon152.height}`,
        type: PNG_MIME,
        purpose: "any",
      },
      {
        src: icon192.src,
        sizes: `${icon192.width}x${icon192.height}`,
        type: PNG_MIME,
        purpose: "any",
      },
      {
        src: icon384.src,
        sizes: `${icon384.width}x${icon384.height}`,
        type: PNG_MIME,
        purpose: "maskable",
      },
      {
        src: icon512.src,
        sizes: `${icon512.width}x${icon512.height}`,
        type: PNG_MIME,
        purpose: "any",
      },
    ],
    screenshots: [
      {
        src: shotNarrow1.src,
        sizes: `${shotNarrow1.width}x${shotNarrow1.height}`,
        type: JPEG_MIME,
        form_factor: "narrow",
        label: "☝ Drag and zoom on any touchscreen device for quick, intuitive navigation.",
      },
      {
        src: shotWide1.src,
        sizes: `${shotWide1.width}x${shotWide1.height}`,
        type: JPEG_MIME,
        form_factor: "wide",
        label: "✨ The iconic Mandelbrot fractal ready for you to dive in.",
      },
      {
        src: shotWide2.src,
        sizes: `${shotWide2.width}x${shotWide2.height}`,
        type: JPEG_MIME,
        form_factor: "wide",
        label: "🔎 Adjust deep zoom and iterations to discover amazing microscopic details.",
      },
      {
        src: shotNarrow2.src,
        sizes: `${shotNarrow2.width}x${shotNarrow2.height}`,
        type: JPEG_MIME,
        form_factor: "narrow",
        label: "🌈 Adjust the colour and palette for even more image variation.",
      },
      {
        src: shotNarrow3.src,
        sizes: `${shotNarrow3.width}x${shotNarrow3.height}`,
        type: JPEG_MIME,
        form_factor: "narrow",
        label: "🔥 Discover images that no-one else has seen before—there are infinite combinations!",
      },
    ],
  };

  return new Response(JSON.stringify(manifest, null, 2), {
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
    },
  });
};
