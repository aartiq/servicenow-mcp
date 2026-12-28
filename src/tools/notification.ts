/**
 * Notification, Email, and Attachment tools.
 * Read tools: Tier 0. Write tools: Tier 1 (WRITE_ENABLED=true).
 * Inspired by servicenow-helper's direct script deployment and snow-flow's artifact management.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { notSupported } from '../utils/not-supported.js';
import { qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';
import { queryAll } from '../utils/counts.js';
import { named } from '../utils/columns.js';

/** The words people use for an outbound email, as conditions on sys_email. */
const EMAIL_STATES: Record<string, string> = {
  sent: 'type=sent', failed: 'type=send-failed', ready: 'type=send-ready', sending: 'type=send-ready', ignored: 'type=send-ignored',
  error: 'state=error', processed: 'state=processed',
};

export function getNotificationToolDefinitions() {
  return [
    // ── Email Notifications ──────────────────────────────────────────────────
    {
      name: 'list_notifications',
      description: 'List email notification definitions (sysevent_email_action)',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search notifications by name' },
          table: { type: 'string', description: 'Filter by target table (e.g. "incident")' },
          event: { type: 'string', description: 'Filter by event trigger name' },
          active: { type: 'boolean', description: 'Filter to active notifications only' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_notification',
      description: 'Get full details of an email notification definition including template and conditions',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id_or_name: { type: 'string', description: 'Notification sys_id or name' },
        },
        required: ['sys_id_or_name'],
      },
    },
    {
      name: 'create_notification',
      description: 'Create a new email notification definition (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Notification name' },
          table: { type: 'string', description: 'Table that triggers this notification (e.g. "incident")' },
          event: { type: 'string', description: 'Event name that fires this notification (e.g. "incident.commented")' },
          subject: { type: 'string', description: 'Email subject line (supports ${field} variables)' },
          message_html: { type: 'string', description: 'HTML body of the email notification' },
          recipients: {
            type: 'string',
            description: 'Who receives the email (e.g. "assigned_to", "watch_list")',
          },
          active: { type: 'boolean', description: 'Whether to activate immediately (default true)' },
          condition: { type: 'string', description: 'Additional filter condition script' },
        },
        required: ['name', 'table'],
      },
    },
    {
      name: 'update_notification',
      description: 'Update an existing email notification (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Notification sys_id' },
          fields: {
            type: 'object',
            description: 'Fields to update: name, subject, message_html, active, condition, etc.',
          },
        },
        required: ['sys_id', 'fields'],
      },
    },
    // ── Email Log ────────────────────────────────────────────────────────────
    {
      name: 'list_email_logs',
      description: 'List outbound email log entries to track sent/failed emails',
      inputSchema: {
        type: 'object',
        properties: {
          state: { type: 'string', description: 'Filter by state: sent, failed, ready (waiting to be sent), ignored, error or processed' },
          recipient: { type: 'string', description: 'Filter by recipient email address' },
          subject: { type: 'string', description: 'Filter emails by subject (partial match)' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_email_log',
      description: 'Get full details of an email log entry including body and headers',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Email log sys_id' },
        },
        required: ['sys_id'],
      },
    },
    // ── Attachments ──────────────────────────────────────────────────────────
    {
      name: 'list_attachments',
      description: 'List attachments associated with a specific record',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name (e.g. "incident")' },
          record_sys_id: { type: 'string', description: 'sys_id of the record whose attachments to list' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: ['table', 'record_sys_id'],
      },
    },
    {
      name: 'get_attachment_metadata',
      description: 'Get metadata (name, type, size) of a specific attachment by its sys_id',
      inputSchema: {
        type: 'object',
        properties: {
          attachment_sys_id: { type: 'string', description: 'Attachment sys_id' },
        },
        required: ['attachment_sys_id'],
      },
    },
    {
      name: 'read_attachment',
      description:
        'Read an existing ServiceNow attachment and return its text content, server-side. ' +
        'Works for text formats (txt, csv, json, xml, html, md, log). Binary formats (PDF, DOCX, images) ' +
        'return metadata plus a note. Use this to summarise or draft from a file already in ServiceNow.',
      inputSchema: {
        type: 'object',
        properties: {
          attachment_sys_id: { type: 'string', description: 'sys_id of the attachment to read' },
          max_chars: { type: 'number', description: 'Max characters of text to return (default 200000)' },
        },
        required: ['attachment_sys_id'],
      },
    },
    {
      name: 'copy_attachment',
      description:
        'Copy an existing ServiceNow attachment onto another record, entirely server-side ' +
        '(requires WRITE_ENABLED=true). The file bytes never pass through this tool call. ' +
        'Ideal for "attach the same document from this record onto that KB / incident".',
      inputSchema: {
        type: 'object',
        properties: {
          attachment_sys_id: { type: 'string', description: 'sys_id of the source attachment to copy' },
          target_table: { type: 'string', description: 'Table to copy the attachment to (e.g. "kb_knowledge")' },
          target_record_sys_id: { type: 'string', description: 'sys_id of the target record' },
          file_name: { type: 'string', description: 'Optional new file name (defaults to the source name)' },
        },
        required: ['attachment_sys_id', 'target_table', 'target_record_sys_id'],
      },
    },
    {
      name: 'delete_attachment',
      description: 'Delete an attachment from a record (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          attachment_sys_id: { type: 'string', description: 'sys_id of the attachment to delete' },
        },
        required: ['attachment_sys_id'],
      },
    },
    {
      name: 'upload_attachment',
      description:
        'Attach a file to a ServiceNow record (requires WRITE_ENABLED=true). Provide ONE of: ' +
        'file_path (a file on the machine running NowAIKit, local server only), source_url (the server fetches it), ' +
        'or content_base64 (small files only). file_path and source_url never pass the file through this tool call, ' +
        'so prefer them for anything over ~20KB: a model can only write a limited amount of text in a single call. ' +
        'Returns sha256 and size_bytes of what was sent so you can confirm the attachment is intact.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name (e.g. "incident", "kb_knowledge")' },
          record_sys_id: { type: 'string', description: 'sys_id of the record to attach the file to' },
          file_name: {
            type: 'string',
            description: 'File name including extension (e.g. "screenshot.png"). Optional with file_path (defaults to the file\'s own name).',
          },
          file_path: {
            type: 'string',
            description:
              'Path to a file on the machine running NowAIKit (local stdio server: Claude Desktop, Claude Code, Cursor, etc.). ' +
              'Works on Windows, macOS and Linux: absolute paths (C:\\Users\\me\\report.xlsx, /Users/me/report.xlsx), ~/ paths, ' +
              'file:// URLs, or paths relative to the server\'s working folder. Secrets (SSH/cloud keys, .env files, credential ' +
              'stores, MCP client configs) are always refused. Not available on remote/hosted servers.',
          },
          content_type: {
            type: 'string',
            description:
              'MIME type (e.g. "image/png", "application/pdf"). Optional when source_url is used ' +
              '(inferred from the response or file extension).',
          },
          source_url: {
            type: 'string',
            description:
              'PREFERRED. http(s) URL the server fetches the file from and attaches directly. ' +
              'Use this for anything larger than a few hundred KB. Bytes never travel through this tool call.',
          },
          source_auth_header: {
            type: 'string',
            description:
              'Optional Authorization header value sent when fetching source_url (e.g. "Bearer <token>" or ' +
              '"Basic <creds>") for any protected URL that requires authentication.',
          },
          content_base64: {
            type: 'string',
            description:
              'Base64-encoded file content. Only for small files. Use source_url for anything larger.',
          },
        },
        required: ['table', 'record_sys_id'],
      },
    },
    // ── Notification Templates ────────────────────────────────────────────────
    {
      name: 'list_email_templates',
      description: 'List email notification templates used by notifications',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search templates by name' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: [],
      },
    },
    // ── Subscriptions ────────────────────────────────────────────────────────
    {
      name: 'list_notification_subscriptions',
      description: 'List user subscriptions to notifications, with whether each one is active',
      inputSchema: {
        type: 'object',
        properties: {
          user_sys_id: { type: 'string', description: 'User sys_id to list their subscriptions' },
          notification_sys_id: { type: 'string', description: 'Filter by specific notification' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'send_emergency_broadcast',
      description: 'Send an urgent email by creating one high-importance sys_email record that is ready to send. Users and groups are turned into the email addresses of active users. If none resolves, nothing is sent; if some do not, the answer names them. It cannot be recalled and has no dry run. For the mobile app use send_push_notification, and check delivery with list_email_logs. (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          subject: { type: 'string', description: 'Email subject' },
          body: { type: 'string', description: 'Message as plain text' },
          recipients: { type: 'string', description: 'Comma-separated email addresses, users (sys_id or user_name) or groups (sys_id or name)' },
          channels: { type: 'string', description: 'Only email is sent. Any other channel is reported as not sent' },
        },
        required: ['subject', 'body', 'recipients'],
      },
    },
    {
      name: 'schedule_notification',
      description: 'Not supported: this does not schedule a notification and changes nothing. ServiceNow notifications are sent when their event fires or their record condition matches, and have no schedule of their own. The result is status "not_supported" with what triggers this notification and what to use instead: create_scheduled_job (queue the event at a set time) or create_scheduled_report.',
      inputSchema: {
        type: 'object',
        properties: {
          notification_id: { type: 'string', description: 'Notification rule sys_id' },
          schedule: { type: 'string', description: 'Cron expression or ISO date' },
          active: { type: 'boolean', description: 'Whether the notification is active' },
        },
        required: ['notification_id', 'schedule'],
      },
    },
  ];
}

