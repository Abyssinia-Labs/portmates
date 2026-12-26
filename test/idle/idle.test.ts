import assert from "node:assert/strict";
import { test } from "node:test";
import { ESTABLISHED, LISTEN, type Look, type Socket } from "../../src/idle/connections.ts";
import { IdleWatch, LOOK_MS } from "../../src/idle.ts";
import type { Checkout, RegistryState } from "../../src/types.ts";

const HOUR = 3_600_000;
const TIME_WAIT = 10;
const CLOSE_WAIT = 5;
const PORT = 42_000;
const OWN = 501;
const STRANGER = 900;

/** A Mac on which time passes only when a test says so. */
function setup() {
  const state: RegistryState = { version: 1, checkouts: [], defaultName: null };
  const mac = {
    now: 5_000,
    wake: "a",
    lingerMs: 30_000,
    readable: true,
    /** How long a look takes. */
    lookMs: 0,
    sockets: [] as Socket[],
    looks: 0,
  };
  const stopped: string[] = [];
  const noted: { name: string; usedAt?: number }[] = [];
  const log: string[] = [];
  const asked: string[][] = [];
  const fail = { ownPids: false, stop: false, read: false, hang: false };
  /** Called after each look, so that something can happen right behind it. */
  const after = { look() {} };
  const watch = new IdleWatch(
    {
      registry: {
        async read() {
          if (fail.read) throw new Error("unreadable");
          return structuredClone(state);
        },
        async noteRun(name, pid, { usedAt }) {
          const run = state.checkouts.find((checkout) => checkout.name === name)?.run;
          assert.equal(run?.pid, pid);
          if (run && usedAt !== undefined) run.usedAt = usedAt;
          noted.push({ name, ...(usedAt !== undefined && { usedAt }) });
        },
      },
      async ownPids(checkouts) {
        asked.push(checkouts.map(({ name }) => name));
        if (fail.hang) return new Promise(() => {});
        if (fail.ownPids) throw new Error("no ps");
        return new Map(checkouts.map(({ name }) => [name, new Set([OWN])]));
      },
      async stop({ name }) {
        stopped.push(name);
        if (fail.stop) throw new Error("it hangs");
      },
      log: (message) => log.push(message),
    },
    {
      async look(ports): Promise<Look | null> {
        mac.looks += 1;
        mac.now += mac.lookMs;
        if (fail.hang) return new Promise(() => {});
        if (!mac.readable) return null;
        const sockets = mac.sockets.filter(
          ({ localPort, remotePort }) => ports.has(localPort) || ports.has(remotePort),
        );
        const { lingerMs, wake } = mac;
        after.look();
        return { sockets, lingerMs, wake };
      },
      now: () => mac.now,
      date: () => 1_800_000_000_000 + mac.now,
      patienceMs: 1,
    },
  );
  const add = (name: string, port = PORT, more: Partial<Checkout> = {}): Checkout => {
    const checkout: Checkout = {
      name,
      dir: `/projects/${name}`,
      ports: [{ app: "web", publicPort: 3000, privatePort: port }],
      run: { pid: port, startedAt: 1, background: true },
      ...more,
    };
    state.checkouts.push(checkout);
    mac.sockets.push(listening(port));
    return checkout;
  };
  /** Looks as often as in real life, for this long. */
  const pass = async (ms: number, during?: () => void): Promise<void> => {
    for (let passed = 0; passed < ms; passed += LOOK_MS) {
      during?.();
      await watch.look();
      mac.now += LOOK_MS;
    }
  };
  return { state, mac, stopped, noted, log, asked, fail, after, add, pass, watch };
}

const listening = (localPort: number): Socket => ({
  localPort,
  remotePort: 0,
  state: LISTEN,
  pid: OWN,
  uid: 501,
  received: 0,
  sent: 0,
});

/** The end of whoever connects. */
const client = (more: Partial<Socket> = {}): Socket => ({
  localPort: 60_000,
  remotePort: PORT,
  state: TIME_WAIT,
  pid: STRANGER,
  uid: 501,
  received: 352,
  sent: 79,
  ...more,
});

