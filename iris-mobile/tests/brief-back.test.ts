// Hardware back closes the innermost view first and exits only from the root
// Position page; notification taps open their exact evidence. Pure model.
import assert from "node:assert/strict";
import test from "node:test";
import { ROOT_NAV, backStep, goPrimary, openSecondary, openNotification, type NavState } from "../src/briefModel";

const at = (patch: Partial<NavState>): NavState => ({ ...ROOT_NAV, ...patch });

test("root Position is the only state back does not handle", () => {
  assert.deepEqual(ROOT_NAV, { page: "position", secondary: null, detailId: null, eventId: null, holdingOpen: false, reviewOpen: false });
  assert.equal(backStep(ROOT_NAV), null);
  assert.deepEqual(backStep(at({ page: "context" })), ROOT_NAV);
  assert.deepEqual(backStep(at({ page: "sources" })), ROOT_NAV);
});

test("back closes innermost first: holding, review, detail, evidence, secondary, page", () => {
  let s: NavState | null = at({ page: "context", secondary: "alerts", eventId: "e1", detailId: "sol", reviewOpen: true, holdingOpen: true });
  const trail: NavState[] = [];
  while (s) { trail.push(s); s = backStep(s); }
  assert.deepEqual(trail.map((x) => [x.holdingOpen, x.reviewOpen, x.detailId, x.eventId, x.secondary, x.page]), [
    [true, true, "sol", "e1", "alerts", "context"],
    [false, true, "sol", "e1", "alerts", "context"],
    [false, false, "sol", "e1", "alerts", "context"],
    [false, false, null, "e1", "alerts", "context"],
    [false, false, null, null, "alerts", "context"],
    [false, false, null, null, null, "context"],
    [false, false, null, null, null, "position"],
  ]);
  assert.equal(trail.length, 7, "terminates at root, so back never loops");
});

test("a secondary screen returns to the primary page it was opened from, never orphaned", () => {
  const fromContext = openSecondary(at({ page: "context" }), "desk");
  assert.deepEqual(fromContext, at({ page: "context", secondary: "desk" }));
  assert.deepEqual(backStep(fromContext), at({ page: "context" }));
  const account = openSecondary(at({ page: "sources", detailId: "x", holdingOpen: true }), "account");
  assert.deepEqual(account, at({ page: "sources", secondary: "account" }), "opening a screen closes stale inner views");
});

test("choosing a primary item closes every secondary and inner view", () => {
  assert.deepEqual(goPrimary(at({ page: "context", secondary: "alerts", eventId: "e", detailId: "d", holdingOpen: true, reviewOpen: true }), "sources"), at({ page: "sources" }));
});

test("a notification opens its exact evidence inside Alerts and back returns through Alerts", () => {
  const s = openNotification(at({ page: "sources", secondary: "desk", detailId: "sol", holdingOpen: true }), "evt-42");
  assert.deepEqual(s, at({ page: "sources", secondary: "alerts", eventId: "evt-42" }));
  assert.deepEqual(backStep(s), at({ page: "sources", secondary: "alerts" }));
});
