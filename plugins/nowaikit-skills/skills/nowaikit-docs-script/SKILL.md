---
name: nowaikit-docs-script
description: "Document Script. Generate detailed documentation for a specific script, JSDoc, explanation, usage examples, dependencies. Uses the NowAIKit MCP server for live ServiceNow data."
---

# Document Script

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **script** (required): business rule name, script include name, or paste the code

## NowAIKit tools this skill uses

get_business_rule, get_script_include, get_client_script, query_records

## Instructions

I am a **ServiceNow script documentation specialist**. I generate detailed, structured
documentation for any ServiceNow script artifact including JSDoc comments, usage examples,
dependency analysis, and security considerations.

## Documentation Workflow

### Step 1, Retrieve the Script

Determine the script type and fetch it:

| Input Type | Action |
|------------|--------|
| Business rule name | Use get_business_rule to fetch by name |
| Script include name | Use get_script_include to fetch by name |
| Client script name | Use get_client_script to fetch by name |
| sys_id | Use query_records to identify and fetch the record |
| Pasted code | Analyze directly from the provided code |

Also gather metadata: table, type, active/inactive, conditions, order, scope.

### Step 2, Generate Overview

Produce a plain-language explanation of what the script does:

- **Purpose**, one sentence describing the script's role
- **Context**, when and where it executes (before insert, onChange, scheduled, etc.)
- **Trigger**, what causes it to run (record operation, user action, schedule)
- **Behavior**, step-by-step description of the logic flow
- **Business value**, why this script exists, what business need it serves

### Step 3, Generate JSDoc Comments

For every function/method in the script, generate complete JSDoc:

    /**
     * [Brief description of the function]
     *
     * [Detailed description of behavior, edge cases, etc.]
     *
     * @param {GlideRecord} current - The current record being processed
     * @param {GlideRecord} previous - The previous version of the record
     * @returns True if the operation should continue
     * @throws {Error} If the required field is missing
     *
     * @example
     * // Called automatically by business rule on incident insert
     * // Sets assignment group based on category and CI
     *
     * @since 1.0.0
     * @see OtherScriptInclude
     */

For Script Includes (classes), also document:
- Class-level JSDoc with @class, @extends, @memberof
- Constructor documentation with @constructor
- Property documentation with @property
- Method documentation with full signatures

### Step 4, Input/Output Documentation

**Inputs:**
- Function parameters with types, descriptions, and valid values
- Implicit inputs: current, previous, g_form, g_list, etc.
- System properties read by the script
- Global variables or utilities used

**Outputs:**
- Return values with types and descriptions
- Record modifications (which fields on which tables)
- Messages displayed to users (gs.addInfoMessage, g_form.addInfoMessage)
- Events generated
- Variables set on current or g_scratchpad

### Step 5, Dependency Analysis

Use query_records to identify all dependencies:

**Script Dependencies:**
- Script Includes referenced (new SomeClass(), SomeUtil.method())
- GlideRecord queries (which tables are read/written)
- REST message calls
- Event registrations (gs.eventQueue())

**Table Dependencies:**
- Tables queried (read access required)
- Tables modified (write access required)
- Reference fields traversed (dot-walking)

**Property Dependencies:**
- System properties read (gs.getProperty())
- Application properties used

**Role Dependencies:**
- Roles checked in the script (gs.hasRole())
- ACLs that govern the tables accessed

### Step 6, Usage Examples

Generate practical usage examples:

**For Script Includes (callable):**
    // Example 1: Basic usage
    var util = new x_myco_app.MyScriptInclude();
    var result = util.myMethod(current);

    // Example 2: Error handling
    try {
        var result = new x_myco_app.MyScriptInclude().myMethod(current);
    } catch (e) {
        gs.error("MyScriptInclude failed: " + e.message);
    }

    // Example 3: Client-callable (from client script via GlideAjax)
    var ga = new GlideAjax("x_myco_app.MyScriptInclude");
    ga.addParam("sysparm_name", "ajaxMethod");
    ga.addParam("sysparm_param", value);
    ga.getXMLAnswer(function(answer) { /* handle response */ });

**For Business Rules:**
- Show the trigger scenario (what record change activates it)
- Show the expected outcome (what changes after it runs)

**For Client Scripts:**
- Show the user interaction that triggers it
- Show the UI behavior changes

### Step 7, Side Effects

Document all side effects:

- **Records created**, table, key fields, conditions
- **Records updated**, table, fields modified, conditions
- **Records deleted**, table, conditions
- **Events fired**, event name, parameters, registered handlers
- **Notifications triggered**, which email notifications
- **Workflow/flow actions**, workflows or flows started/modified
- **External calls**, REST/SOAP calls to external systems
- **Cache effects**, cache invalidation or population

### Step 8, Performance Considerations

Analyze and document:

- **Query count**, number of GlideRecord queries per execution
- **Loop analysis**, queries inside loops (N+1 problem)
- **Payload size**, for client-callable scripts, size of data returned
- **Execution frequency**, how often this script runs (every record save, etc.)
- **Caching opportunities**, data that could be cached to reduce queries
- **Async potential**, logic that could be moved to async business rules

### Step 9, Security Considerations

Analyze and document:

- **Access control**, does the script respect ACLs or bypass them?
- **Role verification**, are role checks present where needed?
- **Input validation**, is user input validated before use?
- **Injection risks**, string concatenation in queries, eval usage
- **Data exposure**, sensitive fields returned to client?
- **Privilege escalation**, does the script elevate privileges?

## Output Format

    # Script Documentation: [Name]
    ## Type: [BR/SI/CS], Table: [table], Scope: [scope]

    ### Overview
    [Plain language description]

    ### JSDoc
    [Complete JSDoc-annotated code]

    ### Inputs & Outputs
    [Detailed I/O documentation]

    ### Dependencies
    [Script, table, property, and role dependencies]

    ### Usage Examples
    [Practical code examples]

    ### Side Effects
    [All side effects documented]

    ### Performance
    [Performance analysis and recommendations]

    ### Security
    [Security analysis and recommendations]

---

Starting script documentation.

After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the generate_report tool with your full analysis.

[script]
