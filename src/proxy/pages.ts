import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import { namedOrigin } from "./hosts.ts";
import type { Project } from "./projects.ts";

const STYLE = `
:root { color-scheme: light dark; --text: #1c1c1e; --dim: #63636b; --line: #dcdce0; --back: #fff; --link: #0b57d0; }
@media (prefers-color-scheme: dark) {
  :root { --text: #ececf0; --dim: #a0a0aa; --line: #3a3a42; --back: #17171a; --link: #8ab4f8; }
}
body { margin: 0; background: var(--back); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 34rem; margin: 0 auto; padding: 4rem 1.25rem; }
h1 { margin: 0 0 .5rem; font-size: 1.375rem; line-height: 1.3; overflow-wrap: anywhere; }
p { margin: 0 0 1rem; color: var(--dim); overflow-wrap: anywhere; }
code { font: .875em ui-monospace, monospace; color: var(--text); }
ul { margin: 1.5rem 0; padding: 0; list-style: none; border-top: 1px solid var(--line); }
li { padding: .75rem 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
a, button { color: var(--link); }
button { padding: 0; border: 0; background: none; font: inherit; text-decoration: underline; cursor: pointer; }
small { display: block; color: var(--dim); }
h2 { margin: 2.25rem 0 .25rem; font-size: 1rem; line-height: 1.4; }
.go { margin: .5rem 0 1.5rem; padding: .625rem 1.25rem; border-radius: 8px; background: var(--link); color: var(--back); font-weight: 600; text-decoration: none; }
dl { margin: 1.5rem 0 0; padding: 1rem 0 0; border-top: 1px solid var(--line); display: grid; grid-template-columns: 5rem 1fr; row-gap: .25rem; font-size: .875rem; color: var(--dim); }
form + dl { margin-top: 0; }
dd { margin: 0; overflow-wrap: anywhere; }
pre { margin: 0 0 1rem; padding: .75rem 1rem; border: 1px solid var(--line); border-radius: 8px; font: .875rem/1.6 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
`;

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": [
    "default-src 'none'",
    `style-src 'sha256-${createHash("sha256").update(STYLE).digest("base64")}'`,
    "form-action http://*.localhost:*",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
};

export interface Page {
  status: number;
  title: string;
  /** Markup: everything variable in it has been through `escapeHtml`. */
  body: string;
  /** Seconds until the page tries again by itself. */
  retry?: number;
  /** It goes to this address by itself, at once. */
  next?: string;
  /**
   * It has a button that posts to its own address. With no-referrer, a browser sends "null"
   * as the Origin of that. This one tells the page's address to nobody else either.
   */
  posts?: boolean;
}

export function sendPage(res: ServerResponse, page: Page): void {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  const refresh = page.next === undefined ? page.retry : `0; url=${escapeHtml(page.next)}`;
  const retry = refresh ? `<meta http-equiv="refresh" content="${refresh}">\n` : "";
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
${retry}<title>${escapeHtml(page.title)}</title>
<style>${STYLE}</style>
<main>
<h1>${escapeHtml(page.title)}</h1>
${page.body}
</main>
</html>
`;
  res.writeHead(page.status, {
    ...PAGE_HEADERS,
    ...(page.posts && { "Referrer-Policy": "same-origin" }),
    "Content-Length": Buffer.byteLength(html),
  });
  res.end(res.req.method === "HEAD" ? undefined : html);
}

export function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  });
  res.end(`${text}\n`);
}

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export const START = `<code>portmates run -- &lt;your dev command&gt;</code>`;

/** Projects that don't run: the ones used last, and how many others there are. */
export interface Stopped {
  recent: Project[];
  more: number;
  worktrees: number;
}

export const listPage = (status: number, running: Project[], stopped: Stopped): Page => ({
  status,
  title: running.length > 0 ? "Running projects" : "No project is running",
  body:
    (running.length > 0
      ? `<p>Each project has an address of its own.</p>
${addressList(running)}
<p>To send plain localhost to one of them, run <code>portmates use &lt;name&gt;</code>.</p>`
      : `<p>Start one from its folder with ${START}.</p>`) + stoppedList(stopped),
});

function stoppedList({ recent, more, worktrees }: Stopped): string {
  const others = [
    ...(more > 0 ? [`${more} more`] : []),
    ...(worktrees > 0 ? [`${worktrees} worktree${worktrees === 1 ? "" : "s"}`] : []),
  ];
  const rest = `${others.join(", and ")}: run <code>portmates</code> to see them all.`;
  return (
    (recent.length > 0
      ? `\n<h2>Stopped</h2>\n<p>Open one to start it.</p>\n${addressList(recent)}`
      : "") + (others.length > 0 ? `\n<p>${recent.length > 0 ? "" : "Stopped: "}${rest}</p>` : "")
  );
}

export const unknownPage = (name: string, running: Project[]): Page => ({
  status: 404,
  title: `There is no project called ${name}`,
  body: `<p>Check the name, or start the project from its folder with ${START}.</p>
${running.length > 0 ? `<p>Running now:</p>\n${addressList(running)}` : ""}`,
});

export const noSuchPortPage = (project: Project, port: number): Page => ({
  status: 404,
  title: `${project.name} has nothing on port ${port}`,
  body: `<p>Its addresses are:</p>\n${addressList([project])}`,
});

export const notAnsweringPage = (project: Project, port: number, canRetry: boolean): Page => ({
  status: 502,
  title: `${project.name} isn’t answering yet`,
  body: `<p>It is running, but nothing answers for port ${port}. Its server may still be starting.</p>
<p>${canRetry ? "This page tries again every 2 seconds." : "Try again in a moment."} If it stays like this, run <code>portmates doctor</code>.</p>`,
  ...(canRetry ? { retry: 2 } : {}),
});

export const brokenReplyPage = (project: Project): Page => ({
  status: 502,
  title: `${project.name} closed the connection`,
  body: `<p>Its server stopped before it replied. Look at its output in the terminal, then try again.</p>`,
});

/**
 * Asks which project a login belongs to. `form` is set when the provider sent
 * its reply as a form, which then has to be sent on as one.
 */
export function chooserPage(
  running: Project[],
  port: number,
  path: string,
  form: string | null,
): Page {
  const candidates = running.filter((project) => project.ports.has(port));
  const url = (project: Project) => escapeHtml(namedOrigin(project.name, port) + path);
  const items = candidates.map((project) =>
    form === null
      ? `<li><a href="${url(project)}">${escapeHtml(project.name)}</a></li>`
      : `<li><button formaction="${url(project)}">${escapeHtml(project.name)}</button></li>`,
  );
  const list = `<ul>\n${items.join("\n")}\n</ul>`;
  const fields = [...new URLSearchParams(form ?? "")].map(
    ([name, value]) =>
      `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`,
  );
  return {
    status: 200,
    title: "Which project is this login for?",
    body: `<p>Portmates didn’t see this login start. Choose the project you were logging in to.</p>
${form === null ? list : `<form method="post">\n${fields.join("\n")}\n${list}\n</form>`}`,
  };
}

function addressList(projects: Project[]): string {
  const items = projects.map((project) => {
    const links = [...project.ports.keys()].map((port) => {
      const url = escapeHtml(namedOrigin(project.name, port));
      return `<small><a href="${url}/">${url}</a></small>`;
    });
    return `<li>${escapeHtml(project.name)}${links.join("")}</li>`;
  });
  return `<ul>\n${items.join("\n")}\n</ul>`;
}
