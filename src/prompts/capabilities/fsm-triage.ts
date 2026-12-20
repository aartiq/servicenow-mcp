import type { CapabilityDefinition } from '../types.js';
import { assessmentPrompt } from '../skill-template.js';

const capability: CapabilityDefinition = {
  name: 'fsm-triage',
  title: 'Field Service Triage',
  description:
    'Field service dispatch check: work order tasks close to SLA breach or past their window, who has them, who has capacity, parts shortfalls and mobile sync failures, with the actions to take today',
  category: 'ops',
  arguments: [
    { name: 'group', description: 'Dispatch or assignment group name (optional)', required: false },
    { name: 'hours', description: 'Look-ahead in hours (default 24)', required: false },
  ],
  recommendedTools: ['fsm_work_due_soon', 'fsm_technician_availability', 'fsm_site_work', 'fsm_asset_visit_history', 'fsm_parts_availability', 'fsm_mobile_sync_diagnostics', 'get_on_call_now', 'fsm_dispatch_task'],
  buildPrompt(args) {
    const hours = Number(args?.hours) > 0 ? Number(args?.hours) : 24;
    const group = args?.group;
    return assessmentPrompt({
      title: 'Field service triage',
      context: [`**Look-ahead:** ${hours} hours${group ? `  |  **Group:** ${group}` : ''}`],
      purpose:
        'This is the morning check a dispatcher or field service manager runs: what will breach, who is overloaded, what is blocked on parts or on the mobile app, and what to move first. It reads only. Reassigning work is a separate, confirmed step.',
      gather: [
        `\`fsm_work_due_soon\` with hours=${hours}${group ? ` and assignment_group="${group}"` : ''} for tasks close to SLA breach, already breached, or past their appointment window.`,
        group
          ? `\`fsm_technician_availability\` with group="${group}" for each technician's open task count and scheduled work.`
          : '`fsm_technician_availability` with no group: it covers every group that holds open field work.',
        '`get_on_call_now` for that group, so out-of-hours work goes to the person on call.',
        'For each at-risk task with an asset: `fsm_asset_visit_history` (what the technician walks into) and `fsm_parts_availability` for parts on open part requirements.',
        'If a technician reports a task not showing on the device: `fsm_mobile_sync_diagnostics` with the task sys_id and the user.',
      ],
      directSections: ['due_soon', 'open_tasks_by_state', 'open_tasks_by_dispatch_group', 'technician_availability', 'parts_shortfall'],
      analyse: [
        'Rank at-risk tasks by time to breach, then priority. A breached task with no assignee is the top item.',
        'Match each at-risk task to a technician with capacity: fewest open tasks, already scheduled near the same location, on shift or on call. Say when the data cannot show skills or territory, and do not assume them.',
        'Flag tasks blocked on parts (unreserved demand above stock) separately: reassigning them does not help.',
        'Flag mobile sync failures with the message the platform recorded.',
        'Never reassign in this step. List the proposed moves; the dispatcher confirms each with `fsm_dispatch_task` (needs WRITE_ENABLED).',
      ],
      scoring: [
        'SLA risk 50 points (breached and due-soon tasks against open volume), assignment coverage 30 (at-risk tasks with an assignee or crew), blockers 20 (parts shortfalls and sync failures).',
      ],
      sections: ['Summary with the score', 'At-risk tasks (ranked)', 'Proposed reassignments', 'Blocked on parts', 'Mobile and sync issues', 'Actions for today', 'Data coverage'],
      ask: `Run a field service triage${group ? ` for ${group}` : ''} for the next ${hours} hours.`,
    });
  },
};

export default capability;
