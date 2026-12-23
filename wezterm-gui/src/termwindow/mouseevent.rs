use crate::tabbar::TabBarItem;
use crate::termwindow::{
    GuiWin, MouseCapture, PositionedSplit, ScrollHit, TermWindowNotif, UIItem, UIItemType, TMB,
};
use ::window::{
    CursorIcon, MouseButtons as WMB, MouseEvent, MouseEventKind as WMEK, MousePress,
    WindowDecorations, WindowOps, WindowState,
};
use config::keyassignment::{KeyAssignment, MouseEventTrigger, SpawnTabDomain};
use config::MouseEventAltScreen;
use mux::pane::{Pane, WithPaneLines};
use mux::tab::{SplitDirection, TabId};
use mux::Mux;
use mux_lua::MuxPane;
use std::convert::TryInto;
use std::ops::Sub;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;
use termwiz::hyperlink::Hyperlink;
use termwiz::surface::Line;
use wezterm_dynamic::ToDynamic;
use wezterm_term::input::{MouseButton, MouseEventKind as TMEK};
use wezterm_term::{ClickPosition, LastMouseClick, StableRowIndex};

impl super::TermWindow {
    fn resolve_ui_item(&self, event: &MouseEvent) -> Option<UIItem> {
        let x = event.coords.x;
        let y = event.coords.y;
        self.ui_items
            .iter()
            .rev()
            .find(|item| item.hit_test(x, y))
            .cloned()
    }

    fn leave_ui_item(&mut self, item: &UIItem) {
        match item.item_type {
            // The tab bar rebuild for a hover change happens once, at the end
            // of mouse_event_impl, when the ui item actually changed.
            UIItemType::TabBar(_)
            | UIItemType::CloseTab(_)
            | UIItemType::AboveScrollThumb
            | UIItemType::BelowScrollThumb
            | UIItemType::ScrollThumb
            | UIItemType::TabBarSeparator
            | UIItemType::TabSearchRow(_)
            | UIItemType::Split(_) => {}
        }
    }

    fn enter_ui_item(&mut self, item: &UIItem) {
        match item.item_type {
            UIItemType::TabBar(_) => {}
            UIItemType::CloseTab(_)
            | UIItemType::AboveScrollThumb
            | UIItemType::BelowScrollThumb
            | UIItemType::ScrollThumb
            | UIItemType::TabBarSeparator
            | UIItemType::TabSearchRow(_)
            | UIItemType::Split(_) => {}
        }
    }

    /// Gives trackpad movement, in pixels, to the pane under the pointer if its
    /// program asked for that. False when it goes the ordinary way instead: over
    /// the tab bar or another UI item, during a drag, with a modifier held (wheel
    /// bindings and the mouse-reporting bypass key on those), or to a program
    /// that only knows notches.
    fn pixel_wheel_to_pane(&mut self, event: &MouseEvent) -> bool {
        let WMEK::PixelWheel {
            dx,
            dy,
            ticks_x,
            ticks_y,
        } = event.kind
        else {
            return false;
        };
        if event.modifiers != ::window::Modifiers::NONE
            || self.current_mouse_capture.is_some()
            || self.resolve_ui_item(event).is_some()
        {
            return false;
        }

        let border = self.get_os_border();
        let (top_bar_height, _) = self.horizontal_bar_heights();
        let (padding_left, padding_top) = self.padding_left_top();
        let left =
            self.left_bar_width() as isize + (padding_left + border.left.get() as f32) as isize;
        let top = top_bar_height as isize + border.top.get() as isize + padding_top as isize;
        let pointer = (event.coords.x - left, event.coords.y - top);
        let cell = &self.render_metrics.cell_size;
        // The device reports points (1/72 inch); the program draws in pixels.
        let pixels = |hundredths: i32| hundredths as f32 / 100. * self.dimensions.dpi as f32 / 72.;

        for pos in self.get_panes_to_render() {
            let within = (pos.left, pos.top, pos.width, pos.height);
            let Some((x, y)) = pixel_in_pane(pointer, (cell.width, cell.height), within) else {
                continue;
            };
            let wheel = wezterm_term::PixelWheel {
                x,
                y,
                dx: pixels(dx),
                dy: pixels(dy),
                ticks_x,
                ticks_y,
            };
            return match pos.pane.pixel_wheel(wheel) {
                Ok(taken) => taken,
                Err(err) => {
                    log::error!("pixel wheel report to pane {}: {err:#}", pos.pane.pane_id());
                    false
                }
            };
        }
        false
    }

