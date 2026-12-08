import type { IngressInput } from "../types.js";
import { parseCron, previousRunAt, type CronExpression } from "./cron.js";

export interface ScheduleSpec {
  readonly id: string;
  /** Five-field cron in UTC. */
  readonly cron: string;
  /** What the Router receives, in the user's own words. */
  readonly objective: string;
  readonly enabled?: boolean;
}

export interface SchedulerEvents {
  emit(event: {
    scope: string;
    kind: string;
    summary: string;
    payload?: unknown;
  }): void;
}

export interface SchedulerDeps {
  /** Handed to Ingress, which ignores a duplicate `source` + `external_id`. */
  submit(input: IngressInput): { duplicate: boolean } | void;
  events?: SchedulerEvents;
}

interface CompiledSchedule {
  readonly spec: ScheduleSpec;
  readonly cron: CronExpression;
  /** Guards against re-submitting the same minute on every pump tick. */
  lastDueMs: number | null;
}

/**
 * Turns configured schedules into Router inputs.
 *
 * One Input per due minute, and only for the latest due minute: a machine that
 * was off for two days fires once, not forty-eight times. `externalId` carries
 * the schedule id and the due time, so `triggers`' UNIQUE(source, external_id)
 * makes a restart at the same minute idempotent as well.
 */
export class Scheduler {
  private readonly compiled: CompiledSchedule[];

  constructor(
    specs: readonly ScheduleSpec[] = [],
    private readonly deps: SchedulerDeps,
  ) {
    const seen = new Set<string>();
    this.compiled = specs
      .filter((spec) => spec.enabled !== false)
      .map((spec) => {
        if (seen.has(spec.id)) throw new Error(`duplicate schedule id: ${spec.id}`);
        seen.add(spec.id);
        // An unparsable expression fails startup, matching the project's
        // "loud failure" rule instead of silently never firing.
        return { spec, cron: parseCron(spec.cron), lastDueMs: null };
      });
  }

  tick(now: Date = new Date()): number {
    let fired = 0;
    for (const entry of this.compiled) {
      const due = previousRunAt(entry.cron, now);
      if (!due) continue;
      const dueMs = due.getTime();
      if (entry.lastDueMs !== null && dueMs <= entry.lastDueMs) continue;
      entry.lastDueMs = dueMs;

      const externalId = `${entry.spec.id}:${due.toISOString()}`;
      const result = this.deps.submit({
        source: "schedule",
        externalId,
        preview: entry.spec.objective,
        payload: { scheduleId: entry.spec.id, firedFor: due.toISOString() },
      });
      if (!result || !result.duplicate) fired += 1;
      this.deps.events?.emit({
        scope: "system",
        kind: "schedule",
        summary: `Schedule ${entry.spec.id} fired for ${due.toISOString()}`,
        payload: { scheduleId: entry.spec.id, firedFor: due.toISOString() },
      });
    }
    return fired;
  }
}
