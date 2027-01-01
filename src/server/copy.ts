import type { PlatformPost } from "../shared/types.js";

export function formatPostText(post: PlatformPost) {
  const tags = post.hashtags
    .map((tag) => tag.trim().replace(/^#/, ""))
    .filter(Boolean)
    .map((tag) => `#${tag}`)
    .join(" ");
  const title = post.title.trim();
  const body = post.body.trim();
  const parts =
    post.platform === "kuaishou" && title && body.startsWith(title) ? [body, tags] : [title, body, tags];
  return parts.filter(Boolean).join("\n\n");
}