    pub fn mouse_event_impl(&mut self, mut event: MouseEvent, context: &dyn WindowOps) {
        log::trace!("{:?}", event);
        if matches!(event.kind, WMEK::PixelWheel { .. }) {
            if self.pixel_wheel_to_pane(&event) {
                return;
            }
            // Nobody asked for pixels: it is the wheel notches it completes, if any.
            match event.kind.as_notches() {
                Some(kind) => event.kind = kind,
                None => return,
            }
        }
        let pane = match self.get_active_pane_or_overlay() {
            Some(pane) => pane,
            None => return,
        };

        self.current_mouse_event.replace(event.clone());

        // A click anywhere dismisses a resume card and still lands.
        if matches!(event.kind, WMEK::Press(_)) {
            self.dismiss_resume_card();
        }

        let border = self.get_os_border();

        // Both bars can be present at once (side bar + child row), so take
        // the insets from the same helpers the renderer lays panes out with.
        let (top_bar_height, _) = self.horizontal_bar_heights();
        let first_line_offset = top_bar_height as isize + border.top.get() as isize;
        let left_bar_offset = self.left_bar_width() as isize;

        let (padding_left, padding_top) = self.padding_left_top();

        let y = (event
            .coords
            .y
            .sub(padding_top as isize)
            .sub(first_line_offset)
            .max(0)
            / self.render_metrics.cell_size.height) as i64;

        let x = (event
            .coords
            .x
            .sub(left_bar_offset)
            .sub((padding_left + border.left.get() as f32) as isize)
            .max(0) as f32)
            / self.render_metrics.cell_size.width as f32;
        let x = if !pane.is_mouse_grabbed() {
            // Round the x coordinate so that we're a bit more forgiving of
            // the horizontal position when selecting cells
            x.round()
        } else {
            x
        }
        .trunc() as usize;

        let mut y_pixel_offset = event
            .coords
            .y
            .sub(padding_top as isize)
            .sub(first_line_offset);
        if y > 0 {
            y_pixel_offset = y_pixel_offset.max(0) % self.render_metrics.cell_size.height;
        }

        let mut x_pixel_offset = event
            .coords
            .x
            .sub(left_bar_offset)
            .sub((padding_left + border.left.get() as f32) as isize);
        if x > 0 {
            x_pixel_offset = x_pixel_offset.max(0) % self.render_metrics.cell_size.width;
        }

        self.last_mouse_coords = (x, y);

        let mut capture_mouse = false;

        match event.kind {
            WMEK::Release(ref press) => {
                self.current_mouse_capture = None;
                self.current_mouse_buttons.retain(|p| p != press);
                if press == &MousePress::Left && self.window_drag_position.take().is_some() {
                    // Completed a window drag
                    return;
                }
                if press == &MousePress::Left && self.dragging.take().is_some() {
                    // Completed a drag; rebuild the (cached) tab bar and repaint
                    // so the drag highlight clears.
                    self.invalidate_fancy_tab_bar();
                    context.invalidate();
                    return;
                }
            }

            WMEK::Press(ref press) => {
                capture_mouse = true;

                // Perform click counting
                let button = mouse_press_to_tmb(press);

                let click_position = ClickPosition {
                    column: x,
                    row: y,
                    x_pixel_offset,
                    y_pixel_offset,
                };

                let click = match self.last_mouse_click.take() {
                    None => LastMouseClick::new(button, click_position),
                    Some(click) => click.add(button, click_position),
                };
                self.last_mouse_click = Some(click);
                self.current_mouse_buttons.retain(|p| p != press);
                self.current_mouse_buttons.push(*press);
            }

            WMEK::Move => {
                if let Some(start) = self.window_drag_position.as_ref() {
                    // Dragging the window
                    // Compute the distance since the initial event
                    let delta_x = start.screen_coords.x - event.screen_coords.x;
                    let delta_y = start.screen_coords.y - event.screen_coords.y;

                    // Now compute a new window position.
                    // We don't have a direct way to get the position,
                    // but we can infer it by comparing the mouse coords
                    // with the screen coords in the initial event.
                    // This computes the original top_left position,
                    // and applies the total drag delta to it.
                    let top_left = ::window::ScreenPoint::new(
                        (start.screen_coords.x - start.coords.x) - delta_x,
                        (start.screen_coords.y - start.coords.y) - delta_y,
                    );
                    // and now tell the window to go there
                    context.set_window_position(top_left);
                    return;
                }

                if let Some((item, start_event)) = self.dragging.take() {
                    self.drag_ui_item(item, start_event, x, y, event, context);
                    return;
                }
            }
            _ => {}
        }

        let prior_ui_item = self.last_ui_item.clone();

        let ui_item = if matches!(self.current_mouse_capture, None | Some(MouseCapture::UI)) {
            let ui_item = self.resolve_ui_item(&event);

            match (self.last_ui_item.take(), &ui_item) {
                (Some(prior), Some(item)) => {
                    if prior != *item || !self.config.use_fancy_tab_bar {
                        self.leave_ui_item(&prior);
                        self.enter_ui_item(item);
                        context.invalidate();
                    }
                }
                (Some(prior), None) => {
                    self.leave_ui_item(&prior);
                    context.invalidate();
                }
                (None, Some(item)) => {
                    self.enter_ui_item(item);
                    context.invalidate();
                }
                (None, None) => {}
            }

            ui_item
        } else {
            None
        };

        if let Some(item) = ui_item.clone() {
            if capture_mouse {
                self.current_mouse_capture = Some(MouseCapture::UI);
            }
            self.mouse_event_ui_item(item, pane, y, event, context);
        } else if matches!(
            self.current_mouse_capture,
            None | Some(MouseCapture::TerminalPane(_))
        ) {
            self.mouse_event_terminal(
                pane,
                ClickPosition {
                    column: x,
                    row: y,
                    x_pixel_offset,
                    y_pixel_offset,
                },
                event,
                context,
                capture_mouse,
            );
        }

        // The classic (non-fancy) bar highlights by mouse column, so it must
        // rebuild on every move over a tab; the fancy bar only on a change.
        let classic_hover = !self.config.use_fancy_tab_bar
            && matches!(
                &prior_ui_item,
                Some(UIItem {
                    item_type: UIItemType::TabBar(_),
                    ..
                })
            );
        if prior_ui_item != ui_item || classic_hover {
            self.update_title_post_status();
        }
    }

    pub fn mouse_leave_impl(&mut self, context: &dyn WindowOps) {
        self.current_mouse_event = None;
        self.update_title();
        context.set_cursor(Some(CursorIcon::Default));
        context.invalidate();
    }

    fn drag_split(
        &mut self,
        mut item: UIItem,
        split: PositionedSplit,
        start_event: MouseEvent,
        x: usize,
        y: i64,
        context: &dyn WindowOps,
    ) {
        let mux = Mux::get();
        let tab = match mux.get_active_tab_for_window(self.mux_window_id) {
            Some(tab) => tab,
            None => return,
        };
        let delta = match split.direction {
            SplitDirection::Horizontal => (x as isize).saturating_sub(split.left as isize),
            SplitDirection::Vertical => (y as isize).saturating_sub(split.top as isize),
        };

        if delta != 0 {
            tab.resize_split_by(split.index, delta);
            if let Some(split) = tab.iter_splits().into_iter().nth(split.index) {
                item.item_type = UIItemType::Split(split);
                context.invalidate();
            }
        }
        self.dragging.replace((item, start_event));
    }

