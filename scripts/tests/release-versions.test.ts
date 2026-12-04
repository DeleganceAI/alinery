import { expect, test } from "bun:test";
import app from "../../alinery-app/package.json";
import npmLock from "../../alinery-app/package-lock.json";
import coreCrate from "../../alinery-app/src-tauri/alinery-core/Cargo.toml";
import appCrate from "../../alinery-app/src-tauri/Cargo.toml";
import tauri from "../../alinery-app/src-tauri/tauri.conf.json";

type LockedCrate = { name: string; version: string; source?: string };
const cargoFile = Bun.file(new URL("../../alinery-app/src-tauri/Cargo.lock", import.meta.url));
const crates = Bun.TOML.parse(await cargoFile.text()).package as LockedCrate[];

test("the app release version agrees across npm, Tauri and Cargo", () => {
  expect(app.version).toMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  const versions = {
    "package-lock.json version": npmLock.version,
    'package-lock.json packages[""].version': npmLock.packages[""].version,
    "tauri.conf.json": tauri.version,
    "Cargo.toml": appCrate.package.version,
    "alinery-core/Cargo.toml": coreCrate.package.version,
  };
  for (const [field, value] of Object.entries(versions)) {
    expect(value, field).toBe(app.version);
  }
  for (const name of ["alinery-app", "alinery-core"]) {
    const workspaceEntries = crates.filter((crate) => crate.name === name && !crate.source);
    expect(workspaceEntries.map((crate) => crate.version), `Cargo.lock: ${name}`).toEqual([app.version]);
  }
});

test("the Tauri build retains its compatible time crate", () => {
  expect(crates.filter((crate) => crate.name === "time").map((crate) => crate.version)).toEqual(["0.3.51"]);
});
