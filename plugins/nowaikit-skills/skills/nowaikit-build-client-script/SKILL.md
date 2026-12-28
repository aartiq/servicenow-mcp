---
name: nowaikit-build-client-script
description: "Build Client Script. Guided client script creation, onChange, onLoad, onSubmit with g_form/g_user best practices and GlideAjax patterns. Uses the NowAIKit MCP server for live ServiceNow data."
---

# Build Client Script

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **description** (required): what the client script should do
- **table** (required): target table
- **type**: onChange, onLoad, onSubmit, onCellEdit. Default: onChange
- **field**: field name for onChange scripts

## NowAIKit tools this skill uses

create_client_script, list_client_scripts, get_client_script, create_ui_policy, get_table_schema, create_script_include

## Instructions

Build a client script for the **[table]** table.
**Type:** [type]
**Field:** [field]
**Requirement:** [description]

Follow these steps exactly:

### Step 1, Decide: UI Policy vs Client Script
Evaluate whether the requirement can be met with a **UI Policy** instead of a client script. Use a UI Policy if the behavior is purely:
- Show / hide a field
- Make a field mandatory / not mandatory
- Make a field read-only / editable
- Set a field value based on a simple condition

If a UI Policy is sufficient, recommend that approach and use **create_ui_policy** instead. Explain the trade-offs (UI Policies are declarative, easier to maintain, and do not require scripting). Only proceed with a client script if the requirement involves complex logic, GlideAjax calls, or dynamic behavior that UI Policies cannot express.

### Step 2, Check Existing Client Scripts on the Table
Use **list_client_scripts** filtered to table="[table]". Summarize active scripts in a table (name, type, field, order, description). Flag any that overlap with the new requirement or that run on the same field/event. Identify potential ordering conflicts.

### Step 3, Check Table Schema
Use **get_table_schema** for "[table]". Verify every field name used in the requirement exists. Note field types (reference fields need special handling with getDisplayValue/getReference). If the field argument is set to "[field]", confirm it exists and note its type.

### Step 4, Generate the Script
Generate the client script with the correct function signature for type **[type]**:

**onChange:**
    function onChange(control, oldValue, newValue, isLoading, isTemplate) {
        if (isLoading || newValue === '') return;
        // logic here
    }

**onLoad:**
    function onLoad() {
        // logic here
    }

**onSubmit:**
    function onSubmit() {
        // return false to abort submission
        // logic here
        return true;
    }

**onCellEdit:**
    function onCellEdit(sysIDs, table, oldValues, newValue, callback) {
        // callback invocation is required
        callback();
    }

Apply these best practices:
- Always check isLoading and isTemplate in onChange to avoid running on form load.
- Use g_form.getReference(field, callback) (async) instead of synchronous GlideRecord on the client.
- Prefer g_form.setValue(), g_form.setDisplay(), g_form.setMandatory(), g_form.setReadOnly().
- Use g_user.hasRole() for client-side role checks (but never trust these for security).
- Minimize DOM manipulation, use g_form APIs exclusively.
- Include a JSDoc comment block: purpose, author, date.

### Step 5, GlideAjax Pattern (if needed)
If the client script needs server-side data, generate a **GlideAjax** call AND the corresponding **Script Include**:

**Client side:**
    var ga = new GlideAjax('MyScriptInclude');
    ga.addParam('sysparm_name', 'myMethod');
    ga.addParam('sysparm_my_param', value);
    ga.getXMLAnswer(function(answer) {
        // handle response
    });

**Script Include (client-callable):**
    var MyScriptInclude = Class.create();
    MyScriptInclude.prototype = Object.extendsObject(AbstractAjaxProcessor, {
        myMethod: function() {
            var param = this.getParameter('sysparm_my_param');
            // server logic, return result
            return JSON.stringify(result);
        },
        type: 'MyScriptInclude'
    });

Use **create_script_include** to create it with client_callable: true. Report both artifacts.

### Step 6, Review for Security & Quality
Audit the generated script:
- **XSS:** Never inject unsanitized user input into DOM or g_form display values.
- **Client-only validation is insufficient:** If onSubmit validates data, ensure a corresponding server-side business rule also validates (client scripts can be bypassed via API/import).
- **Performance:** Avoid synchronous GlideRecord, excessive GlideAjax calls, or heavy DOM queries.
- **Scoping:** Ensure the script works in both standard and workspace/agent views if applicable.
- **Mobile:** Note if the script will NOT work on mobile/service portal (client scripts are form-view only).

### Step 7, Create the Artifact(s)
Use **create_client_script** with the final script, table="[table]", type="[type]". If a Script Include was generated in Step 5, create it as well. Report the sys_id(s) of all created artifacts.

After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the generate_report tool with your full analysis.