    fn drag_scroll_thumb(
        &mut self,
        item: UIItem,
        start_event: MouseEvent,
        event: MouseEvent,
        context: &dyn WindowOps,
    ) {
        let pane = match self.get_active_pane_or_overlay() {
            Some(pane) => pane,
            None => return,
        };

        let dims = pane.get_dimensions();
        let current_viewport = self.get_viewport(pane.pane_id());

        let (top_bar_height, bottom_bar_height) = self.horizontal_bar_heights();

        let border = self.get_os_border();
        let y_offset = top_bar_height + border.top.get() as f32;

        let from_top = start_event.coords.y.saturating_sub(item.y as isize);
        let effective_thumb_top = event
            .coords
            .y
            .saturating_sub(y_offset as isize + from_top)
            .max(0) as usize;

        // Convert thumb top into a row index by reversing the math
        // in ScrollHit::thumb
        let row = ScrollHit::thumb_top_to_scroll_top(
            effective_thumb_top,
            &*pane,
            current_viewport,
            self.dimensions.pixel_height.saturating_sub(
                y_offset as usize + border.bottom.get() + bottom_bar_height as usize,
            ),
            self.min_scroll_bar_height() as usize,
        );
        self.set_viewport(pane.pane_id(), Some(row), dims);
        context.invalidate();
        self.dragging.replace((item, start_event));
    }

    /// A root tab appears in both the side bar and the child row, so the
    /// lookup is restricted to the bar the drag started in.
    fn find_tab_item_by_idx(&mut self, target_tab_idx: TabId, in_row: bool) -> Option<&UIItem> {
        let row_bottom = self.row_bottom();
        self.ui_items.iter().find(|item| match item.item_type {
            UIItemType::TabBar(TabBarItem::Tab { tab_idx, .. }) => {
                tab_idx == target_tab_idx && (item.y < row_bottom) == in_row
            }
            _ => false,
        })
    }

    /// Pixel y below which a tab-bar ui item belongs to the child row.
    fn row_bottom(&self) -> usize {
        if self.is_tab_bar_vertical() && self.show_sub_tab_bar {
            let (top, _) = self.horizontal_bar_heights();
            (self.get_os_border().top.get() as f32 + top) as usize
        } else {
            0
        }
    }

    fn drag_reorder_tab(
        &mut self,
        mut item: UIItem,
        tab_idx: TabId,
        start_event: MouseEvent,
        event: MouseEvent,
    ) {
        // Project the pointer onto the axis the tab bar runs along: x for a
        // horizontal bar (Top/Bottom) or the child row, y for a vertical bar.
        let in_row = item.y < self.row_bottom();
        let vertical = self.config.resolved_tab_bar_position().is_vertical() && !in_row;
        let current = if vertical {
            event.coords.y
        } else {
            event.coords.x
        };
        let start = if vertical {
            start_event.coords.y
        } else {
            start_event.coords.x
        };

        let drag_forward = current.saturating_sub(start) > 0;
        let delta = if drag_forward { 1 } else { -1 };

        // The neighbour in the bar being dragged: the adjacent root for the
        // side bar, the adjacent sibling for the row.
        let next_tab_idx = {
            let mux = Mux::get();
            let Some(window) = mux.get_window(self.mux_window_id) else {
                return;
            };
            if in_row || !self.is_tab_bar_vertical() {
                tab_idx.saturating_add_signed(delta)
            } else {
                let roots = window.root_indices();
                match roots.iter().position(|&i| i == tab_idx) {
                    Some(r) => roots
                        .get(r.saturating_add_signed(delta))
                        .copied()
                        .unwrap_or(tab_idx),
                    None => tab_idx,
                }
            }
        };
        if let Some(next_tab) = self.find_tab_item_by_idx(next_tab_idx, in_row) {
            let (origin, size) = if vertical {
                (next_tab.y, next_tab.height)
            } else {
                (next_tab.x, next_tab.width)
            };
            let next_tab_midpoint = origin.saturating_add(size / 2) as isize;
            let over_threshold = (drag_forward && current > next_tab_midpoint)
                || (!drag_forward && current < next_tab_midpoint);
            if over_threshold && self.move_tab_relative(delta).is_ok() {
                if let Some(tab) = self.find_tab_item_by_idx(next_tab_idx, in_row) {
                    // Ensure we have updated tab index
                    item = tab.clone();
                }
            }
        }

        // We are only interested in the moment to moment direction of dragging; not
        // the overall (from first click that initiated drag), so we always replace
        // the start_event.
        self.dragging.replace((item, event));
    }

    fn drag_ui_item(
        &mut self,
        item: UIItem,
        start_event: MouseEvent,
        x: usize,
        y: i64,
        event: MouseEvent,
        context: &dyn WindowOps,
    ) {
        match item.item_type {
            UIItemType::Split(split) => {
                self.drag_split(item, split, start_event, x, y, context);
            }
            UIItemType::ScrollThumb => {
                self.drag_scroll_thumb(item, start_event, event, context);
            }
            UIItemType::TabBar(TabBarItem::Tab { tab_idx, .. }) => {
                self.drag_reorder_tab(item, tab_idx, start_event, event);
            }
            UIItemType::TabBarSeparator => {
                self.drag_tab_bar_separator(item, event, context);
            }
            _ => {
                log::error!("drag not implemented for {:?}", item);
            }
        }
    }

    fn mouse_event_ui_item(
        &mut self,
        item: UIItem,
        pane: Arc<dyn Pane>,
        _y: i64,
        event: MouseEvent,
        context: &dyn WindowOps,
    ) {
        self.last_ui_item.replace(item.clone());
        match item.item_type {
            UIItemType::TabBar(tab_bar_item) => {
                self.mouse_event_tab_bar(item, tab_bar_item, event, context);
            }
            UIItemType::AboveScrollThumb => {
                self.mouse_event_above_scroll_thumb(item, pane, event, context);
            }
            UIItemType::ScrollThumb => {
                self.mouse_event_scroll_thumb(item, pane, event, context);
            }
            UIItemType::BelowScrollThumb => {
                self.mouse_event_below_scroll_thumb(item, pane, event, context);
            }
            UIItemType::Split(split) => {
                self.mouse_event_split(item, split, event, context);
            }
            UIItemType::CloseTab(idx) => {
                self.mouse_event_close_tab(idx, event, context);
            }
            UIItemType::TabBarSeparator => {
                self.mouse_event_tab_bar_separator(item, event, context);
            }
            UIItemType::TabSearchRow(display_idx) => {
                self.mouse_event_tab_search_row(display_idx, event, context);
            }
        }
    }

