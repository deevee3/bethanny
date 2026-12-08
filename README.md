# Bethanny

D'Vaughn's skills library as an MCP server. Every skill in the
custom-skills directory (one folder per skill, each holding a
`SKILL.md`) becomes searchable and fetchable by any MCP client —
Claude Code, Codex, Darlene, Lucas, or anything else that speaks MCP.

Bethanny reads the directory live on every call. Add a skill folder
and it is served on the next request: no restart, no rebuild, no
registry to update. She is read-only — she never writes to the
library.

## Tools

| Tool | What it does |
| --- | --- |
| `search_skills` | Keyword search across skill names, descriptions, and full instruction text. Ranked, with a snippet per hit. |
| `get_skill` | One skill's full instructions by name, plus its bundled-file list. A miss returns close name matches. |
| `list_skills` | Every skill in the library with a short description. |
| `read_skill_file` | A bundled file (reference, template, script) from inside a skill's directory. Paths are confined to that directory. |

Skills are also exposed as resources: `skill://<name>` returns the
skill's instructions as markdown, and listing resources enumerates
the whole library.

## Public read API (HTTP mode)

Alongside MCP, the HTTP transport serves a small read-only REST API
over the same catalog — this is what the website's live skills
browser reads. No auth, CORS-open, `Cache-Control: public, max-age=60`.

| Endpoint | Returns |
| --- | --- |
| `GET /api/skills` | Every skill: `name`, `dir`, `description`, `category`, `version`. `?category=` filters; `?limit=` caps. |
| `GET /api/skills?q=<query>` | Ranked keyword search (same engine as `search_skills`), with `score` and `snippet`. |
| `GET /api/skills/:name` | One skill's detail including full `body` and bundled `files`. A miss is a 404 with `suggestions`. |
| `GET /health` | `{ok, app, version, skills}` — live library count. |
| `POST /api/subscribe` | Website email signup: `{email}` → `{ok, already, emailed}`. Stores just the address (deduped) in `BETHANNY_DATA_DIR/subscribers.jsonl` for new-skill updates and sends a confirmation email from `Bethanny <hello@glenride.com>` (via Resend; `RESEND_API_KEY` must be set, otherwise `emailed:false`). Invalid shape → 400; honeypot `company` field silently ignored. |
| `GET /api/unsubscribe?token=…` | Unsubscribe confirm page (plain HTML form, no JS). Token is an HMAC of the address, keyed by a secret in `BETHANNY_DATA_DIR/.unsubscribe-secret`. Invalid token → 400. |
| `POST /api/unsubscribe` | Removes the address from `subscribers.jsonl`: `{token}` → `{ok, removed}` (JSON) or the HTML form post → success page. Every Bethanny email carries this link, plus a `List-Unsubscribe` header. |

## Run

```sh
npm install
npm run build
npm start          # node dist/server.js (stdio)
```

The skills directory defaults to `~/workspace/custom-skills`.
Override with `BETHANNY_SKILLS_DIR=/path/to/skills`.

## Connect a client

Claude Code:

```sh
claude mcp add bethanny -- node /home/hatch/workspace/projects/bethanny/dist/server.js
```

Generic `mcpServers` JSON (Claude Desktop, Codex, others):

```json
{
  "mcpServers": {
    "bethanny": {
      "command": "node",
      "args": ["/home/hatch/workspace/projects/bethanny/dist/server.js"]
    }
  }
}
```

## Develop

```sh
npm run dev    # tsx watch src/server.ts
npm test       # parser + search + live MCP handshake tests
```

Layout mirrors the Pearls MCP server: `src/bethanny.ts` (constants +
server instructions), `src/skills.ts` (loader, frontmatter parser,
search), `src/server.ts` (MCP wiring), `tests/` (tsx test files).

## Notes

- Frontmatter parsing handles plain, quoted, and block scalars, plus
  `metadata.version`. A skill with no `name:` is served under its
  directory name.
- Search ranking: name matches outweigh description matches, which
  outweigh body matches; an exact phrase match earns a bonus.
- Bethanny returns skills exactly as written on disk. She does not
  edit, summarize, or vouch for them.
