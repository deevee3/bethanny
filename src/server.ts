#!/usr/bin/env node
/**
 * Bethanny — MCP server entry point.
 *
 * Serves the skills library four ways:
 *  - search_skills   keyword search across names, descriptions, bodies
 *  - get_skill       one skill's full instructions by name
 *  - list_skills     the whole library at a glance
 *  - read_skill_file a bundled file referenced by a skill
 * and as resources: skill://<name> for every skill in the library.
 *
 * Two transports:
 *  - stdio (default) — local clients: Claude Code, Codex, Darlene.
 *  - streamable HTTP — remote clients: ChatGPT apps/connectors.
 *    Enable with BETHANNY_TRANSPORT=http or the --http flag.
 *    POST /mcp (stateless), GET /health. Port: BETHANNY_PORT or
 *    PORT, default 8791.
 *
 * Read-only by design. Bethanny never writes to the library.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import express from "express";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { PRODUCT_NAME, SERVER_INSTRUCTIONS, VERSION } from "./bethanny.js";
import {
  findSkill,
  loadSkills,
  readSkillFile,
  searchSkills,
  skillsDir,
  suggestSkills,
} from "./skills.js";

/** Every Bethanny tool is read-only against a bounded local library:
 *  no writes, no deletes, no external state. Declared for clients
 *  (ChatGPT app review reads these annotations). */
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
} as const;

const skillSummary = z.object({
  name: z.string().describe("Skill name (frontmatter `name:`, or the directory name when the skill declares none). Pass this to get_skill."),
  dir: z.string().describe("Directory name on disk — the skill's stable identifier."),
  description: z.string().describe("The skill's own description of when to use it, from its frontmatter. May be empty for skills that declare none."),
});

