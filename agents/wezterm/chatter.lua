-- Chatter from the wezterm config: a tab bar button that opens (or returns to) one
-- Chatter tab following the agents' shared log.
--   local chatter = dofile(LIVE .. '/agents/wezterm/chatter.lua')
--   chatter.command = { bun, LIVE .. '/agents/chatter.ts', 'watch' }
--   config.tab_bar_buttons = { chatter.button }
--   wezterm.on('chatter-toggle', chatter.toggle)
-- Skip chatter.is_tab(tab) when saving tabs: it is recreated by the button, not restored.
local wezterm = require 'wezterm'
local M = {}

M.TITLE = 'Chatter'
M.command = nil
M.button = { label = M.TITLE, event = 'chatter-toggle', lit_when_title = M.TITLE }

function M.is_tab(tab)
  local ok, title = pcall(tab.get_title, tab)
  return ok and title == M.TITLE
end

-- Goes to the Chatter tab; from it, back to the tab before. Makes it if there is none.
function M.toggle(window, pane)
  local mux = window:mux_window()
  local active = mux:active_tab()
  if active and M.is_tab(active) then
    return window:perform_action(wezterm.action.ActivateLastTab, pane)
  end
  for _, tab in ipairs(mux:tabs()) do
    if M.is_tab(tab) then return tab:activate() end
  end
  if not M.command then
    wezterm.log_error 'chatter: set chatter.command in the config'
    return
  end
  local tab = mux:spawn_tab { args = M.command }
  tab:set_title(M.TITLE)
  tab:activate()
end

return M