const EMAIL = /^[^\s@^,;]+@[^\s@^,;]+\.[^\s@^,;]+$/;
const MAX_GROUP_MEMBERS = 5000;

/**
 * Turn a list of email addresses, users (sys_id or user_name) and groups (sys_id or name) into email
 * addresses. Whatever cannot be reached is returned with the reason.
 */
async function resolveRecipients(client: ServiceNowClient, list: string): Promise<{ addresses: string[]; unresolved: string[] }> {
  const addresses = new Map<string, string>();
  const unresolved: string[] = [];
  const add = (email: unknown): boolean => {
    const e = String(email ?? '').trim();
    if (!EMAIL.test(e)) return false;
    addresses.set(e.toLowerCase(), e);
    return true;
  };
  for (const item of new Set(list.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean))) {
    if (add(item)) continue;
    const isId = /^[0-9a-f]{32}$/i.test(item);
    try {
      const user: any = (await client.queryRecords({ table: 'sys_user', query: `${isId ? 'sys_id' : 'user_name'}=${qv(item)}`, fields: 'sys_id,user_name,email,active', limit: 1 })).records[0];
      if (user) {
        if (String(user.active) === 'false') unresolved.push(`${item}: the user is inactive.`);
        else if (!add(user.email)) unresolved.push(`${item}: the user has no email address.`);
        continue;
      }
      const group: any = (await client.queryRecords({ table: 'sys_user_group', query: `${isId ? 'sys_id' : 'name'}=${qv(item)}`, fields: 'sys_id,name', limit: 1 })).records[0];
      if (!group) { unresolved.push(`${item}: no user or group found.`); continue; }
      const members = await queryAll(client, { table: 'sys_user_grmember', query: `group=${qv(group.sys_id)}^user.active=true`, fields: 'sys_id,user,user.email' }, MAX_GROUP_MEMBERS);
      const reached = members.records.filter((m: any) => add(m['user.email'])).length;
      if (!reached) unresolved.push(`${group.name || item}: the group has no active member with an email address.`);
      else if (reached < members.records.length) unresolved.push(`${group.name || item}: ${members.records.length - reached} active member(s) have no email address.`);
      if (members.truncated) unresolved.push(`${group.name || item}: only the first ${MAX_GROUP_MEMBERS} members were included.`);
    } catch (err) {
      unresolved.push(`${item}: could not be looked up (${(err instanceof Error ? err.message : String(err)).split('\n')[0]}).`);
    }
  }
  return { addresses: [...addresses.values()], unresolved };
}