/** The project's end. */
const server = (more: Partial<Socket> = {}): Socket => ({
  localPort: PORT,
  remotePort: 60_000,
  state: TIME_WAIT,
  pid: OWN,
  uid: 501,
  received: 131,
  sent: 300,
  ...more,
});

/** Something happens once after 3 hours. Says whether the project was still on an hour and a half later. */
async function survives(...sockets: Socket[]): Promise<boolean> {
  const { mac, stopped, add, pass } = setup();
  add("shop");
  await pass(3 * HOUR);
  mac.sockets.push(...sockets);
  await pass(LOOK_MS);
  mac.sockets = [listening(PORT)];
  await pass(1.5 * HOUR);
  return stopped.length === 0;
}

test("a project that nobody uses is stopped once, after 4 hours", async () => {
  const { stopped, log, add, pass, state } = setup();
  add("shop");
  await pass(4 * HOUR);
  assert.deepEqual(stopped, []);
  await pass(LOOK_MS);
  assert.deepEqual(stopped, ["shop"]);
  assert.deepEqual(log, ["stopping shop: nobody used it for 4 hours"]);
  (state.checkouts[0] as Checkout).run = null;
  await pass(5 * HOUR);
  assert.deepEqual(stopped, ["shop"]);
});

test("one short request counts, whichever side closed it", async () => {
  assert.equal(await survives(client()), true);
  // Its other end is gone, so nobody can tell who it was.
  assert.equal(await survives(server()), true);
});

test("a request without an answer counts too", async () => {
  assert.equal(await survives(client({ received: 0 })), true);
});

test("checking whether a port answers doesn't count", async () => {
  const nothing = { received: 52, sent: 0 };
  assert.equal(await survives(client(nothing)), false);
  assert.equal(await survives(server(nothing)), false);
  // Seen in the instant in which it is open.
  const open = { state: ESTABLISHED, received: 0, sent: 0 };
  assert.equal(await survives(client(open), server(open)), false);
});

test("checks every 2 seconds, as by an open dashboard, never count", async () => {
  const { mac, stopped, add, pass, asked } = setup();
  add("shop");
  let port = 50_000;
  await pass(4 * HOUR + LOOK_MS, () => {
    const checks = Array.from({ length: 10 }, () =>
      client({ localPort: port++, received: 52, sent: 0 }),
    );
    mac.sockets = [listening(PORT), ...checks];
  });
  assert.deepEqual(stopped, ["shop"]);
  assert.deepEqual(asked, []);
});

test("an open connection counts for as long as it is open, even without a word", async () => {
  for (const said of [{}, { received: 0, sent: 0 }]) {
    const { mac, stopped, add, pass } = setup();
    add("shop");
    const both = [client, server].map((end) => end({ state: ESTABLISHED, ...said }));
    mac.sockets.push(...both);
    await pass(10 * HOUR);
    assert.deepEqual(stopped, []);
    mac.sockets = [listening(PORT)];
    await pass(4 * HOUR + LOOK_MS);
    assert.deepEqual(stopped, ["shop"]);
  }
});

test("a connection from another device counts, though only one end of it is here", async () => {
  const { mac, stopped, add, pass } = setup();
  add("shop");
  mac.sockets.push(server({ state: ESTABLISHED }));
  await pass(10 * HOUR);
  assert.deepEqual(stopped, []);
});

test("a connection that one side closed long ago doesn't count for good", async () => {
  for (const end of [client, server]) {
    const { mac, stopped, add, pass } = setup();
    add("shop");
    mac.sockets.push(end({ state: CLOSE_WAIT }));
    await pass(4 * HOUR + 2 * LOOK_MS);
    assert.deepEqual(stopped, ["shop"]);
  }
});

