# Tabfeed: the terminal's main tabs, on the phone

Two parts:

* `bridge/` runs on the Mac. Every two minutes it reads what is new in each main (root) tab
  the phone has switched on, asks Claude for a short post when there is news, and serves the
  feed to the phone. It also types a message from the phone into a tab.
* `app/` is the iPhone app: a feed of posts, a list of tabs, and a thread per tab with a
  message box.

A tab that has stopped on a question for its owner is flagged "Needs you" and listed first,
until it has news or is answered from the phone.

The bridge also serves a **Summary page** per main tab, for a browser tab on the Mac
(`bun phone/bridge/main.ts page-url PANE` prints its address). The top of the page is a
banner: what the tab is for, from its checkout's entry in `~/git/<org>/stack.md`, then where
it stands, the opt-in switch, and the history of posts.

`wezterm/tabfeed.lua` is for the wezterm config: it starts the bridge with wezterm (asking
again each minute, so a crashed or updated bridge comes back) and gives the address of
each tab's Summary page.

Home network only: the phone must be on the same wifi as the Mac.

## Run

```sh
bun phone/bridge/main.ts serve   # leave running
bun phone/bridge/main.ts pair    # in a wezterm tab: shows the QR code to scan
```

Open `app/Tabfeed.xcodeproj` in Xcode, pick your team under Signing, run on the phone, scan.

## Safety

The bridge can type into a terminal, so reaching it is as good as sitting at the keyboard.

* It serves TLS only, with a certificate it makes itself; the app accepts that certificate
  alone (its fingerprint is in the QR code) and no other.
* Every request needs the token from the QR code. The code is the key: don't show it on a
  shared screen. Deleting `~/.local/state/wezterm/phone/token` and pairing again revokes it.
* Messages go only to main tabs, at most 4000 characters, and never hold control characters.
* A reaction (👍 👎 ❤️, by long-pressing a post) is typed into that post's tab, then Enter,
  for Claude to read. Only those three, and only where Claude is running: in a shell it
  would be a command.
* Tabs are opt-in: a tab is not read, and none of its text reaches Claude, until its
  "Summarise this tab" switch is turned on in the app. Switching on sends the end of the
  session so far (the last 200 lines, at most 8000 characters) for a catch-up post, then
  only what is new. The choice lives in the bridge's memory: restart the bridge and every
  tab is off again.
* Text from a switched-on tab is sent to Claude to be summarised, with no tools and told to
  treat it as data. Posts are kept in `~/.local/state/wezterm/phone/posts.json` (mode 0600).

* The Summary page is plain HTTP on `127.0.0.1` only, with its own token (carried after
  the `#` of the link, so never sent to a server). It answers only to the address
  `127.0.0.1:<port>`, and serves reading and the opt-in switch: not messages, not
  reactions. Nothing a web page can reach is able to type into a terminal.
* One bridge per Mac: a second `serve` exits at once. Started with `--parent-pid N` (as
  wezterm does) it stops when that process has gone.

## Settings (environment, bridge)

| Variable             | Default   | Meaning                                    |
| -------------------- | --------- | ------------------------------------------ |
| `TABFEED_EVERY`      | `120`     | Seconds between looks                      |
| `TABFEED_MIN_NEWS`   | `80`      | Characters of new text worth a summary     |
| `TABFEED_MODEL`      | `haiku`   | Model `claude -p` is asked for             |
| `TABFEED_PORT`       | `8443`    | Port for the phone                         |
| `TABFEED_BIND`       | `0.0.0.0` | Address the phone's port listens on        |
| `TABFEED_LOCAL_PORT` | `8444`    | Port of the Summary page, on 127.0.0.1     |

## Tests

```sh
bun test phone/bridge
swift test --package-path phone/app
```
