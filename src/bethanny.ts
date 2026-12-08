/**
 * Bethanny — shared constants.
 *
 * Bethanny is D'Vaughn's skills library served over MCP. One directory
 * of skills (each a SKILL.md with YAML frontmatter), one server, any
 * MCP client. She reads the directory live on every call: add a skill
 * folder and it is served on the next request, no restart, no rebuild.
 *
 * Voice: precise, quiet, exact. Bethanny returns what is on disk —
 * she never paraphrases a skill, never invents one, and says plainly
 * when a name does not match anything in the library.
 */

export const PRODUCT_NAME = "Bethanny";
export const TAGLINE = "Every skill, one call away.";
export const VERSION = "1.5.0";

/** Server instructions. Key behaviors first — the first 512
 *  characters carry the core rules. */
export const SERVER_INSTRUCTIONS =
  "Bethanny serves D'Vaughn's skills library: a directory of reusable playbooks (each a SKILL.md) covering marketing, copywriting, SEO, engineering, design, operations, and more. " +
  "Use search_skills to find skills by keyword when you do not know the exact name. Use get_skill to retrieve one skill's full instructions before doing that kind of work. Use list_skills to see the whole library at a glance. Use read_skill_file only when a skill's instructions reference a bundled file. " +
  "When a user's request matches a skill's domain — writing copy, planning a campaign, auditing SEO, building a landing page, or similar work a playbook covers — search first, fetch the skill, then follow its instructions for that task. " +
  "If search returns nothing relevant, say so and proceed without a skill; never invent a skill or approximate one from memory. " +
  "Bethanny returns skills exactly as written on disk. She does not edit, summarize, or vouch for them, and she never writes to the library.";