test("a request on a connection that was open and silent before counts", async () => {
  const { mac, stopped, add, pass } = setup();
  add("shop");
  await pass(3 * HOUR);
  mac.sockets.push(client({ state: ESTABLISHED, received: 0, sent: 0 }));
  await pass(LOOK_MS);
  mac.sockets = [listening(PORT), client()];
  await pass(LOOK_MS);
  mac.sockets = [listening(PORT)];
  await pass(3.9 * HOUR);
  assert.deepEqual(stopped, []);
});

test("what the project does with its own port doesn't count", async () => {
  const { mac, stopped, add, pass, asked } = setup();
  add("shop");
  const own = { pid: OWN, state: ESTABLISHED };
  mac.sockets.push(client(own), server(own));
  await pass(3 * HOUR);
  // Then only the project's end is left, which alone wouldn't say whose it was.
  mac.sockets = [listening(PORT), server()];
  await pass(LOOK_MS);
  mac.sockets = [listening(PORT)];
  await pass(HOUR);
  assert.deepEqual(stopped, ["shop"]);
  assert.equal(asked.length, 1, "its processes are only looked up for a new client");
});

test("a client that ps doesn't know, or that can't be looked up, counts", async () => {
  const { mac, stopped, add, pass, fail } = setup();
  fail.ownPids = true;
  add("shop");
  mac.sockets.push(client({ pid: OWN, state: ESTABLISHED }));
  await pass(5 * HOUR);
  assert.deepEqual(stopped, []);
});

test("a pid that belonged to the project once is looked up again later", async () => {
  const { mac, add, pass, asked } = setup();
  add("shop");
  mac.sockets.push(client({ pid: OWN }));
  await pass(LOOK_MS);
  mac.sockets = [listening(PORT)];
  await pass(LOOK_MS);
  mac.sockets.push(client({ pid: OWN }));
  await pass(LOOK_MS);
  assert.equal(asked.length, 2);
});

test("the proxy itself is never taken for the project", async () => {
  const { mac, noted, add, pass, asked } = setup();
  add("shop");
  mac.sockets.push(client({ pid: process.pid }));
  await pass(LOOK_MS);
  assert.equal(noted.length, 1);
  assert.deepEqual(asked, []);
});

test("after the Mac slept, however briefly, a project gets its full time again", async () => {
  for (const asleep of [8 * HOUR, 1_000]) {
    const { mac, stopped, add, pass } = setup();
    add("shop");
    await pass(3.9 * HOUR);
    mac.now += asleep;
    mac.wake = "b";
    await pass(4 * HOUR);
    assert.deepEqual(stopped, []);
    await pass(LOOK_MS);
    assert.deepEqual(stopped, ["shop"]);
  }
});

test("everything is read and looked at once more right before stopping", async () => {
  type Setup = ReturnType<typeof setup>;
  const runOf = ({ state }: Setup) =>
    (state.checkouts[0] as Checkout).run as { [key: string]: unknown };
  const changes: Record<string, (s: Setup) => void> = {
    "kept on": ({ state }) => {
      (state.checkouts[0] as Checkout).keepOn = true;
    },
    "never stopped": ({ state }) => {
      state.idleHours = 0;
    },
    "allowed longer": ({ state }) => {
      state.idleHours = 8;
    },
    "another run with the same pid": (s) => {
      runOf(s).startedAt = 2;
    },
    "another run": (s) => {
      runOf(s).pid = 77;
    },
    "in a terminal": (s) => {
      runOf(s).background = false;
    },
    "being stopped already": (s) => {
      runOf(s).stop = "one";
    },
    ended: ({ state }) => {
      (state.checkouts[0] as Checkout).run = null;
    },
    "noted as used": (s) => {
      runOf(s).usedAt = 5;
    },
    forgotten: ({ state }) => {
      state.checkouts = [];
    },
    used: ({ mac }) => {
      mac.sockets.push(client());
    },
    unreadable: ({ fail }) => {
      fail.read = true;
    },
    "without an answer about connections": ({ mac }) => {
      mac.readable = false;
    },
  };
  for (const [what, change] of Object.entries(changes)) {
    const s = setup();
    s.add("shop");
    await s.pass(4 * HOUR);
    // Right after the look that finds it unused for long enough.
    s.after.look = () => {
      s.after.look = () => {};
      change(s);
    };
    await s.pass(LOOK_MS);
    assert.deepEqual(s.stopped, [], what);
    assert.deepEqual(s.log, [], what);
  }
});

