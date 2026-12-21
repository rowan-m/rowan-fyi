import type { APIRoute } from "astro";
import { ALLOWED_AD_PATHS, DEFAULT_AD_PATH, PROXY_AD_PATH } from "../_helpers";

export const prerender = true;

const ALLOWED_ADS_LITERAL = JSON.stringify([...ALLOWED_AD_PATHS]);

const AD_SCRIPT = `"use strict";
// Filename is /adsrules/ad-m.js to trigger EasyList ad detection in Chrome

const ALLOWED_ADS = new Set(${ALLOWED_ADS_LITERAL});

// add a timestamp to URLs to prevent caching
const loadedAt = Date.now();
document.querySelectorAll("input.nocache").forEach((e) => {
  e.setAttribute("value", String(loadedAt));
});

// create an iframe for the ad
const frame = document.createElement("iframe");
frame.setAttribute("allow", "autoplay");
let iframeSrc = ${JSON.stringify(DEFAULT_AD_PATH)};
const urlParams = new URLSearchParams(window.location.search);
const requestedAd = urlParams.get("ad");
const requestedSite = urlParams.get("site");

if (requestedAd && ALLOWED_ADS.has(requestedAd)) {
  // drop in one of the hosted examples
  iframeSrc = requestedAd + "?n=" + loadedAt;
} else if (requestedSite) {
  // or load the user's HTTPS content via the sandboxed proxy
  try {
    const parsedSite = new URL(requestedSite);
    if (parsedSite.protocol === "https:") {
      iframeSrc = ${JSON.stringify(PROXY_AD_PATH)} + "?site=" + encodeURIComponent(parsedSite.href);
    }
  } catch {
    // ignore invalid URLs and fall back to the empty ad
  }
}

// update the iframe URL and add it to the page
frame.src = iframeSrc;
const adArea = document.querySelector(".ad-area");
if (adArea) {
  adArea.appendChild(frame);
}

// Simple reporting mechanism that's just awaiting a postMessage from the ad frame
const unloadMessage = document.createElement("pre");
unloadMessage.textContent = "[Reports from ads that trigger an intervention will show here]";
if (adArea) {
  adArea.appendChild(unloadMessage);
}

// Handle incoming messages from the same-origin ad iframes only
function handlePostMessage(event) {
  if (event.origin !== window.location.origin) {
    return;
  }
  unloadMessage.textContent += "\\n" + String(event.data);
}

window.addEventListener("message", handlePostMessage, false);
`;

export const GET: APIRoute = () => {
  return new Response(AD_SCRIPT, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
    },
  });
};
