# singboxd

Run one dashboard on your homelab for multiple independent sing-box instances.
singboxd connects to the native gRPC API of stock sing-box 1.14+ and serves a
mobile-friendly React UI. It does not start a proxy, edit your sing-box
configuration or manage subscriptions.

- Switch instances without interrupting collection on the others.
- See live rates, cumulative totals, memory and connections. Inspect traffic
  over the last minute, 15 minutes, hour, day or week.
- Search active and optionally recorded connections by destination, source,
  outbound or rule. Expand a row for details or to close an active connection.
- Switch selector members, run group latency tests and filter up to 200
  recent log messages per instance. Log messages stay in memory.

## Try the demo

With Go 1.26+ and Node.js 24 installed, run `make demo`. Open
<http://localhost:8080> or use your computer's LAN address from a phone.
Two simulated instances have synthetic history, live updates and working
local controls. No sing-box server or password is needed.

The demo listens on all interfaces. Use it only on a trusted network, or
run `make demo DEMO_ADDR=127.0.0.1:8080`. Stop it with Ctrl+C.
Use `make demo-reset` while stopped to clear just the demo database in
`/tmp/singboxd-demo`. Override the directory with `DEMO_DATA`.

## Docker image

Download the **singboxd-linux-amd64** artifact from a successful
[GitHub Actions build](https://github.com/xavier-niu/singboxd/actions/workflows/docker-publish.yml).
Extract the ZIP, then load the image and try the demo.

```sh
docker load -i singboxd-linux-amd64.tar.gz
docker run --rm -p 127.0.0.1:8080:8080 singboxd:latest -demo
```

Stop the demo before starting production on the same port. To build locally
for the Docker host's architecture, run `make image`.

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
the API listener and set `"tls": true` in singboxd. The client verifies the
certificate against system roots and the hostname in `address`. Plaintext
gRPC carries the secret in its headers. Reserve `"tls": false` for an
encrypted private tunnel or an isolated test environment.

Copy `config.example.json` to `config.json`. Replace all example addresses and
secrets. A minimal configuration for the VPN example is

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

Each instance needs a unique, stable ID of 1–64 ASCII letters, digits,
underscores or hyphens. Reusing an ID combines its history. Use addresses
reachable from the container. Inside it, 127.0.0.1 points to the container
itself. Restart after editing the configuration.

Create a private `.env` file containing `SINGBOXD_PASSWORD=YOUR_LONG_RANDOM_PASSWORD`
and start the loaded image using the supplied Compose file.

```sh
docker compose up -d --no-build --pull never
```

Open <http://localhost:8080> and sign in as **admin** with that password.
Compose binds to loopback. For a phone, use a trusted HTTPS reverse proxy
or a private VPN. The UI uses HTTP Basic authentication and grants full
dashboard controls to the signed-in user. The unauthenticated `/healthz`
endpoint checks only the HTTP process. Individual upstream failures appear
in the dashboard and retry independently.

The container runs as UID/GID 65532. Give that user read access to the
mounted config and write access to `/data`. Compose creates a named volume
for the database. With rootless Docker, account for UID mapping when setting
file permissions. Treat the config, database and backups as sensitive.

## Storage and privacy

Each setting is per instance. Changing it takes effect at restart.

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

The global `retention_days` accepts 1–3650 and defaults to 30.
Expired traffic and closed connections are deleted at startup and hourly.
Active connections remain until closed. SQLite reuses freed pages, so the
database file may stay at its high-water size. Use one writer process and
a local volume. To back up the database, stop the service first or use the
SQLite online backup interface.

For six servers, 30 days of 1 Hz traffic data is roughly 450 MB in a
synthetic test. In the same schema, 100,000 example closed connections
averaged 390 bytes each including indexes. Ten new connections per second
across all servers would add about 10 GB per month. Actual sizes depend on
field lengths and indexes. Allow extra space for WAL files and free pages.
Start with live connections, then enable recording selectively.

After a stream interruption, singboxd reconciles the next snapshot by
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
Set repository Actions secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`
to publish on main. The image is named `<username>/singboxd` with tags
`latest` and `git-<short-sha>`. Override the namespace with the repository
variable `DOCKERHUB_NAMESPACE`. To deploy a registry tag through Compose,
set `SINGBOXD_IMAGE` in `.env`, run `docker compose pull` and then
`docker compose up -d --no-build`.

See [NOTICE](NOTICE) for the Linker components, sing-box bindings and license
terms. The repository's original Apache 2.0 license is included alongside
the GPLv3 license for the combined application.
