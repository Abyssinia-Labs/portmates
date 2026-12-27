// The whole dashboard, with a pretended terminal.
import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { CommandFirst } from "../../src/dashboard.ts";
import type { Script } from "../../src/status.ts";
import type { Checkout, ProjectStatus, Status } from "../../src/types.ts";
import {
  accounting,
  atLogin,
  bakery,
  beside,
  evening,
  everyday,
  gallery,
  HOME,
  held,
  idle,
  keptOn,
  open,
  outside,
  program,
  project,
  SCRIPTS,
  shop,
  shopFailed,
  shopStopped,
  status,
  until,
  withBare,
  withGone,
  withProject,
  wrongPort,
} from "./helpers.ts";

/** A promise that a test ends when it wants to. */
function pending<T = void>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    [resolve, reject] = [yes, no];
  });
  return { promise, resolve, reject };
}

const COLORS = "\x1b]10;rgb:ffff/ffff/ffff\x1b\\\x1b]11;rgb:0000/0000/0000\x1b\\";

describe("the dashboard", { concurrency: true }, () => {
  it("shows what runs, and gives the terminal back on q", async (t) => {
    const dashboard = open(t);
    await dashboard.shows(/● accounting/);
    const { modes } = dashboard.screen;
    assert.deepEqual([modes.get("1049"), modes.get("25"), modes.get("2004")], [true, false, true]);
    assert.equal(dashboard.input.isRaw, true);

    dashboard.type("q");
    assert.equal(await dashboard.code, 0);
    assert.deepEqual([modes.get("1049"), modes.get("25"), modes.get("2004")], [false, true, false]);
    assert.equal(modes.get("7"), true);
    assert.equal(dashboard.input.isRaw, false);
    assert.equal(dashboard.input.isPaused(), true);
    assert.equal(dashboard.input.listenerCount("data"), 0);
    const { length } = dashboard.writes;
    dashboard.resize(80, 24);
    assert.equal(dashboard.writes.length, length, "nothing is written afterwards");
  });

  it("opens with art, which doesn't come back once something else was open", async (t) => {
    const dashboard = open(t, { status: everyday });
    await dashboard.shows(/● accounting/);
    assert.match(dashboard.screen.text(), /~~\\____\/~~\\____\/~~\\____\/~/);
    dashboard.type("j");
    assert.match(dashboard.screen.text(), /~~\\____\//, "moving in the list keeps it");
    dashboard.type("/");
    await dashboard.shows(/^Portmates +3 running/);
    dashboard.type("\x1b");
    await dashboard.shows(/\/ search/);
    assert.match(dashboard.screen.text(), /^Portmates +3 running/);
  });

  it("opens with art, which doesn't come back once there was no room for it", async (t) => {
    const dashboard = open(t, { status: everyday });
    await dashboard.shows(/~~\\____\//);
    dashboard.resize(100, 23);
    await dashboard.shows(/^Portmates +3 running/);
    dashboard.resize(100, 40);
    await dashboard.shows(/^Portmates +3 running/);
  });

  it("before the first read it doesn't say that there are no projects", async (t) => {
    const first = pending<Status>();
    const dashboard = open(t, { readStatus: () => first.promise });
    assert.match(dashboard.screen.text(), /Reading what runs/);
    assert.match(dashboard.screen.text(), /q quit/);
    first.resolve(status([]));
    await dashboard.shows(/No projects yet/);
  });

  it("passes each action on, for the right project", async (t) => {
    const projects = [...held.projects, gallery, bakery];
    const dashboard = open(t, { status: { ...held, projects } });
    await dashboard.shows(/travel/);
    dashboard.type("\r");
    await dashboard.shows(/Opened accounting/);
    dashboard.type("\x1b[B");
    dashboard.type("u");
    await dashboard.shows(/Plain localhost:3000 now goes to shop\./);
    dashboard.type("x");
    dashboard.type("y");
    await dashboard.shows(/› ○ shop[\s\S]*Stopped shop/);
    dashboard.type("k");
    dashboard.type("x");
    dashboard.type("y");
    await dashboard.shows(/› ○ shop[\s\S]*Stopped travel/);
    dashboard.type("j");
    dashboard.type("\r");
    await dashboard.shows(
      /› ● gallery[\s\S]*Started gallery in the background\. It keeps running when you quit\./,
    );
    dashboard.type("j");
    dashboard.type("j");
    dashboard.type("f");
    dashboard.type("y");
    await dashboard.shows(/Forgot bakery/);
    assert.deepEqual(dashboard.calls, [
      ["open", accounting.checkout],
      ["setDefault", "shop", [3000]],
      ["stopProject", shop.checkout],
      ["stopProgram", program(), 3000],
      ["startProject", gallery.checkout, gallery.start],
      ["forget", bakery.checkout],
    ]);
  });

  it("R restarts a project without a question, and shows it until it answers", async (t) => {
    const dashboard = open(t, { status: everyday });
    await dashboard.shows(/● accounting/);
    for (const key of ["j", "R"]) dashboard.type(key);
    await dashboard.shows(/› ◌ shop .*Restarting[\s\S]*Restarted shop\./);
    assert.deepEqual(dashboard.calls, [["restartProject", shop.checkout]]);
    dashboard.status = everyday;
    await dashboard.shows(/› ● shop .*Ready/);
  });

  it("a restart that fails says why, and one that goes on is finished after quitting", async (t) => {
    const failing = open(t, {
      status: everyday,
      async restartProject() {
        failing.status = beside(shopFailed);
        throw new Error("shop was started again, but ended at once.");
      },
    });
    await failing.shows(/● accounting/);
    for (const key of ["j", "R"]) failing.type(key);
    await failing.shows(/› ✕ shop .*Failed[\s\S]*shop was started again, but ended at once\./);

    let finish = () => {};
    const dashboard = open(t, {
      status: everyday,
      restartProject: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await dashboard.shows(/● accounting/);
    for (const key of ["j", "R"]) dashboard.type(key);
    await dashboard.shows(/◌ shop .*Restarting/);
    dashboard.type("q");
    await until("the line", () => dashboard.writes.join("").includes("Restarting shop…"));
    finish();
    assert.equal(await dashboard.code, 0);
  });

  it("m moves a program to Portmates after y, and then its project is selected", async (t) => {
    const dashboard = open(t, { status: outside });
    await dashboard.shows(/Started outside Portmates/);
    dashboard.type("j");
    dashboard.type("j");
    dashboard.type("m");
    await dashboard.shows(/Move travel to Portmates\?/);
    assert.deepEqual(dashboard.calls, []);
    dashboard.type("y");
    await dashboard.shows(/› ● travel[\s\S]*Moved travel to Portmates\./);
    const [port] = outside.ports;
    const travel = outside.projects.find(({ checkout }) => checkout.name === "travel");
    assert.ok(port?.holder.kind === "program");
    assert.deepEqual(dashboard.calls, [
      ["moveProject", port.holder.program, 3000, travel?.checkout, travel?.start],
    ]);
    assert.doesNotMatch(dashboard.screen.text(), /Started outside/);
  });

  it("one that was stopped but didn't start is a stopped project, with the reason", async (t) => {
    const dashboard = open(t, {
      status: outside,
      async moveProject() {
        dashboard.status = {
          ...outside,
          ports: outside.ports.map(({ port }) => ({ port, holder: { kind: "proxy" } })),
        };
        throw new Error("travel was stopped, but it could not be started");
      },
    });
    await dashboard.shows(/Started outside Portmates/);
    dashboard.type("j");
    dashboard.type("j");
    dashboard.type("m");
    dashboard.type("y");
    await dashboard.shows(/› ○ travel[\s\S]*▲ travel was stopped, but it could not be started/);
    await dashboard.shows(/enter start/);
  });

  it("i keeps a project on, and lets it stop again", async (t) => {
    const dashboard = open(t, { status: keptOn });
    await dashboard.shows(/accounting/);
    dashboard.type("j");
    await dashboard.shows(/Stays on/);
    dashboard.type("i");
    await dashboard.shows(/gallery stops by itself again when nobody uses it\./);
    assert.doesNotMatch(dashboard.screen.text(), /Stays on/);
    assert.deepEqual(
      dashboard.calls.map(([action, , keepOn]) => [action, keepOn]),
      [["setKeepOn", false]],
    );
  });

  it("l asks once, starts a project at login, and says what may keep it from that", async (t) => {
    const dashboard = open(t, { status: everyday });
    await dashboard.shows(/● accounting/);
    for (const key of ["j", "l"]) dashboard.type(key);
    await dashboard.shows(/Start shop when you log in\?/);
    dashboard.type("y");
    await dashboard.shows(/● shop {2}at login[\s\S]*shop starts when you log in from now on/);
    dashboard.type("l");
    await dashboard.shows(/shop no longer starts when you log in\./);
    assert.match(dashboard.screen.text(), /● shop {3}/);
    assert.deepEqual(
      dashboard.calls.map(([action, , autostart]) => [action, autostart]),
      [
        ["setAutostart", true],
        ["setAutostart", false],
      ],
    );

    // The next reads have to agree that it was chosen, or the message goes.
    let read = everyday;
    const warned = open(t, {
      readStatus: async () => read,
      async setAutostart(checkout) {
        read = withProject(everyday, { ...shop, checkout: { ...checkout, autostart: true } });
        return ["Nothing starts at login: it is turned off.\x1b[2J"];
      },
    });
    await warned.shows(/● accounting/);
    for (const key of ["j", "l", "y"]) warned.type(key);
    await warned.shows(
      /shop starts when you log in[^\n]*\n {2}Nothing starts at login: it is turned/,
    );
  });

  it("enter sets the port after y, and then the project is as it should be", async (t) => {
    const dashboard = open(t, { status: wrongPort });
    await dashboard.shows(/On port 5100/);
    for (const key of ["j", "\r"]) dashboard.type(key);
    await dashboard.shows(/Set recipe-book to port 5100\?/);
    dashboard.type("y");
    await dashboard.shows(
      /› ● recipe-book +5100 +Ready[\s\S]*is set to port 5100, and was started/,
    );
    assert.deepEqual(
      dashboard.calls.map(([action, change]) => [action, (change as { port: number }).port]),
      [["setPort", 5100]],
    );
  });

  it("a command to run first is told apart from the reason", async (t) => {
    const dashboard = open(t, {
      status: withBare,
      color: true,
      async startProject() {
        throw new CommandFirst(
          "bare",
          "It was not started: no packages.\nRun this first:",
          "npm ci",
        );
      },
    });
    await dashboard.shows(/shop {2}1 worktree /);
    dashboard.type("j");
    dashboard.type("\x1b[C");
    dashboard.type("j");
    dashboard.type("\r");
    await dashboard.shows(/^ {2}It was not started: no packages\.\n {2}Run this first: npm ci$/m);
    await dashboard.shows(/^ {2}Folder .*party-supplies-acec8e$/m);
  });

  it("writes nothing when nothing changed, and only the lines that did", async (t) => {
    const old = project("old", { age: 0 });
    // Long ago for the real clock, so that no duration changes during the test.
    if (old.checkout.run) old.checkout.run.startedAt = Date.now() - 50.5 * 24 * 3_600_000;
    const quiet = status([old, ...idle.projects.slice(0, 10)]);
    const dashboard = open(t, { status: quiet });
    await dashboard.shows(/● old/);
    const { length } = dashboard.writes;
    dashboard.type("z");
    dashboard.type("\x1b[A");
    // A read started by an action would come sooner, so this is the one after 2 seconds.
    await until("the next read", () => dashboard.reads === 2);
    await new Promise(setImmediate);
    assert.equal(dashboard.writes.length, length);

    dashboard.type("s");
    assert.equal(dashboard.writes.length, length + 1, "one write");
    const written = dashboard.writes.at(-1) ?? "";
    assert.match(written, /show fewer/);
    assert.doesNotMatch(written, /Portmates|● old/);
  });

  it("never reads twice at once, and reads right after an action", async (t) => {
    let going = 0;
    let most = 0;
    const reads: ReturnType<typeof pending<Status>>[] = [];
    const dashboard = open(t, {
      async readStatus() {
        going += 1;
        most = Math.max(most, going);
        const read = pending<Status>();
        reads.push(read);
        const result = await read.promise;
        going -= 1;
        return result;
      },
    });
    reads[0]?.resolve(everyday);
    await dashboard.shows(/● accounting/);
    dashboard.type("u");
    await until("the read after it", () => reads.length === 2);
    dashboard.type("\r");
    await dashboard.shows(/Opened/);
    assert.equal(reads.length, 2, "one is still going");
    reads[1]?.resolve(everyday);
    await until("another one after that", () => reads.length === 3);
    assert.equal(most, 1);
  });

  it("a read that fails leaves the last state, and the next one clears the reason", async (t) => {
    let fail = false;
    const dashboard = open(t, {
      async readStatus() {
        if (fail) throw new Error("lsof isn't there\x1b[2J");
        return everyday;
      },
    });
    await dashboard.shows(/● accounting/);
    fail = true;
    dashboard.type("u");
    await dashboard.shows(/Plain localhost:3000 now shows/);
    dashboard.type("j");
    await dashboard.shows(/▲ Reading what runs failed: lsof isn't there\n/);
    assert.match(dashboard.screen.text(), /● accounting/);
    fail = false;
    dashboard.type("\r");
    await dashboard.shows(/Opened/);
    dashboard.type("j");
    await until("no reason", () => !/failed/.test(dashboard.screen.text()), dashboard.screen);
  });

  it("the rest stays usable while something stops, and a failure is told", async (t) => {
    const stop = pending();
    const dashboard = open(t, { stopProject: () => stop.promise });
    await dashboard.shows(/● accounting/);
    dashboard.type("x");
    dashboard.type("y");
    await dashboard.shows(/◌ accounting +3000 +Stopping/);
    dashboard.type("j");
    dashboard.type("\r");
    await dashboard.shows(/Opened shop/);
    stop.reject(new Error("accounting is still running.\nEnd it with kill -9 4101."));
    await dashboard.shows(/▲ accounting is still running\.\n {2}End it with kill -9 4101\./);
    assert.match(dashboard.screen.text(), /● accounting +3000 +Ready/);
  });

  it("an action that throws at once is told too", async (t) => {
    const dashboard = open(t, {
      openWindow() {
        throw new Error("No Chrome.");
      },
    });
    await dashboard.shows(/● accounting/);
    dashboard.type("\r");
    await dashboard.shows(/▲ No Chrome\./);
  });

  it("pasted text and joined letters stop nothing", async (t) => {
    const dashboard = open(t);
    await dashboard.shows(/● accounting/);
    dashboard.type("\x1b[200~xy\x1b[201~");
    dashboard.type("\x1b[200~x");
    dashboard.type("y\r\x1b[20");
    dashboard.type("1~");
    dashboard.type("xy");
    await dashboard.shows(/Stop accounting and everything it started\?/);
    dashboard.type("\x1b[200~y\x1b[201~");
    dashboard.type("n");
    dashboard.type("/");
    dashboard.type("\x1b[200~shop\n\x1b[201~");
    await dashboard.shows(/\/ shop█ {2}1 match/);
    assert.deepEqual(dashboard.calls, []);
  });

  it("esc works alone, and an arrow that comes in pieces still is one", async (t) => {
    const dashboard = open(t);
    await dashboard.shows(/● accounting/);
    dashboard.type("/");
    await dashboard.shows(/5 matches/);
    dashboard.type("\x1b");
    await dashboard.shows(/ {2}Stopped\n/);
    dashboard.type("\x1b[");
    dashboard.type("B");
    await dashboard.shows(/› ● shop/);
  });

  it("a character that comes in pieces is one", async (t) => {
    const dashboard = open(t);
    await dashboard.shows(/● accounting/);
    dashboard.type("/");
    const bytes = Buffer.from("é");
    dashboard.input.write(bytes.subarray(0, 1));
    dashboard.input.write(bytes.subarray(1));
    await dashboard.shows(/\/ é█/);
  });

  it("draws everything again after a resize, and only listens to q when too small", async (t) => {
    const dashboard = open(t);
    await dashboard.shows(/● accounting/);
    dashboard.type("x");
    dashboard.resize(60, 20);
    assert.match(dashboard.screen.text(), /Stop accounting and everything it started\?\s/);
    assert.equal(dashboard.screen.lines()[0]?.length, 60);
    dashboard.resize(30, 5);
    assert.match(dashboard.screen.text(), /needs more room/);
    dashboard.type("y");
    dashboard.resize(100, 24);
    assert.match(dashboard.screen.text(), /Stop accounting/, "unseen, so not answered");
    assert.deepEqual(dashboard.calls, []);
    dashboard.resize(30, 5);
    dashboard.type("q");
    assert.equal(await dashboard.code, 0);
  });

  it("the terminal going away ends it", async (t) => {
    const dashboard = open(t);
    await dashboard.shows(/● accounting/);
    dashboard.input.end();
    assert.equal(await dashboard.code, 129);
  });
});

describe("quitting while something is going", { concurrency: true }, () => {
  /** Quits right after confirming to stop accounting, which ends when the test says so. */
  async function quit(t: TestContext, options: Parameters<typeof open>[1] = {}) {
    const stop = pending();
    const dashboard = open(t, { stopProject: () => stop.promise, ...options });
    await dashboard.shows(/● accounting/);
    dashboard.type("x");
    dashboard.type("y");
    const { reads } = dashboard;
    const { length } = dashboard.writes;
    dashboard.type("q");
    const settled = { code: null as number | null };
    void dashboard.code.then((code) => {
      settled.code = code;
    });
    const after = () => dashboard.writes.slice(length).join("");
    return { dashboard, stop, reads, settled, after };
  }

  it("gives the terminal back at once, says what goes on, and waits for it", async (t) => {
    const { dashboard, stop, reads, settled, after } = await quit(t);
    assert.equal(dashboard.screen.modes.get("1049"), false);
    assert.equal(dashboard.input.isRaw, false);
    assert.ok(after().endsWith("\x1b[?1049l"), "no line yet");
    await until("the line", () => after().endsWith("\x1b[?1049lStopping accounting…\n"));
    assert.equal(settled.code, null);
    stop.resolve();
    assert.equal(await dashboard.code, 0);
    assert.ok(after().endsWith("Stopping accounting…\n"), "nothing more");
    assert.deepEqual([dashboard.reads, dashboard.errors, dashboard.exits], [reads, "", []]);
  });

  it("says nothing when it is done in a moment", async (t) => {
    const { dashboard, stop, after } = await quit(t);
    stop.resolve();
    assert.equal(await dashboard.code, 0);
    assert.ok(after().endsWith("\x1b[?1049l"));
  });

  it("names everything that is going, without control characters", async (t) => {
    const evil = project("evil\x1b[2J");
    const dashboard = open(t, {
      status: status([evil, shop]),
      stopProject: () => new Promise(() => {}),
      openWindow: () => new Promise(() => {}),
    });
    await dashboard.shows(/shop/);
    for (const key of ["x", "y", "j", "\r", "q"]) dashboard.type(key);
    const line = "Stopping evil?[2J and opening shop…\n";
    await until("the line", () => dashboard.writes.at(-1) === line);
  });

  it("what there is to say about something that worked is told too, and gives 0", async (t) => {
    const answer = pending();
    const dashboard = open(t, {
      status: atLogin,
      async setAutostart() {
        await answer.promise;
        return ["It is turned off.\x1b[2J"];
      },
    });
    await dashboard.shows(/● shop/);
    for (const key of ["j", "l", "q"]) dashboard.type(key);
    answer.resolve();
    assert.equal(await dashboard.code, 0);
    assert.equal(dashboard.errors, "It is turned off.\n");
  });

  it("a failure is told as an error, and gives 1", async (t) => {
    const { dashboard, stop } = await quit(t);
    stop.reject(new Error("accounting hasn't ended.\nRun: kill -9 4101\x1b[2J"));
    assert.equal(await dashboard.code, 1);
    assert.equal(dashboard.errors, "accounting hasn't ended.\nRun: kill -9 4101\n");
  });

  it("a failure from before that was on the screen already, so it gives 0", async (t) => {
    const dashboard = open(t, { stopProject: () => Promise.reject(new Error("No.")) });
    await dashboard.shows(/● accounting/);
    dashboard.type("x");
    dashboard.type("y");
    await dashboard.shows(/▲ No\./);
    dashboard.type("q");
    assert.equal(await dashboard.code, 0);
    assert.equal(dashboard.errors, "");
  });

  it("the terminal going away ends it without waiting", async (t) => {
    const { dashboard, stop } = await quit(t);
    dashboard.input.emit("close");
    assert.equal(await dashboard.code, 129);
    await until("the exit", () => dashboard.exits.length > 0);
    stop.reject(new Error("Too late."));
    await new Promise(setImmediate);
    assert.deepEqual([dashboard.exits, dashboard.errors], [[129], ""]);
  });
});

describe("starting", { concurrency: true }, () => {
  it("a guess names the command, and starts after y", async (t) => {
    const dashboard = open(t, { status: status([bakery]) });
    await dashboard.shows(/› ○ bakery/);
    dashboard.type("\r");
    await dashboard.shows(/Start bakery with bun run dev\?/);
    assert.deepEqual(dashboard.calls, []);
    dashboard.type("y");
    await dashboard.shows(/Started bakery/);
    assert.deepEqual(dashboard.calls, [["startProject", bakery.checkout, bakery.start]]);
  });

  it("shows Starting meanwhile, and the reason when it fails", async (t) => {
    const start = pending();
    const dashboard = open(t, { status: idle, startProject: () => start.promise });
    await dashboard.shows(/› ○ shop/);
    dashboard.type("\r");
    await dashboard.shows(/› ◌ shop +3000 +Starting/);
    start.reject(new Error("shop ended at once.\n\x1b[31mNo such\x1b[0m script\x1b]0;x\x07: dev"));
    await dashboard.shows(/▲ shop ended at once\.\n {2}No such script: dev\n/);
    assert.match(dashboard.screen.text(), /› ○ shop +3000 +Stopped/);
  });

  it("one that fails a moment later isn't said to keep running", async (t) => {
    const dashboard = open(t, { status: status([shopStopped]) });
    await dashboard.shows(/› ○ shop/);
    dashboard.type("\r");
    await dashboard.shows(/● shop[\s\S]*Started shop in the background/);
    dashboard.status = status([shopFailed]);
    await dashboard.shows(/✕ shop[\s\S]*▲ shop ended with an error\. Press o to see why\./);
    assert.doesNotMatch(dashboard.screen.text(), /keeps running/);
    dashboard.type("z");
    assert.doesNotMatch(dashboard.screen.text(), /▲ shop/);
  });

  it("a read that began before the start says nothing about it", async (t) => {
    const reads: ReturnType<typeof pending<Status>>[] = [];
    const dashboard = open(t, {
      readStatus() {
        const read = pending<Status>();
        reads.push(read);
        return read.promise;
      },
    });
    const both = status([shopFailed, accounting]);
    reads[0]?.resolve(both);
    await dashboard.shows(/● accounting/);
    dashboard.type("u");
    await until("the read after it", () => reads.length === 2);
    dashboard.type("j");
    dashboard.type("\r");
    await dashboard.shows(/Started shop/);
    reads[1]?.resolve(both);
    await until("the read that began after the start", () => reads.length === 3);
    assert.match(dashboard.screen.text(), /Started shop/);
    reads[2]?.resolve(both);
    await dashboard.shows(/▲ shop ended with an error\./);
  });

  it("pasted text starts nothing", async (t) => {
    const dashboard = open(t, { status: idle });
    await dashboard.shows(/› ○ shop/);
    dashboard.type("\x1b[200~\r\n\x1b[201~");
    dashboard.type("make\r");
    dashboard.type("o");
    dashboard.type("/");
    dashboard.type("older-2\r");
    await dashboard.shows(/older-2█/);
    assert.deepEqual(dashboard.calls, []);
  });

  it("quitting right after it still starts it", async (t) => {
    const start = pending();
    const started: string[] = [];
    const dashboard = open(t, {
      status: status([shopStopped]),
      async startProject({ name }) {
        await start.promise;
        started.push(name);
      },
    });
    await dashboard.shows(/› ○ shop/);
    dashboard.type("\r");
    dashboard.type("q");
    await until("the line", () => dashboard.writes.at(-1) === "Starting shop…\n");
    start.resolve();
    assert.equal(await dashboard.code, 0);
    assert.deepEqual(started, ["shop"]);
  });
});

describe("setup, and all at once", { concurrency: true }, () => {
  it("e reads the scripts once, and enter saves what was chosen", async (t) => {
    let reads = 0;
    const dashboard = open(t, {
      status: status([shopStopped]),
      async readScripts() {
        reads += 1;
        return SCRIPTS;
      },
    });
    await dashboard.shows(/› ○ shop/);
    assert.equal(reads, 0);
    dashboard.type("e");
    await dashboard.shows(/shop setup[\s\S]*› dev +● Main/);
    dashboard.type("j");
    dashboard.type(" ");
    await dashboard.shows(/› dev:convex +\+ Alongside/);
    const { reads: before } = dashboard;
    await until("another read of the state", () => dashboard.reads > before);
    await dashboard.shows(/› dev:convex +\+ Alongside/);
    assert.deepEqual(dashboard.calls, []);
    dashboard.type("\r");
    await dashboard.shows(/› ○ shop[\s\S]*Saved what starts with shop\./);
    assert.deepEqual(dashboard.calls, [
      [
        "saveSetup",
        shopStopped.checkout,
        { start: "dev", extras: ["dev:convex"], scripts: SCRIPTS },
      ],
    ]);
    assert.equal(reads, 1);
  });

  it("scripts that come late are only for the setup that waits for them", async (t) => {
    const reads: ReturnType<typeof pending<Script[]>>[] = [];
    const dashboard = open(t, {
      status: status([shopStopped]),
      readScripts() {
        const read = pending<Script[]>();
        reads.push(read);
        return read.promise;
      },
    });
    await dashboard.shows(/› ○ shop/);
    for (const key of ["e", "\x1b[B", "\r"]) dashboard.type(key);
    await dashboard.shows(/Reading its scripts…/);
    dashboard.type("\x1b");
    await dashboard.shows(/› ○ shop/);
    dashboard.type("e");
    await until("the second read", () => reads.length === 2);
    reads[0]?.resolve([{ name: "older", text: "", command: [] }]);
    await new Promise(setImmediate);
    assert.match(dashboard.screen.text(), /Reading its scripts…/);
    reads[1]?.reject(new Error("no permission\x1b[2J"));
    await dashboard.shows(/› ○ shop[\s\S]*▲ Reading package\.json failed: no permission/);
    assert.deepEqual(dashboard.calls, []);
  });

  it("X stops all of them, and r starts them again", async (t) => {
    const dashboard = open(t, { status: evening });
    await dashboard.shows(/› ● accounting/);
    dashboard.type("X");
    await dashboard.shows(/Stop all 3 projects\?/);
    dashboard.type("y");
    await dashboard.shows(
      /These 3 ran before:[\s\S]*Stopped all 3 projects\. r starts them again\./,
    );
    dashboard.type("r");
    await dashboard.shows(/3 running[\s\S]*Started 3 projects in the background\./);
    const names = dashboard.calls.map(([action, checkouts]) => [
      action,
      (checkouts as Checkout[]).map(({ name }) => name),
    ]);
    const all = ["accounting", "bakery-bookings-004196", "gallery"];
    assert.deepEqual(names, [
      ["stopAll", all],
      ["resume", all],
    ]);
  });

  it("when a part of it fails, the rows say what became of each", async (t) => {
    const dashboard = open(t, {
      status: evening,
      async stopAll([first]) {
        const [one, ...others] = evening.projects;
        if (one?.checkout.name !== first?.name) return;
        const ended = others.map((each) => ({
          ...each,
          checkout: { ...each.checkout, run: null },
          state: "stopped" as const,
        }));
        dashboard.status = { ...evening, projects: [one as ProjectStatus, ...ended] };
        throw new Error("2 of 3 projects were stopped.\naccounting hasn't ended.");
      },
    });
    await dashboard.shows(/› ● accounting/);
    dashboard.type("X");
    dashboard.type("y");
    await dashboard.shows(
      /1 running[\s\S]*▲ 2 of 3 projects were stopped\.\n {2}accounting hasn't/,
    );
    assert.match(dashboard.screen.text(), /› ● accounting +3000 +Ready/);
    dashboard.type("x");
    await dashboard.shows(/Stop accounting/);
  });

  it("c forgets the gone ones", async (t) => {
    const dashboard = open(t, { status: withGone });
    await dashboard.shows(/› ● bakery/);
    dashboard.type("c");
    await dashboard.shows(/Forget 3 projects whose folders are gone\?/);
    dashboard.type("y");
    await dashboard.shows(/Forgot 3 projects whose folders are gone\./);
    await until("the line to go", () => !/✕/.test(dashboard.screen.text()), dashboard.screen);
  });

  it("quitting right after X still stops them, and says so", async (t) => {
    const stop = pending();
    const dashboard = open(t, { status: evening, stopAll: () => stop.promise });
    await dashboard.shows(/› ● accounting/);
    for (const key of ["X", "y", "q"]) dashboard.type(key);
    await until("the line", () => dashboard.writes.at(-1) === "Stopping all 3 projects…\n");
    stop.resolve();
    assert.equal(await dashboard.code, 0);
  });
});

describe("output", { concurrency: true }, () => {
  const printing = status([
    { ...shop, hasOutput: true },
    { ...accounting, hasOutput: true },
  ]);

  it("is read again while it is open, and not after that", async (t) => {
    let reads = 0;
    const dashboard = open(t, {
      status: printing,
      async readOutput() {
        reads += 1;
        return `Read ${reads}\n`;
      },
    });
    await dashboard.shows(/● shop/);
    assert.equal(reads, 0);
    dashboard.type("o");
    await dashboard.shows(/shop output +Ready[\s\S]*Read 1\n/);
    await dashboard.shows(/Read 2\n/);
    dashboard.type("o");
    await dashboard.shows(/Running for/);
    const { reads: before } = dashboard;
    // The status is read every 2 seconds, the output would be every second.
    await until("two more reads", () => dashboard.reads >= before + 2);
    assert.equal(reads, 2);
  });

  it("never reads twice at once, and never shows that of another project", async (t) => {
    const reads: { name: string; read: ReturnType<typeof pending<string>> }[] = [];
    const dashboard = open(t, {
      status: printing,
      readOutput({ name }) {
        const read = pending<string>();
        reads.push({ name, read });
        return read.promise;
      },
    });
    await dashboard.shows(/● shop/);
    for (const key of ["o", "o", "j", "o"]) dashboard.type(key);
    await dashboard.shows(/accounting output[\s\S]*Reading…/);
    assert.equal(reads.length, 1);
    reads[0]?.read.resolve("The first one\n");
    await until("the other one", () => reads.length === 2);
    assert.doesNotMatch(dashboard.screen.text(), /The first one/);
    reads[1]?.read.resolve("The second one\n");
    await dashboard.shows(/The second one/);
    assert.deepEqual(
      reads.map(({ name }) => name),
      ["shop", "accounting"],
    );
  });

  it("a read that fails keeps what there was, and says why", async (t) => {
    let fail = false;
    const dashboard = open(t, {
      status: printing,
      async readOutput() {
        if (fail) throw new Error("No permission\x1b[2J");
        return "Hello\n";
      },
    });
    await dashboard.shows(/● shop/);
    dashboard.type("o");
    await dashboard.shows(/Hello/);
    fail = true;
    await dashboard.shows(/Hello[\s\S]*▲ Reading the output failed: No permission\n/);
    fail = false;
    await until("no reason", () => !/failed/.test(dashboard.screen.text()), dashboard.screen);
  });

  it("nothing in it controls the terminal", async (t) => {
    // The pretended terminal throws on what it doesn't know, and on lines that are too wide.
    const evil = "\x1b]0;title\x07\x1b[2J\x1b[?1049l\x1bc\x9b5n\x1bP+q\x1b\\\x07\u202eHello\x1b[31";
    const dashboard = open(t, { status: printing, readOutput: async () => evil });
    await dashboard.shows(/● shop/);
    const { length } = dashboard.writes;
    dashboard.type("o");
    await dashboard.shows(/\?Hello\n/);
    const written = dashboard.writes.slice(length).join("");
    for (const part of ["title", "\x1b[2J", "\x1b[?1049l", "\x1bc", "\x9b", "\x1bP", "\x07"])
      assert.ok(!written.includes(part), JSON.stringify(part));
  });
});

describe("colours", { concurrency: true }, () => {
  it("the selected row gets a tint across the whole width", async (t) => {
    const dashboard = open(t, { color: true, colors: COLORS });
    await dashboard.shows(/› ● accounting/);
    await until("the tint", () => /48;/.test(dashboard.screen.styleOf("› ● accounting")));
    assert.equal(dashboard.screen.extentOf("› ● accounting"), 100);
    assert.match(dashboard.screen.styleOf("accounting       "), /^1;48;/);
    assert.equal(dashboard.screen.styleOf("shop"), "");
    assert.equal(dashboard.screen.styleOf("| _ \\___"), "1", "the name in the art");
  });

  it("an answer that comes too late is neither a tint nor keys", async (t) => {
    const dashboard = open(t, { color: true });
    await dashboard.shows(/● accounting/);
    // The next read is 2 seconds after the first one, long after the answer was due.
    await until("the next read", () => dashboard.reads === 2);
    dashboard.type("/");
    dashboard.type(COLORS.slice(0, 20));
    dashboard.type(COLORS.slice(20));
    dashboard.type("t");
    await dashboard.shows(/\/ t█/);
    assert.ok(!dashboard.writes.some((written) => /48;/.test(written)));
  });

  it("without colour it doesn't ask, and uses none", async (t) => {
    const dashboard = open(t, { color: false });
    await dashboard.shows(/● accounting/);
    dashboard.type("x");
    const written = dashboard.writes.join("");
    assert.ok(!written.includes("\x1b]"));
    // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what terminals read.
    assert.doesNotMatch(written, /\x1b\[[\d;]*(3[0-7]|48)[;m]/);
  });

  it("quitting at once waits for the answer, so that the shell doesn't get it", async (t) => {
    const dashboard = open(t, { color: true });
    dashboard.type("q");
    dashboard.type("x");
    dashboard.type(COLORS);
    assert.equal(await dashboard.code, 0);
    assert.equal(dashboard.input.readableLength, 0);
  });

  it("names from outside can't control the terminal", async (t) => {
    const evil = "\x1b[2J\x1b]0;title\x07\u009b31m\n\u202e";
    const held = program({ command: evil, dir: `${HOME}/${evil}` });
    // The pretended terminal throws on a control character it doesn't know.
    const dashboard = open(t, {
      status: {
        projects: [shop],
        ports: [{ port: 3000, holder: { kind: "program", name: evil, program: held } }],
      },
    });
    await dashboard.shows(/Holds the port/);
    dashboard.type("j");
    dashboard.type("x");
    dashboard.type("y");
    await dashboard.shows(/Stopped/);
    const written = dashboard.writes.join("");
    for (const part of ["title\x07", "\u009b", "\u202e", "\x1b]"])
      assert.ok(!written.includes(part));
  });
});