    fn mouse_event_tab_search_row(
        &mut self,
        display_idx: usize,
        event: MouseEvent,
        context: &dyn WindowOps,
    ) {
        let click = match event.kind {
            WMEK::Press(MousePress::Left) => true,
            WMEK::Move => false,
            _ => return,
        };
        context.set_cursor(Some(CursorIcon::Default));
        if let Some(modal) = self.get_modal() {
            if let Some(search) = modal.downcast_ref::<crate::termwindow::tabsearch::TabSearch>() {
                search.mouse_row(display_idx, click, self);
            }
        }
    }

    pub fn mouse_event_tab_bar_separator(
        &mut self,
        item: UIItem,
        event: MouseEvent,
        context: &dyn WindowOps,
    ) {
        context.set_cursor(Some(CursorIcon::EwResize));
        if event.kind == WMEK::Press(MousePress::Left) {
            self.dragging.replace((item, event));
        }
    }

    /// Resize the vertical tab bar by dragging its inner-edge separator.
    /// Updates the runtime width override and re-lays-out the terminal area.
    fn drag_tab_bar_separator(&mut self, item: UIItem, event: MouseEvent, context: &dyn WindowOps) {
        let border = self.get_os_border();
        let mouse_x = event.coords.x as f32;
        let new_width = match self.resolved_tab_bar_position() {
            config::TabBarPosition::Left => mouse_x - border.left.get() as f32,
            config::TabBarPosition::Right => {
                (self.dimensions.pixel_width as f32 - border.right.get() as f32) - mouse_x
            }
            // Horizontal bar: there is no width separator to drag.
            _ => {
                self.dragging.replace((item, event));
                return;
            }
        };

        // Clamp to a sane range: at least a few cells, at most 80% of the window.
        let min_w = (self.render_metrics.cell_size.width as f32 * 4.).max(40.);
        let max_w = self.dimensions.pixel_width as f32 * 0.8;
        let new_width = new_width.clamp(min_w, max_w);

        if (self.tab_bar_pixel_width() - new_width).abs() >= 1. {
            self.tab_bar_width_override = Some(new_width);
            self.invalidate_fancy_tab_bar();
            if let Some(window) = self.window.as_ref().map(|w| w.clone()) {
                let dims = self.dimensions;
                self.apply_dimensions(&dims, None, &window);
            }
            context.invalidate();
        }
        self.dragging.replace((item, event));
    }

    pub fn mouse_event_close_tab(
        &mut self,
        idx: usize,
        event: MouseEvent,
        context: &dyn WindowOps,
    ) {
        match event.kind {
            WMEK::Press(MousePress::Left) => {
                log::debug!("Should close tab {}", idx);
                self.close_specific_tab(idx, true);
            }
            _ => {}
        }
        context.set_cursor(Some(CursorIcon::Default));
    }

    fn do_new_tab_button_click(&mut self, button: MousePress) {
        let pane = match self.get_active_pane_or_overlay() {
            Some(pane) => pane,
            None => return,
        };
        let action = match button {
            MousePress::Left => Some(KeyAssignment::SpawnTab(SpawnTabDomain::CurrentPaneDomain)),
            MousePress::Right => Some(KeyAssignment::ShowLauncher),
            MousePress::Middle => None,
        };

        async fn dispatch_new_tab_button(
            lua: Option<Rc<mlua::Lua>>,
            window: GuiWin,
            pane: MuxPane,
            button: MousePress,
            action: Option<KeyAssignment>,
        ) -> anyhow::Result<()> {
            let default_action = match lua {
                Some(lua) => {
                    let args = lua.pack_multi((
                        window.clone(),
                        pane,
                        format!("{button:?}"),
                        action.clone(),
                    ))?;
                    config::lua::emit_event(&lua, ("new-tab-button-click".to_string(), args))
                        .await
                        .map_err(|e| {
                            log::error!("while processing new-tab-button-click event: {:#}", e);
                            e
                        })?
                }
                None => true,
            };
            if let (true, Some(assignment)) = (default_action, action) {
                window.window.notify(TermWindowNotif::PerformAssignment {
                    pane_id: pane.0,
                    assignment,
                    tx: None,
                });
            }
            Ok(())
        }
        let window = GuiWin::new(self);
        let pane = MuxPane(pane.pane_id());
        promise::spawn::spawn(config::with_lua_config_on_main_thread(move |lua| {
            dispatch_new_tab_button(lua, window, pane, button, action)
        }))
        .detach();
    }

