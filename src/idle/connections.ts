import { execFile } from "node:child_process";

/** One end of a TCP connection, or a listening socket. */
export interface Socket {
  localPort: number;
  /** 0 for a listening socket. */
  remotePort: number;
  state: number;
  /** The process that used this end last. It may have ended since. */
  pid: number;
  /** The user whose process opened it, also after that process has ended. */
  uid: number;
  /** In bytes. A packet without contents still counts with its headers as received. */
  received: number;
  sent: number;
}

export interface Look {
  sockets: Socket[];
  /** For how long a connection stays in the list after it was closed. */
  lingerMs: number;
  /** Differs from the look before when this Mac has slept in between. */
  wake: string;
}

/** From <netinet/tcp_fsm.h>. */
export const LISTEN = 1;
export const ESTABLISHED = 4;

/**
 * The kernel's own list, which `netstat -anv` shows as text. Asked for directly
 * because that takes a tenth of the time, and because netstat's columns differ
 * between versions of macOS.
 */
const QUESTIONS = ["net.inet.tcp.msl", "kern.waketime", "net.inet.tcp.pcblist_n"];
const MSL_BYTES = 4;
const WAKE_BYTES = 16;

/** Every TCP socket on this Mac that has to do with these ports. Null when that can't be told. */
export function readSockets(ports: ReadonlySet<number>): Promise<Look | null> {
  return new Promise((resolve) => {
    const options = { encoding: "buffer", maxBuffer: 256 * 1024 * 1024, timeout: 5_000 } as const;
    execFile("/usr/sbin/sysctl", ["-b", ...QUESTIONS], options, (error, answer) => {
      resolve(error ? null : parseLook(answer, ports));
    });
  });
}

/** Null for anything that doesn't look exactly as expected, as in a later macOS perhaps. */
export function parseLook(answer: Buffer, ports: ReadonlySet<number>): Look | null {
  const listAt = MSL_BYTES + WAKE_BYTES;
  if (answer.length < listAt) return null;
  const sockets = parseSockets(answer.subarray(listAt), ports);
  // A closed connection is kept for twice the "maximum segment lifetime".
  const lingerMs = 2 * answer.readUInt32LE(0);
  return sockets && { sockets, lingerMs, wake: answer.toString("hex", MSL_BYTES, listAt) };
}

/**
 * The parts that describe one socket, in this order, and how much of each is read
 * here. From xnu: xinpcb_n, xsocket_n, two xsockbuf_n, xsockstat_n and xtcpcb_n.
 */
const PARTS = [
  { kind: 0x10, bytes: 20 },
  { kind: 0x01, bytes: 72 },
  { kind: 0x02, bytes: 8 },
  { kind: 0x04, bytes: 8 },
  { kind: 0x08, bytes: 136 },
  { kind: 0x20, bytes: 40 },
] as const;
const REMOTE_PORT = 16;
const LOCAL_PORT = 18;
const OWNER = 64;
const LAST_PID = 68;
const STATE = 36;
/** Packets and bytes received, packets and bytes sent; once for each class of traffic. */
const TRAFFIC = 8;
const TRAFFIC_CLASSES = 4;

function parseSockets(list: Buffer, ports: ReadonlySet<number>): Socket[] | null {
  // The same small header is at the start and at the end.
  if (list.length < 8) return null;
  const headerBytes = list.readUInt32LE(0);
  const end = list.length - headerBytes;
  if (headerBytes < 8 || end < headerBytes || list.readUInt32LE(end) !== headerBytes) return null;

  const sockets: Socket[] = [];
  for (let at = headerBytes; at !== end; ) {
    const starts: number[] = [];
    for (const { kind, bytes } of PARTS) {
      if (at + 8 > end) return null;
      const length = list.readUInt32LE(at);
      if (length < bytes || at + length > end || list.readUInt32LE(at + 4) !== kind) return null;
      starts.push(at);
      at += Math.ceil(length / 8) * 8;
    }
    if (at > end) return null;
    const [inpcb, socket, , , traffic, tcpcb] = starts as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const remotePort = list.readUInt16BE(inpcb + REMOTE_PORT);
    const localPort = list.readUInt16BE(inpcb + LOCAL_PORT);
    if (!ports.has(remotePort) && !ports.has(localPort)) continue;
    let received = 0;
    let sent = 0;
    for (let i = 0; i < TRAFFIC_CLASSES; i++) {
      const from = traffic + TRAFFIC + i * 32;
      received += Number(list.readBigUInt64LE(from + 8));
      sent += Number(list.readBigUInt64LE(from + 24));
    }
    const pid = list.readUInt32LE(socket + LAST_PID);
    const uid = list.readUInt32LE(socket + OWNER);
    const state = list.readUInt32LE(tcpcb + STATE);
    sockets.push({ localPort, remotePort, state, pid, uid, received, sent });
  }
  return sockets;
}
