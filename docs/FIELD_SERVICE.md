# Field service and price books

NowAIKit has tools for the day-to-day running of Field Service Management (FSM), with Enterprise Asset Management and Workplace data where it helps, and for changing CPQ price lists without leaving related records behind. They are for operations and admin work on a configured instance, not for building FSM from scratch.

Every tool checks that the application is installed first. If it is not, you get a clear `not_installed` answer instead of an error.

## Field service tools

| Tool | What it answers | Writes |
|---|---|---|
| `fsm_work_due_soon` | Work order tasks close to SLA breach, already breached, or past their appointment window, and who has them | No |
| `fsm_site_work` | Open work orders and tasks for a location or asset, plus recently closed work | No |
| `fsm_asset_visit_history` | What a technician should know before a visit: the asset, open and past tasks, part requirements, incidents on its CI | No |
| `fsm_technician_availability` | Members of a dispatch group or crew, their open tasks and scheduled work, fewest first | No |
| `fsm_parts_availability` | Stock for a model by stockroom, open part requirements, and any shortfall | No |
| `fsm_mobile_sync_diagnostics` | Why a task or field is not reaching the mobile app: offline sync failures, download timeouts, the offline deny list, mobile data item conditions | No |
| `fsm_dispatch_task` | Assign a task to a technician or crew and set it to Assigned | Yes |
| `fsm_update_task_status` | Move a task to a new status, with close notes when closing | Yes |

The two write tools need `WRITE_ENABLED=true`. Cancelling a task is not offered here on purpose.

Tables used: `wm_order`, `wm_task`, `wm_crew`, `wm_crew_member`, `task_sla`, `alm_asset`, `alm_stockroom`, `sm_part_requirement`, `sys_user_grmember`, `sys_sg_offline_sync`, `sys_sg_offline_result`, `sys_sg_data_item`, `sys_sg_incremental_offline_exclusion_list`.

## Price book tools

ServiceNow documents CPQ pricing by its scope (`sn_csm_pricing`) and form labels, and CPQ builds differ. So `cpq_pricing_model` reads the instance's own dictionary to find the price list and price list line tables, the price field (labelled Base list price), and every table that references a price list line. Those referencing tables are the knock-on records a price change can leave stale. If your build uses other tables, pass `price_list_table`, `line_table`, `line_to_list_field` and `price_field`.

| Tool | What it does | Writes |
|---|---|---|
| `cpq_pricing_model` | Shows the pricing tables, fields and knock-on references on this instance | No |
| `cpq_list_price_lists` | Lists price lists | No |
| `cpq_get_price_list` | One price list with its lines and prices | No |
| `cpq_preview_price_change` | Every line with old and new price, every knock-on table with a record count, and old and new values for the dependent tables you name | No |
| `cpq_apply_price_change` | Applies the same change, stops at the first failure, and returns the old values of everything it changed | Yes |

Adjustments are `percent`, `amount` or `set`. Dependent tables change only when you name them, with the same rule. For `set`, a dependent keeps its ratio to its line price. Applying needs `WRITE_ENABLED=true` and `confirm: true`.

Price records are data, so update sets do not capture them. Keep the rollback list the apply tool returns.

## How-to guidance for the agent

Tools on their own do not tell an agent how a dispatcher or pricing admin works. Two capabilities and two skills carry that guidance:

- `/fsm-triage` (capability) and `servicenow-field-service` (skill): the morning dispatch check, proposing moves before making them, parts and mobile problems.
- `/cpq-price-book-change` (capability) and `servicenow-price-book-change` (skill): model, preview, agree dependents, apply, verify.

## Lean mode

None of these tools are in the lean core set. In lean mode the agent finds them with `search_tools` (for example "field service" or "price list") and runs them with `run_tool`.
