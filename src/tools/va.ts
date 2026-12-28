/**
 * Virtual Agent (VA) creation and management tools.
 *
 * Extends the read-only VA listing in now-assist.ts with full topic/conversation authoring.
 *
 * Tier 0 (Read):  list_va_topics (already in now-assist), get_va_conversation, discover_va_topics
 * Tier 1 (Write): create_va_topic, update_va_topic
 * Tier AI:        send_va_message (requires NOW_ASSIST_ENABLED)
 *
 * ServiceNow tables: sys_cs_topic, sys_cs_conversation, sys_cs_topic_block
 * API: /api/sn_cs/topic, /api/sn_cs/bot/integration
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';
import { more, softIn, totalBehind } from '../utils/counts.js';
import { named, notUsed } from '../utils/columns.js';

/** Virtual Agent topics with their category names. A topic holds its categories as a list of sys_cb_topic_category ids. */
export async function listTopics(client: ServiceNowClient, args: Record<string, any>, defaultLimit: number, extraFields = ''): Promise<Record<string, any>> {
  const parts = args.active !== false ? ['active=true'] : [];
  if (args.category) {
    const found = await client.queryRecords({ table: 'sys_cb_topic_category', query: `name=${qv(args.category)}^ORsys_id=${qv(args.category)}`, fields: 'sys_id', limit: 20 });
    if (!found.records.length) return { count: 0, topics: [], note: `There is no topic category named "${args.category}". See list_va_categories.` };
    parts.push(found.records.map((c: any) => `design_categoryLIKE${qv(c.sys_id)}`).join('^OR'));
  }
  if (args.query) parts.push(args.query);
  const resp = await client.queryRecords({
    table: 'sys_cs_topic', query: parts.join('^') || undefined, limit: args.limit || defaultLimit,
    fields: ['sys_id,name,active,design_category,description', extraFields].filter(Boolean).join(','),
  });
  const idsOf = (t: any): string[] => String(t.design_category || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ids = [...new Set(resp.records.flatMap(idsOf))];
  const lookup = ids.length ? await softIn(client, { table: 'sys_cb_topic_category', fields: 'sys_id,name' }, 'sys_id', ids, 1000) : { records: [] as any[], note: undefined };
  const names = new Map(lookup.records.map((c: any) => [String(c.sys_id), String(c.name)]));
  return {
    count: resp.count, ...more(resp),
    topics: resp.records.map((t: any) => ({ ...t, category: idsOf(t).map((c) => names.get(c) ?? c).join(', ') || null })),
    ...(lookup.note ? { note: `Category names could not be read. ${lookup.note}` } : {}),
  };
}

export function getVaToolDefinitions() {
  return [
    {
      name: 'create_va_topic',
      description: 'Create a Virtual Agent topic record (sys_cs_topic) with a name, description, category and active flag. It creates the topic shell only; build the conversation flow in Virtual Agent Designer. Returns the new topic. Use list_va_topics_full to see existing topics and update_va_topic to change one. Requires WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Topic name (display name)' },
          description: { type: 'string', description: 'What this topic handles' },
          category: { type: 'string', description: 'Topic category sys_id (see list_va_categories)' },
          active: { type: 'boolean', description: 'Activate immediately (default true)' },
          fulfillment_type: { type: 'string', description: 'Not saved: a ServiceNow topic has no fulfillment type. What it does is built in Virtual Agent Designer' },
        },
        required: ['name'],
      },
    },
    {
      name: 'update_va_topic',
      description: 'Update fields on one Virtual Agent topic record (sys_cs_topic), such as its name, description or active flag. The conversation flow itself is edited in Virtual Agent Designer. Use get_va_topic to see the current values first, and create_va_topic for a new topic. (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Topic sys_id, from list_va_topics_full' },
          fields: { type: 'object', description: 'Columns to change as {column: value}, e.g. {"active": "false"}' },
        },
        required: ['sys_id', 'fields'],
      },
    },
    {
      name: 'get_va_topic',
      description: 'Get Virtual Agent topic details including intent and trigger phrases',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Topic sys_id' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'list_va_topics_full',
      description: 'List Virtual Agent topics (sys_cs_topic) with category, active flag and description, filtered by active state, category name or an encoded query. Use get_va_topic for one topic, get_virtual_agent_topics for a shorter list, and list_va_categories for categories. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          active: { type: 'boolean', description: 'Filter to active topics only (default true)' },
          category: { type: 'string', description: 'Filter by category name' },
          query: { type: 'string', description: 'Additional encoded query' },
          limit: { type: 'number', description: 'Max results (default 50)' },
        },
        required: [],
      },
    },
    {
      name: 'get_va_conversation',
      description: 'Get conversation history for a Virtual Agent session',
      inputSchema: {
        type: 'object',
        properties: {
          conversation_id: { type: 'string', description: 'Conversation sys_id or session ID' },
          limit: { type: 'number', description: 'Max messages (default 50)' },
        },
        required: ['conversation_id'],
      },
    },
    {
      name: 'list_va_conversations',
      description: 'List recent Virtual Agent conversations',
      inputSchema: {
        type: 'object',
        properties: {
          topic_sys_id: { type: 'string', description: 'Filter by topic' },
          user_sys_id: { type: 'string', description: 'Filter by user' },
          limit: { type: 'number', description: 'Max results (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'list_va_categories',
      description: 'List Virtual Agent topic categories',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Max results (default 25)' },
        },
        required: [],
      },
    },
  ];
}

