import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const scss = readFileSync(new URL("../assets/css/parliament-kanban.scss", import.meta.url), "utf8");

test("introducer portraits are cropped to centre the face, not the top of the head", () => {
  const rule = scss.slice(scss.indexOf(".assigneePhoto"), scss.indexOf("}", scss.indexOf(".assigneePhoto")));
  assert.match(rule, /object-fit:\s*cover/);
  assert.match(rule, /object-position:\s*50% 25%/);
  assert.doesNotMatch(rule, /object-position:\s*center top/);
});
