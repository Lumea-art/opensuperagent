import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCron, previousRunAt } from "../src/schedule/cron.js";
import { Scheduler, type ScheduleSpec } from "../src/schedule/index.js";
import type { IngressInput } from "../src/types.js";

const at = (iso: string) => new Date(iso);

describe("cron parsing", () => {
  it("rejects expressions that are not five fields", () => {
    assert.throws(() => parseCron("0 9 * *"), /five fields/);
  });

  it("rejects out-of-range values", () => {
    assert.throws(() => parseCron("60 * * * *"), /minute/);
    assert.throws(() => parseCron("0 24 * * *"), /hour/);
  });

  it("expands ranges, lists and steps", () => {
    const cron = parseCron("*/15 9-10 1,15 * 1-5");
    assert.deepEqual(cron.minutes, [0, 15, 30, 45]);
    assert.deepEqual(cron.hours, [9, 10]);
    assert.deepEqual(cron.daysOfMonth, [1, 15]);
    assert.equal(cron.months.length, 12);
    assert.deepEqual(cron.daysOfWeek, [1, 2, 3, 4, 5]);
  });

  it("treats 7 as Sunday", () => {
    assert.deepEqual(parseCron("0 0 * * 7").daysOfWeek, [0]);
  });
});

describe("previous run", () => {
  it("finds the same day's 09:00 after it passed", () => {
    assert.equal(
      previousRunAt(parseCron("0 9 * * *"), at("2026-12-09T10:30:00Z"))?.toISOString(),
      "2026-12-09T09:00:00.000Z",
    );
  });

  it("falls back to yesterday before it", () => {
    assert.equal(
      previousRunAt(parseCron("0 9 * * *"), at("2026-12-09T08:00:00Z"))?.toISOString(),
      "2026-12-08T09:00:00.000Z",
    );
  });

  it("returns the last matching minute inside the current hour", () => {
    assert.equal(
      previousRunAt(parseCron("*/15 * * * *"), at("2026-12-09T10:31:00Z"))?.toISOString(),
      "2026-12-09T10:30:00.000Z",
    );
  });

  it("skips days whose weekday does not match", () => {
    // 2026-12-09 is a Wednesday, so the Monday before it is 2026-12-07.
    assert.equal(
      previousRunAt(parseCron("0 9 * * 1"), at("2026-12-09T10:00:00Z"))?.toISOString(),
      "2026-12-07T09:00:00.000Z",
    );
  });
});

function recorder(): { calls: IngressInput[]; submit: (input: IngressInput) => { duplicate: boolean } } {
  const calls: IngressInput[] = [];
  return {
    calls,
    submit: (input: IngressInput) => {
      calls.push(input);
      return { duplicate: false };
    },
  };
}

const daily: ScheduleSpec = {
  id: "daily",
  cron: "0 9 * * *",
  objective: "check dependency updates",
};

describe("scheduler", () => {
  it("fires once for a due minute and not again on later ticks", () => {
    const rec = recorder();
    const scheduler = new Scheduler([daily], { submit: rec.submit });
    assert.equal(scheduler.tick(at("2026-12-09T09:00:20Z")), 1);
    assert.equal(scheduler.tick(at("2026-12-09T09:00:40Z")), 0);
    assert.deepEqual(
      rec.calls.map((call) => call.externalId),
      ["daily:2026-12-09T09:00:00.000Z"],
    );
    assert.equal(rec.calls[0]!.source, "schedule");
    assert.equal(rec.calls[0]!.preview, "check dependency updates");
  });

  it("fires only the latest missed run after downtime", () => {
    const rec = recorder();
    const scheduler = new Scheduler([daily], { submit: rec.submit });
    assert.equal(scheduler.tick(at("2026-12-12T15:00:00Z")), 1);
    assert.equal(rec.calls.length, 1);
    assert.equal(rec.calls[0]!.externalId, "daily:2026-12-12T09:00:00.000Z");
  });

  it("ignores disabled schedules", () => {
    const rec = recorder();
    const scheduler = new Scheduler([{ ...daily, enabled: false }], {
      submit: rec.submit,
    });
    assert.equal(scheduler.tick(at("2026-12-09T09:00:00Z")), 0);
    assert.equal(rec.calls.length, 0);
  });

  it("rejects a duplicate id and an unparsable expression at construction", () => {
    assert.throws(() => new Scheduler([daily, daily], { submit: () => undefined }), /duplicate/);
    assert.throws(
      () => new Scheduler([{ ...daily, cron: "0 9 * *" }], { submit: () => undefined }),
      /five fields/,
    );
  });
});
