// Who is on the other end of a unix-socket connection: the peer's executable, read with
// getpeereid + LOCAL_PEERPID on macOS, SO_PEERCRED on Linux and SIO_AF_UNIX_GETPEERPID on Windows.
import { dlopen, FFIType, ptr } from "bun:ffi";
import { readlinkSync, realpathSync } from "node:fs";
import type { Socket } from "node:net";

function socketFd(socket: Socket): number | null {
  const record: unknown = socket;
  if (!record || typeof record !== "object" || !("_handle" in record)) return null;
  const handle = record._handle;
  if (!handle || typeof handle !== "object" || !("fd" in handle) || typeof handle.fd !== "number") return null;
  return handle.fd;
}

// libSystem has no getpeerid. Match alinery-core peer_process_id: getpeereid, then LOCAL_PEERPID.
const SOL_LOCAL = 0;
const LOCAL_PEERPID = 0x002;
const SOL_SOCKET = 1;
const SO_PEERCRED = 17;

export function peerExecutable(socket: Socket): string | null {
  const fd = socketFd(socket);
  if (fd == null) return null;
  try {
    if (process.platform === "darwin") return darwinPeerExecutable(fd);
    if (process.platform === "linux") return linuxPeerExecutable(fd);
    if (process.platform === "win32") return win32PeerExecutable(fd);
    return null;
  } catch {
    return null;
  }
}

/** `SIO_AF_UNIX_GETPEERPID` (afunix.h, `_WSAIOR(IOC_VENDOR, 256)`): the connected peer's PID. */
const SIO_AF_UNIX_GETPEERPID = 0x58000100;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
/** A Windows path in UTF-16 code units; long enough for any executable path. */
const WIN32_PATH_UNITS = 4096;

/** Windows: the peer's PID from the socket, then its image path from the process — the counterpart of
 * macOS' LOCAL_PEERPID + proc_pidpath and Linux's SO_PEERCRED + /proc/<pid>/exe. */
function win32PeerExecutable(fd: number): string | null {
  const ws2 = dlopen("ws2_32.dll", {
    WSAIoctl: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  });
  const pid = Buffer.alloc(4);
  const returned = Buffer.alloc(4);
  // `lpcbBytesReturned` stays 0 for this ioctl, so the PID itself is what says it worked.
  if (ws2.symbols.WSAIoctl(fd, SIO_AF_UNIX_GETPEERPID, null, 0, ptr(pid), 4, ptr(returned), null, null) !== 0) return null;
  const peer = pid.readUInt32LE(0);
  if (peer === 0) return null;

  const kernel32 = dlopen("kernel32.dll", {
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
    QueryFullProcessImageNameW: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  // A handle bun:ffi hands back as a bigint is the all-ones INVALID_HANDLE_VALUE; OpenProcess
  // returns NULL, which is a plain 0.
  const handle = kernel32.symbols.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, peer) as number | bigint;
  if (typeof handle === "bigint" || handle <= 0) return null;
  try {
    const path = Buffer.alloc(WIN32_PATH_UNITS * 2);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(WIN32_PATH_UNITS, 0);
    if (kernel32.symbols.QueryFullProcessImageNameW(handle, 0, ptr(path), ptr(size)) === 0) return null;
    return path.subarray(0, size.readUInt32LE(0) * 2).toString("utf16le");
  } finally {
    kernel32.symbols.CloseHandle(handle);
  }
}

function darwinPeerExecutable(fd: number): string | null {
  const libc = dlopen("libSystem.B.dylib", {
    getpeereid: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    getsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    geteuid: { args: [], returns: FFIType.u32 },
    proc_pidpath: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  });
  const uid = Buffer.alloc(4);
  const gid = Buffer.alloc(4);
  if (libc.symbols.getpeereid(fd, ptr(uid), ptr(gid)) !== 0) return null;
  if (uid.readUInt32LE(0) !== libc.symbols.geteuid()) return null;
  const pid = Buffer.alloc(4);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(4, 0);
  if (libc.symbols.getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, ptr(pid), ptr(size)) !== 0) return null;
  if (size.readUInt32LE(0) !== 4) return null;
  const pidNum = pid.readInt32LE(0);
  if (pidNum <= 0) return null;
  const path = Buffer.alloc(4096);
  const length = libc.symbols.proc_pidpath(pidNum, ptr(path), path.length);
  if (length <= 0) return null;
  return path.subarray(0, length).toString().replace(/\0+$/, "");
}

function linuxPeerExecutable(fd: number): string | null {
  const libc = dlopen("libc.so.6", {
    getsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    geteuid: { args: [], returns: FFIType.u32 },
  });
  const cred = Buffer.alloc(12);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(12, 0);
  if (libc.symbols.getsockopt(fd, SOL_SOCKET, SO_PEERCRED, ptr(cred), ptr(size)) !== 0) return null;
  if (size.readUInt32LE(0) < 12) return null;
  const pidNum = cred.readInt32LE(0);
  const peerUid = cred.readUInt32LE(4);
  if (pidNum <= 0 || peerUid !== libc.symbols.geteuid()) return null;
  return readlinkSync(`/proc/${pidNum}/exe`);
}
const LONG_PATH_PREFIX = "\\\\?\\";
const LONG_UNC_PREFIX = "\\\\?\\UNC\\";

/** Windows' `\\?\` prefix is the long-path spelling of the same file — Rust's `canonicalize` gives
 * the host executable that way, while a peer's image path comes back plain, and `realpathSync`
 * preserves the prefix it is given, so the two would never compare equal. */
function withoutLongPathPrefix(path: string): string {
  if (process.platform !== "win32") return path;
  if (path.startsWith(LONG_UNC_PREFIX)) return `\\\\${path.slice(LONG_UNC_PREFIX.length)}`;
  return path.startsWith(LONG_PATH_PREFIX) ? path.slice(LONG_PATH_PREFIX.length) : path;
}

export function samePath(left: string, right: string): boolean {
  if (left === right) return true;
  try {
    return realpathSync(withoutLongPathPrefix(left)) === realpathSync(withoutLongPathPrefix(right));
  } catch {
    return false;
  }
}