function buildServer(): McpServer {
  const server = new McpServer(
    { name: PRODUCT_NAME, version: VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    "search_skills",
    {
      title: "Search skills",
      description:
        "Search the skills library by keyword across skill names, descriptions, and full instruction text. Use this first when a task might match a playbook but you do not know the exact skill name — for example before writing copy, planning SEO, or building a landing page. Returns ranked matches with a snippet of the matching text; fetch the full instructions with get_skill before following one. Returns an empty result when nothing matches — in that case proceed without a skill rather than guessing.",
      annotations: READ_ONLY,
      inputSchema: {
        query: z
          .string()
          .min(1)
          .describe("Keywords describing the task or topic, e.g. 'landing page copy', 'cold email', 'seo audit'. Plain words; matching is case-insensitive."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .describe("Maximum number of matches to return (default 8, max 25)."),
      },
      outputSchema: {
        query: z.string().describe("The query as received."),
        count: z.number().describe("Number of matches returned."),
        results: z
          .array(
            skillSummary.extend({
              score: z.number().describe("Relevance score. Higher is a closer match; name matches outweigh description matches, which outweigh body matches."),
              snippet: z.string().describe("Excerpt of the skill's instructions around the first match. Empty when the match was in the name or description only."),
            }),
          )
          .describe("Ranked matches, best first."),
      },
    },
    async ({ query, limit }) => {
      const results = searchSkills(query, limit ?? 8).map((hit) => ({
        name: hit.name,
        dir: hit.dirName,
        description: hit.description,
        score: hit.score,
        snippet: hit.snippet,
      }));
      const structured = { query, count: results.length, results };
      return {
        content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
        structuredContent: structured,
      };
    },
  );

  server.registerTool(
    "get_skill",
    {
      title: "Get skill",
      description:
        "Retrieve one skill's full instructions by name. Use this after search_skills identifies the right playbook, or when the user names a skill directly. The returned body is the skill's complete instruction text exactly as written on disk — follow it as the spec for the task. If the name does not match any skill, the response lists close matches so you can retry with a corrected name; never approximate a skill from memory.",
      annotations: READ_ONLY,
      inputSchema: {
        name: z
          .string()
          .min(1)
          .describe("Skill name or directory name, e.g. 'copywriting' or 'blitz-seo'. Case-insensitive."),
      },
      outputSchema: {
        found: z.boolean().describe("Whether a skill with that name exists in the library."),
        name: z.string().optional().describe("Canonical skill name. Present when found."),
        dir: z.string().optional().describe("Directory name on disk. Present when found."),
        description: z.string().optional().describe("The skill's frontmatter description. Present when found."),
        version: z.string().optional().describe("The skill's declared version, when it declares one."),
        body: z.string().optional().describe("The skill's full instruction text (markdown, frontmatter removed). Present when found."),
        files: z
          .array(z.string())
          .optional()
          .describe("Bundled files in the skill directory besides SKILL.md, as relative paths. Read one with read_skill_file when the instructions reference it."),
        suggestions: z
          .array(z.string())
          .optional()
          .describe("Close name matches to retry with. Present when not found."),
      },
    },
    async ({ name }) => {
      const skill = findSkill(name);
      if (!skill) {
        const structured = { found: false, suggestions: suggestSkills(name) };
        return {
          content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
          structuredContent: structured,
        };
      }
      const structured = {
        found: true,
        name: skill.name,
        dir: skill.dirName,
        description: skill.description,
        version: skill.version,
        body: skill.body,
        files: skill.files,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
        structuredContent: structured,
      };
    },
  );

  server.registerTool(
    "list_skills",
    {
      title: "List skills",
      description:
        "List every skill in the library with its name and a short description. Use this to survey what playbooks exist before choosing one, or when search_skills returns nothing and you want to check whether a relevant skill exists under a different name. Descriptions are truncated for brevity — use get_skill for a skill's full text.",
      annotations: READ_ONLY,
      inputSchema: {},
      outputSchema: {
        count: z.number().describe("Total number of skills in the library."),
        skills: z.array(skillSummary).describe("Every skill, sorted by directory name."),
      },
    },
    async () => {
      const skills = loadSkills().map((s) => ({
        name: s.name,
        dir: s.dirName,
        description:
          s.description.length > 200 ? s.description.slice(0, 197) + "…" : s.description,
      }));
      const structured = { count: skills.length, skills };
      return {
        content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
        structuredContent: structured,
      };
    },
  );

  server.registerTool(
    "read_skill_file",
    {
      title: "Read skill file",
      description:
        "Read a bundled file from inside a skill's directory — a reference document, template, or script the skill's instructions point to. Use this only when get_skill returned a non-empty files list and the instructions reference one of those files. Paths are confined to the skill's own directory.",
      annotations: READ_ONLY,
      inputSchema: {
        name: z.string().min(1).describe("Skill name or directory name, as passed to get_skill."),
        path: z
          .string()
          .min(1)
          .describe("Relative path of the file inside the skill directory, exactly as listed in get_skill's files field, e.g. 'references/checklist.md'."),
      },
      outputSchema: {
        ok: z.boolean().describe("Whether the file was read."),
        name: z.string().optional().describe("Canonical skill name. Present when ok."),
        path: z.string().optional().describe("The path as requested. Present when ok."),
        content: z.string().optional().describe("The file's full text. Present when ok."),
        error: z.string().optional().describe("Why the read failed. Present when not ok."),
      },
    },
    async ({ name, path }) => {
      const skill = findSkill(name);
      if (!skill) {
        const structured = {
          ok: false,
          error: `No skill named '${name}'. Close matches: ${suggestSkills(name).join(", ") || "none"}.`,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
          structuredContent: structured,
        };
      }
      const result = readSkillFile(skill, path);
      const structured = result.ok
        ? { ok: true, name: skill.name, path, content: result.content }
        : { ok: false, error: result.error };
      return {
        content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
        structuredContent: structured,
      };
    },
  );

  server.registerResource(
    "skill",
    new ResourceTemplate("skill://{name}", {
      list: async () => ({
        resources: loadSkills().map((s) => ({
          uri: `skill://${s.name}`,
          name: s.name,
          description: s.description || undefined,
          mimeType: "text/markdown",
        })),
      }),
    }),
    {
      title: "Skill",
      description:
        "One skill's full instructions as markdown. The URI is skill://<name> using the skill's name; list resources to enumerate the library.",
      mimeType: "text/markdown",
    },
    async (uri, { name }) => {
      const skill = findSkill(String(name));
      if (!skill) throw new Error(`No skill named '${name}'.`);
      return {
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: skill.body }],
      };
    },
  );

  return server;
}

