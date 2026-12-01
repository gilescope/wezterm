-- Tabfeed from the wezterm config: wezterm starts the bridge and keeps it running, and
-- knows the address of each main tab's Summary page.
--   local tabfeed = dofile(REPO .. '/phone/wezterm/tabfeed.lua')
--   tabfeed.main = REPO .. '/phone/bridge/main.ts'
--   tabfeed.bun = '/abs/path/to/bun'
--   wezterm.on('update-status', function() tabfeed.ensure_bridge() end)
--   awrit.summary_url = tabfeed.summary_url       -- see ~/data/awrit-tabs/awrit.lua
local wezterm = require 'wezterm'
local M = {}
local G = wezterm.GLOBAL

-- Both must be set by the config: this file cannot find itself (wezterm's Lua has no debug
-- library), and a GUI app's PATH rarely has bun.
M.main = nil -- REPO .. '/phone/bridge/main.ts'
M.bun = nil
M.state = wezterm.home_dir .. '/.local/state/wezterm/phone'
M.local_port = 8444
-- Extra environment for the bridge (TABFEED_PORT, TABFEED_TABS, ...).
M.env = {}
local CHECK_SECS = 60

-- Starts the bridge unless one is running. The bridge is single-instance (a second one
-- exits at once), so asking is the check; it stops by itself when this wezterm has gone.
-- Call from update-status: it asks at most once a minute, so a crashed or updated bridge
-- comes back without anyone restarting it. (That event only fires while the window has
-- something to draw: a wholly idle window brings the bridge back on its next activity.)
function M.ensure_bridge()
  if not M.main or not M.bun then return end
  local now = os.time()
  if now - (G.tabfeed_checked or 0) < CHECK_SECS then return end
  G.tabfeed_checked = now
  local cmd = { '/usr/bin/env', 'TABFEED_STATE=' .. M.state, 'TABFEED_LOCAL_PORT=' .. tostring(M.local_port),
    'TABFEED_WEZTERM=' .. wezterm.executable_dir .. '/wezterm',
    -- git and gh for the banner: a GUI app's PATH is short, and gh usually lives beside bun.
    'PATH=' .. (M.bun:match '^(.*)/[^/]+$' or '/usr/bin') .. ':' .. (os.getenv 'PATH' or '/usr/bin:/bin') }
  for k, v in pairs(M.env) do cmd[#cmd + 1] = k .. '=' .. v end
  -- The log is private: it can name tabs and repos.
  local script = 'umask 077; mkdir -p "$1"; exec "$2" "$3" serve --parent-pid "$4" >> "$1/bridge.log" 2>&1'
  for _, a in ipairs { '/bin/sh', '-c', script, 'tabfeed', M.state, M.bun, M.main, tostring(wezterm.procinfo.pid()) } do
    cmd[#cmd + 1] = a
  end
  wezterm.background_child_process(cmd)
end

-- The Summary page of the main tab whose pane this is; nil until the bridge has run once
-- (it makes the token). The token rides after the #, which no browser sends to a server.
function M.summary_url(pane_id)
  local f = io.open(M.state .. '/local-token', 'r')
  if not f then return nil end
  local token = f:read '*l'
  f:close()
  if not token or not token:match '^[%w_-]+$' then return nil end
  return string.format('http://127.0.0.1:%d/tab/%d#k=%s', M.local_port, pane_id, token)
end

return M
