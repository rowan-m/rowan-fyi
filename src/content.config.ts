import { defineCollection, z } from "astro:content";
import { file, glob } from "astro/loaders";
import { isValidTid } from "@/utils/standard-site";

const posts = defineCollection({
  loader: glob({ pattern: "**/[^_]*.{md,mdx}", base: "./src/content/posts" }),
  schema: ({ image }) =>
    z
      .object({
        title: z.string(),
        description: z.string(),
        pubDate: z.date(),
        image: image().optional(),
        imageAlt: z.string().optional(),
        location: z
          .string()
          .url()
          .refine(
            (url) => !url.startsWith("https://rowan.fyi/") || url.endsWith("/"),
            "rowan.fyi location URLs must end with a trailing slash (/)",
          )
          .optional(),
        tags: z.array(z.string()).optional(),
        blueskyUrl: z.string().url().optional(),
        mastodonUrl: z.string().url().optional(),
        standardSiteDoc: z
          .string()
          .refine(isValidTid, "standardSiteDoc must be a valid 13-character ATProto TID")
          .optional(),
      })
      .refine((data) => !data.image || Boolean(data.imageAlt?.trim()), {
        message: "Posts with an image must provide a non-empty imageAlt",
        path: ["imageAlt"],
      }),
});

const projects = defineCollection({
  loader: file("src/content/projects.yaml"),
  schema: ({ image }) =>
    z.object({
      slug: z.string().min(1),
      title: z.string().min(1),
      description: z.string().min(1),
      pubDate: z.coerce.date(),
      image: image().optional(),
      imageAlt: z.string().optional(),
      listed: z.boolean().default(true),
    }),
});

export const collections = {
  posts,
  projects,
};
