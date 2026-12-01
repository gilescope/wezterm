## `window:spawn_tab{}`

{{since('20220624-141144-bd1b7c5d')}}

Spawns a program into a new tab within this window, returning the
[MuxTab](../MuxTab/index.md), [Pane](../pane/index.md) and
[MuxWindow](index.md) objects associated with it:

```lua
local tab, pane, window = window:spawn_tab {}
```

When no arguments are passed, the default program is spawned.

The following parameters are supported:

### args

Specifies the argument array for the command that should be spawned.
If omitted the default program for the domain will be spawned.

```lua
window:spawn_tab { args = { 'top' } }
```

### cwd

Specify the current working directory that should be used for
the program.

If unspecified, follows the rules from [default_cwd](../config/default_cwd.md)

```lua
window:spawn_tab { cwd = '/tmp' }
```

### set_environment_variables

Sets additional environment variables in the environment for
this command invocation.

```lua
window:spawn_tab { set_environment_variables = { FOO = 'BAR' } }
```

### domain

Specifies the multiplexer domain into which the program should
be spawned.  The default value is assumed to be `"CurrentPaneDomain"`,
which causes the domain from the currently active pane to be used.

You may specify the name of one of the multiplexer domains
defined in your configuration using the following:

```lua
window:spawn_tab { domain = { DomainName = 'my.name' } }
```

### parent_tab_id

{{since('nightly')}}

Nests the new tab under the root tab with this id (from `tab:tab_id()`); see
[SpawnChildTab](../keyassignment/SpawnChildTab.md).

```lua
local root = window:active_tab()
window:spawn_tab { parent_tab_id = root:tab_id() }
```

### first_child

{{since('nightly')}}

With `parent_tab_id`: when `true`, the new tab becomes the root's first child
instead of its last. Defaults to `false`.

```lua
window:spawn_tab { parent_tab_id = root:tab_id(), first_child = true }
```

### background

{{since('nightly')}}

When `true`, the tab that has the focus keeps it: the new tab is not shown,
and the tab history is left as it was. Defaults to `false`.

```lua
window:spawn_tab { background = true }
```
