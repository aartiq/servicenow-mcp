# ServiceNow OAuth 2.0 Setup Guide

> **You may not need this page.** An admin can switch on browser sign-in for everyone with one script at
> [mcp.nowaikit.com/enable](https://mcp.nowaikit.com/enable), and admins can use the ServiceNow SDK sign-in with
> no setup at all. `nowaikit setup` offers both when your instance supports them.

> **The fast way:** run `nowaikit setup` and choose OAuth. The wizard signs in once, detects an existing
> OAuth app, or creates one for you (with an admin sign-in), or falls back to username/password. On newer
> ServiceNow releases it creates a public client with PKCE (no secret). Most people never need the manual
> steps below. Per-user sign-in is then just `nowaikit auth login`, which opens the browser. Use this
> guide only if you prefer to create the OAuth app by hand or your account cannot create one.

This guide walks you through creating an OAuth 2.0 application profile in ServiceNow for use with NowAIKit.

## Prerequisites

- ServiceNow instance access (admin or equivalent permissions)
- Ability to create OAuth applications in ServiceNow
- Your ServiceNow instance URL (e.g., `https://dev12345.service-now.com`)

---

## Step 1: Navigate to Application Registry

1. Log into your ServiceNow instance as an administrator
2. In the **Filter Navigator** (left sidebar), type: `oauth`
3. Click on **System OAuth > Application Registry**

   ![Application Registry Navigation](../screenshots/oauth-nav.png)

---

## Step 2: Create New OAuth Application

1. Click the **New** button in the Application Registry
2. You'll see a prompt asking "What kind of OAuth application?"
3. Select **Create an OAuth API endpoint for external clients**

   This option allows external applications (like NowAIKit) to authenticate to ServiceNow.

---

## Step 3: Configure OAuth Application Settings

Fill in the following fields:

### Basic Information

| Field | Value | Description |
|-------|-------|-------------|
| **Name** | `NowAIKit` | Descriptive name for your OAuth app |
| **Client ID** | *Auto-generated* | Will be generated automatically (save this!) |
| **Client Secret** | *Auto-generated* | Will be generated automatically (save this!) |
| **Active** | ✅ Checked | Must be active to use |
| **Logo URL** | `https://nowaikit.com/assets/nowaikit-wordmark-light.svg` | Optional. ServiceNow shows it when people sign in |

### Authorization Settings

| Field | Value | Description |
|-------|-------|-------------|
| **Accessible from** | `All application scopes` | Recommended for MCP server access |
| **Refresh Token Lifespan** | `8640000` | 100 days (default) |
| **Access Token Lifespan** | `1800` | 30 minutes (default) |

### Grant Types

Enable the following grant types:

- ✅ **Authorization Code** - Required for `nowaikit auth login`, where each person signs in as themselves
- ✅ **Refresh Token** - Renews the sign-in automatically
- ⬜ **Password** - Only for a shared service account
- ⬜ Client Credentials (optional)

### Redirect URL

Set these three, separated by commas. NowAIKit uses the second or third one when port 8765 is busy:
```
http://localhost:8765/callback,http://localhost:8766/callback,http://localhost:8767/callback
```

---

## Step 4: Save and Copy Credentials

1. Click **Submit** to create the OAuth application
2. **IMPORTANT**: Copy the following values immediately:
   - **Client ID**: A long UUID-like string (e.g., `a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6`)
   - **Client Secret**: A long secret string (e.g., `z9y8x7w6v5u4t3s2r1q0p9o8n7m6l5k4`)

   ⚠️ **Security Note**: The Client Secret will only be shown once! Store it securely.

---

## Step 5: Configure .env File

Add the OAuth credentials to your NowAIKit `.env` file:

```bash
# ServiceNow Instance
SERVICENOW_INSTANCE_URL=https://dev12345.service-now.com

# OAuth Authentication
SERVICENOW_AUTH_METHOD=oauth
SERVICENOW_OAUTH_CLIENT_ID=your_client_id
SERVICENOW_OAUTH_CLIENT_SECRET=your_client_secret
SERVICENOW_OAUTH_USERNAME=your_username
SERVICENOW_OAUTH_PASSWORD=your_password

# Security Settings
WRITE_ENABLED=false
SCRIPTING_ENABLED=false
```

Replace:
- `dev12345.service-now.com` with your actual instance URL
- `a1b2c3d4...` with your actual Client ID
- `z9y8x7w6...` with your actual Client Secret
- `your_username` with your ServiceNow username
- `your_password` with your ServiceNow password

---

## Step 6: Test OAuth Authentication

### Using cURL

Test the OAuth endpoint directly:

```bash
curl -X POST "https://dev12345.service-now.com/oauth_token.do" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=password" \
  -d "client_id=YOUR_CLIENT_ID" \
  -d "client_secret=YOUR_CLIENT_SECRET" \
  -d "username=YOUR_USERNAME" \
  -d "password=YOUR_PASSWORD"
```

**Expected Response:**
```json
{
  "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "refresh_token": "dGhpc2lzYXJlZnJlc2h0b2tlbmV4YW1wbGU...",
  "scope": "useraccount",
  "token_type": "Bearer",
  "expires_in": 1800
}
```

### Using the MCP Server

Start NowAIKit and verify OAuth authentication:

```bash
cd nowaikit
npm run build
npm start
```

Check the logs for successful OAuth token acquisition:
```
[INFO] ServiceNow OAuth authentication successful
[INFO] Access token acquired, expires in 1800 seconds
```

---

## Common OAuth Scopes

Depending on your ServiceNow instance configuration, you may need to configure OAuth scopes:

| Scope | Description | MCP Server Needs |
|-------|-------------|------------------|
| `useraccount` | User account access | ✅ Required |
| `admin` | Administrative access | ❌ Not needed (risky) |
| `read` | Read-only access | ✅ Recommended for read-only mode |
| `write` | Write access | ⚠️ Only if WRITE_ENABLED=true |

Most ServiceNow instances use the default `useraccount` scope which provides appropriate access for NowAIKit.

---

## Troubleshooting

### Error: "invalid_client"

**Cause**: Client ID or Client Secret is incorrect

**Solution**:
1. Double-check credentials in `.env` file
2. Verify no extra spaces or line breaks
3. Re-generate OAuth application if needed

### Error: "invalid_grant"

**Cause**: Username or password is incorrect, or user account is locked

**Solution**:
1. Verify ServiceNow username and password
2. Check if account is active in ServiceNow (System Security > Users)
3. Ensure user has appropriate roles

### Error: "unauthorized_client"

**Cause**: OAuth application not properly configured

**Solution**:
1. Verify "Password" grant type is enabled
2. Check that OAuth application is Active
3. Ensure "Accessible from" is set correctly

### OAuth Application Not Showing

**Cause**: Insufficient permissions

**Solution**:
1. Ensure you have `admin` or `oauth_admin` role
2. Contact your ServiceNow administrator

### Tokens Expiring Too Quickly

**Cause**: Short Access Token Lifespan

**Solution**:
1. Navigate to your OAuth application
2. Increase **Access Token Lifespan** (e.g., 3600 for 1 hour)
3. Enable **Refresh Token** grant type for automatic renewal

---

## Security Best Practices

### 1. Use Service Accounts

Create a dedicated ServiceNow service account for NowAIKit:

```
Username: svc_mcp_server
Full Name: MCP Server Service Account
Email: mcp-server@yourcompany.com
Roles: itil, api_analytics_read (read-only recommended)
```

**Benefits**:
- Easier to audit MCP server actions
- Can be disabled without affecting users
- Scoped permissions (principle of least privilege)

### 2. Rotate Credentials Regularly

- Rotate OAuth Client Secret every 90 days
- Update passwords according to your security policy
- Use environment variables, never hardcode credentials

### 3. Limit OAuth Application Access

- Set "Accessible from" to specific application scopes if possible
- Disable unused grant types
- Set appropriate token lifespans (don't make them too long)

### 4. Monitor OAuth Usage

ServiceNow provides OAuth monitoring:

1. Navigate to **System OAuth > Statistics**
2. Review token generation frequency
3. Check for unusual access patterns
4. Set up alerts for failed authentication attempts

### 5. Use Read-Only Mode

Unless you specifically need write operations:

```bash
WRITE_ENABLED=false
SCRIPTING_ENABLED=false
```

This limits NowAIKit to read operations only, reducing security risk.

---

## Alternative: Basic Authentication

If OAuth is not available or causes issues, you can use Basic Authentication:

```bash
SERVICENOW_AUTH_METHOD=basic
SERVICENOW_BASIC_USERNAME=your_username
SERVICENOW_BASIC_PASSWORD=your_password
```

⚠️ **Note**: OAuth is strongly recommended over Basic Auth for:
- Better security (tokens expire, passwords don't)
- Automatic token refresh
- Easier credential rotation
- Better audit trails

---

## Next Steps

After OAuth is configured:

1. ✅ Test authentication with MCP server
2. ✅ Configure Claude Desktop or Claude CLI with MCP server
3. ✅ Test basic operations (e.g., get table schema)
4. ✅ Review security settings and permissions
5. ✅ Set up monitoring and logging

---

## Additional Resources

- [ServiceNow OAuth 2.0 Documentation](https://docs.servicenow.com/bundle/zurich-platform-security/page/administer/security/concept/c_OAuthApplications.html)
- [OAuth 2.0 Password Grant](https://oauth.net/2/grant-types/password/)
- [ServiceNow REST API Explorer](https://developer.servicenow.com/dev.do#!/reference/api/zurich/rest)

---

## Support

If you encounter issues:

1. Check the [Troubleshooting](#troubleshooting) section above
2. Review ServiceNow system logs: **System Logs > System Log > All**
3. Open an issue on GitHub: https://github.com/aartiq/nowaikit/issues
4. Consult your ServiceNow administrator

---

## Per-user OAuth from the CLI

Once the OAuth app exists, sign in as yourself so queries run in your own permission context:

```bash
nowaikit auth login
```

The browser opens your normal ServiceNow login (including SSO and MFA), you approve, and NowAIKit stores
the token. This is the right path for SSO or federated accounts, which cannot use basic REST auth.

The redirect URL the OAuth app must allow is `http://localhost:8765/callback`. If port 8765 is taken,
set `NOWAIKIT_OAUTH_PORT` to a free port and register the matching redirect URL on the app.

Validate a connection end to end (stored token, a live authenticated call, and for OAuth a refresh
check), with a clear pass or fail per step:

```bash
nowaikit auth test
```

For a backend that manages OAuth centrally and passes a token per request, see
[Delegated auth](DELEGATED_AUTH.md).

---

**Last Updated**: November 2026
**ServiceNow releases**: Brazil (current GA), Australia, Zurich
