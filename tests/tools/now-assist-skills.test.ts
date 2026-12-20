import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  executeNowAssistSkillsToolCall,
  getNowAssistSkillsToolDefinitions,
} from '../../src/tools/now-assist-skills.js';
import type { ServiceNowClient } from '../../src/servicenow/client.js';

const mockClient = {
  queryRecords: vi.fn(),
  getRecord: vi.fn(),
  createRecord: vi.fn(),
  updateRecord: vi.fn(),
  deleteRecord: vi.fn(),
  callNowAssist: vi.fn(),
  batchRequest: vi.fn(),
  executeScript: vi.fn(),
} as unknown as ServiceNowClient;

describe('getNowAssistSkillsToolDefinitions', () => {
  it('returns 4 Now Assist skill tool definitions', () => {
    const tools = getNowAssistSkillsToolDefinitions();
    expect(tools).toHaveLength(4);
    const names = tools.map(t => t.name);
    expect(names).toContain('create_now_assist_skill');
    expect(names).toContain('list_now_assist_skills');
    expect(names).toContain('get_now_assist_skill');
    expect(names).toContain('test_now_assist_skill');
  });
});

describe('executeNowAssistSkillsToolCall', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NOW_ASSIST_ENABLED = 'true';
    process.env.WRITE_ENABLED = 'true';
  });

  it('returns null for unmatched tool names', async () => {
    const result = await executeNowAssistSkillsToolCall(mockClient, 'unknown_tool', {});
    expect(result).toBeNull();
  });

  it('throws when NOW_ASSIST_ENABLED is not set', async () => {
    delete process.env.NOW_ASSIST_ENABLED;

    await expect(
      executeNowAssistSkillsToolCall(mockClient, 'list_now_assist_skills', {})
    ).rejects.toThrow('Now Assist');
  });

  describe('list_now_assist_skills', () => {
    it('queries the sn_nowassist_skill_config table', async () => {
      (mockClient.queryRecords as ReturnType<typeof vi.fn>).mockResolvedValue({
        count: 2,
        records: [
          { sys_id: 'sk1', name: 'Summarizer', active: true },
          { sys_id: 'sk2', name: 'Classifier', active: true },
        ],
      });

      const result = await executeNowAssistSkillsToolCall(mockClient, 'list_now_assist_skills', {});

      expect(result.count).toBe(2);
      expect(result.skills).toHaveLength(2);
      expect(mockClient.queryRecords).toHaveBeenCalledWith(
        expect.objectContaining({
          table: 'sn_nowassist_skill_config',
          limit: 25,
        })
      );
    });

    it('applies active filter', async () => {
      (mockClient.queryRecords as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, records: [] });

      await executeNowAssistSkillsToolCall(mockClient, 'list_now_assist_skills', { active: true });

      expect(mockClient.queryRecords).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.stringContaining('active=true'),
        })
      );
    });

    it('applies custom limit', async () => {
      (mockClient.queryRecords as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, records: [] });

      await executeNowAssistSkillsToolCall(mockClient, 'list_now_assist_skills', { limit: 50 });

      expect(mockClient.queryRecords).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 50 })
      );
    });
  });

  describe('get_now_assist_skill', () => {
    it('fetches a skill by sys_id', async () => {
      (mockClient.getRecord as ReturnType<typeof vi.fn>).mockResolvedValue({
        sys_id: 'sk1',
        name: 'Summarizer',
        description: 'Summarizes text',
      });

      const result = await executeNowAssistSkillsToolCall(mockClient, 'get_now_assist_skill', {
        sys_id: 'sk1',
      });

      expect(result.skill.sys_id).toBe('sk1');
      expect(result.skill.name).toBe('Summarizer');
      expect(mockClient.getRecord).toHaveBeenCalledWith('sn_nowassist_skill_config', 'sk1');
    });

    it('throws when sys_id is missing', async () => {
      await expect(
        executeNowAssistSkillsToolCall(mockClient, 'get_now_assist_skill', {})
      ).rejects.toThrow('sys_id is required');
    });
  });

  describe('create_now_assist_skill', () => {
    const validArgs = {
      name: 'Test Skill',
      description: 'A test skill',
      input_schema: '{"type": "object"}',
      output_schema: '{"type": "object"}',
      prompt_template: 'Summarize: {{input}}',
    };

    it('creates a OneExtend capability and registers it in sn_nowassist_skill_config', async () => {
      (mockClient.queryRecords as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 1, records: [{ sys_id: 'fam1' }] });
      (mockClient.createRecord as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ sys_id: 'cap1', name: 'Test Skill' })
        .mockResolvedValueOnce({ sys_id: 'new-skill', name: 'Test Skill' });

      const result = await executeNowAssistSkillsToolCall(mockClient, 'create_now_assist_skill', validArgs);

      expect(result.message).toContain('created');
      expect(result.skill.sys_id).toBe('new-skill');
      expect(result.capability.sys_id).toBe('cap1');
      const [capTable, capData] = (mockClient.createRecord as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(capTable).toBe('sys_one_extend_capability');
      expect(capData).toMatchObject({ name: 'Test Skill', type: 'skill' });
      expect(JSON.parse(capData.metadata)).toMatchObject({ prompt_template: 'Summarize: {{input}}' });
      expect(mockClient.createRecord).toHaveBeenNthCalledWith(2,
        'sn_nowassist_skill_config',
        expect.objectContaining({
          name: 'Test Skill',
          skill_family: 'fam1',
          skill_table: 'sys_one_extend_capability',
          skill_id: 'cap1',
          active: false,
        })
      );
    });

    it('removes the capability if the skill config cannot be created', async () => {
      (mockClient.queryRecords as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 1, records: [{ sys_id: 'fam1' }] });
      (mockClient.createRecord as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ sys_id: 'cap1' })
        .mockRejectedValueOnce(new Error('boom'));
      (mockClient.deleteRecord as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

      await expect(executeNowAssistSkillsToolCall(mockClient, 'create_now_assist_skill', validArgs)).rejects.toThrow('boom');
      expect(mockClient.deleteRecord).toHaveBeenCalledWith('sys_one_extend_capability', 'cap1');
    });

    it('requires NOW_ASSIST_ENABLED + WRITE_ENABLED', async () => {
      delete process.env.WRITE_ENABLED;

      await expect(
        executeNowAssistSkillsToolCall(mockClient, 'create_now_assist_skill', validArgs)
      ).rejects.toThrow('Write operations are disabled');
    });

    it('throws when NOW_ASSIST_ENABLED is not set even with WRITE_ENABLED', async () => {
      delete process.env.NOW_ASSIST_ENABLED;

      await expect(
        executeNowAssistSkillsToolCall(mockClient, 'create_now_assist_skill', validArgs)
      ).rejects.toThrow('Now Assist');
    });

    it('throws when required fields are missing', async () => {
      await expect(
        executeNowAssistSkillsToolCall(mockClient, 'create_now_assist_skill', { name: 'Only name' })
      ).rejects.toThrow('description is required');
    });

    it('stores the optional model in the capability metadata', async () => {
      (mockClient.queryRecords as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 1, records: [{ sys_id: 'fam1' }] });
      (mockClient.createRecord as ReturnType<typeof vi.fn>).mockResolvedValue({ sys_id: 'new' });

      await executeNowAssistSkillsToolCall(mockClient, 'create_now_assist_skill', {
        ...validArgs,
        model: 'gpt-6.3-astra',
      });

      const [, capData] = (mockClient.createRecord as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(JSON.parse(capData.metadata).model).toBe('gpt-6.3-astra');
    });
  });

  describe('test_now_assist_skill', () => {
    const skillConfig = { sys_id: 'cfg1', name: 'Summarizer', skill_table: 'sys_one_extend_capability', skill_id: { value: 'cap1' } };

    it('explains the scripting requirement when scripting is disabled', async () => {
      delete process.env.SCRIPTING_ENABLED;
      (mockClient.queryRecords as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 1, records: [skillConfig] });

      await expect(
        executeNowAssistSkillsToolCall(mockClient, 'test_now_assist_skill', {
          skill_sys_id: 'cfg1',
          test_input: { text: 'Long article...' },
        })
      ).rejects.toThrow(/no REST endpoint.*capability cap1, skill config cfg1/s);
      expect(mockClient.executeScript).not.toHaveBeenCalled();
      expect(mockClient.callNowAssist).not.toHaveBeenCalled();
    });

    it('runs the skill through OneExtendUtil when scripting is enabled', async () => {
      process.env.SCRIPTING_ENABLED = 'true';
      (mockClient.queryRecords as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 1, records: [skillConfig] });
      (mockClient.executeScript as ReturnType<typeof vi.fn>).mockResolvedValue({
        status: 200,
        ok: true,
        result: { capabilities: { cap1: { response: { result: JSON.stringify({ model_output: 'Summarized text here' }) } } } },
      });

      const result = await executeNowAssistSkillsToolCall(mockClient, 'test_now_assist_skill', {
        skill_sys_id: 'cfg1',
        test_input: { text: 'Long article...' },
      });

      expect(result.skill_sys_id).toBe('cfg1');
      expect(result.capability_id).toBe('cap1');
      expect(result.skill_config_id).toBe('cfg1');
      expect(result.test_input).toEqual({ text: 'Long article...' });
      expect(result.result).toBe('Summarized text here');
      const script = (mockClient.executeScript as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
      expect(script).toContain('sn_one_extend.OneExtendUtil.execute(');
      expect(script).toContain('"capabilityId":"cap1"');
      expect(script).toContain('"skillConfigId":"cfg1"');
      delete process.env.SCRIPTING_ENABLED;
    });

    it('throws when skill_sys_id is missing', async () => {
      await expect(
        executeNowAssistSkillsToolCall(mockClient, 'test_now_assist_skill', {
          test_input: { text: 'test' },
        })
      ).rejects.toThrow('skill_sys_id is required');
    });

    it('throws when test_input is missing', async () => {
      await expect(
        executeNowAssistSkillsToolCall(mockClient, 'test_now_assist_skill', {
          skill_sys_id: 'sk1',
        })
      ).rejects.toThrow('test_input is required');
    });
  });
});
