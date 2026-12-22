// Unit tests for the nearest-Fardar-branch matcher. Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findNearestFardarBranch,
  fardarBranchNotice,
  FARDAR_BRANCHES,
} from "../../src/lib/fardarBranches.ts";
import { detectBranchInquiry } from "../../src/lib/waReply.ts";

test("detectBranchInquiry fires on delivery-branch questions", () => {
  for (const s of [
    "Delivery branch eka mokakda?",
    "Mage parcel eka yanne mokakda branch ekata?",
    "Fardar branch eka mokakda?",
    "Ape area ekata delivery karanne koheda idan da?",
    "Parcel eka mona branch ekeda thiyenne?",
    "Nearest branch eka mokakda?",
    "Koheda parcel eka yanne?",
    "Delivery center eka mokakda?",
    "Fardar office eka koheda?",
    "Branch contact number eka denna puluwanda?",
    "මගේ ප්‍රදේශයේ ශාඛාව මොකක්ද?",
  ]) {
    assert.equal(detectBranchInquiry(s), true, `should fire: ${s}`);
  }
});

test("detectBranchInquiry stays quiet on normal order/stock chat", () => {
  for (const s of ["30 thiyenawada?", "black 2k one", "size chart ewanna", "ceylon short kiyada?", "hari gannam"]) {
    assert.equal(detectBranchInquiry(s), false, `should NOT fire: ${s}`);
  }
});

test("matches the destination town in a plain address", () => {
  assert.equal(findNearestFardarBranch("No 45, Main Street, Matara")?.name, "Matara");
  assert.equal(findNearestFardarBranch("123/4, Kandy")?.name, "Kandy");
  assert.equal(findNearestFardarBranch("Temple Rd, Nuwara Eliya")?.name, "Nuwara Eliya");
});

test("does NOT match a town used as a road name; uses the real town", () => {
  // "Galle Road" is a Colombo road, not the destination → must not pick Galle.
  const b = findNearestFardarBranch("No 123, Galle Road, Dehiwala, Colombo");
  assert.equal(b?.name, "City Office"); // colombo alias wins, not Galle
});

test("area aliases map to their branch", () => {
  assert.equal(findNearestFardarBranch("55/2, Nugegoda")?.name, "Kohuwala");
  assert.equal(findNearestFardarBranch("Dehiwala")?.name, "Ratmalana");
});

test("picks the LAST town when several appear (destination is last)", () => {
  // Starts near Kandy area but ships to Matara.
  assert.equal(findNearestFardarBranch("Near Kandy junction, send to Matara")?.name, "Matara");
});

test("returns null when no town matches", () => {
  assert.equal(findNearestFardarBranch("some place with no known town xyz"), null);
  assert.equal(findNearestFardarBranch(""), null);
  assert.equal(findNearestFardarBranch(null), null);
});

test("every branch has at least one valid (non-zero) contact", () => {
  for (const b of FARDAR_BRANCHES) {
    assert.ok(b.contacts.length >= 1, `${b.name} has no contact`);
    for (const c of b.contacts) assert.match(c, /^\d{9,10}$/, `${b.name}: bad number ${c}`);
  }
});

test("fardarBranchNotice includes the branch name + numbers, or is empty", () => {
  const n = fardarBranchNotice("No 45, Main Street, Matara");
  assert.match(n, /Matara/);
  assert.match(n, /0412230060/);
  assert.equal(fardarBranchNotice("nowhere xyz"), "");
});