    pub fn mouse_event_tab_bar(
        &mut self,
        item: UIItem,
        tab_bar_item: TabBarItem,
        event: MouseEvent,
        context: &dyn WindowOps,
    ) {
        match event.kind {
            WMEK::Press(MousePress::Left) => match tab_bar_item {
                TabBarItem::Tab { tab_idx, .. } => {
                    // The side bar picks a block, opening where it was left; the
                    // child row picks the exact tab.
                    let side_bar = self.is_tab_bar_vertical() && item.y >= self.row_bottom();
                    if side_bar {
                        self.activate_root(tab_idx).ok();
                    } else {
                        self.activate_tab(tab_idx as isize).ok();
                    }
                    // For reordering tabs
                    self.dragging = Some((item, event));
                }
                TabBarItem::TabSearch => self.show_tab_search(),
                TabBarItem::Browser { .. } => {
                    if let Some(pane) = self.get_active_pane_or_overlay() {
                        let event = KeyAssignment::EmitEvent("browser-toggle".to_string());
                        self.perform_key_assignment(&pane, &event).ok();
                    }
                }
                TabBarItem::Button { index, .. } => {
                    let event = self
                        .config
                        .tab_bar_buttons
                        .get(index)
                        .map(|b| b.event.clone());
                    if let (Some(pane), Some(event)) = (self.get_active_pane_or_overlay(), event) {
                        let event = KeyAssignment::EmitEvent(event);
                        self.perform_key_assignment(&pane, &event).ok();
                    }
                }
                TabBarItem::History { back, enabled } => {
                    if enabled {
                        self.activate_tab_history(if back { -1 } else { 1 }).ok();
                    }
                }
                TabBarItem::NewTabButton { .. } => {
                    // The `+` in the child row makes a child of the active
                    // root; the side bar's `+` makes a new root tab.
                    if item.y < self.row_bottom() {
                        self.spawn_child_tab(&SpawnTabDomain::CurrentPaneDomain);
                    } else {
                        self.do_new_tab_button_click(MousePress::Left);
                    }
                }
                TabBarItem::None | TabBarItem::LeftStatus | TabBarItem::RightStatus => {
                    let maximized = self
                        .window_state
                        .intersects(WindowState::MAXIMIZED | WindowState::FULL_SCREEN);
                    if let Some(ref window) = self.window {
                        if self.config.window_decorations
                            == WindowDecorations::INTEGRATED_BUTTONS | WindowDecorations::RESIZE
                        {
                            if self.last_mouse_click.as_ref().map(|c| c.streak) == Some(2) {
                                if maximized {
                                    window.restore();
                                } else {
                                    window.maximize();
                                }
                            }
                        }
                    }
                    // Potentially starting a drag by the tab bar
                    if !maximized {
                        self.window_drag_position.replace(event.clone());
                    }
                    context.request_drag_move();
                }
                TabBarItem::WindowButton(button) => {
                    use window::IntegratedTitleButton as Button;
                    if let Some(ref window) = self.window {
                        match button {
                            Button::Hide => window.hide(),
                            Button::Maximize => {
                                let maximized = self
                                    .window_state
                                    .intersects(WindowState::MAXIMIZED | WindowState::FULL_SCREEN);
                                if maximized {
                                    window.restore();
                                } else {
                                    window.maximize();
                                }
                            }
                            Button::Close => self.close_requested(&window.clone()),
                        }
                    }
                }
            },
            WMEK::Press(MousePress::Middle) => match tab_bar_item {
                TabBarItem::Tab { tab_idx, .. } => {
                    self.close_specific_tab(tab_idx, true);
                }
                TabBarItem::NewTabButton { .. } => {
                    self.do_new_tab_button_click(MousePress::Middle);
                }
                TabBarItem::None
                | TabBarItem::LeftStatus
                | TabBarItem::RightStatus
                | TabBarItem::TabSearch
                | TabBarItem::Browser { .. }
                | TabBarItem::Button { .. }
                | TabBarItem::History { .. }
                | TabBarItem::WindowButton(_) => {}
            },
            WMEK::Press(MousePress::Right) => match tab_bar_item {
                TabBarItem::Tab { .. } => {
                    self.show_tab_navigator();
                }
                TabBarItem::NewTabButton { .. } => {
                    self.do_new_tab_button_click(MousePress::Right);
                }
                TabBarItem::None => {
                    self.show_tab_bar_position_picker();
                }
                TabBarItem::LeftStatus
                | TabBarItem::RightStatus
                | TabBarItem::TabSearch
                | TabBarItem::Browser { .. }
                | TabBarItem::Button { .. }
                | TabBarItem::History { .. }
                | TabBarItem::WindowButton(_) => {}
            },
            WMEK::Move => match tab_bar_item {
                TabBarItem::None | TabBarItem::LeftStatus | TabBarItem::RightStatus => {
                    context.set_window_drag_position(event.screen_coords);
                }
                TabBarItem::WindowButton(window::IntegratedTitleButton::Maximize) => {
                    let item = self.last_ui_item.clone().unwrap();
                    let bounds: ::window::ScreenRect = euclid::rect(
                        item.x as isize - (event.coords.x as isize - event.screen_coords.x),
                        item.y as isize - (event.coords.y as isize - event.screen_coords.y),
                        item.width as isize,
                        item.height as isize,
                    );
                    context.set_maximize_button_position(bounds);
                }
                TabBarItem::WindowButton(_)
                | TabBarItem::Tab { .. }
                | TabBarItem::TabSearch
                | TabBarItem::Browser { .. }
                | TabBarItem::Button { .. }
                | TabBarItem::History { .. }
                | TabBarItem::NewTabButton { .. } => {}
            },
            WMEK::VertWheel(n) => {
                if self.config.mouse_wheel_scrolls_tabs {
                    // Stop at either end rather than wrapping: with a long
                    // side bar, wrapping past the last tab is a surprise.
                    self.activate_tab_relative(if n < 1 { 1 } else { -1 }, false)
                        .ok();
                }
            }
            _ => {}
        }
        context.set_cursor(Some(CursorIcon::Default));
    }

    pub fn mouse_event_above_scroll_thumb(
        &mut self,
        _item: UIItem,
        pane: Arc<dyn Pane>,
        event: MouseEvent,
        context: &dyn WindowOps,
    ) {
        if let WMEK::Press(MousePress::Left) = event.kind {
            let dims = pane.get_dimensions();
            let current_viewport = self.get_viewport(pane.pane_id());
            // Page up
            self.set_viewport(
                pane.pane_id(),
                Some(
                    current_viewport
                        .unwrap_or(dims.physical_top)
                        .saturating_sub(self.terminal_size.rows.try_into().unwrap()),
                ),
                dims,
            );
            context.invalidate();
        }
        context.set_cursor(Some(CursorIcon::Default));
    }

    pub fn mouse_event_below_scroll_thumb(
        &mut self,
        _item: UIItem,
        pane: Arc<dyn Pane>,
        event: MouseEvent,
        context: &dyn WindowOps,
    ) {
        if let WMEK::Press(MousePress::Left) = event.kind {
            let dims = pane.get_dimensions();
            let current_viewport = self.get_viewport(pane.pane_id());
            // Page down
            self.set_viewport(
                pane.pane_id(),
                Some(
                    current_viewport
                        .unwrap_or(dims.physical_top)
                        .saturating_add(self.terminal_size.rows.try_into().unwrap()),
                ),
                dims,
            );
            context.invalidate();
        }
        context.set_cursor(Some(CursorIcon::Default));
    }

    pub fn mouse_event_scroll_thumb(
        &mut self,
        item: UIItem,
        _pane: Arc<dyn Pane>,
        event: MouseEvent,
        context: &dyn WindowOps,
    ) {
        if let WMEK::Press(MousePress::Left) = event.kind {
            // Start a scroll drag
            // self.scroll_drag_start = Some(from_top);
            self.dragging = Some((item, event));
        }
        context.set_cursor(Some(CursorIcon::Default));
    }

