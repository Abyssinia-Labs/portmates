import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { PortmatesError } from "../../src/types.ts";
import { findBrowser, openWindow, removeProfile } from "../../src/window.ts";
import {
  checkout,
  fakeChrome,
  isAlive,
  lockPid,
  profile,
  quit,
  tempHome,
  until,
  wrapInApp,
} from "./helpers.ts";

const refusal = (pattern: RegExp) => (error: unknown) => {
  assert.ok(error instanceof PortmatesError, `not a PortmatesError: ${error}`);
  assert.match(error.message, pattern);
  return true;
};

test("opens the main port with every port mapped, in a private profile", async (t) => {
  const root = tempHome(t);
  const chrome = fakeChrome(root);
  const dir = profile(root, "bakery");
  await openWindow(checkout("bakery", [3001, 42001], [3000, 42000]), "/login?next=%2Fa b");

  const [args = []] = chrome.launches();
  assert.ok(args.includes(`--user-data-dir=${realpathSync(dir)}`));
  assert.ok(
    args.includes(
      "--host-resolver-rules=MAP localhost:3000 127.0.0.1:42000,MAP localhost:3001 127.0.0.1:42001",
    ),
  );
  assert.equal(args.at(-1), "http://localhost:3001/login?next=%2Fa%20b");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const unwanted = args.filter((arg) =>
    /debug|automation|test-type|insecure|disable-web/.test(arg),
  );
  assert.deepEqual(unwanted, []);
});

test("goes through macOS's open for an .app", async (t) => {
  const root = tempHome(t);
  const chrome = fakeChrome(root);
  const app = wrapInApp(root, process.env.PORTMATES_CHROME ?? "");
  process.env.PORTMATES_CHROME = app;
  const dir = profile(root, "bakery");
  await openWindow(checkout("bakery", [3000, 42000]));
  assert.ok(chrome.launches()[0]?.includes(`--user-data-dir=${realpathSync(dir)}`));
});

test("refuses a path that leads to another site, without repeating it", async (t) => {
  const root = tempHome(t);
  const chrome = fakeChrome(root);
  const paths = [
    "//evil.test/secret",
    "/\\evil.test/secret",
    "/\t/evil.test/secret",
    "https://evil.test/secret",
    "javascript:secret",
    "@evil.test/secret",
    ":80/secret",
    "",
  ];
  for (const path of paths) {
    await assert.rejects(openWindow(checkout("bakery", [3000, 42000]), path), (error) => {
      assert.doesNotMatch(String(error), /secret/);
      return refusal(/would leave http:\/\/localhost:3000/)(error);
    });
  }
  assert.deepEqual(chrome.launches(), []);
});

test("refuses names that aren't one DNS label", async (t) => {
  const root = tempHome(t);
  fakeChrome(root);
  mkdirSync(join(root, "home", "profiles"), { recursive: true });
  writeFileSync(join(root, "home", "registry.json"), "{}");
  for (const name of ["", ".", "..", "../profiles", "a/b", "a\0", "A", "-a", "a-", "a.b", "a\n"]) {
    await assert.rejects(removeProfile(name), refusal(/not a project name/));
    await assert.rejects(openWindow(checkout(name, [3000, 42000])), refusal(/not a project name/));
  }
  assert.ok(existsSync(join(root, "home", "registry.json")));
});

test("refuses ports that could add to Chrome's mapping", async (t) => {
  const root = tempHome(t);
  fakeChrome(root);
  const bad = "42000,MAP * evil.test" as unknown as number;
  await assert.rejects(openWindow(checkout("bakery", [3000, bad])), refusal(/not valid/));
});

