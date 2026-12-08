# Privacy — Bethanny

**Last updated:** 2026-12-08. **Version:** 1.5.0.

Bethanny is a read-only skills-library MCP server. She has no
accounts, no sign-in, and no auth. She serves a local directory of
skill playbooks (SKILL.md files) to MCP clients.

## What the service receives

- **Tool arguments only.** When a client calls a tool, Bethanny
  receives the arguments that call needs: a search query, a skill
  name, or a file path inside a skill directory. Nothing else about
  the conversation is sent — no conversation history, no name, no
  contact details, no location, no device information.
- **One exception: the website email form.** The form at
  beth.glenride.com lets a visitor leave an email address to hear
  about new skills. If you submit it, Bethanny stores just that
  address — nothing else — so Glenride can send those updates, and
  sends a confirmation email to that address with an unsubscribe
  link in it. The address is never sold or shared, and there is
  still no account and no payment flow.

## What the service logs

- **Server console (HTTP mode).** Startup and error lines are written
  to the server console for availability monitoring. Tool arguments
  are not written to any log file, and no query log is kept.
- **Error log.** Server errors are logged for availability monitoring
  only. They contain no conversation text.

## What the service never does

- Bethanny never writes to the skills library. No tool creates,
  edits, or deletes a skill or any other file.
- Bethanny never reads outside the skills directory. Bundled-file
  reads are confined to the named skill's own directory.
- Bethanny never sells or shares anything.

## Retention, recipients, and your choices

- **Retention.** Tool arguments are not stored. An email address left
  on the website form is kept only until you ask for it to be removed,
  so Glenride can send new-skill updates. Server console lines are
  kept for availability monitoring and contain no conversation text.
- **Recipients.** Nobody else. Glenride operates the service; no
  personal data is sold, shared, or sent to third parties.
- **Your choices.** Every Bethanny email carries an unsubscribe link;
  using it removes the address. To have an email address removed, or
  for any privacy question, contact Glenride at dvaughn@glenride.com.