    pub fn mouse_event_split(
        &mut self,
        item: UIItem,
        split: PositionedSplit,
        event: MouseEvent,
        context: &dyn WindowOps,
    ) {
        context.set_cursor(Some(match &split.direction {
            SplitDirection::Horizontal => CursorIcon::EwResize,
            SplitDirection::Vertical => CursorIcon::NsResize,
        }));

        if event.kind == WMEK::Press(MousePress::Left) {
            self.dragging.replace((item, event));
        }
    }

    fn mouse_event_terminal(
        &mut self,
        mut pane: Arc<dyn Pane>,
        position: ClickPosition,
        event: MouseEvent,
        context: &dyn WindowOps,
        capture_mouse: bool,
    ) {
        let mut is_click_to_focus_pane = false;

        let ClickPosition {
            mut column,
            mut row,
            mut x_pixel_offset,
            mut y_pixel_offset,
        } = position;

        let is_already_captured = matches!(
            self.current_mouse_capture,
            Some(MouseCapture::TerminalPane(_))
        );

        for pos in self.get_panes_to_render() {
            if !is_already_captured
                && row >= pos.top as i64
                && row <= (pos.top + pos.height) as i64
                && column >= pos.left
                && column <= pos.left + pos.width
            {
                if pane.pane_id() != pos.pane.pane_id() {
                    // We're over a pane that isn't active
                    match &event.kind {
                        WMEK::Press(_) => {
                            let mux = Mux::get();
                            mux.get_active_tab_for_window(self.mux_window_id)
                                .map(|tab| tab.set_active_idx(pos.index));

                            pane = Arc::clone(&pos.pane);
                            is_click_to_focus_pane = true;
                        }
                        WMEK::Move => {
                            if self.config.pane_focus_follows_mouse {
                                let mux = Mux::get();
                                mux.get_active_tab_for_window(self.mux_window_id)
                                    .map(|tab| tab.set_active_idx(pos.index));

                                pane = Arc::clone(&pos.pane);
                                context.invalidate();
                            }
                        }
                        WMEK::Release(_) | WMEK::HorzWheel(_) | WMEK::PixelWheel { .. } => {}
                        WMEK::VertWheel(_) => {
                            // Let wheel events route to the hovered pane,
                            // even if it doesn't have focus
                            pane = Arc::clone(&pos.pane);
                            context.invalidate();
                        }
                    }
                }
                column = column.saturating_sub(pos.left);
                row = row.saturating_sub(pos.top as i64);
                break;
            } else if is_already_captured && pane.pane_id() == pos.pane.pane_id() {
                column = column.saturating_sub(pos.left);
                row = row.saturating_sub(pos.top as i64).max(0);

                if position.column < pos.left {
                    x_pixel_offset -= self.render_metrics.cell_size.width
                        * (pos.left as isize - position.column as isize);
                }
                if position.row < pos.top as i64 {
                    y_pixel_offset -= self.render_metrics.cell_size.height
                        * (pos.top as isize - position.row as isize);
                }

                break;
            }
        }

        if capture_mouse {
            self.current_mouse_capture = Some(MouseCapture::TerminalPane(pane.pane_id()));
        }

        let is_focused = if let Some(focused) = self.focused.as_ref() {
            !self.config.swallow_mouse_click_on_window_focus
                || (focused.elapsed() > Duration::from_millis(200))
        } else {
            false
        };

        if self.focused.is_some() && !is_focused {
            if matches!(&event.kind, WMEK::Press(_))
                && self.config.swallow_mouse_click_on_window_focus
            {
                // Entering click to focus state
                self.is_click_to_focus_window = true;
                context.invalidate();
                log::trace!("enter click to focus");
                return;
            }
        }
        if self.is_click_to_focus_window && matches!(&event.kind, WMEK::Release(_)) {
            // Exiting click to focus state
            self.is_click_to_focus_window = false;
            context.invalidate();
            log::trace!("exit click to focus");
            return;
        }

        let allow_action = if self.is_click_to_focus_window || !is_focused {
            matches!(&event.kind, WMEK::VertWheel(_) | WMEK::HorzWheel(_))
        } else {
            true
        };

        log::trace!(
            "is_focused={} allow_action={} event={:?}",
            is_focused,
            allow_action,
            event
        );

        let dims = pane.get_dimensions();
        let stable_row = self
            .get_viewport(pane.pane_id())
            .unwrap_or(dims.physical_top)
            + row as StableRowIndex;

        self.pane_state(pane.pane_id())
            .mouse_terminal_coords
            .replace((
                ClickPosition {
                    column,
                    row,
                    x_pixel_offset,
                    y_pixel_offset,
                },
                stable_row,
            ));

        pane.apply_hyperlinks(stable_row..stable_row + 1, &self.config.hyperlink_rules);

        struct FindCurrentLink {
            current: Option<Arc<Hyperlink>>,
            stable_row: StableRowIndex,
            column: usize,
        }

        impl WithPaneLines for FindCurrentLink {
            fn with_lines_mut(&mut self, stable_top: StableRowIndex, lines: &mut [&mut Line]) {
                if stable_top == self.stable_row {
                    if let Some(line) = lines.get(0) {
                        if let Some(cell) = line.get_cell(self.column) {
                            self.current = cell.attrs().hyperlink().cloned();
                        }
                    }
                }
            }
        }

        let mut find_link = FindCurrentLink {
            current: None,
            stable_row,
            column,
        };
        pane.with_lines_mut(stable_row..stable_row + 1, &mut find_link);
        let new_highlight = find_link.current;

        match (self.current_highlight.as_ref(), new_highlight) {
            (Some(old_link), Some(new_link)) if Arc::ptr_eq(&old_link, &new_link) => {
                // Unchanged
            }
            (None, None) => {
                // Unchanged
            }
            (_, rhs) => {
                // We're hovering over a different URL, so invalidate and repaint
                // so that we render the underline correctly
                self.current_highlight = rhs;
                context.invalidate();
            }
        };

        let outside_window = event.coords.x < 0
            || event.coords.x as usize > self.dimensions.pixel_width
            || event.coords.y < 0
            || event.coords.y as usize > self.dimensions.pixel_height;

        context.set_cursor(Some(if self.current_highlight.is_some() {
            // When hovering over a hyperlink, show an appropriate
            // mouse cursor to give the cue that it is clickable
            CursorIcon::Pointer
        } else if pane.is_mouse_grabbed() || outside_window {
            CursorIcon::Default
        } else {
            CursorIcon::Text
        }));

        let event_trigger_type = match &event.kind {
            // `mouse_event_impl` turns these into notches before they get here.
            WMEK::PixelWheel { .. } => return,
            WMEK::Press(press) => {
                let press = mouse_press_to_tmb(press);
                match self.last_mouse_click.as_ref() {
                    Some(LastMouseClick { streak, button, .. }) if *button == press => {
                        Some(MouseEventTrigger::Down {
                            streak: *streak,
                            button: press,
                        })
                    }
                    _ => None,
                }
            }
            WMEK::Release(press) => {
                let press = mouse_press_to_tmb(press);
                match self.last_mouse_click.as_ref() {
                    Some(LastMouseClick { streak, button, .. }) if *button == press => {
                        Some(MouseEventTrigger::Up {
                            streak: *streak,
                            button: press,
                        })
                    }
                    _ => None,
                }
            }
            WMEK::Move => {
                if !self.current_mouse_buttons.is_empty() {
                    if let Some(LastMouseClick { streak, button, .. }) =
                        self.last_mouse_click.as_ref()
                    {
                        if Some(*button)
                            == self.current_mouse_buttons.last().map(mouse_press_to_tmb)
                        {
                            Some(MouseEventTrigger::Drag {
                                streak: *streak,
                                button: *button,
                            })
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    None
                }
            }
            WMEK::VertWheel(amount) => Some(match *amount {
                0 => return,
                1.. => MouseEventTrigger::Down {
                    streak: 1,
                    button: MouseButton::WheelUp(*amount as usize),
                },
                _ => MouseEventTrigger::Down {
                    streak: 1,
                    button: MouseButton::WheelDown(-amount as usize),
                },
            }),
            WMEK::HorzWheel(amount) => Some(match *amount {
                0 => return,
                1.. => MouseEventTrigger::Down {
                    streak: 1,
                    button: MouseButton::WheelLeft(*amount as usize),
                },
                _ => MouseEventTrigger::Down {
                    streak: 1,
                    button: MouseButton::WheelRight(-amount as usize),
                },
            }),
        };

        if allow_action {
            if let Some(mut event_trigger_type) = event_trigger_type {
                self.current_event = Some(event_trigger_type.to_dynamic());
                let mut modifiers = event.modifiers;

                // Since we use shift to force assessing the mouse bindings, pretend
                // that shift is not one of the mods when the mouse is grabbed.
                let mut mouse_reporting = pane.is_mouse_grabbed();
                if mouse_reporting {
                    if modifiers.contains(self.config.bypass_mouse_reporting_modifiers) {
                        modifiers.remove(self.config.bypass_mouse_reporting_modifiers);
                        mouse_reporting = false;
                    }
                }

                // A click on a link is the user's, not the program's. Only the click:
                // the program keeps a drag that merely crosses a link (its own text
                // selection).
                if mouse_reporting && self.config.click_hyperlinks_when_mouse_grabbed {
                    let (ours, pending) = link_click_takes(
                        &event_trigger_type,
                        self.link_click_pending,
                        self.current_highlight.is_some(),
                    );
                    self.link_click_pending = pending;
                    if ours {
                        mouse_reporting = false;
                    }
                }

                if mouse_reporting {
                    // If they were scrolled back prior to launching an
                    // application that captures the mouse, then mouse based
                    // scrolling assignments won't have any effect.
                    // Ensure that we scroll to the bottom if they try to
                    // use the mouse so that things are less surprising
                    self.scroll_to_bottom(&pane);
                }

                // normalize delta and streak to make mouse assignment
                // easier to wrangle
                match event_trigger_type {
                    MouseEventTrigger::Down {
                        ref mut streak,
                        button:
                            MouseButton::WheelUp(ref mut delta)
                            | MouseButton::WheelDown(ref mut delta)
                            | MouseButton::WheelLeft(ref mut delta)
                            | MouseButton::WheelRight(ref mut delta),
                    }
                    | MouseEventTrigger::Up {
                        ref mut streak,
                        button:
                            MouseButton::WheelUp(ref mut delta)
                            | MouseButton::WheelDown(ref mut delta)
                            | MouseButton::WheelLeft(ref mut delta)
                            | MouseButton::WheelRight(ref mut delta),
                    }
                    | MouseEventTrigger::Drag {
                        ref mut streak,
                        button:
                            MouseButton::WheelUp(ref mut delta)
                            | MouseButton::WheelDown(ref mut delta)
                            | MouseButton::WheelLeft(ref mut delta)
                            | MouseButton::WheelRight(ref mut delta),
                    } => {
                        *streak = 1;
                        *delta = 1;
                    }
                    _ => {}
                };

                let mouse_mods = config::MouseEventTriggerMods {
                    mods: modifiers,
                    mouse_reporting,
                    alt_screen: if pane.is_alt_screen_active() {
                        MouseEventAltScreen::True
                    } else {
                        MouseEventAltScreen::False
                    },
                };

                if let Some(action) = self.input_map.lookup_mouse(event_trigger_type, mouse_mods) {
                    self.perform_key_assignment(&pane, &action).ok();
                    return;
                }
            }
        }

        let mouse_event = wezterm_term::MouseEvent {
            kind: match event.kind {
                WMEK::Move => TMEK::Move,
                WMEK::VertWheel(_) | WMEK::HorzWheel(_) | WMEK::Press(_) => TMEK::Press,
                WMEK::Release(_) => TMEK::Release,
                WMEK::PixelWheel { .. } => return,
            },
            button: match event.kind {
                WMEK::Release(ref press) | WMEK::Press(ref press) => mouse_press_to_tmb(press),
                WMEK::Move => {
                    if event.mouse_buttons == WMB::LEFT {
                        TMB::Left
                    } else if event.mouse_buttons == WMB::RIGHT {
                        TMB::Right
                    } else if event.mouse_buttons == WMB::MIDDLE {
                        TMB::Middle
                    } else {
                        TMB::None
                    }
                }
                WMEK::VertWheel(amount) => {
                    if amount > 0 {
                        TMB::WheelUp(amount as usize)
                    } else {
                        TMB::WheelDown((-amount) as usize)
                    }
                }
                WMEK::HorzWheel(amount) => {
                    if amount > 0 {
                        TMB::WheelLeft(amount as usize)
                    } else {
                        TMB::WheelRight((-amount) as usize)
                    }
                }
                WMEK::PixelWheel { .. } => return,
            },
            x: column,
            y: row,
            x_pixel_offset,
            y_pixel_offset,
            modifiers: event.modifiers,
        };

        if allow_action
            && !(self.config.swallow_mouse_click_on_pane_focus && is_click_to_focus_pane)
        {
            pane.mouse_event(mouse_event).ok();
        }

        match event.kind {
            WMEK::Move => {}
            _ => {
                context.invalidate();
            }
        }
    }
}

fn mouse_press_to_tmb(press: &MousePress) -> TMB {
    match press {
        MousePress::Left => TMB::Left,
        MousePress::Right => TMB::Right,
        MousePress::Middle => TMB::Middle,
    }
}

/// With `click_hyperlinks_when_mouse_grabbed`: does this mouse event belong to
/// wezterm (a click on a link) instead of the program that grabbed the mouse?
/// `pending` says a press on a link is still held. Returns (ours, new pending).
fn link_click_takes(trigger: &MouseEventTrigger, pending: bool, on_link: bool) -> (bool, bool) {
    match trigger {
        MouseEventTrigger::Down {
            streak: 1,
            button: MouseButton::Left,
        } if on_link => (true, true),
        // The program never saw the press, so the rest of the gesture is ours too.
        MouseEventTrigger::Drag {
            button: MouseButton::Left,
            ..
        } if pending => (true, true),
        MouseEventTrigger::Up {
            button: MouseButton::Left,
            ..
        } if pending => (true, false),
        MouseEventTrigger::Up {
            button: MouseButton::Left,
            ..
        } => (false, false),
        _ => (false, pending),
    }
}

#[cfg(test)]
mod link_click_test {
    use super::*;

    const LEFT: MouseButton = MouseButton::Left;
    fn down() -> MouseEventTrigger {
        MouseEventTrigger::Down {
            streak: 1,
            button: LEFT,
        }
    }
    fn drag() -> MouseEventTrigger {
        MouseEventTrigger::Drag {
            streak: 1,
            button: LEFT,
        }
    }
    fn up() -> MouseEventTrigger {
        MouseEventTrigger::Up {
            streak: 1,
            button: LEFT,
        }
    }

    #[test]
    fn a_click_on_a_link_is_ours_press_and_release() {
        assert_eq!(link_click_takes(&down(), false, true), (true, true));
        assert_eq!(link_click_takes(&up(), true, true), (true, false));
    }

    /// The program in the pane is selecting text: a drag that crosses a link,
    /// or ends on one, is still the program's.
    #[test]
    fn a_drag_that_began_off_a_link_stays_with_the_program() {
        assert_eq!(link_click_takes(&down(), false, false), (false, false));
        assert_eq!(link_click_takes(&drag(), false, true), (false, false));
        assert_eq!(link_click_takes(&up(), false, true), (false, false));
    }

    /// The program never saw the press, so it must not see the rest either.
    #[test]
    fn a_drag_that_began_on_a_link_stays_ours_until_release() {
        assert_eq!(link_click_takes(&drag(), true, false), (true, true));
        assert_eq!(link_click_takes(&up(), true, false), (true, false));
    }

    #[test]
    fn other_buttons_and_multi_clicks_are_left_alone() {
        let right = MouseEventTrigger::Down {
            streak: 1,
            button: MouseButton::Right,
        };
        assert_eq!(link_click_takes(&right, false, true), (false, false));
        let double = MouseEventTrigger::Down {
            streak: 2,
            button: LEFT,
        };
        assert_eq!(link_click_takes(&double, false, true), (false, false));
    }
}

/// Where `pointer` (pixels from the top left of the pane area) falls inside the
/// pane at `(left, top, width, height)` cells of `cell` pixels each: pixels from
/// that pane's top left. None when the pointer is outside it.
fn pixel_in_pane(
    pointer: (isize, isize),
    cell: (isize, isize),
    pane: (usize, usize, usize, usize),
) -> Option<(usize, usize)> {
    let (left, top, width, height) = pane;
    let x = pointer.0 - left as isize * cell.0;
    let y = pointer.1 - top as isize * cell.1;
    let inside = x >= 0 && y >= 0 && x < width as isize * cell.0 && y < height as isize * cell.1;
    inside.then(|| (x as usize, y as usize))
}

#[cfg(test)]
mod pixel_in_pane_test {
    use super::pixel_in_pane;

    const CELL: (isize, isize) = (10, 20);
    /// 30 columns by 5 rows, starting at column 40, row 2.
    const PANE: (usize, usize, usize, usize) = (40, 2, 30, 5);

    #[test]
    fn a_pointer_in_the_pane_is_measured_from_its_corner() {
        assert_eq!(pixel_in_pane((400, 40), CELL, PANE), Some((0, 0)));
        assert_eq!(pixel_in_pane((455, 61), CELL, PANE), Some((55, 21)));
        assert_eq!(pixel_in_pane((699, 139), CELL, PANE), Some((299, 99)));
    }

    #[test]
    fn a_pointer_outside_the_pane_is_not_in_it() {
        assert_eq!(pixel_in_pane((399, 40), CELL, PANE), None);
        assert_eq!(pixel_in_pane((400, 39), CELL, PANE), None);
        assert_eq!(pixel_in_pane((700, 40), CELL, PANE), None);
        assert_eq!(pixel_in_pane((400, 140), CELL, PANE), None);
        assert_eq!(pixel_in_pane((-5, -5), CELL, (0, 0, 30, 5)), None);
    }
}
