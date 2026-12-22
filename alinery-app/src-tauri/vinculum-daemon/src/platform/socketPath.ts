// The kernel caps a unix socket's path: 108 bytes on Linux and Windows, 104 on macOS, the trailing NUL included.
// Past it, `listen` fails with a message that names neither the limit nor the length, and a deeply nested
// repository or a home directory under a long path reaches that. The machine MCP's own path stays short: it joins
// a socket name to the app-config directory with a dev lane's `instances/<hash>` segment already stripped.
const LIMIT = process.platform === "darwin" ? 103 : 107;

/** Throws before binding when the kernel could not hold this path, naming the length and the limit. */
export function assertSocketPath(path: string): void {
  const bytes = Buffer.byteLength(path);
  if (bytes > LIMIT) throw new Error(`socket path is ${bytes} bytes and ${process.platform} allows ${LIMIT}: ${path}`);
}