export async function executeVaToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'create_va_topic': {
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      requireWrite();
      const payload: Record<string, any> = {
        name: args.name,
        // title is the mandatory display name of a topic in Virtual Agent Designer.
        title: args.name,
        active: args.active !== false,
      };
      if (args.description) payload.description = args.description;
      if (args.category) payload.design_category = args.category;
      const result = await client.createRecord('sys_cs_topic', payload);
      return { action: 'created', name: args.name, ...result, ...notUsed(args, { fulfillment_type: 'a ServiceNow topic has no such field. Build what the topic does in Virtual Agent Designer.' }) };
    }

    case 'update_va_topic': {
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      requireWrite();
      const result = await client.updateRecord('sys_cs_topic', args.sys_id, args.fields);
      return { action: 'updated', sys_id: args.sys_id, ...result };
    }

    case 'get_va_topic': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      const result = await client.getRecord('sys_cs_topic', args.sys_id);
      return result;
    }

    case 'list_va_topics_full': {
      return await listTopics(client, args, 50, 'sys_updated_on');
    }

    case 'get_va_conversation': {
      if (!args.conversation_id) throw new ServiceNowError('conversation_id is required', 'INVALID_REQUEST');
      const resp = await client.queryRecords({
        table: 'sys_cs_message',
        query: `conversation=${qv(args.conversation_id)}^ORsession=${qv(args.conversation_id)}`,
        limit: args.limit || 50,
        orderBy: 'sys_created_on',
        fields: 'sys_id,conversation,sequence,direction,sender,is_bot_message,is_agent,message_type,payload,status,sys_created_on',
      });
      const messages = resp.records.map((m: any) => ({
        ...m,
        message: m.payload,
        speaker: m.is_bot_message === 'true' ? 'bot' : m.is_agent === 'true' ? 'agent' : 'user',
      }));
      const total = await totalBehind(client, 'sys_cs_message', `conversation=${qv(args.conversation_id)}^ORsession=${qv(args.conversation_id)}`, resp, args.limit || 50);
      return { conversation_id: args.conversation_id, message_count: total, ...(total !== resp.count ? { messages_returned: resp.count } : {}), messages };
    }

    case 'list_va_conversations': {
      let query = '';
      if (args.topic_sys_id) query = `topic=${qv(args.topic_sys_id)}`;
      // A conversation belongs to a consumer record, which points to the user.
      if (args.user_sys_id) query = [query, `consumer.user_id=${qv(args.user_sys_id)}`].filter(Boolean).join('^');
      const resp = await client.queryRecords({
        table: 'sys_cs_conversation',
        query: query || undefined,
        limit: args.limit || 25,
        fields: 'sys_id,topic,consumer.user_id,state,sys_created_on,sys_updated_on',
      });
      return { count: resp.count, ...more(resp), conversations: named(resp.records, { user: 'consumer.user_id' }) };
    }

    case 'list_va_categories': {
      const resp = await client.queryRecords({
        table: 'sys_cb_topic_category',
        limit: args.limit || 25,
        fields: 'sys_id,name,description,visible,sys_updated_on',
      });
      return { count: resp.count, ...more(resp), categories: resp.records };
    }

    default:
      return null;
  }
}