test("a new watch, as after the proxy restarted, stops nothing at once", async () => {
  const { stopped, add, pass, state } = setup();
  const more = { run: { pid: 1, startedAt: 1, background: true, usedAt: 1 } };
  add("shop", 42_000, more);
  add("blog", 42_001, more);
  await pass(4 * HOUR);
  assert.deepEqual(stopped, []);
  assert.equal(state.checkouts.length, 2);
});

test("no answer in time counts as used, and the next look goes on", async () => {
  const { stopped, add, pass, fail } = setup();
  add("shop");
  await pass(3.9 * HOUR);
  fail.hang = true;
  await pass(2 * LOOK_MS);
  fail.hang = false;
  await pass(4 * HOUR);
  assert.deepEqual(stopped, []);
  await pass(LOOK_MS);
  assert.deepEqual(stopped, ["shop"]);
});

test("when there was no look for too long, somebody may have used it", async () => {
  const cases: ((s: ReturnType<typeof setup>) => Promise<void>)[] = [
    async ({ mac }) => {
      mac.now += 15_000;
    },
    async ({ mac, pass }) => {
      mac.lookMs = 15_000;
      await pass(LOOK_MS);
      mac.lookMs = 0;
    },
    async ({ mac, pass }) => {
      mac.readable = false;
      await pass(LOOK_MS);
      mac.readable = true;
    },
    async ({ fail, pass }) => {
      fail.read = true;
      await pass(LOOK_MS);
      fail.read = false;
    },
    // Somebody told this Mac to forget closed connections sooner.
    async ({ mac, pass }) => {
      mac.lingerMs = 2_000;
      await pass(LOOK_MS);
      mac.lingerMs = 30_000;
    },
  ];
  for (const [index, disturb] of cases.entries()) {
    const s = setup();
    s.add("shop");
    await s.pass(3 * HOUR);
    await disturb(s);
    await s.pass(3.9 * HOUR);
    assert.deepEqual(s.stopped, [], `case ${index}`);
    await s.pass(0.2 * HOUR);
    assert.deepEqual(s.stopped, ["shop"], `case ${index}`);
  }
});

test("a project that listens nowhere, or elsewhere, isn't stopped", async () => {
  const { mac, stopped, add, pass, state } = setup();
  add("silent", 42_001);
  mac.sockets = [];
  const run = { pid: 7, startedAt: 1, background: true, elsewhere: [5173] };
  add("moved", 42_002, { run });
  await pass(9 * HOUR);
  assert.deepEqual(stopped, []);
  assert.equal(state.checkouts.length, 2);
});

test("only background runs that may be stopped are watched, and otherwise nothing is looked at", async () => {
  const { mac, stopped, add, pass, state } = setup();
  add("terminal", 42_001, { run: { pid: 1, startedAt: 1 } });
  add("kept", 42_002, { keepOn: true });
  add("at login", 42_006, { autostart: true });
  add("ended", 42_003, { run: null });
  add("stopping", 42_004, { run: { pid: 4, startedAt: 1, background: true, stop: "one" } });
  await pass(5 * HOUR);
  assert.equal(mac.looks, 0);
  add("shop", 42_005);
  state.idleHours = 0;
  await pass(5 * HOUR);
  assert.equal(mac.looks, 0);
  assert.deepEqual(stopped, []);
});

test("changed settings count while it runs", async () => {
  const { stopped, add, pass, state } = setup();
  const shop = add("shop");
  add("blog", 42_001);
  await pass(2 * HOUR);
  state.idleHours = 1;
  shop.keepOn = true;
  await pass(LOOK_MS);
  assert.deepEqual(stopped, ["blog"]);
  delete shop.keepOn;
  await pass(0.9 * HOUR);
  assert.deepEqual(stopped, ["blog"], "the time in which it was kept on doesn't count");
});

