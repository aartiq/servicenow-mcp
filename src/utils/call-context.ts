/**
 * Per-tool-call context.
 *
 * executeTool() binds one of these for the lifetime of every tool call (AsyncLocalStorage, so no
 * tool signature changes). It carries the instance the call really targets and that instance's own
 * permission flags, so the permission checks, the write gate in the HTTP client and the audit log
 * all answer for the TARGET instance, never for whichever instance the server started on.
 *
 * Outside a tool call (the SDK client used directly, the CLI) there is no context and the
 * permission checks fall back to the environment, exactly as before.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** Permission flags stored for one instance. Undefined means "not stated for this instance". */
export interface InstanceFlags {
  write?: boolean;
  cmdbWrite?: boolean;
  scripting?: boolean;
  nowAssist?: boolean;
  atf?: boolean;
}

/** One write the HTTP client sent (or was about to send) during a tool call. */
export interface ObservedWrite {
  method: string;
  /** Table written, when the request is a Table, Import Set, CMDB or Attachment API call. */
  table?: string;
  sys_id?: string;
  /** API path for writes that are not table writes. */
  path?: string;
  /** HTTP status of the response, 0 when the request got no answer. Unset when blocked before sending. */
  status?: number;
  /** Set when the gate refused the write before it left the process. */
  blocked?: string;
}

export interface ToolCallContext {
  /** Tool being executed (the real target, never "run_tool"). */
  tool: string;
  /** Name of the target instance in the instance manager, or its host when it is not a managed one. */
  instanceName: string;
  instanceHost: string;
  /** The target instance's own stored flags, when it has any. */
  flags?: InstanceFlags;
  /** True when the target is the instance that SERVICENOW_INSTANCE_URL describes, so env flags are about it. */
  envInstance: boolean;
  /** Writes observed on the wire during this call. */
  writes: ObservedWrite[];
  /** Depth of internal plumbing writes (exempt from table guardrails, never from the permission tiers). */
  internal: number;
  /** Outer tool when this call was made through another tool (run_tool). */
  via?: string;
  /** Set when the call carried a valid confirm_token (NOWAIKIT_CONFIRM_WRITES / NOWAIKIT_PROTECTED_TABLES). */
  confirmed?: boolean;
  /** Set when the call carried skip_update_set: true (NOWAIKIT_UPDATE_SET_GUARD). */
  skipUpdateSet?: boolean;
  /** What the update set guard found during this call. */
  updateSet?: UpdateSetState;
  /** The query and sort field the caller sent, checked against the table they run on (servicenow/query-check.ts). */
  query?: string;
  sort?: string;
  /** Values that writes in this call did not save (servicenow/write-check.ts). */
  writeWarnings?: string[];
}

export interface UpdateSetState {
  /** The current update set was checked and is fine until this time. */
  okUntil: number;
  /** Tables answered from the built-in list, because this user cannot read the dictionary. */
  fallback: Map<string, boolean>;
  /** Said in the reply when the chosen set had to be made current again. */
  note?: string;
  /** The refusal, kept in case a tool catches it. */
  refused?: Error;
}

const store = new AsyncLocalStorage<ToolCallContext>();

export function runWithToolCall<T>(ctx: ToolCallContext, fn: () => T): T {
  return store.run(ctx, fn);
}

export function getToolCall(): ToolCallContext | undefined {
  return store.getStore();
}

/**
 * Run plumbing writes the server makes for its own bookkeeping (the one-time scheduled job and the
 * result property behind script execution). They skip the operator's table and field guardrails,
 * which are about what an agent may touch, but still need the permission tier.
 */
export async function withInternalWrites<T>(fn: () => Promise<T>): Promise<T> {
  const ctx = store.getStore();
  if (!ctx) return fn();
  ctx.internal++;
  try {
    return await fn();
  } finally {
    ctx.internal--;
  }
}
