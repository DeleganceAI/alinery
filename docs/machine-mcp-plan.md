# Machine MCP decisions

The identifiers below are referenced by the daemon, shell and protocol. They record the choices that affect compatibility and ownership.

| Decision | User-visible contract |
| --- | --- |
| M1, M2 | One service per OS user and lane. Every admitted caller, including a harness, can reach every registered repository. A token stored under this OS account does not isolate processes running as that user. |
| M3 | When the service is stuck, a person may request Force restart after seeing its impact. Confirmation binds to the kernel-identified socket peer so PID reuse cannot target a different process. |
| M4, M10 | The HTTP listener is opt-in per host and requires the token even on loopback. The user chooses the bind address and provides any TLS endpoint or tunnel. Preserve the cleartext warning for non-loopback binds. |
| M5 | Clients can finish an in-flight operation during token rotation. The previous token has a bounded overlap. |
| M6, M8 | A daemon registers over a live connection. Daemons and the stdio bridge can start the service on demand, including with the app closed. Idle exit is measured from the loss of the last registration. |
| M7 | Show mismatched protocols as incompatible. A version mismatch gives the user an explicit restart decision. |
| M9 | An update should ask the local MCP to exit through its frozen control operation. A remote MCP is managed on its own host. This remains an open updater integration item. |

### 4.4 Daemon-side control (McpService)

The [service definition](../proto/alinery/v1/mcp.proto) owns the control operations. The [machine tests](../alinery-app/src-tauri/vinculum-daemon/src/mcpServer/machine.test.ts) exercise registration, the single owner, rotation, protocol skew and idle exit. [HTTP tests](../alinery-app/src-tauri/vinculum-daemon/src/mcpServer/http.test.ts) exercise access through the optional listener.

### 4.5 Clients

P4 puts the service on the host where its daemons run. A systemd host gives it its own transient unit so stopping one daemon does not end other clients' connections. P6 moved harnesses and pasted desktop configurations onto the stdio bridge. Compatibility for these clients lives in the [MCP entry point](../alinery-app/src-tauri/vinculum-daemon/src/mcpServer/server.ts). The app continues to use its direct daemon connections.

## Open verification

- M9 needs an updater integration test. Dropping registration can respawn the old binary before a swap finishes. Verify the quiet-machine gate, replacement ordering and old-client compatibility together before declaring the feature complete.
- Verify a desktop MCP client can reach two registered repositories while Alinery is closed. The original plan recorded the client test as outstanding.
- Check tools that require local filesystem access before broadening any remote-host guarantee. Revalidate third-party connector and authentication support when publishing setup guidance.