test("each project is judged by its own ports, all of them", async () => {
  const { mac, stopped, add, pass } = setup();
  add("shop", 42_000, {
    ports: [
      { app: "web", publicPort: 3000, privatePort: 42_000 },
      { app: "admin", publicPort: 3001, privatePort: 42_001 },
    ],
  });
  add("blog", 42_002);
  mac.sockets.push(client({ remotePort: 42_001, state: ESTABLISHED }));
  await pass(4 * HOUR + LOOK_MS);
  assert.deepEqual(stopped, ["blog"]);
});

test("a new run of the same project starts afresh", async () => {
  const { stopped, add, pass } = setup();
  const shop = add("shop");
  await pass(3 * HOUR);
  shop.run = { pid: 77, startedAt: 2, background: true };
  await pass(3.9 * HOUR);
  assert.deepEqual(stopped, []);
});

test("usedAt that the run itself notes, for output of an extra, counts", async () => {
  const { stopped, add, pass } = setup();
  const shop = add("shop");
  await pass(3 * HOUR);
  (shop.run as { usedAt?: number }).usedAt = 123;
  await pass(3.9 * HOUR);
  assert.deepEqual(stopped, []);
  await pass(0.2 * HOUR);
  assert.deepEqual(stopped, ["shop"]);
});

test("usedAt is written at once, then every 5 minutes at most, the last use included", async () => {
  const { mac, noted, add, pass } = setup();
  add("shop");
  mac.sockets.push(client({ state: ESTABLISHED }));
  await pass(LOOK_MS);
  assert.equal(noted.length, 1);
  await pass(HOUR);
  assert.ok(noted.length >= 11 && noted.length <= 13, String(noted.length));
  const last = 1_800_000_000_000 + mac.now - LOOK_MS;
  mac.sockets = [listening(PORT)];
  await pass(3 * HOUR);
  assert.equal(noted.at(-1)?.usedAt, last);
  assert.ok(noted.length <= 14);
});

test("one that can't be stopped is logged, and left alone for as long again", async () => {
  const { stopped, log, add, pass, fail } = setup();
  fail.stop = true;
  add("shop");
  await pass(7 * HOUR);
  assert.deepEqual(stopped, ["shop"]);
  assert.equal(log.at(-1), "shop didn't stop: it hangs");
});

test("tells since when nobody used a project, from an hour on", async () => {
  const { state, mac, stopped, add, pass, watch } = setup();
  const shop = add("shop");
  const from = 1_800_000_000_000 + mac.now;
  await pass(HOUR);
  assert.deepEqual(watch.unused, {});
  await pass(LOOK_MS);
  assert.deepEqual(watch.unused, { shop: from });
  mac.lookMs = 500;
  await pass(HOUR);
  assert.deepEqual(watch.unused, { shop: from }, "it stays the same, however long a look takes");
  mac.lookMs = 0;

  mac.sockets.push(client(), server());
  await pass(LOOK_MS);
  assert.deepEqual(watch.unused, {}, "used");
  mac.sockets = [listening(PORT)];
  await pass(HOUR + 2 * LOOK_MS);
  assert.deepEqual(Object.keys(watch.unused), ["shop"]);

  mac.wake = "b";
  await pass(LOOK_MS);
  assert.deepEqual(watch.unused, {}, "the Mac slept");
  await pass(HOUR + LOOK_MS);
  assert.deepEqual(Object.keys(watch.unused), ["shop"]);
  shop.keepOn = true;
  await pass(LOOK_MS);
  assert.deepEqual(watch.unused, {}, "it is kept on");
  delete shop.keepOn;

  state.idleHours = 0.5;
  await pass(HOUR / 4 + LOOK_MS);
  assert.deepEqual(Object.keys(watch.unused), ["shop"], "halfway, when that is sooner");
  assert.deepEqual(stopped, []);
});
