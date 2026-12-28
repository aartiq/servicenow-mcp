# Update sets guide

Build in an update set, review it, then move it to the next instance. This page covers the review and the
move. Reading needs no flag. The tools marked Scripting need `WRITE_ENABLED=true` and
`SCRIPTING_ENABLED=true` on the instance they run on.

## Build and review on the source instance

| Tool | Permission | What it does |
|------|-----------|--------------|
| `ensure_active_update_set` | Scripting | Make sure your changes land in a named update set |
| `create_update_set`, `switch_update_set` | Scripting | Start a new set, or move to an existing one |
| `list_update_sets`, `get_current_update_set` | Read | Find the set you are working in |
| `preview_update_set` | Read | List every change inside the set |
| `validate_deployment` | Read | Look for conflicts and missing dependencies before you move it |
| `check_team_standards` | Read | Test the set against your own rules, see [Team standards](TEAM_STANDARDS.md) |
| `complete_update_set` | Scripting | Mark the set complete, so another instance can retrieve it |

To have NowAIKit refuse configuration changes while you are in a Default set, turn on
`NOWAIKIT_UPDATE_SET_GUARD`, see [How the update set guard works](CONFIGURATION.md#how-the-update-set-guard-works).

`commit_changeset` and `publish_changeset` also mark a set complete on the instance you are on. They don't
move it anywhere. The next section does that.

## Move it to another instance

Run these on the **target** instance, the one that receives the change. Use `switch_instance`, or pass
`instance` on each call (see [Multi-instance](MULTI_INSTANCE.md)).

| Tool | Permission | What it does |
|------|-----------|--------------|
| `list_retrieved_update_sets` | Read | Update sets already retrieved here and not committed yet |
| `retrieve_update_set` | Scripting | Fetch a completed set from the source instance and preview it |
| `preview_retrieved_update_set` | Scripting | Run the preview (again) |
| `get_update_set_preview` | Read | What the set changes, and each preview problem in plain words |
| `commit_retrieved_update_set` | Scripting | Apply the changes to this instance |
| `back_out_update_set` | Scripting | Undo a commit |

### Before the first time

The target needs an **Update Source** that points at the source instance. An admin adds it once, in
ServiceNow on the target:

1. Open **System Update Sets > Update Sources** and choose **New**.
2. Enter a name, the URL of the source instance, and a user on that instance.
3. Choose **Test Connection**, then save.

The password is typed in ServiceNow. NowAIKit never asks for it. Without an Update Source,
`retrieve_update_set` stops and says how to add one. You can also import the set as an XML file under
**Retrieved Update Sets** and carry on from the preview.

The account NowAIKit uses on the target needs the `sn_cicd.sys_ci_automation` role or admin, and the CI/CD
plugin (`com.glide.continuousdelivery`) has to be active.

### The steps

```
# 1. On the source instance, close the set
complete_update_set sys_id="<update_set_sys_id>"

# 2. On the target instance, fetch it. It is previewed when it arrives.
retrieve_update_set update_set_id="<update_set_sys_id>"

# 3. Read the problems, if there are any
get_update_set_preview remote_update_set_id="<remote_update_set_id>"

# 4. Open the link of each problem and click Accept or Skip in ServiceNow

# 5. Commit
commit_retrieved_update_set remote_update_set_id="<remote_update_set_id>"
```

Or ask for it: *"Bring the update set 'Laptop request form' from dev to test, show me the preview problems
and wait for my yes before you commit."*

### Preview problems

Each problem comes with what it means, the choices ServiceNow allows and a suggestion. Common ones:

| What the preview found | What to do first |
|------------------------|------------------|
| The change needs a record in another update set that isn't committed yet | Commit that set, then preview again |
| The change uses a field or record that doesn't exist on the target | Bring it over first |
| Somebody changed the same record on the target more recently | Compare both versions, because accepting replaces the newer one |
| The set has a change from a different application | Move that change to its own set on the source |

**Accept** takes the incoming change anyway. **Skip** leaves it out. Some problems can only be
skipped.

A person clicks Accept or Skip in ServiceNow, on the link that comes with each problem. ServiceNow doesn't take
that decision over its API, not even from an admin.

A commit is refused while the set hasn't been previewed or a problem is still open. Large sets can take a
while: `wait_seconds` (up to 600) sets how long a call waits, and the tools that call ServiceNow can run as
a [background job](CONFIGURATION.md#long-running-operations).

### Undo a commit

`commit_retrieved_update_set` returns the id of the local update set it created. Pass that to undo it:

```
back_out_update_set update_set_id="<local_update_set_id>"
```

Records go back to the version before the commit, and records the set created are removed.

An update set that was retrieved before isn't fetched twice. If the source set has changed since, delete the
retrieved copy on the target and retrieve it again.
