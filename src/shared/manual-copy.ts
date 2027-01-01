import { PLATFORMS, type GeneratedPost, type Platform } from "./types.js";

export interface ParsedManualCopy {
  title: string;
  body: string;
  hashtags: string[];
}

/**
 * Platforms that do not separate title and body fields on their publish form.
 * Title and body will be merged into `body` (with `title` left empty).
 */
export const PLATFORMS_MERGE_TITLE_BODY: ReadonlySet<Platform> = new Set<Platform>(["kuaishou"]);

/**
 * Maximum number of hashtags accepted per platform ("take up to platform max" rule).
 * Platforms omitted from this map accept all parsed hashtags.
 */
export const PLATFORM_MAX_HASHTAGS: Partial<Record<Platform, number>> = {
  kuaishou: 4,
  douyin: 5,
  bilibili: 10
};

const TITLE_PREFIX_RE = /^(?:标题|题目)[:：]\s*/u;
const BODY_PREFIX_RE = /^(?:正文|内容|文案|简介|描述)[:：]\s*/u;
const TAG_PREFIX_RE = /^(?:标签|话题|tags?|hashtags?)[:：]\s*/iu;

/**
 * Checks whether a text block is a dedicated hashtag block:
 * - Either starts with an explicit `标签：` / `话题：` prefix, OR
 * - Every non-empty token (split by whitespace or common list punctuation) starts with `#`
 *   and contains non-`#` characters (excluding Markdown headings like `# 标题`).
 */
export function isHashtagBlock(block: string): boolean {
  const trimmed = block.trim();
  if (!trimmed) return false;

  if (TAG_PREFIX_RE.test(trimmed)) {
    const rest = trimmed.replace(TAG_PREFIX_RE, "").trim();
    return extractHashtagsFromBlock(rest, true).length > 0;
  }

  const lines = trimmed
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;

  for (const line of lines) {
    // Exclude Markdown headings where `#` is followed by whitespace (e.g. `# 标题`)
    if (/^#+\s/u.test(line)) return false;
    const chunks = line.split(/[\s,，、;；]+/u).filter(Boolean);
    if (chunks.length === 0) return false;
    for (const chunk of chunks) {
      if (!chunk.startsWith("#")) return false;
      if (chunk.replace(/#+/gu, "").trim().length === 0) return false;
    }
  }

  return extractHashtagsFromBlock(trimmed).length > 0;
}

/**
 * Extracts unique normalized hashtag names (without `#`) from a hashtag block,
 * preserving first-seen casing and order.
 */
export function extractHashtagsFromBlock(block: string, allowUnprefixed = false): string[] {
  const trimmed = block.trim();
  if (!trimmed) return [];

  const hasExplicitPrefix = TAG_PREFIX_RE.test(trimmed);
  const content = trimmed.replace(TAG_PREFIX_RE, "").trim();
  if (!content) return [];

  if (!hasExplicitPrefix && !allowUnprefixed && !content.includes("#")) {
    return [];
  }

  const rawTokens = content
    .split(/[#\s,，、;；]+/u)
    .map((token) => token.trim())
    .filter(Boolean);

  const seen = new Set<string>();
  const result: string[] = [];
  for (const token of rawTokens) {
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(token);
  }
  return result;
}

/**
 * Parses a single user-provided copy into `{ title, body, hashtags }` using
 * blank lines as the primary section boundary:
 *
 *   Block 1: Title
 *   <blank line>
 *   Block 2..N-1: Body (multiple paragraphs preserved with blank lines)
 *   <blank line>
 *   Last Block (with `#` tags): Hashtags
 */
export function parseManualCopy(rawText: string): ParsedManualCopy {
  const normalized = rawText.replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return { title: "", body: "", hashtags: [] };
  }

  const blocks = normalized
    .split(/\n[ \t\u3000]*\n+/u)
    .map((block) => block.trim())
    .filter(Boolean);

  if (blocks.length === 0) {
    return { title: "", body: "", hashtags: [] };
  }

  let hashtags: string[] = [];
  let contentBlocks = blocks;

  if (isHashtagBlock(blocks[blocks.length - 1])) {
    hashtags = extractHashtagsFromBlock(blocks[blocks.length - 1]);
    contentBlocks = blocks.slice(0, -1);
  }

  if (contentBlocks.length === 0) {
    return { title: "", body: "", hashtags };
  }

  if (contentBlocks.length === 1) {
    const lines = contentBlocks[0]
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    // Graceful fallback if the user pasted multi-line text without blank lines
    if (lines.length >= 2) {
      let bodyLines = lines.slice(1);
      if (hashtags.length === 0 && isHashtagBlock(bodyLines[bodyLines.length - 1])) {
        hashtags = extractHashtagsFromBlock(bodyLines[bodyLines.length - 1]);
        bodyLines = bodyLines.slice(0, -1);
      }
      const title = cleanTitle(lines[0]);
      const body = cleanBody(bodyLines.join("\n"));
      return { title, body, hashtags };
    }

    return {
      title: cleanTitle(contentBlocks[0]),
      body: "",
      hashtags
    };
  }

  const title = cleanTitle(
    contentBlocks[0]
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join(" ")
  );
  const body = cleanBody(contentBlocks.slice(1).join("\n\n"));

  return { title, body, hashtags };
}

function cleanTitle(value: string): string {
  return value.replace(TITLE_PREFIX_RE, "").trim();
}

function cleanBody(value: string): string {
  return value.replace(BODY_PREFIX_RE, "").trim();
}

/**
 * Distributes parsed manual copy across all platforms:
 * - Platforms in `PLATFORMS_MERGE_TITLE_BODY` (e.g. Kuaishou) merge title and body into `body` with `title = ""`.
 * - Hashtags are capped per platform according to `PLATFORM_MAX_HASHTAGS` ("take up to max" rule).
 */
export function buildManualDrafts(parsed: ParsedManualCopy): GeneratedPost[] {
  const title = parsed.title.trim();
  const body = parsed.body.trim();

  return PLATFORMS.map((platform) => {
    const maxHashtags = PLATFORM_MAX_HASHTAGS[platform];
    const hashtags = maxHashtags !== undefined ? parsed.hashtags.slice(0, maxHashtags) : [...parsed.hashtags];

    if (PLATFORMS_MERGE_TITLE_BODY.has(platform)) {
      return {
        platform,
        title: "",
        body: [title, body].filter(Boolean).join("\n"),
        hashtags
      };
    }

    return {
      platform,
      title,
      body,
      hashtags
    };
  });
}
