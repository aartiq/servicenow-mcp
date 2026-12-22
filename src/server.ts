#!/usr/bin/env node
import { compatNotes } from './bootstrap-env.js';
import { compactStructuredFor, modelText } from './utils/model-output.js';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  Server,
  ProtocolError,
  ProtocolErrorCode,
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  acceptedContent,
  inputRequired,
  inputResponse,
  type ClientCapabilities,
  type Implementation,
  type ServerContext,
  type Tool,
} from '@modelcontextprotocol/server';
import { instanceManager } from './servicenow/instances.js';
import { getTools, getCallableTools, getAppToolsFor, getCatalogTool, getDiscoveredTool, isDiscoveredToolName, isLeanDiscovery, destructiveConfirmation, resolveToolCall, selectedInstance } from './tools/index.js';
import { confirmTokenFor, contextFor, precheck, writeConfirmationReason } from './tools/gate.js';
import { serverInstructions } from './server-instructions.js';
import { clientSupportsApps, getAppResources, isAppResourceUri, readAppResource } from './apps/index.js';
import { getResources, getResourceTemplates, readResource } from './resources/index.js';
import { getPrompts, resolvePromptAsync } from './prompts/index.js';
import { isSkillUri, readSkillResourceOrThrow, registerSkillHandlers, skillCapabilities } from './skills/serve.js';
import { eventCapabilities, registerEventHandlers } from './events/serve.js';
import { logger } from './utils/logging.js';
import { ServiceNowError } from './utils/errors.js';
import { connectTransport, getTransportType } from './transport/index.js';
import { enableLocalFileAccess } from './utils/local-files.js';
import { getDelegatedAuth, isDelegatedAuthEnabled, strictDelegationViolation } from './utils/request-context.js';
import { VERSION, SERVER_NAME } from './utils/version.js';
import { isLongRunningTool, runLongRunningTool, startToolJob, type ToolExecutor } from './tools/jobs.js';
import {
  TaskAwareServer,
  TASK_CAPABILITIES,
  createTaskResult,
  notifyLegacyTaskStatus,
  registerTaskHandlers,
  returnTaskResult,
  taskRequestFor,
  toolResult,
} from './utils/tasks.js';

// .env and documented aliases (SN_INSTANCE_URL, --allow-write, SN_PERSONA, ...) were applied by bootstrap-env.
for (const note of compatNotes) logger.warn(note);

// Require at least one instance to be configured
const hasLegacy = !!process.env.SERVICENOW_INSTANCE_URL;
const hasMulti = Object.keys(process.env).some(k => /^SN_INSTANCE_[A-Z0-9_]+_URL$/.test(k));
const hasConfig = !!process.env.SN_INSTANCES_CONFIG;
// `nowaikit setup` stores instances here; the instance manager reads it, so a bare `npx nowaikit` works after setup.
const hasWizardStore = existsSync(join(homedir(), '.config', 'nowaikit', 'instances.json'));
if (!hasLegacy && !hasMulti && !hasConfig && !hasWizardStore) {
  // Keep serving so MCP clients and directories (Glama, the MCP Registry) can list the tools. Any
  // tool call returns a clear "not configured" error until an instance is set up.
  logger.warn('No ServiceNow instance configured. Tools are listed, but calls will fail until you run `nowaikit setup` or set SERVICENOW_INSTANCE_URL or SN_INSTANCES_CONFIG.');
}

// ─── Create MCP Server ───────────────────────────────────────────────────────

// Destructive tools are confirmed before they run when the client supports elicitation. The list is
// the tool annotations (destructiveHint), shared with tools/list: see isDestructiveTool in tools/index.ts.

// Tools that can take a while (src/tools/jobs.ts LONG_RUNNING_TOOLS) emit MCP progress notifications
// when the client supplies a progressToken, accept `async: true`, switch to a background job when a
// call runs past NOWAIKIT_AUTO_ASYNC_MS, and run as MCP tasks for clients that support them.

export interface CreateServerOptions {
  /**
   * The instance serves a single request and is then discarded (2026-07-28 Streamable HTTP via
   * createMcpHandler). Session state such as the lean-discovery set cannot persist there, so lean
   * mode lets catalog tools be called by name directly instead.
   */
  perRequest?: boolean;
}

