# Security

Portmates sits between your browser and your projects while you sign in, so reports are welcome,
also when you aren't sure.

## Reporting a problem

Please **don't open a public issue**. On this repository's page on GitHub, open the security tab
and choose [Report a vulnerability](https://github.com/Abyssinia-Labs/portmates/security/advisories/new).
Only the maintainers can read what you send there.

Helpful to have:

- what somebody could do, and what they need for it: a website you visit, a program on the same
  Mac, or another device in the network
- the steps, best with a small made-up project
- the output of `portmates --version`, `node --version` and `sw_vers`

Leave out real cookies, tokens, sign-in codes and `.env` files. Made-up ones show the same.

Fixes go into the newest version. Older ones don't get their own.

## What counts

Anything that breaks what the README promises under
[Privacy and security](README.md#privacy-and-security), for example:

- a website, or another device, reaches a project through the proxy
- the proxy accepts an address other than `<name>.localhost`, `localhost`, `127.0.0.1` or `[::1]`
- a sign-in ends up at another project than the one that started it, or a code or token does
- Portmates logs or stores query strings, cookies, sign-in codes, tokens, or what requests and
  replies contain
- something other than a press of the button on a stopped project's page starts it: a website,
  another project, another user of the Mac, or a request alone
- another user of the Mac can read what is in `~/.portmates`
- a project's name, folder or output makes Portmates run something, or control the terminal
- Portmates stops or changes something that it shouldn't touch
- Portmates connects to anything outside this Mac, other than for `portmates update`

## What doesn't

- **Programs of the same user on the same Mac** can reach every project, and read what that user
  can read. That is so with any dev server.
- **What a project prints** is kept as it comes, for projects in the background. If a project
  prints a secret, it is in that file, which only you can read.
- **The start command** is kept as you typed it, with any secret you put into it.
- **Problems in your projects, in their servers, or in the browser** belong to those. When Portmates
  makes such a problem worse, that counts.
