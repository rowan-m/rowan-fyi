/// <reference types="astro/client" />

declare module "*.astro" {
  const Component: Parameters<import("astro/container").experimental_AstroContainer["renderToString"]>[0];
  export default Component;
}
