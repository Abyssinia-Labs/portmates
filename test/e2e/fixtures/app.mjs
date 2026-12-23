// A project as people write them: it only knows http://localhost:<PUBLIC>, and
// says so to its login provider. LOGIN=json answers like better-auth does.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

const { NAME, PUBLIC, PROVIDER, LOGIN } = process.env;
const site = `http://localhost:${PUBLIC}`;
const callback = `${site}/api/auth/callback`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, site);
  const cookies = Object.fromEntries(
    (req.headers.cookie ?? "").split("; ").map((pair) => pair.split("=")),
  );
  if (url.pathname === "/login") {
    const state = randomBytes(16).toString("hex");
    const to = `${PROVIDER}/authorize?${new URLSearchParams({ redirect_uri: callback, state })}`;
    res.setHeader("Set-Cookie", `state=${state}; Path=/; HttpOnly; SameSite=Lax`);
    if (LOGIN === "json") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ url: to, redirect: true }));
    } else res.writeHead(302, { Location: to }).end();
  } else if (url.pathname === "/api/auth/callback") {
    if (!cookies.state || cookies.state !== url.searchParams.get("state")) {
      res.writeHead(400).end(`${NAME}: wrong state`);
      return;
    }
    const query = new URLSearchParams({
      redirect_uri: callback,
      code: url.searchParams.get("code"),
    });
    const token = await fetch(`${PROVIDER}/token?${query}`);
    if (!token.ok) res.writeHead(400).end(`${NAME}: no token`);
    else {
      res.setHeader("Set-Cookie", `user=${NAME}; Path=/; HttpOnly; SameSite=Lax`);
      res.writeHead(302, { Location: `${site}/me` }).end();
    }
  } else if (url.pathname === "/self") {
    // A server that calls its own address has to reach itself.
    res.end(await fetch(`${site}/me`).then((reply) => reply.text()));
  } else {
    res.end(`${NAME} user=${cookies.user ?? "nobody"} host=${req.headers.host}`);
  }
});
server.listen(Number(PUBLIC), () => console.log(`${NAME} listens`));