/**
 * The client's declared capabilities and identity for this request. 2026-07-28 requests carry them in
 * the per-request `_meta` envelope; 2025-era connections declared them once at `initialize`.
 */
function clientIdentity(server: Server, ctx: ServerContext): { caps?: ClientCapabilities; info?: Implementation } {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  // getClientCapabilities/getClientVersion are deprecated in v2 but remain the 2025-era (initialize) source.
  return {
    caps: (envelope?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined) ?? server.getClientCapabilities(),
    info: (envelope?.[CLIENT_INFO_META_KEY] as Implementation | undefined) ?? server.getClientVersion(),
  };
}

export function createServer(options: CreateServerOptions = {}): Server {
  const server = new TaskAwareServer(
    {
      name: SERVER_NAME,
      version: VERSION,
    },
    {
      capabilities: {
        // listChanged: lean sessions grow their tool list as search_tools finds tools.
        tools: { listChanged: true },
        resources: {},
        prompts: {},
        // Long-running tools run as MCP tasks: the 2025-11-25 `tasks` capability and the 2026-07-28
        // io.modelcontextprotocol/tasks extension, each shown only to its own era.
        ...TASK_CAPABILITIES,
        // 2026-07-28 io.modelcontextprotocol/skills extension (NOWAIKIT_MCP_SKILLS=false turns it off) and
        // io.modelcontextprotocol/events, poll delivery (NOWAIKIT_MCP_EVENTS=false turns it off).
        extensions: { ...TASK_CAPABILITIES.extensions, ...skillCapabilities().extensions, ...eventCapabilities().extensions },
      },
      // Tells the model the catalog is bigger than the list, which matters most in lean mode.
      instructions: serverInstructions(),
      // 2026-07-28 cache fields (ignored on 2025-era responses). Private: lists depend on the
      // client's capabilities (MCP Apps) and, behind the gateway, on the caller. Lean tool lists grow
      // during a session, so they are never cached; resources/read is live record data (default 0).
      cacheHints: {
        'tools/list': { ttlMs: isLeanDiscovery() ? 0 : 60_000, cacheScope: 'private' },
        'prompts/list': { ttlMs: 300_000, cacheScope: 'private' },
        'resources/list': { ttlMs: 300_000, cacheScope: 'private' },
        'resources/templates/list': { ttlMs: 300_000, cacheScope: 'private' },
        'server/discover': { ttlMs: 300_000, cacheScope: 'private' },
      },
    }
  );

  // What may be called by name: the listed tools plus the ones that are no longer advertised.
  const tools = getCallableTools();

  // ─── Tools ──────────────────────────────────────────────────────────────────

  /** MCP Apps views and their app-only tools, for clients that can render them. */
  const appsEnabled = (ctx: ServerContext) => {
    const { caps, info } = clientIdentity(server, ctx);
    return clientSupportsApps(caps, info?.name);
  };

  // Lean discovery: tools that search_tools found in this session are added to the list, so the model
  // can call them directly. Clients that ignore tools/list_changed can still use run_tool.
  const discovered = new Set<string>();
  const MAX_DISCOVERED = 60;

  // Tools discover_table generated in this session, as "<instance host> <tool name>". A session lists and
  // calls only its own: on a shared server the schema cache also holds tables other people discovered.
  // A per-request server has no session. There a generated tool is callable by name (the call runs with the
  // caller's own rights), and it is listed only when the whole server has a single identity.
  const generated = new Set<string>();
  const MAX_GENERATED = 200;
  const targetHost = (): string => {
    const url = getDelegatedAuth()?.instanceUrl ?? instanceManager.info()?.url;
    try { return url ? new URL(url).host.toLowerCase() : ''; } catch { return ''; }
  };
  const generatedToolsFor = (host: string) => {
    if (!host) return [];
    if (options.perRequest) return isDelegatedAuthEnabled() ? [] : getTools({ instanceHost: host }).filter((t) => isDiscoveredToolName(t.name));
    return [...generated].filter((k) => k.startsWith(`${host} `)).map((k) => getDiscoveredTool(k.slice(host.length + 1), host)).filter((t): t is NonNullable<typeof t> => !!t);
  };

  server.setRequestHandler('tools/list', async (_request, ctx) => {
    const listed = getTools();
    const have = new Set(listed.map((t) => t.name));
    const extra = [...discovered].filter((n) => !have.has(n)).map((n) => getCatalogTool(n)).filter((t): t is NonNullable<typeof t> => !!t);
    const all = [...listed, ...extra, ...generatedToolsFor(targetHost())];
    // Tool definitions are plain JSON-schema literals; the SDK types them as the spec Tool shape.
    const withApps = appsEnabled(ctx) ? [...all, ...getAppToolsFor(all)] : all;
    return { tools: withApps as unknown as Tool[] };
  });

  server.setRequestHandler('tools/call', async (request, ctx) => {
    const { name, arguments: args } = request.params;

    logger.info(`Tool called: ${name}`);

    try {
      const tool = tools.find(t => t.name === name)
        || getAppToolsFor(tools).find(t => t.name === name)
        || (discovered.has(name) || (options.perRequest && isLeanDiscovery()) ? getCatalogTool(name) : undefined);
      // run_tool is only listed in lean mode, but it also reaches whatever this connection could call directly.
      const viaWrapper = !tool && name === 'run_tool' ? resolveToolCall(name, args as Record<string, unknown> | undefined).tool : undefined;
      const known = tool || isDiscoveredToolName(name) || (viaWrapper !== undefined && (isDiscoveredToolName(viaWrapper) || tools.some((t) => t.name === viaWrapper)));
      if (!known) {
        throw new ServiceNowError(`Unknown tool: ${name}`, 'UNKNOWN_TOOL');
      }

      // The `instance` argument picks a configured instance for this one call. It is read from the
      // real target's arguments too, so run_tool { arguments: { instance } } lands where it says.
      const instanceName = selectedInstance(name, args as Record<string, unknown> | undefined);
      // DELEGATED_AUTH: run as the per-request identity AND (for multi-tenant
      // hosting) against the caller's own instance, both carried in the delegated
      // context headers. When a token is present we also honour its instanceUrl,
      // so one shared server serves many customers with no per-customer config.
      // No-op in normal single-user mode.
      const delegatedAuth = getDelegatedAuth();

      // Strict delegated-auth: refuse to run without a valid delegated token (never fall back to base
      // credentials), and refuse the instance-manager tools that bypass per-request delegation.
      const violation = strictDelegationViolation(name);
      if (violation === 'DELEGATION_REQUIRED') {
        throw new ServiceNowError(
          'Delegation required: strict delegated-auth mode is on, so every tool call must carry a valid delegated token from the trusted gateway. The server will not fall back to base credentials.',
          'DELEGATION_REQUIRED',
        );
      }
      if (violation === 'DELEGATION_INCOMPATIBLE_TOOL') {
        throw new ServiceNowError(
          `Tool "${name}" is unavailable under strict delegated-auth: it operates on server-configured instances, not the delegated per-request identity.`,
          'DELEGATION_INCOMPATIBLE_TOOL',
        );
      }

      const baseClient = instanceManager.getClient(instanceName);
      const client = delegatedAuth?.bearerToken
        ? baseClient.withUser({ bearerToken: delegatedAuth.bearerToken, instanceUrl: delegatedAuth.instanceUrl })
        : baseClient;
      const toolArgs = (args || {}) as Record<string, unknown>;

      // ─── Elicitation: confirm destructive ops when the client supports it ──────
      // Only triggers for real (non-dry-run) destructive operations and only when
      // the connected client advertised the elicitation capability. Falls back to
      // the existing WRITE_ENABLED/guardrail gates when unsupported.
      // Written once in the 2026-07-28 multi-round-trip form: 2026 clients answer the input_required
      // result and retry; on 2025-era connections (stdio, sessionful HTTP) the SDK's legacy shim sends
      // a real elicitation/create and re-enters this handler with the answer.
      // The check runs on the tool that will really execute (run_tool is unwrapped), and the prompt
      // names the instance this call will really hit, not whichever one is "current".
      const realCall = resolveToolCall(name, toolArgs);
      const target = contextFor(client, realCall.tool);
      if (isDiscoveredToolName(realCall.tool) && !options.perRequest && !generated.has(`${target.instanceHost} ${realCall.tool}`)) {
        throw new ServiceNowError(`"${realCall.tool}" has not been generated on this connection for ${target.instanceHost || 'this instance'}. Run discover_table for the table first.`, 'TOOL_NOT_DISCOVERED');
      }
      const targetLabel = target.instanceHost && target.instanceHost !== target.instanceName
        ? `${target.instanceName} (${target.instanceHost})`
        : target.instanceName;
      // Destructive tools always ask (when the client can). The opt-in write confirmation
      // (NOWAIKIT_CONFIRM_WRITES, NOWAIKIT_PROTECTED_TABLES) asks too; a yes attaches its one-time token.
      const gateReason = realCall.tool ? writeConfirmationReason(client, realCall.tool, realCall.args as Record<string, unknown>) : null;
      const confirmMessage = destructiveConfirmation(name, toolArgs, targetLabel)
        ?? (gateReason ? `Confirm ${realCall.tool} on instance "${targetLabel}": ${gateReason}.` : null);
      // A call the gate or the tool's own argument check would refuse is not worth confirming: skip the
      // prompt and let the call fail below with the real reason (the setting it needs, or the bad input).
      const refusedAnyway = confirmMessage ? precheck(client, realCall.tool, realCall.args as Record<string, unknown>) : undefined;
      if (confirmMessage && !refusedAnyway && clientIdentity(server, ctx).caps?.elicitation) {
        const answer = inputResponse(ctx.mcpReq.inputResponses, 'confirm');
        if (answer.kind === 'missing') {
          return inputRequired({
            inputRequests: {
              confirm: inputRequired.elicit({
                message: confirmMessage,
                requestedSchema: {
                  type: 'object',
                  properties: { confirm: { type: 'boolean', description: 'Proceed with this destructive operation?' } },
                  required: ['confirm'],
                },
              }),
            },
          });
        }
        if (acceptedContent<{ confirm?: unknown }>(ctx.mcpReq.inputResponses, 'confirm')?.confirm !== true) {
          return { content: [{ type: 'text' as const, text: `Cancelled: ${realCall.tool} was not confirmed. Nothing was changed.` }] };
        }
        if (gateReason) {
          // The user said yes: let the gate know this exact call was confirmed.
          if (realCall.viaRunTool && toolArgs['arguments'] !== realCall.args) toolArgs['arguments'] = realCall.args;
          (realCall.args as Record<string, unknown>)['confirm_token'] = confirmTokenFor(client, realCall.tool, realCall.args as Record<string, unknown>);
        }
      }

      const { executeTool } = await import('./tools/index.js');
      const execute: ToolExecutor = (c, n, a) => executeTool(c, n, a);

      // Long-running tools, called directly or through run_tool (lean mode).
      const viaRunTool = name === 'run_tool';
      const targetTool = realCall.tool;
      const longRunning = isLongRunningTool(targetTool);
      const targetArgs = (viaRunTool
        ? (toolArgs['arguments'] && typeof toolArgs['arguments'] === 'object' ? toolArgs['arguments'] : {})
        : toolArgs) as Record<string, unknown>;
      const { async: asyncFlag, ...jobArgs } = targetArgs;

      // MCP tasks: a 2026 request that declared the tasks extension, or a 2025 request with params.task.
      const taskRequest = taskRequestFor(request.params as Record<string, unknown>, ctx);
      if (taskRequest?.era === 'legacy' && !longRunning) {
        throw new ProtocolError(ProtocolErrorCode.MethodNotFound, `Tool "${name}" does not support task-augmented execution`);
      }
      if (taskRequest && longRunning) {
        const job = startToolJob(client, targetTool, jobArgs, execute, {
          origin: 'task',
          ttlMs: taskRequest.era === 'legacy' ? taskRequest.ttlMs : undefined,
        });
        logger.info(`Tool ${targetTool} runs as task ${job.id}`);
        if (taskRequest.era === 'legacy' && !options.perRequest) notifyLegacyTaskStatus(server, job);
        return returnTaskResult(createTaskResult(job, taskRequest.era));
      }

      // MCP progress notifications: if the client passed a progressToken and this
      // is a long-running tool, emit periodic heartbeats so the UI shows activity.
      // Purely additive — when no token is sent the path below behaves as before.
      const progressToken = ctx.mcpReq._meta?.progressToken;
      const trackProgress = progressToken !== undefined && longRunning;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      if (trackProgress) {
        let pct = 0;
        // Request-related, so it rides this call's own stream (2025 sessionful HTTP and 2026 HTTP).
        const sendProgress = (progress: number, message: string) =>
          ctx.mcpReq.notify({
            method: 'notifications/progress',
            params: { progressToken, progress, total: 100, message },
          }).catch(() => { /* client may not track this token; ignore */ });
        await sendProgress(0, `Starting ${name}…`);
        heartbeat = setInterval(() => {
          pct = Math.min(pct + 7, 92);
          void sendProgress(pct, `Running ${name}…`);
        }, 1500);
      }

      let result: unknown;
      try {
        // Long-running tools return a job id for `async: true`, or once they run past the auto-async
        // threshold. Anything that finishes in time returns exactly what it always did.
        result = longRunning
          ? await runLongRunningTool(client, targetTool, jobArgs, execute, asyncFlag === true)
          : await executeTool(client, name, toolArgs);
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        if (trackProgress) {
          await ctx.mcpReq.notify({
            method: 'notifications/progress',
            params: { progressToken, progress: 100, total: 100, message: `${name} complete` },
          }).catch(() => { /* ignore */ });
        }
      }

      // Lean discovery: expose what the search found and tell the client its tool list changed.
      // A per-request (2026 HTTP) instance has no session to remember the set, so there every catalog
      // tool is callable by name and the hint points at run_tool for clients that only call listed tools.
      if (name === 'search_tools' && isLeanDiscovery() && result && typeof result === 'object') {
        const found = ((result as { tools?: Array<{ name: string }> }).tools || []).slice(0, 10).map((t) => t.name);
        if (options.perRequest) {
          if (found.length) (result as Record<string, unknown>).hint = 'Call these tools through run_tool { name, arguments }, or by name if your client allows unlisted tools.';
        } else {
          const before = discovered.size;
          for (const n of found) if (discovered.size < MAX_DISCOVERED && getCatalogTool(n)) discovered.add(n);
          if (discovered.size > before) {
            try {
              await server.sendToolListChanged();
            } catch { /* client may not support list_changed */ }
            (result as Record<string, unknown>).hint = 'These tools are now available to call directly. If your client does not refresh its tool list, call them through run_tool { name, arguments }.';
          }
        }
      }

      // discover_table: the tools it generated join this session's list and can be called from now on.
      if (realCall.tool === 'discover_table' && result && typeof result === 'object') {
        const names = (result as { available_tools?: string[] }).available_tools ?? [];
        const before = generated.size;
        for (const n of names) if (generated.size < MAX_GENERATED) generated.add(`${target.instanceHost} ${n}`);
        if (!options.perRequest && generated.size > before) {
          try {
            await server.sendToolListChanged();
          } catch { /* client may not support list_changed */ }
        }
        (result as Record<string, unknown>).hint = 'Call these tools directly, or through run_tool { name, arguments } if your client only calls tools it has listed. query_records, create_record and update_record work on this table too.';
      }

      // Structured output: include the raw object so capable clients get typed
      // content, while keeping the text block for backward compatibility.
      // Views (open_*) and their app-only tools always need the raw object. When the client renders the
      // view itself, the model only needs the summary, not the whole form definition.
      const isView = /^open_(catalog_form|record_form|approvals)$/.test(name);
      const summary = isView && appsEnabled(ctx) && result && typeof result === 'object' ? (result as { summary?: unknown }).summary : undefined;
      const appTool = isView || /^app_/.test(name);
      return toolResult(result, {
        structured: appTool || undefined,
        // Views render the whole object, so the output cap (a guard for what the model reads) does not apply.
        uncapped: appTool,
        // Views read the raw object; everything else is compacted for AI clients that pass structuredContent to the model.
        compactStructured: !appTool && compactStructuredFor(clientIdentity(server, ctx).info?.name),
        text: typeof summary === 'string' ? `${summary} The form is shown to the user; wait for them to submit it.` : undefined,
      }) as { content: Array<{ type: 'text'; text: string }> };
    } catch (error) {
      // Protocol-level errors (a task request for a tool without task support) stay JSON-RPC errors.
      if (error instanceof ProtocolError) throw error;
      logger.error(`Tool execution error: ${name}`, error);

      if (error instanceof ServiceNowError) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Error: ${error.message} (Code: ${error.code})`,
            },
          ],
          isError: true,
        };
      }

      return {
        content: [
          {
            type: 'text' as const,
            text: `Error executing tool: ${error instanceof Error ? error.message : 'Unknown error'}`,
          },
        ],
        isError: true,
      };
    }
  });

  // ─── Tasks (tasks/get, tasks/update, tasks/cancel, and 2025's tasks/result, tasks/list) ─────

  registerTaskHandlers(server);
  registerSkillHandlers(server);
  registerEventHandlers(server);

  // ─── Resources (@ mentions) ─────────────────────────────────────────────────

  server.setRequestHandler('resources/list', async () => {
    return { resources: [...getResources(), ...getAppResources()] };
  });

  server.setRequestHandler('resources/templates/list', async () => {
    return { resourceTemplates: getResourceTemplates() };
  });

  server.setRequestHandler('resources/read', async (request) => {
    const { uri } = request.params;

    // MCP Apps views are static HTML and need no instance connection.
    if (isAppResourceUri(uri)) return readAppResource(uri)!;
    // Skill files (Skills extension) are static too.
    if (isSkillUri(uri)) return readSkillResourceOrThrow(uri);

    try {
      // Same identity rules as tool calls: a delegated per-user token wins over base credentials.
      if (strictDelegationViolation('read_resource') === 'DELEGATION_REQUIRED') {
        throw new ServiceNowError('Delegation required: strict delegated-auth mode is on and this request carries no delegated token.', 'DELEGATION_REQUIRED');
      }
      const delegatedAuth = getDelegatedAuth();
      const baseClient = instanceManager.getClient();
      const client = delegatedAuth?.bearerToken
        ? baseClient.withUser({ bearerToken: delegatedAuth.bearerToken, instanceUrl: delegatedAuth.instanceUrl })
        : baseClient;
      const result = await readResource(client, uri);
      const mimeType = uri === 'servicenow://query-syntax' ? 'text/markdown' : 'application/json';
      const text = modelText(result);

      return {
        contents: [{ uri, mimeType, text }],
      };
    } catch (error) {
      logger.error(`Resource read error: ${uri}`, error);
      throw error;
    }
  });

  // ─── Prompts (/ slash commands) ─────────────────────────────────────────────

  server.setRequestHandler('prompts/list', async () => {
    return { prompts: getPrompts() };
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  server.setRequestHandler('prompts/get', async (request): Promise<any> => {
    const { name, arguments: args } = request.params;

    const result = await resolvePromptAsync(name, args as Record<string, string> | undefined);
    if (!result) {
      throw new Error(`Unknown prompt: ${name}`);
    }

    return result;
  });

  return server;
}

// ─── Start ────────────────────────────────────────────────────────────────────

async function main() {
  // Running as a local stdio server means we are on the user's own machine, so upload_attachment may
  // read local files (file_path). HTTP mode stays off unless NOWAIKIT_LOCAL_FILES=true.
  if (getTransportType() === 'stdio') enableLocalFileAccess();
  const tools = getTools();
  const httpServer = await connectTransport(createServer, tools.length);

  // If HTTP-based transport, mount API routes and A2A
  if (httpServer) {
    const { mountApiRoutes } = await import('./api/index.js');
    mountApiRoutes(httpServer);

    const { mountA2ARoutes } = await import('./a2a/index.js');
    mountA2ARoutes(httpServer);

    const { mountDashboard } = await import('./dashboard/index.js');
    mountDashboard(httpServer);

    logger.info(`REST API available at http://${process.env.HOST || '0.0.0.0'}:${process.env.PORT || '3000'}/api`);
    logger.info(`A2A agent card at http://${process.env.HOST || '0.0.0.0'}:${process.env.PORT || '3000'}/.well-known/agent.json`);
    logger.info(`Dashboard at http://${process.env.HOST || '0.0.0.0'}:${process.env.PORT || '3000'}/`);
  }
}

main().catch((error) => {
  logger.error('Server startup failed', error);
  process.exit(1);
});
