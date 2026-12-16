import { AuditEventSchema, type AuditEvent } from "@gofa/contracts";

export type AuditLogger = (event: AuditEvent) => void;

export function startCommandAudit(
  logger: AuditLogger,
  fields: Omit<AuditEvent, "result" | "durationMs">,
  now: () => number = () => performance.now()
): {
  finish(
    result: string,
    overrides?: Partial<Omit<AuditEvent, "result" | "durationMs">>
  ): void;
} {
  const startedAt = now();
  let finished = false;
  return {
    finish(result, overrides) {
      if (finished) return;
      finished = true;
      logger({ ...fields, ...overrides, result, durationMs: now() - startedAt });
    }
  };
}

export function createJsonAuditLogger(
  write: (line: string) => void = (line) => process.stdout.write(line)
): AuditLogger {
  return (event) => {
    write(`${JSON.stringify(AuditEventSchema.parse(event))}\n`);
  };
}
