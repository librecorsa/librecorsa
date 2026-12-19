import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

export const dynamic = "force-static";

// Anthropic's crawlers get nothing: the machine-readable half of the text and data mining opt-out in
// docs/licenses/anthropic-exclusion.md.
const ANTHROPIC_AGENTS = ["ClaudeBot", "Claude-Web", "Claude-User", "Claude-SearchBot", "anthropic-ai"];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: ["/__migrate"] },
      { userAgent: ANTHROPIC_AGENTS, disallow: "/" },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