async function runStdio(): Promise<void> {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `${PRODUCT_NAME} v${VERSION} serving ${loadSkills().length} skills from ${skillsDir()} (stdio)`,
  );
}

const PAGE = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} — Bethanny</title>
<style>body{font-family:system-ui,sans-serif;max-width:44rem;margin:3rem auto;padding:0 1.25rem;line-height:1.6;color:#16233d;background:#fdfcf9}h1{font-size:1.6rem}h2{font-size:1.15rem;margin-top:2rem}a{color:#16233d}code{background:#eee7d6;padding:.1rem .35rem;border-radius:.3rem}</style>
</head><body>${body}</body></html>`;

const PRIVACY_HTML = PAGE(
  "Privacy",
  `<h1>Privacy — Bethanny</h1>
<p><strong>Last updated:</strong> 2026-12-08. <strong>Version:</strong> ${VERSION}.</p>
<p>Bethanny is a read-only skills-library MCP server. She has no accounts, no sign-in, and no auth. She serves a local directory of skill playbooks (SKILL.md files) to MCP clients.</p>
<h2>What the service receives</h2>
<ul>
<li><strong>Tool arguments only.</strong> When a client calls a tool, Bethanny receives the arguments that call needs: a search query, a skill name, or a file path inside a skill directory. Nothing else about the conversation is sent — no conversation history, no name, no contact details, no location, no device information.</li>
<li><strong>One exception: the website email form.</strong> The form at beth.glenride.com lets a visitor leave an email address to hear about new skills. If you submit it, Bethanny stores just that address — nothing else — so Glenride can send those updates, and sends a confirmation email to that address with an unsubscribe link in it. The address is never sold or shared, and there is still no account and no payment flow.</li>
</ul>
<h2>What the service logs</h2>
<ul>
<li><strong>Server console (HTTP mode).</strong> Startup and error lines are written to the server console for availability monitoring. Tool arguments are not written to any log file, and no query log is kept.</li>
<li><strong>Error log.</strong> Server errors are logged for availability monitoring only. They contain no conversation text.</li>
</ul>
<h2>What the service never does</h2>
<ul>
<li>Bethanny never writes to the skills library. No tool creates, edits, or deletes a skill or any other file.</li>
<li>Bethanny never reads outside the skills directory. Bundled-file reads are confined to the named skill's own directory.</li>
<li>Bethanny never sells or shares anything.</li>
</ul>
<h2>Retention, recipients, and your choices</h2>
<ul>
<li><strong>Retention.</strong> Tool arguments are not stored. An email address left on the website form is kept only until you ask for it to be removed, so Glenride can send new-skill updates. Server console lines are kept for availability monitoring and contain no conversation text.</li>
<li><strong>Recipients.</strong> Nobody else. Glenride operates the service; no personal data is sold, shared, or sent to third parties.</li>
<li><strong>Your choices.</strong> Every Bethanny email carries an unsubscribe link; using it removes the address. To have an email address removed, or for any privacy question, contact Glenride at <a href="mailto:dvaughn@glenride.com">dvaughn@glenride.com</a>.</li>
</ul>
<p><a href="/">Bethanny</a> · <a href="/terms">Terms</a></p>`,
);

const TERMS_HTML = PAGE(
  "Terms",
  `<h1>Terms — Bethanny</h1>
<p><strong>Last updated:</strong> 2026-12-03. <strong>Version:</strong> ${VERSION}.</p>
<p>Bethanny is a free, read-only MCP server operated by Glenride. She serves a library of skill playbooks (SKILL.md files) to MCP clients at <code>https://bethanny.glenride.com/mcp</code>.</p>
<ul>
<li><strong>Read-only.</strong> No tool creates, edits, or deletes a skill or any other file.</li>
<li><strong>Provided as-is.</strong> The library is served without warranty of any kind. Skill contents are guidance, not professional advice; you are responsible for how you use them.</li>
<li><strong>Availability.</strong> The service may change or go offline without notice.</li>
<li><strong>Ownership.</strong> The skills library is Glenride's work product. Serving a skill does not transfer ownership of it.</li>
</ul>
<p>Questions: <a href="https://glenride.com">glenride.com</a>.</p>
<p><a href="/">Bethanny</a> · <a href="/privacy">Privacy</a></p>`,
);

const HOME_HTML = PAGE(
  "Skills Library",
  `<h1>Bethanny</h1>
<p><strong>Skills Library</strong> by <a href="https://glenride.com">Glenride</a>.</p>
<p>Bethanny serves a library of reusable expert playbooks (skills) to any MCP client: search by keyword, fetch a skill's full instructions, list the library, and read bundled reference files. She is strictly read-only — she returns skills as written and never creates, edits, or deletes them.</p>
<p>MCP endpoint: <code>https://bethanny.glenride.com/mcp</code> (streamable HTTP, no auth).</p>
<p>Support: <a href="mailto:dvaughn@glenride.com">dvaughn@glenride.com</a></p>
<p><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></p>`,
);

function runHttp(): void {
  const port = Number(process.env.BETHANNY_PORT ?? process.env.PORT ?? 8791);
  const app = express();
  app.use(express.json());
  // The SDK transport rejects any POST whose Accept header lacks
  // text/event-stream (406). ChatGPT's connector setup sends
  // Accept: application/json only, so normalize the header before the
  // transport sees it. Responses are JSON (enableJsonResponse), so a
  // JSON-only client still gets parseable output.
  app.use("/mcp", (req, _res, next) => {
    const accept = req.headers.accept ?? "";
    if (!accept.includes("text/event-stream")) {
      req.headers.accept = accept
        ? `${accept}, text/event-stream`
        : "application/json, text/event-stream";
    }
    next();
  });
  // OpenAI plugin-directory domain verification. The portal issues a
  // challenge token during submission and fetches it as plain text from
  // this exact path to prove control of the MCP hostname. Public by
  // design. Set OPENAI_APPS_CHALLENGE_TOKEN (or replace the literal
  // below) with the portal-issued token, then redeploy.
  const OPENAI_APPS_CHALLENGE_TOKEN =
    process.env.OPENAI_APPS_CHALLENGE_TOKEN ?? "TOKEN_PENDING_PORTAL_ISSUE";
  app.get("/.well-known/openai-apps-challenge", (_req, res) =>
    res.type("text/plain").send(OPENAI_APPS_CHALLENGE_TOKEN),
  );
  app.get("/", (_req, res) => res.type("html").send(HOME_HTML));
  app.get("/privacy", (_req, res) => res.type("html").send(PRIVACY_HTML));
  app.get("/terms", (_req, res) => res.type("html").send(TERMS_HTML));
  app.get("/health", (_req, res) =>
    res.json({ ok: true, app: "bethanny", version: VERSION, skills: loadSkills().length }),
  );
  // Public read API over the catalog — the website's live skills
  // browser reads from here. Read-only, no auth, no writes; the same
  // loader the MCP tools use, so the API can never drift from the
  // library on disk.
  app.use("/api", (_req, res, next) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Cache-Control", "public, max-age=60");
    next();
  });
  app.options("/api/*", (_req, res) => res.status(204).end());
  const apiSummary = (s: ReturnType<typeof loadSkills>[number]) => ({
    name: s.name,
    dir: s.dirName,
    description: s.description,
    category: s.category ?? null,
    version: s.version ?? null,
  });
  app.get("/api/skills", (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const category =
      typeof req.query.category === "string" ? req.query.category.trim().toLowerCase() : "";
    if (q) {
      const limit = Math.min(25, Math.max(1, Number(req.query.limit) || 25));
      const hits = searchSkills(q, limit);
      const byDir = new Map(loadSkills().map((s) => [s.dirName, s]));
      const skills = hits
        .map((hit) => {
          const s = byDir.get(hit.dirName);
          return s ? { ...apiSummary(s), score: hit.score, snippet: hit.snippet } : null;
        })
        .filter((s) => s !== null)
        .filter((s) => !category || (s.category ?? "").toLowerCase() === category);
      return res.json({ count: skills.length, query: q, skills });
    }
    let skills = loadSkills().map(apiSummary);
    if (category) {
      skills = skills.filter((s) => (s.category ?? "").toLowerCase() === category);
    }
    const limit = Number(req.query.limit);
    if (Number.isFinite(limit) && limit > 0) skills = skills.slice(0, limit);
    return res.json({ count: skills.length, skills });
  });
  app.get("/api/skills/:name", (req, res) => {
    const skill = findSkill(req.params.name);
    if (!skill) {
      return res
        .status(404)
        .json({ found: false, suggestions: suggestSkills(req.params.name) });
    }
    return res.json({
      found: true,
      ...apiSummary(skill),
      body: skill.body,
      files: skill.files,
    });
  });
  // Website email signup — the one write on this server, and it never
  // touches the library. Stores just the address (one JSON line per
  // subscriber) in BETHANNY_DATA_DIR so Glenride can send a note when
  // new skills land. A confirmation email is sent on subscribe, and
  // every Bethanny email carries an unsubscribe link. Nothing is shared.
  // Synchronous fs in the handler serializes read-check-append, so two
  // concurrent posts cannot interleave.
  const DATA_DIR = process.env.BETHANNY_DATA_DIR ?? join(process.cwd(), "data");
  const PUBLIC_URL = (process.env.BETHANNY_PUBLIC_URL ?? "https://bethanny.glenride.com").replace(
    /\/$/,
    "",
  );
  const RESEND_API_KEY = process.env.RESEND_API_KEY ?? "";
  const FROM = "Bethanny <hello@glenride.com>";
  const escapeHtml = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  // Unsubscribe tokens are HMAC-SHA256 over the lowercase address,
  // keyed by a secret that lives in the data dir (created once, mode
  // 600, never in git) so links survive restarts and rebuilds.
  let cachedSecret: string | null = null;
  const getUnsubscribeSecret = (): string => {
    if (cachedSecret) return cachedSecret;
    const secretFile = join(DATA_DIR, ".unsubscribe-secret");
    try {
      if (existsSync(secretFile)) {
        const saved = readFileSync(secretFile, "utf8").trim();
        if (saved) {
          cachedSecret = saved;
          return saved;
        }
      }
    } catch {
      /* fall through to create one */
    }
    const fresh = randomBytes(32).toString("hex");
    try {
      mkdirSync(DATA_DIR, { recursive: true });
      writeFileSync(secretFile, fresh + "\n", { encoding: "utf8", mode: 0o600 });
    } catch (err) {
      console.error("Bethanny could not persist the unsubscribe secret:", err);
    }
    cachedSecret = fresh;
    return fresh;
  };
  const b64url = (buf: Buffer) => buf.toString("base64url");
  const makeUnsubscribeToken = (email: string): string => {
    const sig = createHmac("sha256", getUnsubscribeSecret()).update(email).digest();
    return `${b64url(Buffer.from(email, "utf8"))}.${b64url(sig)}`;
  };
  const verifyUnsubscribeToken = (token: string): string | null => {
    const [emailPart, sigPart] = token.split(".");
    if (!emailPart || !sigPart) return null;
    let email: string;
    try {
      email = Buffer.from(emailPart, "base64url").toString("utf8");
    } catch {
      return null;
    }
    if (!EMAIL_SHAPE.test(email)) return null;
    const expected = createHmac("sha256", getUnsubscribeSecret()).update(email).digest();
    let given: Buffer;
    try {
      given = Buffer.from(sigPart, "base64url");
    } catch {
      return null;
    }
    if (given.length !== expected.length) return null;
    return timingSafeEqual(given, expected) ? email : null;
  };
  const unsubscribeUrl = (email: string): string =>
    `${PUBLIC_URL}/api/unsubscribe?token=${encodeURIComponent(makeUnsubscribeToken(email))}`;
  const removeSubscriber = (email: string): boolean => {
    let raw: string;
    try {
      raw = readFileSync(SUBSCRIBERS_FILE, "utf8");
    } catch {
      return false;
    }
    const lines = raw.split("\n").filter(Boolean);
    const kept = lines.filter((line) => {
      try {
        return String(JSON.parse(line).email ?? "").toLowerCase() !== email;
      } catch {
        return true;
      }
    });
    if (kept.length === lines.length) return false;
    const tmp = `${SUBSCRIBERS_FILE}.tmp-${process.pid}`;
    writeFileSync(tmp, kept.length ? kept.join("\n") + "\n" : "", "utf8");
    renameSync(tmp, SUBSCRIBERS_FILE);
    return true;
  };
  // Confirmation email via Resend (api.resend.com). No key configured
  // means no email is sent — subscribe still stores the address and
  // reports emailed:false, so local/dev runs keep working. A send
  // failure never fails the subscribe; it is logged and reported.
  const sendConfirmationEmail = async (email: string): Promise<boolean> => {
    if (!RESEND_API_KEY) {
      console.error("Bethanny: RESEND_API_KEY is not set; confirmation email skipped.");
      return false;
    }
    const link = unsubscribeUrl(email);
    const text =
      "You're on the list.\n\nBethanny will send a short note when new skills land in the library. That's all this address is used for: no account, no sharing, no other mail.\n\nIf this wasn't you, or you'd rather not hear about new skills, unsubscribe here:\n" +
      link +
      "\n\n- Bethanny, by Glenride";
    const html = `<p>You're on the list.</p><p>Bethanny will send a short note when new skills land in the library. That's all this address is used for: no account, no sharing, no other mail.</p><p><a href="${link}">Unsubscribe</a></p><p>- Bethanny, by Glenride</p>`;
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${RESEND_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: FROM,
          to: [email],
          subject: "You're on the list - Bethanny skills updates",
          text,
          html,
          headers: { "List-Unsubscribe": `<${link}>` },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        console.error(`Bethanny: confirmation email to ${email} failed: HTTP ${res.status}`);
        return false;
      }
      return true;
    } catch (err) {
      console.error(`Bethanny: confirmation email to ${email} errored:`, err);
      return false;
    }
  };
  const SUBSCRIBERS_FILE = join(DATA_DIR, "subscribers.jsonl");
  const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const subscribeHits = new Map<string, number[]>();
  const SUBSCRIBE_LIMIT = 10; // posts per IP per window
  const SUBSCRIBE_WINDOW_MS = 10 * 60 * 1000;
  const storedEmails = (): Set<string> => {
    try {
      return new Set(
        readFileSync(SUBSCRIBERS_FILE, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            try {
              return String(JSON.parse(line).email ?? "").toLowerCase();
            } catch {
              return "";
            }
          })
          .filter(Boolean),
      );
    } catch {
      return new Set();
    }
  };
  app.post("/api/subscribe", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const body = (req.body ?? {}) as { email?: unknown; company?: unknown };
    // Honeypot: the form's hidden "company" field is empty for humans.
    // A filled one means a bot — answer ok and store nothing.
    if (typeof body.company === "string" && body.company.trim() !== "") {
      return res.json({ ok: true, already: false, emailed: false });
    }
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (email.length < 3 || email.length > 254 || !EMAIL_SHAPE.test(email)) {
      return res.status(400).json({ ok: false, error: "invalid_email" });
    }
    const ip =
      String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.ip || "unknown";
    const now = Date.now();
    const hits = (subscribeHits.get(ip) ?? []).filter((t) => now - t < SUBSCRIBE_WINDOW_MS);
    if (hits.length >= SUBSCRIBE_LIMIT) {
      return res.status(429).json({ ok: false, error: "rate_limited" });
    }
    hits.push(now);
    subscribeHits.set(ip, hits);
    try {
      const already = storedEmails().has(email);
      if (!already) {
        mkdirSync(join(SUBSCRIBERS_FILE, ".."), { recursive: true });
        appendFileSync(
          SUBSCRIBERS_FILE,
          JSON.stringify({ email, at: new Date().toISOString() }) + "\n",
          "utf8",
        );
      }
      const emailed = await sendConfirmationEmail(email);
      return res.json({ ok: true, already, emailed });
    } catch {
      return res.status(500).json({ ok: false, error: "storage_error" });
    }
  });
  // Unsubscribe flow. GET renders a confirm page (a plain form, no JS)
  // so link prefetchers can't unsubscribe anyone by fetching the URL;
  // POST removes the address from subscribers.jsonl.
  const UNSUB_INVALID_HTML = PAGE(
    "Unsubscribe — Bethanny",
    `<h1>Unsubscribe</h1><p>That unsubscribe link isn't valid. It may be from an old email. To be removed, contact <a href="mailto:dvaughn@glenride.com">dvaughn@glenride.com</a>.</p><p><a href="/">Bethanny</a></p>`,
  );
  app.get("/api/unsubscribe", (req, res) => {
    res.set("Cache-Control", "no-store");
    const token = typeof req.query.token === "string" ? req.query.token : "";
    const email = verifyUnsubscribeToken(token);
    if (!email) return res.status(400).type("html").send(UNSUB_INVALID_HTML);
    return res.type("html").send(
      PAGE(
        "Unsubscribe — Bethanny",
        `<h1>Unsubscribe</h1><p>Stop new-skill updates to <strong>${escapeHtml(email)}</strong>?</p><form method="post" action="/api/unsubscribe"><input type="hidden" name="token" value="${escapeHtml(token)}"><button type="submit">Unsubscribe</button></form><p><a href="/">Keep me subscribed</a></p>`,
      ),
    );
  });
  app.post(
    "/api/unsubscribe",
    express.urlencoded({ extended: false }),
    (req, res) => {
      res.set("Cache-Control", "no-store");
      const body = (req.body ?? {}) as { token?: unknown };
      const token = typeof body.token === "string" ? body.token : "";
      const email = verifyUnsubscribeToken(token);
      const wantsHtml =
        (req.headers.accept ?? "").includes("text/html") ||
        req.is("application/x-www-form-urlencoded");
      if (!email) {
        if (wantsHtml) return res.status(400).type("html").send(UNSUB_INVALID_HTML);
        return res.status(400).json({ ok: false, error: "invalid_token" });
      }
      const removed = removeSubscriber(email);
      if (wantsHtml) {
        return res.type("html").send(
          PAGE(
            "Unsubscribed — Bethanny",
            removed
              ? `<h1>Unsubscribed</h1><p><strong>${escapeHtml(email)}</strong> is removed. No more new-skill updates will be sent to it.</p><p><a href="/">Bethanny</a></p>`
              : `<h1>Already unsubscribed</h1><p><strong>${escapeHtml(email)}</strong> isn't on the list, so there's nothing to remove.</p><p><a href="/">Bethanny</a></p>`,
          ),
        );
      }
      return res.json({ ok: true, removed });
    },
  );
  app.post("/mcp", async (req, res) => {
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      // ChatGPT's connector setup sends Accept: application/json without
      // text/event-stream; without this the transport answers 406 and
      // setup fails. JSON responses keep every client working.
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.get("/mcp", (_req, res) => res.status(405).json({ error: "Use POST /mcp" }));
  app.delete("/mcp", (_req, res) => res.status(405).json({ error: "Use POST /mcp" }));
  // Create the unsubscribe-token secret on first boot (persisted in
  // the data dir) so links work from the very first subscribe.
  getUnsubscribeSecret();
  app.listen(port, () => {
    console.log(`${PRODUCT_NAME} v${VERSION} (MCP) listening on http://localhost:${port}/mcp`);
    console.log(`Health: http://localhost:${port}/health`);
    console.log(`Serving ${loadSkills().length} skills from ${skillsDir()}`);
  });
}

const useHttp =
  process.env.BETHANNY_TRANSPORT === "http" || process.argv.includes("--http");

(useHttp ? Promise.resolve(runHttp()) : runStdio()).catch((err) => {
  console.error("Bethanny failed to start:", err);
  process.exit(1);
});