test("opening again passes the address to the open window", async (t) => {
  const root = tempHome(t);
  const chrome = fakeChrome(root);
  const dir = profile(root, "bakery");
  await openWindow(checkout("bakery", [3000, 42000]));
  const pid = lockPid(dir);
  await openWindow(checkout("bakery", [3000, 42000]), "/second");
  await until(() => chrome.launches().length === 2, "the second launch");
  assert.equal(chrome.launches()[1]?.at(-1), "http://localhost:3000/second");
  assert.equal(lockPid(dir), pid);
});

test("explains when the ports changed since the window was opened", async (t) => {
  const root = tempHome(t);
  const chrome = fakeChrome(root);
  const dir = profile(root, "bakery");
  await openWindow(checkout("bakery", [3000, 42000]));
  const changed = checkout("bakery", [3000, 42000], [3001, 42001]);
  await assert.rejects(openWindow(changed), refusal(/old ports[\s\S]*Cmd\+Q/));
  assert.equal(chrome.launches().length, 1);

  await quit(dir);
  await openWindow(changed);
  assert.equal(chrome.launches().length, 2);
});

test("a lock left by a crash doesn't count as open", async (t) => {
  const root = tempHome(t);
  const chrome = fakeChrome(root);
  const dir = profile(root, "bakery");
  await openWindow(checkout("bakery", [3000, 42000]));
  await quit(dir, "SIGKILL");
  assert.ok(lockPid(dir), "the crash leaves its lock");
  await openWindow(checkout("bakery", [3000, 42001]));
  assert.equal(chrome.launches().length, 2);

  // The old pid now belongs to something else: this test.
  await quit(dir);
  symlinkSync(`other-host-${process.pid}`, join(dir, "SingletonLock"));
  await openWindow(checkout("bakery", [3000, 42000]));
  assert.notEqual(lockPid(dir), process.pid);
  assert.ok(isAlive(process.pid));
});

test("a Chrome that still answers counts as open, even if its command can't be read", async (t) => {
  const root = tempHome(t);
  fakeChrome(root);
  const dir = join(root, "home", "profiles", "bakery");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "Portmates Browser"), process.env.PORTMATES_CHROME ?? "");
  const socket = join(root, "socket");
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  t.after(() => server.close());
  symlinkSync(`host-${process.pid}`, join(dir, "SingletonLock"));
  symlinkSync(socket, join(dir, "SingletonSocket"));
  await assert.rejects(removeProfile("bakery"), refusal(/still open/));
  await assert.rejects(openWindow(checkout("bakery", [3000, 42000])), refusal(/old ports/));
  assert.equal(lockPid(dir), process.pid);
});

test("names a new profile after the project, and never edits an existing one", async (t) => {
  const root = tempHome(t);
  const chrome = fakeChrome(root);
  const dir = profile(root, "bakery");
  await openWindow(checkout("bakery", [3000, 42000]));
  const preferences = join(dir, "Default", "Preferences");
  assert.equal(JSON.parse(readFileSync(preferences, "utf8")).profile.name, "bakery");
  assert.ok(chrome.launches()[0]?.some((arg) => arg.startsWith("--install-autogenerated-theme=")));

  await quit(dir);
  writeFileSync(preferences, "the person's own");
  await openWindow(checkout("bakery", [3000, 42000]));
  assert.equal(readFileSync(preferences, "utf8"), "the person's own");
  assert.ok(!chrome.launches()[1]?.some((arg) => arg.startsWith("--install-autogenerated-theme=")));
});

test("removes a profile only once its window is closed", async (t) => {
  const root = tempHome(t);
  fakeChrome(root);
  const dir = profile(root, "bakery");
  const other = profile(root, "bakery-2");
  await openWindow(checkout("bakery", [3000, 42000]));
  await openWindow(checkout("bakery-2", [3000, 42001]));

  await assert.rejects(removeProfile("bakery"), refusal(/still open/));
  assert.ok(existsSync(join(dir, "Default")));
  await quit(dir);
  await removeProfile("bakery");
  assert.ok(!existsSync(dir));
  assert.ok(existsSync(join(other, "Default")));
  await removeProfile("bakery");
});

