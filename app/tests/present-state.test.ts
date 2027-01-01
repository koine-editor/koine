import assert from "node:assert/strict";
import { nextPresentationPosition, previousPresentationPosition } from "../src/present-state";

assert.deepEqual(nextPresentationPosition(1, 3, false), { page: 2, ended: false });
assert.deepEqual(nextPresentationPosition(3, 3, false), { page: 3, ended: true });
assert.deepEqual(nextPresentationPosition(3, 3, true), { page: 3, ended: true });
assert.deepEqual(nextPresentationPosition(1, 0, false), { page: 1, ended: false });

assert.deepEqual(previousPresentationPosition(3, 3, true), { page: 3, ended: false });
assert.deepEqual(previousPresentationPosition(2, 3, false), { page: 1, ended: false });
assert.deepEqual(previousPresentationPosition(1, 3, false), { page: 1, ended: false });
assert.deepEqual(previousPresentationPosition(1, 0, false), { page: 1, ended: false });
