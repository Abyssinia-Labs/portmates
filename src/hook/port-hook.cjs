// Loaded into every Node process of a project through NODE_OPTIONS, so it runs
// inside other people's programs: it must load in Node 18, never throw, and do
// nothing at all when PORTMATES_PORTS is missing.
//
// Servers that listen on one of the project's public ports get the private port
// on 127.0.0.1 instead, but still report the public one as their address.
// Servers that ask for a private port themselves also get it on 127.0.0.1, the
// only place Portmates looks. Connections from the project to these ports on
// this machine follow. http, https, http2, tls and fetch all end up in the net
// methods patched here.
"use strict";

(() => {
  const LOADED = Symbol.for("portmates.port-hook");
  const LOOPBACK = "127.0.0.1";
  const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

  try {
    const ports = parsePorts(process.env.PORTMATES_PORTS);
    if (ports.size === 0 || globalThis[LOADED]) return;

    const net = require("node:net");
    patchListen(net.Server.prototype, ports);
    patchConnect(net.Socket.prototype, ports, net);
    Object.defineProperty(globalThis, LOADED, { value: true });
  } catch {
    // A project that runs without remapping is better than one that can't start.
  }

  /** "3000:42000,3001:42001", as where each port really is. Private ones stay put. */
  function parsePorts(value) {
    const ports = new Map();
    for (const pair of (value || "").split(",")) {
      const match = /^(\d+):(\d+)$/.exec(pair.trim());
      if (!match) continue;
      ports.set(Number(match[1]), Number(match[2]));
      ports.set(Number(match[2]), Number(match[2]));
    }
    return ports;
  }

  function patchListen(prototype, ports) {
    const { listen, address } = prototype;
    /** The port each moved server asked for. */
    const asked = new WeakMap();

    replace(prototype, {
      listen(...args) {
        const moved = attempt(() => listenArgs(args, ports));
        const result = Reflect.apply(listen, this, moved ? moved.args : args);
        // Only now: listen throws when the server is already listening elsewhere.
        if (moved) asked.set(this, moved.asked);
        else asked.delete(this);
        return result;
      },
      address() {
        const real = Reflect.apply(address, this, []);
        const port = asked.get(this);
        return port !== undefined && real && typeof real === "object" ? { ...real, port } : real;
      },
    });
  }

  function patchConnect(prototype, ports, net) {
    const { connect } = prototype;
    replace(prototype, {
      connect(...args) {
        return Reflect.apply(connect, this, attempt(() => connectArgs(args, ports, net)) || args);
      },
    });
  }

  /** Assigning keeps each property as visible and writable as Node made it. */
  function replace(prototype, methods) {
    for (const name of Object.keys(methods)) prototype[name] = methods[name];
  }

  /** Odd arguments are for Node to judge. */
  function attempt(remap) {
    try {
      return remap();
    } catch {
      return null;
    }
  }

  /** Ports are looked up the way Node reads them: "3000" is a port too. */
  function lookUp(ports, port) {
    return typeof port === "number" || typeof port === "string"
      ? ports.get(Number(port))
      : undefined;
  }

  /** A copy, since callers may reuse or freeze their options. Inherited ones count in Node. */
  function withOverrides(options, overrides) {
    const copy = {};
    for (const key in options) copy[key] = options[key];
    for (const key of Object.getOwnPropertySymbols(options)) copy[key] = options[key];
    return Object.assign(copy, overrides);
  }

  /** Node takes the last argument as the callback, if it is a function. */
  function withCallback(options, args) {
    const last = args[args.length - 1];
    return typeof last === "function" ? [options, last] : [options];
  }

  /** The arguments to use instead, and the port asked for; null to leave the call alone. */
  function listenArgs(args, ports) {
    const first = args[0];

    if (typeof first === "object" && first !== null) {
      // An already open handle or descriptor wins over a port in Node.
      if (first.handle || first._handle || first.fd >= 0) return null;
      const port = lookUp(ports, first.port);
      if (port === undefined) return null;
      // ipv6Only can't be combined with an IPv4 address.
      const options = withOverrides(first, { port, host: LOOPBACK, ipv6Only: false });
      return { args: [options, ...args.slice(1)], asked: Number(first.port) };
    }

    const port = lookUp(ports, first);
    if (port === undefined) return null;
    // (port[, host][, backlog][, callback])
    const options = { port, host: LOOPBACK };
    const backlog = Number(args[1]) || Number(args[2]);
    if (backlog > 0) options.backlog = backlog;
    return { args: withCallback(options, args), asked: Number(first) };
  }

  /** The arguments to use instead, or null to leave the call alone. */
  function connectArgs(args, ports, net) {
    const first = args[0];

    // net.connect() hands over arguments it has already sorted into
    // [options, callback], marked with a private symbol: keep that array.
    if (Array.isArray(first)) {
      const options = connectOptions(first[0], ports, net);
      if (options) first[0] = options;
      return null;
    }

    const given =
      typeof first === "object" && first !== null
        ? first
        : { port: first, host: typeof args[1] === "string" ? args[1] : undefined };
    const options = connectOptions(given, ports, net);
    return options && withCallback(options, args);
  }

  function connectOptions(options, ports, net) {
    if (!options || options.path) return null;
    if (!LOCAL_HOSTS.has(String(options.host || "localhost").toLowerCase())) return null;
    const port = lookUp(ports, options.port);
    if (port === undefined) return null;
    const overrides = { port, host: LOOPBACK };
    // An IPv6 source address can't reach an IPv4 one.
    if (net.isIPv6(options.localAddress)) overrides.localAddress = undefined;
    return withOverrides(options, overrides);
  }
})();
