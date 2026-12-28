# Team standards

Put your team's naming and coding rules in one file, and builds and reviews follow them. A review names the
rule that was broken, by its ID.

## Start a file

```bash
nowaikit standards init
```

This writes `nowaikit.standards.md` in the current folder with a few example rules to replace. Commit it with
your project, so everyone works from the same rules.

NowAIKit uses the first of these it finds:

1. The file in `NOWAIKIT_STANDARDS_FILE`
2. `nowaikit.standards.md` in the folder NowAIKit starts in
3. `.nowaikit/standards.md` in that folder
4. `~/.config/nowaikit/standards.md`

Desktop clients often start NowAIKit in another folder than your project. Use option 1 or 4 there. When
`NOWAIKIT_STANDARDS_FILE` is set, the other places aren't checked.

## Write the rules

One rule per line, each with an ID, in plain words. Headings group them.

```markdown
## Naming
- NAM-01: Script includes start with our prefix.
  check: sys_script_include.name must match ^Acme

## Scripts
- COD-01: Business rules never call current.update().
  check: sys_script.script must not match current\.update\(
- COD-02: Every script include has a description.
  check: sys_script_include.description must not be empty

## Tests
- TST-01: Every new business rule comes with an ATF test.
```

An ID is two or more capital letters or digits, a dash and a number. A `check:` line under a rule lets
NowAIKit test that rule itself, without a model:

| Check | Passes when |
|-------|-------------|
| `table.field must match <pattern>` | The field matches the regular expression |
| `table.field must not match <pattern>` | It doesn't |
| `table.field must not be empty` | It has a value |

Use `*` as the table to test a field on every table, for example
`*.script must not match ['"][0-9a-f]{32}['"]`. Patterns are case sensitive. Rules without a check are still
given to the model, which judges them.

`nowaikit standards show` lists the rules in use, and points out a check it couldn't read.

## Where they are used

- **Building.** The build skills get the rules as part of their instructions. When a create or update tool saves
  something that breaks a tested rule, the answer lists the rule under `team_standards_broken`. The record is
  still saved. Only the fields in that call are tested.
- **Reviewing.** The review skills and `scan-debt` get the rules too, and report a break with its rule ID.
- **In your AI client.** `get_team_standards` returns the rules, and `check_team_standards` tests one record
  (`table` and `sys_id`) or a whole update set (`update_set_id`). Both only read.
- **In a pipeline.** This tests every record in an update set:

  ```bash
  nowaikit standards check <update_set_sys_id> -i test
  ```

  It exits with 0 when all tested rules are met, 1 when one is broken and 2 when the check couldn't run. Add
  `--json` for the full result.

An update set check covers the first 1000 changes and says so when there are more. Tables the account can't read
are listed as not checked.
