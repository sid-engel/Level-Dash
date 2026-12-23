# Level-Dash

Level-Dash is a local wallboard for [Level RMM](https://level.io), built by Engel Tech for a shared monitoring screen. It gives server availability, resource pressure, and patch backlog a place you can read from across the room.

- **Fleet health** shows separate online and offline counts for servers and workstations, plus a server-first list of offline devices.
- **Trends** show server and workstation connectivity and peak CPU, RAM, and disk usage across online devices over the last 15 minutes.
- **Watch lists** show the busiest devices, longest uptimes, and devices with the most pending updates. Several cards support independent server and workstation filters.
- **Recent alerts** lists active Level alerts first, by severity, followed by the most recently resolved ones. It isn't on the default board; add it from the gear menu after making room.

![Level-Dash wallboard showing a fictional fleet, utilization charts, and update counts](docs/wallboard-demo.png)

*Screenshot from an isolated demo with fictional device names and readings.*

## Run locally

Install Python 3.10+ and the Level CLI (`lvl`). Your Level account needs CLI access. See the [Level CLI setup guide](https://docs.level.io/en/articles/16601525-level-cli-lvl-get-started).

From the project directory, sign in and start the wallboard:

```sh
lvl auth login
python3 server.py
```

Skip the login step if the account running Level-Dash already has an active `lvl` session. Open [localhost:8787](http://127.0.0.1:8787) on the same computer and select **Full screen**. Press Ctrl+C in the terminal to stop the server.

Use `python3 server.py --port 8080` to change the port, or `python3 server.py --profile my-profile` to use another CLI profile. The project uses the Python standard library and requires no frontend build.

## Customize the wallboard

Open the gear menu to add, remove, or rename widgets. Drag a widget to move it or drag its bottom corner to resize it in half-unit steps. The desktop grid is four units wide and three units high, with a separate compact header for the title and clock. The default layout is sized for a 16:9 display.

**Save layout** keeps the arrangement across reloads and restarts. **Cancel** discards edits. **Reset to default** previews the starting arrangement.

## Local settings and logs

Start the app as-is. The built-in layout loads on the first run, and both device types are selected in each filter. The app creates its settings directory when you save a layout or change a filter. No settings, environment, or log file needs to be copied into place.

Settings live in `$XDG_CONFIG_HOME/level-dash/`, or `~/.config/level-dash/` by default.

| File | Created when | Contents |
| --- | --- | --- |
| `wallboard.json` | You select **Save layout** | Widget positions, sizes, and titles |
| `<widget>-filters.json` | You change a device-type checkbox | Two booleans for that widget |

For example, a saved `high-usage-filters.json` that includes servers only looks like this:

```json
{
  "servers": true,
  "workstations": false
}
```

A minimal saved `wallboard.json` with only the title and one card would look like this. The layout editor is the easiest way to create a complete layout.

```json
{
  "version": 5,
  "titleRevision": 1,
  "widgets": {
    "title": { "x": 0, "w": 3, "title": "Demo fleet" },
    "server-online": { "x": 0, "y": 0, "w": 1, "h": 1, "title": "Servers online" }
  }
}
```

Startup messages and unexpected errors go to the terminal. To keep a local copy when troubleshooting, run:

```sh
python3 server.py 2>&1 | tee level-dash.log
```

## Local access and data

- The server listens on IPv4 loopback (`127.0.0.1`) and uses the local Level CLI session for read-only inventory, update, and alert lookups. Fleet visibility follows that session's permissions.
- The wallboard shows live device names, groups, and metrics. This app has no separate dashboard login. Run it on a trusted computer and keep it on loopback. Avoid publishing the listener through a reverse proxy or port forward.
- The server samples the fleet about once a minute and retains 15 minutes of aggregate chart data in memory. Browser reloads reuse the charts. Restarting the server clears the chart history.
- The layout and filter selections are saved under `$XDG_CONFIG_HOME/level-dash/`, or `~/.config/level-dash/` by default. Level session credentials and fleet snapshots are outside the source repository. Keep local settings and screenshots of live fleets out of shared commits.

If Level is temporarily unavailable, the board displays the last successful fleet update time. The board reports an error when the inventory hits the CLI's 10,000-record search ceiling because it cannot confirm completeness.

## License

MIT. See [LICENSE](LICENSE).