test("never follows links when removing or opening", async (t) => {
  const root = tempHome(t);
  const chrome = fakeChrome(root);
  const precious = join(root, "precious");
  mkdirSync(precious);
  writeFileSync(join(precious, "file"), "");
  const profiles = join(root, "home", "profiles");
  mkdirSync(profiles, { recursive: true });

  symlinkSync(precious, join(profiles, "linked"));
  await assert.rejects(removeProfile("linked"), refusal(/left alone/));
  await assert.rejects(openWindow(checkout("linked", [3000, 42000])), refusal(/left alone/));

  mkdirSync(join(profiles, "real"));
  symlinkSync(precious, join(profiles, "real", "inside"));
  await removeProfile("real");

  // The profiles folder itself being a link is refused too.
  renameSync(profiles, join(root, "moved"));
  mkdirSync(join(root, "moved", "bakery"));
  symlinkSync(join(root, "moved"), profiles);
  await assert.rejects(removeProfile("bakery"), refusal(/left alone/));

  assert.deepEqual(readdirSync(precious), ["file"]);
  assert.ok(existsSync(join(root, "moved", "bakery")));
  assert.deepEqual(chrome.launches(), []);
});

/** A folder with these apps in it, none of which can be started. */
function applications(root: string, ...names: string[]): string {
  const folder = join(root, "Applications");
  rmSync(folder, { recursive: true, force: true });
  for (const name of names) mkdirSync(join(folder, `${name}.app`), { recursive: true });
  return folder;
}

/** Opens bakery's window in a fake browser of this name, and quits it again. */
async function openOnceIn(root: string, name: string) {
  const chrome = fakeChrome(root);
  const app = wrapInApp(root, process.env.PORTMATES_CHROME ?? "", name);
  process.env.PORTMATES_CHROME = app;
  const dir = profile(root, "bakery");
  await openWindow(checkout("bakery", [3000, 42000]));
  await quit(dir);
  delete process.env.PORTMATES_CHROME;
  return { ...chrome, app, dir };
}

test("takes Google Chrome first, else another browser based on it", async (t) => {
  const root = tempHome(t);
  delete process.env.PORTMATES_CHROME;
  const best = [
    "Google Chrome",
    "Microsoft Edge",
    "Brave Browser",
    "Vivaldi",
    "Chromium",
    "Google Chrome Beta",
    "Google Chrome Dev",
    "Google Chrome Canary",
    "Google Chrome for Testing",
  ];
  while (best.length > 0) {
    const folder = applications(root, "Safari", "Firefox", ...best.toReversed());
    const [name = ""] = best;
    const found = await findBrowser(undefined, [join(root, "none"), folder]);
    assert.deepEqual(found, { name, app: join(folder, `${name}.app`) });
    best.shift();
  }
  await assert.rejects(
    findBrowser(undefined, [applications(root, "Safari", "Firefox")]),
    refusal(
      /No browser .*\nInstall Google Chrome, Microsoft Edge, Brave, Vivaldi or Chromium, or set/,
    ),
  );
});

test("PORTMATES_CHROME names an app, or the program in it, and has to exist", async (t) => {
  const root = tempHome(t);
  const folder = applications(root, "Google Chrome", "Vivaldi");
  const app = join(folder, "Vivaldi.app");
  for (const path of [app, `${app}/`, join(app, "Contents", "MacOS", "Vivaldi")]) {
    process.env.PORTMATES_CHROME = path;
    assert.deepEqual(await findBrowser(undefined, [folder]), { name: "Vivaldi", app });
  }
  process.env.PORTMATES_CHROME = join(root, "missing");
  await assert.rejects(findBrowser(undefined, [folder]), refusal(/PORTMATES_CHROME points to/));
  process.env.PORTMATES_CHROME = join(root, "launches");
  writeFileSync(process.env.PORTMATES_CHROME, "not a program");
  await assert.rejects(findBrowser(undefined, [folder]), refusal(/not an app or a program/));
});