export async function executeNotificationToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    // ── Email Notifications ──────────────────────────────────────────────────
    case 'list_notifications': {
      const parts: string[] = [];
      if (args.active !== undefined) parts.push(`active=${qv(args.active)}`);
      if (args.table) parts.push(`collection=${qv(args.table)}`);
      if (args.event) parts.push(`event_name=${qv(args.event)}`);
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}`);
      return await client.queryRecords({
        table: 'sysevent_email_action',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        fields: 'sys_id,name,collection,event_name,active,send_self,sys_updated_on',
      });
    }
    case 'get_notification': {
      if (!args.sys_id_or_name) throw new ServiceNowError('sys_id_or_name is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.sys_id_or_name)) {
        return await client.getRecord('sysevent_email_action', args.sys_id_or_name);
      }
      const resp = await client.queryRecords({
        table: 'sysevent_email_action',
        query: `name=${qv(args.sys_id_or_name)}`,
        limit: 1,
      });
      if (resp.count === 0) throw new ServiceNowError(`Notification not found: ${args.sys_id_or_name}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'create_notification': {
      requireWrite();
      if (!args.name || !args.table) throw new ServiceNowError('name and table are required', 'INVALID_REQUEST');
      const data: Record<string, any> = {
        name: args.name,
        collection: args.table,
        active: args.active !== false,
      };
      if (args.event) data.event_name = args.event;
      if (args.subject) data.subject = args.subject;
      if (args.message_html) data.message_html = args.message_html;
      if (args.recipients) data.recipient_fields = args.recipients;
      if (args.condition) data.condition = args.condition;
      const result = await client.createRecord('sysevent_email_action', data);
      return { ...result, summary: `Created notification "${args.name}" for table "${args.table}"` };
    }
    case 'update_notification': {
      requireWrite();
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('sysevent_email_action', args.sys_id, args.fields);
      return { ...result, summary: `Updated notification ${args.sys_id}` };
    }
    // ── Email Log ────────────────────────────────────────────────────────────
    case 'list_email_logs': {
      const parts: string[] = [];
      if (args.state) {
        // Whether a message was sent is in type. state only says how far ServiceNow got with the record.
        const condition = EMAIL_STATES[String(args.state).toLowerCase()];
        if (!condition) throw new ServiceNowError(`Unknown email state "${args.state}". Use one of: ${Object.keys(EMAIL_STATES).join(', ')}.`, 'INVALID_REQUEST');
        parts.push(condition);
      }
      if (args.recipient) parts.push(`recipientsCONTAINS${qv(args.recipient)}`);
      if (args.subject) parts.push(`subjectCONTAINS${qv(args.subject)}`);
      const resp = await client.queryRecords({
        table: 'sys_email',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        orderBy: '-sys_created_on',
        fields: 'sys_id,type,state,subject,recipients,sys_created_on,error_string',
      });
      return { ...resp, records: named(resp.records, { receiver: 'recipients' }) };
    }
    case 'get_email_log': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      return await client.getRecord('sys_email', args.sys_id);
    }
    // ── Attachments ──────────────────────────────────────────────────────────
    case 'list_attachments': {
      if (!args.table || !args.record_sys_id) {
        throw new ServiceNowError('table and record_sys_id are required', 'INVALID_REQUEST');
      }
      return await client.queryRecords({
        table: 'sys_attachment',
        query: `table_name=${qv(args.table)}^table_sys_id=${qv(args.record_sys_id)}`,
        limit: args.limit ?? 25,
        fields: 'sys_id,file_name,content_type,size_bytes,table_name,table_sys_id,sys_created_on',
      });
    }
    case 'get_attachment_metadata': {
      if (!args.attachment_sys_id) throw new ServiceNowError('attachment_sys_id is required', 'INVALID_REQUEST');
      return await client.getRecord('sys_attachment', args.attachment_sys_id);
    }
    case 'read_attachment': {
      if (!args.attachment_sys_id) throw new ServiceNowError('attachment_sys_id is required', 'INVALID_REQUEST');
      return await client.readAttachment(args.attachment_sys_id, args.max_chars ?? 200_000);
    }
    case 'copy_attachment': {
      requireWrite();
      if (!args.attachment_sys_id || !args.target_table || !args.target_record_sys_id) {
        throw new ServiceNowError(
          'attachment_sys_id, target_table, and target_record_sys_id are required',
          'INVALID_REQUEST'
        );
      }
      const result = await client.copyAttachment(
        args.attachment_sys_id,
        args.target_table,
        args.target_record_sys_id,
        args.file_name
      );
      return {
        ...result,
        summary: `Copied attachment ${args.attachment_sys_id} to ${args.target_table}:${args.target_record_sys_id}`,
      };
    }
    case 'delete_attachment': {
      requireWrite();
      if (!args.attachment_sys_id) throw new ServiceNowError('attachment_sys_id is required', 'INVALID_REQUEST');
      await client.deleteRecord('sys_attachment', args.attachment_sys_id);
      return { success: true, summary: `Deleted attachment ${args.attachment_sys_id}` };
    }
    case 'upload_attachment': {
      requireWrite();
      if (!args.table || !args.record_sys_id) {
        throw new ServiceNowError('table and record_sys_id are required', 'INVALID_REQUEST');
      }
      const sources = [args.file_path, args.source_url, args.content_base64].filter(Boolean).length;
      if (sources === 0) {
        throw new ServiceNowError(
          'Provide one of file_path (local file), source_url (server fetches it) or content_base64 (small files only).',
          'INVALID_REQUEST'
        );
      }
      if (sources > 1) {
        throw new ServiceNowError('Provide only one of file_path, source_url or content_base64.', 'INVALID_REQUEST');
      }
      if (!args.file_path && !args.file_name) {
        throw new ServiceNowError('file_name is required with source_url or content_base64', 'INVALID_REQUEST');
      }

      let result: any;
      if (args.file_path) {
        // Read from local disk: bytes never travel through the LLM/tool call.
        result = await client.uploadAttachmentFromFile(
          args.table,
          args.record_sys_id,
          args.file_path,
          args.file_name,
          args.content_type
        );
      } else if (args.source_url) {
        // Server-side fetch: bytes never travel through the LLM/tool call.
        result = await client.uploadAttachmentFromUrl(
          args.table,
          args.record_sys_id,
          args.file_name,
          args.source_url,
          args.content_type,
          args.source_auth_header ? { Authorization: args.source_auth_header } : undefined
        );
      } else {
        // Inline base64 path. Guard against payloads the tool interface can't reliably carry.
        const MAX_BASE64_CHARS = 5_600_000; // ~4MB decoded
        if (args.content_base64.length > MAX_BASE64_CHARS) {
          throw new ServiceNowError(
            `content_base64 is ~${(args.content_base64.length / 1024 / 1024).toFixed(1)}MB, too large to pass through a tool call reliably. ` +
              'Use source_url instead so the server fetches the file directly, or upload the file to the record in the ServiceNow UI.',
            'ATTACHMENT_TOO_LARGE'
          );
        }
        if (!args.content_type) {
          throw new ServiceNowError('content_type is required when using content_base64', 'INVALID_REQUEST');
        }
        result = await client.uploadAttachment(
          args.table,
          args.record_sys_id,
          args.file_name,
          args.content_type,
          args.content_base64
        );
      }
      return {
        ...result,
        summary: `Uploaded attachment "${result?.file_name || args.file_name}" to ${args.table}:${args.record_sys_id}`,
      };
    }
    // ── Templates ────────────────────────────────────────────────────────────
    case 'list_email_templates': {
      const parts: string[] = [];
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}`);
      return await client.queryRecords({
        table: 'sysevent_email_template',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        fields: 'sys_id,name,message_html,subject,sys_updated_on',
      });
    }
    // ── Subscriptions ────────────────────────────────────────────────────────
    case 'list_notification_subscriptions': {
      const parts: string[] = [];
      if (args.user_sys_id) parts.push(`user=${qv(args.user_sys_id)}`);
      if (args.notification_sys_id) parts.push(`notification=${qv(args.notification_sys_id)}`);
      return await client.queryRecords({
        table: 'sys_notif_subscription',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        fields: 'sys_id,name,user,notification,active,sys_updated_on',
      });
    }
    case 'send_emergency_broadcast': {
      requireWrite();
      if (!args.subject || !args.body || !args.recipients)
        throw new ServiceNowError('subject, body, and recipients are required', 'INVALID_REQUEST');
      const { addresses, unresolved } = await resolveRecipients(client, String(args.recipients));
      if (!addresses.length) {
        throw new ServiceNowError(`Nothing was sent: no recipient could be turned into an email address. ${unresolved.join(' ')}`, 'INVALID_REQUEST');
      }
      const result = await client.createRecord('sys_email', {
        type: 'send-ready',
        subject: args.subject,
        body_text: args.body,
        recipients: addresses.join(','),
        importance: 'high',
      });
      const otherChannels = String(args.channels ?? '').split(',').map((c) => c.trim()).filter((c) => c && !/^e-?mail$/i.test(c));
      const notes = [
        ...(unresolved.length ? [`Not reached: ${unresolved.join(' ')}`] : []),
        ...(otherChannels.length ? [`Only email was sent. Not sent by: ${otherChannels.join(', ')}.`] : []),
      ];
      return {
        ...result, recipient_count: addresses.length, sent_to: addresses, ...(unresolved.length ? { unresolved } : {}), ...(notes.length ? { notes } : {}),
        summary: `Emergency broadcast "${args.subject}" is ready to send to ${addresses.length} email address${addresses.length === 1 ? '' : 'es'}${unresolved.length ? `. ${unresolved.length} recipient${unresolved.length === 1 ? ' was' : 's were'} not reached` : ''}`,
      };
    }
    case 'schedule_notification': {
      if (!args.notification_id || !args.schedule)
        throw new ServiceNowError('notification_id and schedule are required', 'INVALID_REQUEST');
      // sysevent_email_action has no schedule column (the old implementation wrote a non-existent
      // "schedule" field and silently re-activated the notification). Notifications are sent when their
      // event fires or their record condition matches, so there is nothing to schedule on the rule itself.
      // Best effort: the answer is the same whether or not the rule can be read.
      const rule: any = await client.getRecord('sysevent_email_action', args.notification_id, 'name,event_name,collection,generation_type,active').catch(() => ({}));
      const trigger = rule.event_name ? `the event "${rule.event_name}" fires` : `a ${rule.collection || 'matching'} record matches its condition`;
      return notSupported(
        'schedule_notification',
        `ServiceNow notifications cannot be scheduled. ${rule.name ? `"${rule.name}"` : 'A notification'} is sent when ${trigger}`,
        [
          'create_scheduled_job with a script that queues the notification event for the record (gs.eventQueue) at the time you want.',
          'create_scheduled_report for recurring report emails.',
        ],
        { notification: { sys_id: args.notification_id, name: (rule as any).name, event_name: (rule as any).event_name || null, table: (rule as any).collection || null, active: (rule as any).active } },
      );
    }
    default:
      return null;
  }
}
