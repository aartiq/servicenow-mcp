# Upgrading to 5.2

These notes are for moving from 5.1 or earlier. Most setups need no change. Check these five things:

1. **Scripting tools need `SCRIPTING_ENABLED=true`.** That covers `execute_script`, `execute_background_script`, `run_fix_script`, `create_scheduled_job`, `create_portal_widget` and `update_portal_widget`, the business rule, script include, client script, UI action, UI policy and ACL tools, and any write to a table that holds code (also through `create_record`, `update_record` or `batch_request`). Add `"SCRIPTING_ENABLED": "true"` next to `WRITE_ENABLED`, or use `--allow-scripting`. Reading scripts never needs it.
2. **CMDB writes need `CMDB_WRITE_ENABLED=true`.** Any write to a `cmdb_*` table, `create_ci_relationship`, `create_business_service`, `cmdb_reconcile` and `import_cmdb_data` included. Add `"CMDB_WRITE_ENABLED": "true"` next to `WRITE_ENABLED`, or use `--allow-cmdb`.
3. **`http://` instance URLs are refused.** Change the URL to `https://`. Only for a local mock server, set `NOWAIKIT_ALLOW_INSECURE_HTTP=true`. Credentials then travel in clear text.
4. **Permissions follow the instance you target.** With several instances, an instance saved as read-only (`writeEnabled: false` in the setup store, `write_enabled: false` in `SN_INSTANCES_CONFIG`) stays read-only even when `WRITE_ENABLED=true` is set in your client config. The environment flags are now a ceiling. If writes stopped working on one instance, run `nowaikit setup` and turn writes on for that instance, or change its flag in the config file. See [Multi-instance](MULTI_INSTANCE.md#permissions-per-instance).
5. **Behind a corporate proxy, set it once.** NowAIKit now honours `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`. Put them in the `env` block of your MCP client config, with `NODE_EXTRA_CA_CERTS` if a TLS-inspecting proxy signs the certificates. `nowaikit doctor` shows whether the proxy was applied. See [Proxy and custom certificates](CONFIGURATION.md#proxy-and-custom-certificates).

You'll also notice more confirmation prompts (closing, rejecting, removing, revoking, deactivating, `run_tool` and any batch with a write), each naming the instance it will hit. `upload_attachment` with `source_url` only fetches public `https://` addresses unless you set `NOWAIKIT_UPLOAD_ALLOW_PRIVATE=true`. Long results are trimmed at `NOWAIKIT_MAX_OUTPUT_CHARS` (default 100,000 characters) and tell you how to page.

After updating, run `nowaikit doctor`. It shows the permissions of the instance, the proxy in use and whether your build is affected by a known advisory.