test("a project stays with the browser it had first, also when Chrome is installed later", async (t) => {
  const root = tempHome(t);
  const { launches, app } = await openOnceIn(root, "Microsoft Edge");
  const folder = applications(root, "Google Chrome");
  assert.equal((await findBrowser("other", [folder])).name, "Google Chrome");
  assert.deepEqual(await findBrowser("bakery", [folder]), { name: "Microsoft Edge", app });
  await openWindow(checkout("bakery", [3000, 42000]));
  assert.equal(launches().length, 2);
  await assert.rejects(
    openWindow(checkout("bakery", [3000, 42001])),
    refusal(/Microsoft Edge only reads them when it starts/),
  );
});

test("never opens a profile in another browser than its own", async (t) => {
  const root = tempHome(t);
  const { launches, app, dir } = await openOnceIn(root, "Microsoft Edge");
  const files = () => readdirSync(dir, { recursive: true }).sort();
  const before = files();
  const other = fakeChrome(root);
  const chrome = wrapInApp(root, process.env.PORTMATES_CHROME ?? "", "Google Chrome");

  process.env.PORTMATES_CHROME = chrome;
  await assert.rejects(
    openWindow(checkout("bakery", [3000, 42000])),
    refusal(
      /belongs to Microsoft Edge, but PORTMATES_CHROME names Google Chrome\..*forget bakery/s,
    ),
  );
  assert.deepEqual(other.launches(), []);
  assert.deepEqual(files(), before);

  // The same browser somewhere else is still the same browser.
  const folder = applications(root, "Microsoft Edge", "Google Chrome");
  const moved = { name: "Microsoft Edge", app: join(folder, "Microsoft Edge.app") };
  process.env.PORTMATES_CHROME = moved.app;
  assert.deepEqual(await findBrowser("bakery", [folder]), moved);
  delete process.env.PORTMATES_CHROME;
  rmSync(app, { recursive: true });
  assert.deepEqual(await findBrowser("bakery", [folder]), moved);

  // Once it is gone, no other one steps in.
  await assert.rejects(
    findBrowser("bakery", [applications(root, "Google Chrome")]),
    refusal(/belongs to Microsoft Edge, which isn't there any more\.\nInstall it again/),
  );
  assert.deepEqual(launches(), []);
});

test("a profile from before browsers were recorded is Google Chrome's", async (t) => {
  const root = tempHome(t);
  delete process.env.PORTMATES_CHROME;
  const dir = join(root, "home", "profiles", "bakery");
  mkdirSync(join(dir, "Default"), { recursive: true });
  writeFileSync(join(dir, "Local State"), "{}");
  const folder = applications(root, "Google Chrome", "Microsoft Edge");
  assert.equal((await findBrowser("bakery", [folder])).name, "Google Chrome");

  process.env.PORTMATES_CHROME = join(folder, "Google Chrome.app");
  assert.equal((await findBrowser("bakery", [folder])).name, "Google Chrome");
  process.env.PORTMATES_CHROME = join(folder, "Microsoft Edge.app");
  await assert.rejects(findBrowser("bakery", [folder]), refusal(/belongs to Google Chrome/));
  assert.deepEqual(readdirSync(dir).sort(), ["Default", "Local State"]);
});

test("says so when the browser doesn't start, and lets another one have the profile", async (t) => {
  const root = tempHome(t);
  process.env.PORTMATES_CHROME = "/usr/bin/false";
  await assert.rejects(
    openWindow(checkout("bakery", [3000, 42000])),
    refusal(/\/usr\/bin\/false did not open a window for bakery/),
  );

  // It never used the profile, so it doesn't keep it either.
  fakeChrome(root);
  profile(root, "bakery");
  await openWindow(checkout("bakery", [3000, 42000]));
});
