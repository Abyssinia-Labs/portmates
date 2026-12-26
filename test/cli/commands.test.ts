import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { registryFile } from "../../src/paths.ts";
import { PortmatesError } from "../../src/types.ts";
import { config, folder, tempFolder } from "../registry/helpers.ts";
import { fake } from "./fakes.ts";

test("help, version and mistakes in the command line", async (t) => {
  const { portmates, calls } = fake(tempFolder(t));
  for (const argv of [["--help"], ["-h"], ["help"]]) {
    const { code, out } = await portmates(...argv);
    assert.equal(code, 0);
    assert.match(out, /Usage: portmates \[command\]/);
  }
  assert.deepEqual(await portmates("--version"), { code: 0, out: "1.2.3\n", err: "" });
  for (const name of [
    "run",
    "start",
    "setup",
    "output",
    "stop",
    "resume",
    "autostart",
    "open",
    "list",
    "use",
    "doctor",
    "skill",
    "forget",
    "update",
  ]) {
    const { code, out } = await portmates(name, "--help");
    assert.equal(code, 0);
    assert.match(out, new RegExp(`^Usage: portmates ${name}`));
  }

  const mistakes: [string[], RegExp][] = [
    [[], /Usage: portmates \[command\]/],
    [["launch"], /There is no command "launch"/],
    [["toString"], /There is no command "toString"/],
    [["--nope"], /There is no option "--nope"/],
    [["list", "--all"], /Unknown option '--all'\. Run `portmates list --help`/],
    [["list", "shop"], /"shop" is one too many/],
    [["open", "a", "b"], /"b" is one too many/],
    [["forget"], /Which project\?/],
    [["stop", "shop", "--all"], /--all, not both/],
    [["forget", "shop", "--gone"], /--gone or --finished, and only one/],
    [["forget", "shop", "--finished"], /--gone or --finished, and only one/],
    [["forget", "--gone", "--finished"], /--gone or --finished, and only one/],
    [["setup", "--none", "--start", "dev"], /not both/],
    [["start", "--timeout", "5"], /only goes with --wait/],
    [["start", "--wait", "--timeout", "soon"], /number of seconds above 0/],
    [["start", "--wait", "--timeout", "0"], /number of seconds above 0/],
    [["start", "--"], /Which command\?/],
    [["start", "bun", "run", "dev"], /"run" is one too many\. Put -- before a project's command/],
    [["skill", "remove"], /There is no "remove" for the skill/],
    [["autostart", "shop"], /on or off before .*autostart on shop/],
    [["autostart", "run", "shop"], /portmates start shop/],
    [["use"], /--none/],
    [["use", "--none", "shop", "salon"], /too many/],
    [["run"], /Which command starts the project\?/],
    [["run", "--"], /Which command starts the project\?/],
    [["run", "bun", "dev", "--port", "3000"], /portmates run -- bun dev --port 3000/],
    [["run", "--watch", "--", "x"], /Unknown option '--watch'/],
  ];
  for (const [argv, message] of mistakes) {
    const { code, out, err } = await portmates(...argv);
    assert.equal(code, 2, argv.join(" "));
    assert.equal(out, "");
    assert.match(err, message);
  }
  assert.deepEqual(calls, []);
});

test("run registers the folder and passes the command and exit code on", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const { portmates, calls, context } = fake(dir);
  const runProject = context.runProject;
  context.runProject = async (options) => {
    assert.equal(options.cwd, dir);
    await runProject(options);
    return 7;
  };
  const result = await portmates("run", "--", "vite", "--help", "--", "-x");
  assert.deepEqual(result, { code: 7, out: "", err: "" });
  assert.deepEqual(calls, ["ensureProxy", "runProject shop: vite --help -- -x"]);
  assert.equal((await context.registry.read()).checkouts[0]?.dir, dir);
});

