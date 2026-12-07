// Brief + Cut I navigation contract: three primary pages, every retained
// capability reachable, nothing orphaned. Pure model, no React Native.
import assert from "node:assert/strict";
import test from "node:test";
import { ACCOUNT_LINKS, CAPABILITY_HOME, CONTEXT_LINKS, PRIMARY_PAGES, SECONDARY_TITLES, primaryNav, type Capability } from "../src/briefModel";

test("primary chrome is exactly Position / Context / Sources with one selected item", () => {
  assert.deepEqual([...PRIMARY_PAGES], ["position", "context", "sources"]);
  const nav = primaryNav("context", null);
  assert.deepEqual(nav.map((n) => n.label), ["Position", "Context", "Sources"]);
  assert.deepEqual(nav.map((n) => n.selected), [false, true, false]);
  for (const n of nav) {
    assert.equal(n.icon, n.id, "each item carries its own line icon");
    assert.match(n.accessibilityLabel, new RegExp(n.label));
  }
  assert.ok(!nav.some((n) => /Desk|Moves|Calendar|Alerts|More/.test(n.label)), "the old five tabs are gone from primary chrome");
});

test("no primary item claims selection while a secondary screen is open", () => {
  for (const s of ["desk", "moves", "calendar", "alerts", "account"] as const) {
    assert.deepEqual(primaryNav("position", s).map((n) => n.selected), [false, false, false], s);
  }
});

test("retained market screens are linked from Context and from Account, with descriptive titles", () => {
  for (const s of ["desk", "moves", "calendar", "alerts"] as const) {
    assert.ok(CONTEXT_LINKS.includes(s), `Context links ${s}`);
    assert.ok(ACCOUNT_LINKS.includes(s), `Account links ${s}`);
  }
  assert.ok(!CONTEXT_LINKS.includes("account" as never) && !ACCOUNT_LINKS.includes("account" as never), "Account is the separate header action");
  assert.deepEqual(SECONDARY_TITLES, { desk: "Market desk", moves: "Market moves", calendar: "Market calendar", alerts: "Alerts & evidence", account: "Account & access" });
});

test("every capability in the migration map has a reachable home", () => {
  const caps: Capability[] = ["position", "scenario", "consent", "history", "event", "provenance", "desk", "watchlist", "holdings", "review", "moves", "calendar", "alerts", "evidence", "connection"];
  assert.deepEqual(Object.keys(CAPABILITY_HOME).sort(), [...caps].sort());
  for (const c of caps) {
    const home = CAPABILITY_HOME[c];
    if ("page" in home) assert.ok(PRIMARY_PAGES.includes(home.page), c);
    else if (home.screen === "account") assert.ok(true);
    else assert.ok(CONTEXT_LINKS.includes(home.screen) && ACCOUNT_LINKS.includes(home.screen), `${c} reachable via ${home.screen}`);
  }
  assert.deepEqual(CAPABILITY_HOME.position, { page: "position" });
  assert.deepEqual(CAPABILITY_HOME.scenario, { page: "position" });
  assert.deepEqual(CAPABILITY_HOME.consent, { page: "position" });
  assert.deepEqual(CAPABILITY_HOME.history, { page: "context" });
  assert.deepEqual(CAPABILITY_HOME.event, { page: "context" });
  assert.deepEqual(CAPABILITY_HOME.provenance, { page: "sources" });
  assert.deepEqual(CAPABILITY_HOME.evidence, { screen: "alerts" });
  assert.deepEqual(CAPABILITY_HOME.connection, { screen: "account" });
  for (const c of ["desk", "watchlist", "holdings", "review"] as const) assert.deepEqual(CAPABILITY_HOME[c], { screen: "desk" });
});
