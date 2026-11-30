# Jira Cloud OAuth service

Deploy one instance of this service for your QA Harness installation. It owns the Atlassian OAuth client secret so the desktop package can stay public. The connection requires consent from each Jira user and inherits that user's access to issues. [Atlassian OAuth setup](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/)

1. In Atlassian Developer Console, register an OAuth 2.0 integration, add the Jira API and enable `read:jira-work`. Enable sharing if other users need to authorize it.
2. Register the exact callback `https://your-service.example/jira/oauth/callback`. Run the service behind HTTPS on that origin and keep its client secret in your host's secret store. Route `/jira/oauth/` to the Node process. Keep query strings out of proxy logs for the callback because they contain the authorization code.
3. Configure the service using these environment variables and start it with Node.js 22 or newer.

| Variable | Value |
| --- | --- |
| `JIRA_CLIENT_ID` | Client ID from Atlassian Developer Console |
| `JIRA_CLIENT_SECRET` | Client secret from the same OAuth registration |
| `JIRA_REDIRECT_URI` | Exact public HTTPS callback registered in Atlassian |
| `HOST` | Listen address, default `127.0.0.1` |
| `PORT` | Listen port, default `8787` |

```sh
node integrations/jira-oauth/server.mjs
```

In Desktop, open your project and choose **Work item → Jira Cloud**. Enter the service's HTTPS origin and select **Connect Jira**. The consent page opens in your browser. Select the Jira site that owns the issue. Paste the issue's `https://your-site.atlassian.net/browse/PROJECT-123` link to import it. If your team keeps acceptance criteria in a separate field, supply its ID, such as `customfield_12345`.

You can supply a default service origin with `QA_HARNESS_JIRA_BROKER_URL` when launching Desktop. Authorization requests expire after five minutes and are kept in memory, so route each request to the same instance until completion. The desktop holds the read-only access token in memory until it expires, the app quits, or you select **Disconnect Jira**. Connect again to renew it. You can revoke authorization from your Atlassian account's connected apps.

The import includes the issue key, type, summary, description and optional requirements field. The authoring preview shows the text before you choose **Draft with OpenAI**. The OAuth service and Desktop keep tracker tokens out of the model request.