test("run goes on when the proxy fails, or never answers", async (t) => {
  const { portmates, context } = fake(folder(tempFolder(t), "shop"));
  context.ensureProxy = () => Promise.reject(new PortmatesError("Something broke."));
  const { code, err } = await portmates("run", "--", "x");
  assert.equal(code, 0);
  assert.match(err, /The proxy didn't start.*Something broke\.\n.*portmates open shop/s);

  context.ensureProxy = () => new Promise(() => {});
  assert.equal((await portmates("run", "--", "x")).code, 0);
});

test("run repeats the proxy's failure after the project ended, only in a terminal", async (t) => {
  const { portmates, context } = fake(folder(tempFolder(t), "shop"));
  context.ensureProxy = () => Promise.reject(new PortmatesError("Something broke."));
  context.runProject = async () => {
    await setImmediate();
    context.err("project output");
    return 7;
  };
  const warning = "The proxy didn't start.*Something broke\\.\\n.*portmates open shop`\\.\\n";

  const piped = await portmates("run", "--", "x");
  assert.equal(piped.code, 7);
  assert.match(piped.err, new RegExp(`^${warning}project output\\n$`, "s"));

  context.errToTerminal = true;
  const { code, err } = await portmates("run", "--", "x");
  assert.equal(code, 7);
  assert.match(err, new RegExp(`^${warning}project output\\n${warning}$`, "s"));
  assert.equal(err.match(/The proxy didn't start/g)?.length, 2);

  context.ensureProxy = async () => {};
  assert.deepEqual(await portmates("run", "--", "x"), {
    code: 7,
    out: "",
    err: "project output\n",
  });
});

test("run in a terminal still shows why the project didn't start", async (t) => {
  const { portmates, context } = fake(folder(tempFolder(t), "shop"), { errToTerminal: true });
  context.ensureProxy = () => Promise.reject(new PortmatesError("Something broke."));
  context.runProject = async () => {
    await setImmediate();
    throw new PortmatesError("shop is already running.");
  };
  const { code, err } = await portmates("run", "--", "x");
  assert.equal(code, 1);
  assert.match(err, /^The proxy didn't start.*\nshop is already running\.\n$/s);
});

test("run reports a refused start and a broken config", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const { portmates, context, calls } = fake(dir);
  context.runProject = () => Promise.reject(new PortmatesError("shop is already running."));
  assert.deepEqual(await portmates("run", "--", "x"), {
    code: 1,
    out: "",
    err: "shop is already running.\n",
  });
  calls.length = 0;
  config(dir, "{");
  const { code, err } = await portmates("run", "--", "x");
  assert.equal(code, 1);
  assert.match(err, /portmates\.json/);
  assert.deepEqual(calls, []);
});

test("run says when portmates.json now asks for another name", async (t) => {
  const root = tempFolder(t);
  const dir = folder(root, "a", "shop");
  await fake(folder(root, "b", "shop")).portmates("run", "--", "x");
  const { portmates } = fake(dir);
  assert.equal((await portmates("run", "--", "x")).err, "", "shop-2 is what the config asks for");
  config(dir, { name: "store" });
  assert.match((await portmates("run", "--", "x")).err, /registered as shop-2.*now be store/);
});

test("an unexpected failure is not dressed up as advice", async (t) => {
  const { portmates, context } = fake(folder(tempFolder(t), "shop"));
  context.runProject = () => Promise.reject(new TypeError("bug"));
  await assert.rejects(portmates("run", "--", "x"), TypeError);
});

test("open uses the current folder or a name", async (t) => {
  const root = tempFolder(t);
  const { portmates, calls, running, context } = fake(folder(root, "shop"));
  await context.registry.ensure(folder(root, "blog"));
  running.add("shop").add("blog");
  assert.deepEqual(await portmates("open"), { code: 0, out: "", err: "" });
  assert.deepEqual(await portmates("open", "Blog"), { code: 0, out: "", err: "" });
  assert.deepEqual(calls, ["openWindow shop", "openWindow blog"]);

  running.clear();
  assert.match((await portmates("open", "blog")).err, /blog isn't running.*`portmates start blog`/);

  context.openWindow = () => Promise.reject(new PortmatesError("No Chrome."));
  assert.deepEqual(await portmates("open"), { code: 1, out: "", err: "No Chrome.\n" });
});

test("an unknown name lists what there is", async (t) => {
  const root = tempFolder(t);
  const { portmates, context, calls } = fake(root);
  const error = async (name: string) => {
    const { code, err } = await portmates("open", name);
    assert.equal(code, 1);
    return err;
  };
  assert.match(await error("shop"), /no project called "shop"\. None is registered yet/);
  await context.registry.ensure(folder(root, "shop"));
  await context.registry.ensure(folder(root, "blog"));
  assert.match(await error("x\x1b[2J"), /called "x\?\[2J"\. There is blog and shop\./);
  for (const name of ["a", "b", "c", "bakery-fix"]) {
    await context.registry.ensure(folder(root, name));
  }
  assert.match(await error("fix"), /Did you mean bakery-fix\?/);
  assert.match(await error("zzz"), /portmates list/);
  assert.deepEqual(calls, []);
});

test("list fits a narrow terminal", async (t) => {
  const root = tempFolder(t);
  const dir = folder(root, "salon");
  config(dir, { apps: { web: { port: 3000 }, admin: { port: 3001 } } });
  const { portmates, context, running } = fake(root, { homeDir: root, columns: 40 });
  assert.match((await portmates("list")).out, /^No project is running/);

  await context.registry.ensure(dir);
  const long = folder(root, "a-long-parent-folder-name", "bakery-worktree");
  await context.registry.ensure(long);
  for (const name of ["one", "two", "three", "a-rather-long-name"]) {
    await context.registry.ensure(folder(root, name));
  }
  running.add("salon").add("bakery-worktree");
  await context.registry.setDefault("salon");
  await context.registry.setDefault("two");
  const { code, out } = await portmates("list");
  assert.equal(code, 0);
  assert.equal(
    out,
    `bakery-worktree
  http://bakery-worktree.localhost:3000
  …ng-parent-folder-name/bakery-worktree

salon  plain localhost:3001
  http://salon.localhost:3000  web
  http://salon.localhost:3001  admin
  ~/salon

Not running:
  a-rather-long-name, one, three
  two (plain localhost:3000)
`,
  );
  assert.ok(out.split("\n").every((line) => line.length <= 40));
  context.color = true;
  assert.ok((await portmates("list")).out.includes("\x1b[1msalon\x1b[22m"));
});

test("list is one plain line per project when piped", async (t) => {
  const root = tempFolder(t);
  const { portmates, context, running } = fake(root, { columns: null });
  assert.equal((await portmates("list")).out, "");
  const blog = folder(root, "blog");
  const shop = folder(root, "shop\t\x1b[2J");
  await context.registry.ensure(blog);
  await context.registry.ensure(shop);
  running.add("shop-2j");
  assert.equal(
    (await portmates("list")).out,
    `shop-2j\trunning\thttp://shop-2j.localhost:3000\t${root}/shop??[2J\n` +
      `blog\tstopped\thttp://blog.localhost:3000\t${blog}\n`,
  );
});

test("a damaged registry is reported by every command that reads it", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const { portmates, context } = fake(dir);
  await context.registry.ensure(dir);
  writeFileSync(registryFile(), "{");
  for (const argv of [
    ["list"],
    ["doctor"],
    ["open"],
    ["open", "shop"],
    ["use", "shop"],
    ["use", "--none"],
    ["forget", "shop", "--yes"],
    ["run", "--", "x"],
    ["start"],
    ["output", "shop"],
  ]) {
    const { code, err } = await portmates(...argv);
    assert.equal(code, 1, argv.join(" "));
    assert.match(err, /registry isn't valid JSON/);
  }
});

test("use sets and clears the default", async (t) => {
  const root = tempFolder(t);
  const dir = folder(root, "salon");
  config(dir, { apps: { web: { port: 3000 }, admin: { port: 3001 } } });
  const { portmates, context, running } = fake(root);
  await context.registry.ensure(dir);
  running.add("salon");
  assert.deepEqual(await portmates("use", "salon"), {
    code: 0,
    out: "salon now gets plain localhost:3000 and localhost:3001.\n",
    err: "",
  });
  const plain = async () =>
    (await context.registry.read()).plainLocalhost?.map(({ port, name }) => `${port} ${name}`);
  assert.deepEqual(await plain(), ["3000 salon", "3001 salon"]);
  running.clear();
  assert.match((await portmates("use", "salon")).out, /isn't running/);
  assert.equal((await portmates("use", "nope")).code, 1);
  assert.equal((await portmates("use")).code, 2);

  for (const [name, port] of [
    ["shop", 3000],
    ["canvas", 4519],
    ["8080", 8080],
  ] as const) {
    const other = folder(root, name);
    config(other, { apps: { web: { port } } });
    await context.registry.ensure(other);
    await portmates("use", name);
  }
  assert.deepEqual(await plain(), ["3001 salon", "3000 shop", "4519 canvas", "8080 8080"]);
  const said = async (...argv: string[]) => {
    const { code, out, err } = await portmates("use", ...argv);
    assert.deepEqual([code, err], [0, ""], argv.join(" "));
    return out;
  };
  const shows = (what: string) => `Plain localhost${what} the list of running projects.\n`;
  assert.equal(await said("--none", "3000"), shows(":3000 now shows"));
  assert.equal(await said("salon", "--none"), shows(":3001 now shows"));
  assert.equal(await said("--none", "salon"), "salon doesn't have plain localhost on any port.\n");
  assert.equal(await said("--none", "3000"), "No project has plain localhost:3000.\n");
  assert.deepEqual(await plain(), ["4519 canvas", "8080 8080"]);
  assert.match((await portmates("use", "--none", "nope")).err, /no project called "nope"/);
  await said("salon");
  assert.equal(await said("--none", "salon"), shows(":3000 and localhost:3001 now show"));
  assert.equal(await said("--none"), shows(" now shows"));
  assert.equal(await plain(), undefined);
});

test("use lets a new proxy take over before an older one sees the choice", async (t) => {
  const root = tempFolder(t);
  const { portmates, context, calls } = fake(root);
  await context.registry.ensure(folder(root, "shop"));
  const chosen = async () => (await context.registry.read()).plainLocalhost?.length ?? 0;
  context.ensureProxy = async () => {
    calls.push(`ensureProxy, ${await chosen()} chosen`);
  };
  context.otherProxy = () => ({ pid: 700, version: "1.0.0", older: false });
  await portmates("use", "shop");
  await portmates("use", "--none");
  assert.deepEqual(calls, [], "a newer one stays");
  context.otherProxy = () => ({ pid: 700, version: "0.2.0", older: true });
  await portmates("use", "shop");
  assert.deepEqual(calls, ["ensureProxy, 0 chosen"]);
  assert.equal(await chosen(), 1);
});

test("forget asks first, and only a yes removes anything", async (t) => {
  const root = tempFolder(t);
  const { portmates, context, calls } = fake(root);
  await context.registry.ensure(folder(root, "shop"));
  const names = async () => (await context.registry.read()).checkouts.map(({ name }) => name);

  const unasked = await portmates("forget", "shop");
  assert.equal(unasked.code, 1);
  assert.match(unasked.err, /Add --yes/);

  context.confirm = async (question) => {
    assert.equal(question, "Forget shop?");
    return false;
  };
  const declined = await portmates("forget", "shop");
  assert.equal(declined.code, 1);
  assert.match(declined.out, /logins.*files stay as they are.*Nothing was changed/s);
  assert.deepEqual(calls, []);
  assert.deepEqual(await names(), ["shop"]);

  context.confirm = async () => true;
  assert.equal((await portmates("forget", "shop")).code, 0);
  assert.deepEqual(calls, ["removeProfile shop", "removeOutput shop"]);
  assert.deepEqual(await names(), []);
});

test("forget --yes doesn't ask, and refuses while running or open", async (t) => {
  const root = tempFolder(t);
  const { portmates, context, calls, running } = fake(root, {
    confirm: () => assert.fail("asked"),
  });
  await context.registry.ensure(folder(root, "shop"));
  running.add("shop");
  assert.match((await portmates("forget", "shop", "--yes")).err, /shop is running/);
  assert.deepEqual(calls, []);
  running.clear();

  // Started while the question was on screen.
  context.confirm = async () => Boolean(running.add("shop"));
  assert.match((await portmates("forget", "shop")).err, /started just now/);
  assert.deepEqual(calls, []);
  running.clear();

  const removeProfile = context.removeProfile;
  context.removeProfile = () => Promise.reject(new PortmatesError("Its window is open."));
  assert.equal((await portmates("forget", "shop", "-y")).err, "Its window is open.\n");
  assert.equal((await context.registry.read()).checkouts.length, 1);

  context.removeProfile = removeProfile;
  assert.equal((await portmates("forget", "shop", "-y")).out, "Forgot shop.\n");
  assert.equal((await portmates("forget", "shop", "-y")).code, 1);
  assert.equal((await context.registry.read()).checkouts.length, 0);
});
