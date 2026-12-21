import { defineMiddleware } from "astro:middleware";
import { evaluateTrailingSlashRequest } from "@/utils/trailing-slash";

export const onRequest = defineMiddleware((context, next) => {
  const decision = evaluateTrailingSlashRequest(context.request.url, context.request.method);

  if (decision.action === "bad-request") {
    return new Response("Bad Request", { status: 400 });
  }

  if (decision.action === "redirect") {
    return new Response(null, {
      status: decision.status,
      headers: { Location: decision.location },
    });
  }

  return next();
});
