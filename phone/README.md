# Tabfeed: the terminal's main tabs, on the phone

Two parts:

* `bridge/` runs on the Mac. Every two minutes it reads what is new in each main (root) tab
  the phone has switched on, asks Claude for a short post when there is news, and serves the
  feed to the phone. It also types a message from the phone into a tab.
* `app/` is the iPhone app: a feed of posts, a list of tabs, and a thread per tab with a
  message box.

A tab that has stopped on a question for its owner is flagged "Needs you" and listed first,
until it has news or is answered from the phone.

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

## Settings (environment, bridge)

| Variable           | Default   | Meaning                                    |
| ------------------ | --------- | ------------------------------------------ |
| `TABFEED_EVERY`    | `120`     | Seconds between looks                      |
| `TABFEED_MIN_NEWS` | `80`      | Characters of new text worth a summary     |
| `TABFEED_MODEL`    | `haiku`   | Model `claude -p` is asked for             |
| `TABFEED_PORT`     | `8443`    | Port                                       |
| `TABFEED_BIND`     | `0.0.0.0` | Address to listen on                       |

## Tests

```sh
bun test phone/bridge
swift test --package-path phone/app
```
