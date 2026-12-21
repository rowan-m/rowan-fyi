import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { z, type SchemaContext } from "astro:content";
import { parseFrontmatter } from "@astrojs/markdown-remark";
import { collections } from "./content.config";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const MADE_DIR = path.join(SRC_DIR, "pages", "made");
const PROJECTS_YAML_PATH = path.join(SRC_DIR, "content", "projects.yaml");

interface SafeParseSchema {
  safeParse(
    input: unknown,
  ): { success: true; data: unknown } | { success: false; error: { issues: { path: PropertyKey[] }[] } };
}

function resolveSchema<T extends { schema?: unknown }>(collection: T): SafeParseSchema {
  const schema = collection.schema;
  if (!schema) {
    throw new Error("Expected collection schema to be defined");
  }
  return (
    typeof schema === "function" ? schema({ image: (() => z.string()) as unknown as SchemaContext["image"] }) : schema
  ) as SafeParseSchema;
}

describe("collections.posts.schema", () => {
  const zodSchema = resolveSchema(collections.posts);

  const validPost = {
    title: "Test Post",
    description: "A post for testing",
    pubDate: new Date("2023-01-01"),
  };

  test("accepts valid post with minimum or full fields", () => {
    expect(zodSchema.safeParse(validPost).success).toBe(true);
    expect(
      zodSchema.safeParse({
        ...validPost,
        image: "test-image.jpg",
        imageAlt: "A test image",
        location: "https://rowan.fyi/made/test-project/",
        tags: ["test", "astro"],
        blueskyUrl: "https://bsky.app/profile/user/post/123",
        mastodonUrl: "https://mastodon.social/@user/123",
        standardSiteDoc: "3movvj4v5nz2e",
      }).success,
    ).toBe(true);
  });

  test.each([
    ["missing title", { description: validPost.description, pubDate: validPost.pubDate }, "title"],
    ["missing description", { title: validPost.title, pubDate: validPost.pubDate }, "description"],
    ["missing pubDate", { title: validPost.title, description: validPost.description }, "pubDate"],
    ["image without imageAlt", { ...validPost, image: "cover.png" }, "imageAlt"],
    ["image with blank imageAlt", { ...validPost, image: "cover.png", imageAlt: "   " }, "imageAlt"],
    ["rowan.fyi location missing trailing slash", { ...validPost, location: "https://rowan.fyi/made/x" }, "location"],
    ["non-URL location", { ...validPost, location: "not-a-url" }, "location"],
    ["non-string standardSiteDoc", { ...validPost, standardSiteDoc: 12345 }, "standardSiteDoc"],
    ["invalid standardSiteDoc TID", { ...validPost, standardSiteDoc: "not-a-valid-tid" }, "standardSiteDoc"],
    ["invalid blueskyUrl", { ...validPost, blueskyUrl: "not-a-url" }, "blueskyUrl"],
    ["invalid mastodonUrl", { ...validPost, mastodonUrl: "not-a-url" }, "mastodonUrl"],
    ["invalid tags array", { ...validPost, tags: [1, 2, 3] }, "tags"],
  ])("rejects post with %s", (_label, candidate, expectedField) => {
    const result = zodSchema.safeParse(candidate);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].path[0]).toBe(expectedField);
    }
  });
});

describe("collections.projects.schema and projects.yaml contract", () => {
  const projectsSchema = resolveSchema(collections.projects);

  test("projects.yaml covers every src/pages/made/<slug>/index.astro and passes schema validation", () => {
    const rawYaml = fs.readFileSync(PROJECTS_YAML_PATH, "utf-8");
    // Reuse Astro's YAML parser via parseFrontmatter wrapper
    const parsed = parseFrontmatter(`---\nitems:\n${rawYaml.replace(/^/gm, "  ")}\n---\n`);
    const items = parsed.frontmatter.items as Array<Record<string, unknown>>;

    expect(Array.isArray(items)).toBe(true);
    const seenSlugs = new Set<string>();

    for (const item of items) {
      const result = projectsSchema.safeParse(item);
      expect(result.success, `Invalid project entry: ${JSON.stringify(item)}`).toBe(true);
      const slug = String(item.slug);
      expect(seenSlugs.has(slug), `Duplicate slug in projects.yaml: ${slug}`).toBe(false);
      seenSlugs.add(slug);

      if (typeof item.image === "string") {
        const resolvedImg = path.resolve(path.dirname(PROJECTS_YAML_PATH), item.image);
        expect(fs.existsSync(resolvedImg), `Missing preview image for ${slug}: ${item.image}`).toBe(true);
      }
    }

    const madeSlugs = fs
      .readdirSync(MADE_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("["))
      .filter((entry) => fs.existsSync(path.join(MADE_DIR, entry.name, "index.astro")))
      .map((entry) => entry.name)
      .toSorted();

    expect([...seenSlugs].toSorted()).toEqual(madeSlugs);

    // Progressive tutorial snapshots live in building-rotavo-[step].astro and stay unlisted from projects.yaml
    expect(fs.existsSync(path.join(MADE_DIR, "building-rotavo-[step].astro"))).toBe(true);
    for (let i = 1; i <= 10; i++) {
      const slug = `building-rotavo-${String(i).padStart(2, "0")}`;
      expect(seenSlugs.has(slug), `${slug} should not be listed in projects.yaml`).toBe(false);
    }

    // Ensure email-verification has real metadata, not slug fallback
    const evp = items.find((item) => item.slug === "email-verification");
    expect(evp?.title).toContain("Email Verification Protocol");
    expect(evp?.pubDate).toBeDefined();
  });
});
