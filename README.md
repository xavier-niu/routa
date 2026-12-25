# Routa

Run one dashboard on your homelab for multiple independent sing-box instances.
Routa connects to the native gRPC API of stock sing-box 1.14+ and serves a
mobile-friendly React UI. It does not start a proxy, edit your sing-box
configuration or manage subscriptions.

- Review large uploads, scans, sensitive ports and clockwork connections, and
  trace each one to a device and route.
- Switch instances without interrupting collection on the others.
- See live rates, memory and connections. Inspect traffic over the last hour,
  day or week.
- Search active and optionally recorded connections by destination, source,
  outbound or rule. Expand a row for details or to close an active connection.
- Switch selector members, run group latency tests and filter up to 200
  recent log messages per instance. The log buffer stays in memory.
- Manage instances and accounts from **Settings**, create MCP tokens there,
  and ask the read-only **Agent** about the selected instance. On phones,
  open the menu at the top left to reach every page.

## Try the demo

With Go 1.26+ and Node.js 24 installed, run `make demo`. Open
<http://localhost:8080> or use your computer's LAN address from a phone.
The demo starts empty. Sign in with the prefilled demo account
(`demo@admin.com` / `admin`) and choose **Add instance**. Enter the address
and secret of a [real sing-box gRPC service](#connect-your-servers). The demo
skips config-file import. It uses the standard collectors and controls, so
changes affect the actual server. The demo agent answers basic monitoring
questions locally using that server's data.

The demo listens on all interfaces over HTTP. Use a trusted network or
run `make demo DEMO_ADDR=127.0.0.1:8080` for loopback access. Stop it with
Ctrl+C. Accounts, instances and recorded history survive restarts in
`/tmp/routa-demo/history.db.demo-live`. New instances keep
data for seven days unless you choose otherwise.
Anyone who can reach the demo can use the shared credentials to control
your instances. Set `ROUTA_ADMIN_EMAIL` and `ROUTA_ADMIN_PASSWORD`
before first startup to supply your own credentials instead. An existing
account database keeps its credentials.
Set `DEMO_DATA` to a persistent private directory if you need to keep the
database and key across system cleanups. Running `make demo-reset` while
stopped deletes the demo accounts, saved instances and history.

## Docker image

Download the **routa-linux-amd64** artifact from a successful
[GitHub Actions build](https://github.com/xavier-niu/routa/actions/workflows/docker-publish.yml).
Extract the ZIP, then load the image and try the demo.

```sh
docker load -i routa-linux-amd64.tar.gz
docker run --rm -p 127.0.0.1:8080:8080 routa:latest -demo
```

Stop the demo before starting production on the same port. To build locally
for the Docker host's architecture, run `make image`.

## Start a production dashboard

For a new installation with the loaded image, run

```sh
docker run -d --name routa -p 127.0.0.1:8080:8080 -v routa-data:/data routa:latest
docker logs routa
```

For Compose, keep your existing `config.json`. On a fresh install, create a
`config.json` containing `{"retention_days":30,"instances":[]}` or copy and
edit `config.example.json` before first startup. Then run

```sh
docker compose up -d --no-build --pull never
docker compose logs routa
```

Open <http://localhost:8080>. Use the setup code in the server log to
create the first administrator. Restarting generates a new code until
registration succeeds. For automated first startup, set
`ROUTA_ADMIN_EMAIL` (default `admin@localhost`) and
`ROUTA_ADMIN_PASSWORD`. Upgrades also accept `ROUTA_PASSWORD` as the
initial password. These settings seed an empty account database only.
HTTP Basic clients must switch to session login.

Later registrations require approval in **Settings → Accounts**. Check the
person's identity before approval. Email addresses are self-reported.
Viewers can see all instances, including logs and connection metadata.
Admins can also edit instances, run controls, and manage other accounts.
A role change revokes that account's sessions and MCP tokens. Browser
sessions expire after seven days. API clients use `POST /api/login` with a
JSON body containing `Email` and `Password`, then reuse the session cookie.
Send `X-Routa: 1` on all API writes including login.

Both examples publish on loopback. For remote access, put Routa behind a
trusted HTTPS reverse proxy that preserves the original Host and set
`ROUTA_SECURE_COOKIES=1`. The public `/healthz` endpoint checks the HTTP
process. Individual upstream failures appear in the dashboard and retry
independently.

## Connect your servers

Enable the [native API service](https://github.com/SagerNet/sing-box/blob/v1.14.6/docs/configuration/service/api.md)
on each sing-box server. Merge an entry like this into the existing
`services` array. This example assumes an encrypted private network with a
VPN interface at 10.20.0.2 on that server.

```json
{
  "type": "api",
  "listen": "10.20.0.2",
  "listen_port": 9090,
  "secret": "replace-with-a-unique-random-secret"
}
```

Allow only the dashboard host to reach this listener. Use a separate secret
for each server. For direct connections across networks, configure TLS on
the API listener and set `"tls": true` in Routa. The client verifies the
certificate against system roots and the hostname in `address`. Plaintext
gRPC carries the secret in its headers. Reserve `"tls": false` for an
encrypted private tunnel or an isolated test environment.

Open **Settings → Instances → Add instance**. Enter a name,
gRPC endpoint, secret, recording preferences and how long to keep data. Enter `https://host` for
TLS on port 443 or `http://host` for plaintext on port 9090. An explicit port
such as `https://host:8443` overrides the default. The scheme determines TLS
in both the form and the JSON configuration. Bare `host:port` still uses
the separate TLS setting. Changes apply
immediately. Changing the address or TLS setting requires the secret again.

Alternatively, seed instances from `/config/config.json` on the first start.
A minimal configuration for the VPN example is

```json
{
  "retention_days": 30,
  "instances": [
    {
      "id": "us-east",
      "name": "US East",
      "address": "10.20.0.2:9090",
      "tls": false,
      "secret": "replace-with-a-unique-random-secret",
      "traffic": "record",
      "connections": "live"
    }
  ]
}
```

In this file, each instance needs a unique, stable ID of 1–64 ASCII letters,
digits, underscores or hyphens. Reusing an ID combines its history. Instances
added in the dashboard get an ID automatically. Use addresses
reachable from the container. Inside it, 127.0.0.1 points to the container
itself. The initial import runs once per database, including upgrades
from the previous version. Subsequent starts use the instances in SQLite.
Only `retention_days` is reread from the file at startup.

The container runs as UID/GID 65532. Give that user read access to the
mounted config and write access to `/data`. Compose creates a named volume
for the database. With rootless Docker, account for UID mapping when setting
file permissions. Treat the config, database and backups as sensitive.
Back up the generated `/data/routa.db.key` with the database. If you set
`ROUTA_SECRET` before first launch, back up that value instead (32 random
bytes encoded as hex or base64). Losing or changing the key prevents
decryption of instance secrets and model keys.

## Audit traffic

Overview shows how much traffic there was and how many connections were opened
in each hour or day, how the policy groups, outbounds and rules share the
traffic, the path it takes from device to rule to outbound, and when each device
was active. Traffic and Connections each show all devices or the one you select.
This needs Record for both traffic and connections. Point at a
device, rule or outbound to follow its traffic all the way; select it to open
the connections behind it. The charts, Devices and Sites count every connection in
the chosen range, and every open one however long ago it started. The server
adds them up, so a week does not mean a large download; above 100,000 different
rows the oldest are left out, and the page says how far back it goes. Set
Connections to Record for the instance, because live-only instances only know
what is open now. Open a device to give it a name and an icon: a
desktop, laptop, tablet or phone. Both are saved with your account, so they
follow you to every browser, and are not shared with other accounts.

**Collapse** at the bottom of the sidebar leaves only its icons, for more room.
This browser remembers it.

Connections opens on the ones still open; switch to Closed or All for the
rest. It lists the device, site, rule, route, bytes, speed and duration of every
connection, with a heading and a histogram for each hour. The list holds still while you
read it, and new connections wait behind a button. **Pause** holds it still, to search and
filter what was there at that moment; Routa goes on recording. Drag a heading
to move its column, or its edge to resize it; double-click an edge to reset all
widths. This browser remembers both. Speed is what an open connection sent and
received in Mb/s over the last three seconds, and is not recorded. A table wider than the page scrolls sideways. Sort by any column, or filter by date,
device, rule, policy group, outbound, port, protocol and size. Select
a row to follow it from device to site. Search covers all recorded history and
returns up to 5,000 matches, open ones first. Filters are part of the address, so you can
share a link.

Devices and Sites group the same connections and show when each was active.
Devices without a connection in the chosen range are listed below the others,
until they have been inactive for 30 days.
Open one to see what it talked to. Sites shows the policy group each one
used, and can also be listed under the policy group or the rule that handled
them. A site handled by two groups appears in
both, with each group's share. Clients behind a gateway may share
an address. Sites uses the domain or falls back to the destination address.
When sing-box reports the app, it appears in the connection details. A
connection can carry multiple requests.

Each bar under Traffic is what your devices sent (TX) and received (RX) in that
time, and the speed beside TX and RX is the current one. A time without a bar had
no traffic or no samples; point at it to see which.

## MCP and Agent

Under **Settings → Access tokens**, create a named token and copy it before leaving the page.
Use the displayed client configuration or connect a Streamable HTTP client to
`https://your-dashboard/mcp` with `Authorization: Bearer YOUR_TOKEN`.
Tokens cover all instances and remain valid until revoked or the account
role changes. Read access includes `list_instances`, `get_traffic`,
`list_connections`, `list_outbounds` and `get_logs`. Only admins can opt into
`select_outbound`, `test_latency` and `close_connection` for a token.

`list_connections` returns connections newest first in batches of up to 500
(`limit`, 25 by default). Give a range with `last_seconds`, or with `from` and
`to` in RFC 3339, and narrow it by `device`, `site`, `group`, `outbound`,
`port`, `network`, `min_bytes`, `state` or any text in `query`. The first batch
also has the count and bytes of everything that matches. Pass its `next` value
as `cursor` for the following batch, until there is no `next`. Rows are lists of
values in the order of `columns`.

Add AI models under **Settings → AI models**: Anthropic, OpenAI, DeepSeek,
OpenRouter, Qwen, Moonshot, Ollama or any other OpenAI-compatible API with
tool calling. Each account keeps up to 20 of its own, one of them the default,
and can pick another in **Agent** at any time. A conversation goes on with the
model last picked for it. For OpenRouter you can also choose how it picks a
provider, which ones to try first and which never to use.

Keys are stored encrypted and never sent back to the browser. A saved key is
only used with the address it was entered for; changing the base URL asks for
it again. Ollama and other private addresses or plain HTTP require an admin
account and `ROUTA_ALLOW_PRIVATE_MODELS=1`. Enable this only if you trust
admins with access to your internal network.

The built-in agent can only read the selected instance. Questions, recent
conversation and tool results, including any requested logs or connections,
go to your chosen provider. SQLite retains the last 30 exchanges per account
and instance, including the tools used and what they were asked, but not what they
returned. Replies can include data
from live-only streams. This history is separate from traffic retention.
Use **Clear conversation** to delete it. Removing a model deletes
its saved credentials.

## Storage and privacy

Change these modes per instance in **Settings → Instances**.

| Setting | Mode | Behavior |
| --- | --- | --- |
| traffic | record (default) | Save one pair of byte counts per second to SQLite. |
| traffic | live | Keep about one minute in memory for the live chart. |
| connections | live (default) | Keep active connections in memory and discard closed rows. |
| connections | record | Save connection metadata, times and byte counts on disk. |
| connections | off | Skip the connection stream entirely to reduce WAN traffic. |

Choosing live or off stops new recording. Old records remain on disk until
expiry. Logs can also contain destinations and are streamed separately.
A connection can carry many HTTP requests. No request bodies are collected.

Choose how long to keep data per instance: 1, 7, 30, 180 or 360 days. An
instance without its own setting, including one that was removed, follows the
global `retention_days` in `config.json`, which accepts 1–3650 and defaults to
30. An instance in that file can set `retention_days` too. The traffic of each
device is kept as long, as one pair of byte counts per 30 seconds in which it
had any. The first start with this version fills it in for up to 31 days from
the recorded connections, spreading the bytes of each evenly over the time it
was open. Expired traffic and
closed connections are deleted at startup, hourly, and right after you save a
shorter period.
Active connections remain until closed. A device stays listed for 30 days
after it was last active, with its address and that time, even when its
connections are kept for less. SQLite reuses freed pages, so the
database file may stay at its high-water size. **Settings → Data** shows the
size on disk, including the write-ahead log. Use one writer process and
a local volume. To back up the database, stop the service first or use the
SQLite online backup interface.

For six servers, 30 days of 1 Hz traffic data is roughly 450 MB in a
synthetic test. In the same schema, 100,000 example closed connections
averaged 390 bytes each including indexes. Ten new connections per second
across all servers would add about 10 GB per month. Actual sizes depend on
field lengths and indexes. Allow extra space for WAL files and free pages.
Start with live connections, then enable recording selectively.

After a stream interruption, Routa reconciles the next snapshot by
instance and connection ID. Missing sessions are marked ended at disconnect
or restart, so their end times can be approximate. Offline traffic is not
backfilled. The graph uses average rates over available samples and shows
missing buckets at baseline. The tooltip distinguishes missing samples from
zero traffic. Cumulative totals come from the running sing-box core.

## Development and CI

`make build` embeds the built UI in the Go executable. `make test` builds
the UI, runs Go vet and executes the test suite. `make image` builds the
Docker image. The generated gRPC bindings are pinned to sing-box v1.14.6.

Pushes to main and manual dispatches run the Docker workflow. It builds and
tests the image, starts a demo container and uploads the archive for 30 days.
With the repository Actions secret `DOCKERHUB_TOKEN`, runs on main publish
`xavierniu/routa` with tags `latest` and `git-<short-sha>`. For another
account, set the secret `DOCKERHUB_USERNAME`. To publish under a different
namespace, set the repository variable `DOCKERHUB_NAMESPACE`. To deploy a registry tag through Compose,
set `ROUTA_IMAGE` in `.env`, run `docker compose pull` and then
`docker compose up -d --no-build`.

With the secret `TGGW_API_TOKEN`, each run ends with a Telegram message
through tggw: pushed, built only, or failed. Set the repository variable
`TGGW_MESSAGES_URL` to use another gateway.

See [NOTICE](NOTICE) for the Linker components, sing-box bindings and license
terms. The repository's original Apache 2.0 license is included alongside
the GPLv3 license for the combined application.
