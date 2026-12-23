use crate::customglyph::*;
use crate::tabbar::{TabBarItem, TabEntry};
use crate::termwindow::box_model::*;
use crate::termwindow::render::corners::*;

use crate::termwindow::render::window_buttons::window_button_element;
use crate::termwindow::{UIItem, UIItemType};
use crate::utilsprites::RenderMetrics;
use config::{Dimension, DimensionContext, TabBarColors, TabBarPosition};
use std::rc::Rc;
use termwiz::color::SrgbaTuple;
use wezterm_font::LoadedFont;
use wezterm_term::color::{ColorAttribute, ColorPalette};
use window::{IntegratedTitleButtonAlignment, IntegratedTitleButtonStyle};

const X_BUTTON: &[Poly] = &[
    Poly {
        path: &[
            PolyCommand::MoveTo(BlockCoord::One, BlockCoord::Zero),
            PolyCommand::LineTo(BlockCoord::Zero, BlockCoord::One),
        ],
        intensity: BlockAlpha::Full,
        style: PolyStyle::Outline,
    },
    Poly {
        path: &[
            PolyCommand::MoveTo(BlockCoord::Zero, BlockCoord::Zero),
            PolyCommand::LineTo(BlockCoord::One, BlockCoord::One),
        ],
        intensity: BlockAlpha::Full,
        style: PolyStyle::Outline,
    },
];

const PLUS_BUTTON: &[Poly] = &[
    Poly {
        path: &[
            PolyCommand::MoveTo(BlockCoord::Frac(1, 2), BlockCoord::Zero),
            PolyCommand::LineTo(BlockCoord::Frac(1, 2), BlockCoord::One),
        ],
        intensity: BlockAlpha::Full,
        style: PolyStyle::Outline,
    },
    Poly {
        path: &[
            PolyCommand::MoveTo(BlockCoord::Zero, BlockCoord::Frac(1, 2)),
            PolyCommand::LineTo(BlockCoord::One, BlockCoord::Frac(1, 2)),
        ],
        intensity: BlockAlpha::Full,
        style: PolyStyle::Outline,
    },
];

impl crate::TermWindow {
    pub fn invalidate_fancy_tab_bar(&mut self) {
        self.fancy_tab_bar.take();
        self.fancy_sub_tab_bar.take();
    }

    pub fn build_fancy_tab_bar(&self, palette: &ColorPalette) -> anyhow::Result<ComputedElement> {
        let pos = self.resolved_tab_bar_position();
        if pos.is_vertical() {
            self.build_vertical_fancy_tab_bar(palette, pos)
        } else {
            self.build_horizontal_fancy_tab_bar(palette, pos, BarRow::Main)
        }
    }

    /// The child-tab row shown above the panes next to a vertical bar.
    pub fn build_fancy_sub_tab_bar(
        &self,
        palette: &ColorPalette,
    ) -> anyhow::Result<ComputedElement> {
        self.build_horizontal_fancy_tab_bar(palette, TabBarPosition::Top, BarRow::Sub)
    }

    /// Build the horizontal fancy tab bar (Top/Bottom positions).
    /// This is the original build_fancy_tab_bar logic.
    fn build_horizontal_fancy_tab_bar(
        &self,
        palette: &ColorPalette,
        pos: TabBarPosition,
        row: BarRow,
    ) -> anyhow::Result<ComputedElement> {
        let tab_bar_height = self.tab_bar_pixel_height()?;
        let font = self.fonts.title_font()?;
        let metrics = RenderMetrics::with_font_metrics(&font.metrics());
        let border = self.get_os_border();
        // The sub row is squeezed between the side bar and the window edge
        // and never carries window buttons or status text.
        let (bar, x0, bar_width, with_window_buttons) = match row {
            BarRow::Main => (&self.tab_bar, 0., self.dimensions.pixel_width as f32, true),
            BarRow::Sub => {
                let left = self.left_bar_width();
                let right = if self.resolved_tab_bar_position() == TabBarPosition::Right {
                    self.tab_bar_pixel_width()
                } else {
                    0.
                };
                (
                    &self.sub_tab_bar,
                    left,
                    (self.dimensions.pixel_width as f32 - left - right).max(0.),
                    false,
                )
            }
        };
        let items: Vec<&TabEntry> = bar
            .items()
            .iter()
            .filter(|item| with_window_buttons || !matches!(item.item, TabBarItem::WindowButton(_)))
            .collect();
        let colors = self
            .config
            .colors
            .as_ref()
            .and_then(|c| c.tab_bar.as_ref())
            .cloned()
            .unwrap_or_else(TabBarColors::default);

        let mut left_status = vec![];
        let mut left_eles = vec![];
        let mut right_eles = vec![];
        let bar_colors = self.tab_bar_colors();
        let tab_vertical_alignment = if matches!(pos, TabBarPosition::Bottom) {
            VerticalAlign::Top
        } else {
            VerticalAlign::Bottom
        };

        let item_to_elem = |item: &TabEntry| -> Element {
            self.tab_item_to_element(item, &font, &metrics, palette, &colors, &bar_colors, false)
        };

        let num_tabs: f32 = items
            .iter()
            .map(|item| match item.item {
                TabBarItem::NewTabButton | TabBarItem::Tab { .. } => 1.,
                _ => 0.,
            })
            .sum();
        let max_tab_width =
            ((bar_width / num_tabs) - (1.5 * metrics.cell_size.width as f32)).max(0.);

        // Reserve space for the native titlebar buttons
        if with_window_buttons
            && self
                .config
                .window_decorations
                .contains(::window::WindowDecorations::INTEGRATED_BUTTONS)
            && self.config.integrated_title_button_style == IntegratedTitleButtonStyle::MacOsNative
            && !self.window_state.contains(window::WindowState::FULL_SCREEN)
        {
            left_status.push(
                Element::new(&font, ElementContent::Text("".to_string())).margin(BoxDimension {
                    left: Dimension::Cells(4.0), // FIXME: determine exact width of macos ... buttons
                    right: Dimension::Cells(0.),
                    top: Dimension::Cells(0.),
                    bottom: Dimension::Cells(0.),
                }),
            );
        }

        for item in items {
            match item.item {
                TabBarItem::LeftStatus => left_status.push(item_to_elem(item)),
                TabBarItem::None
                | TabBarItem::RightStatus
                | TabBarItem::Browser { .. }
                | TabBarItem::Button { .. }
                | TabBarItem::TabSearch => right_eles.push(item_to_elem(item)),
                TabBarItem::WindowButton(_) => {
                    if self.config.integrated_title_button_alignment
                        == IntegratedTitleButtonAlignment::Left
                    {
                        left_eles.push(item_to_elem(item))
                    } else {
                        right_eles.push(item_to_elem(item))
                    }
                }
                TabBarItem::Tab { tab_idx, active } => {
                    let mut elem = item_to_elem(item);
                    elem.max_width = Some(Dimension::Pixels(max_tab_width));
                    elem.content = match elem.content {
                        ElementContent::Text(_) => unreachable!(),
                        ElementContent::Poly { .. } => unreachable!(),
                        ElementContent::Children(mut kids) => {
                            if self.config.show_close_tab_button_in_tabs {
                                kids.push(make_x_button(&font, &metrics, &colors, tab_idx, active));
                            }
                            ElementContent::Children(kids)
                        }
                    };
                    left_eles.push(elem);
                }
                _ => left_eles.push(item_to_elem(item)),
            }
        }

        let mut children = vec![];

        if !left_status.is_empty() {
            children.push(
                Element::new(&font, ElementContent::Children(left_status))
                    .colors(bar_colors.clone()),
            );
        }

        let window_buttons_at_left = with_window_buttons
            && self
                .config
                .window_decorations
                .contains(window::WindowDecorations::INTEGRATED_BUTTONS)
            && (self.config.integrated_title_button_alignment
                == IntegratedTitleButtonAlignment::Left
                || self.config.integrated_title_button_style
                    == IntegratedTitleButtonStyle::MacOsNative);

        let left_padding = if window_buttons_at_left {
            if self.config.integrated_title_button_style == IntegratedTitleButtonStyle::MacOsNative
            {
                if !self.window_state.contains(window::WindowState::FULL_SCREEN) {
                    Dimension::Pixels(70.0)
                } else {
                    Dimension::Cells(0.5)
                }
            } else {
                Dimension::Pixels(0.0)
            }
        } else {
            Dimension::Cells(0.5)
        };

        children.push(
            Element::new(&font, ElementContent::Children(left_eles))
                .vertical_align(tab_vertical_alignment)
                .colors(bar_colors.clone())
                .padding(BoxDimension {
                    left: left_padding,
                    right: Dimension::Cells(0.),
                    top: Dimension::Cells(0.),
                    bottom: Dimension::Cells(0.),
                })
                .zindex(1),
        );
        children.push(
            Element::new(&font, ElementContent::Children(right_eles))
                .colors(bar_colors.clone())
                .float(Float::Right),
        );

        let content = ElementContent::Children(children);

        let tabs = Element::new(&font, content)
            .display(DisplayType::Block)
            .item_type(UIItemType::TabBar(TabBarItem::None))
            .min_width(Some(Dimension::Pixels(bar_width)))
            .min_height(Some(Dimension::Pixels(tab_bar_height)))
            .vertical_align(tab_vertical_alignment)
            .colors(bar_colors);

        let mut computed = self.compute_element(
            &LayoutContext {
                height: DimensionContext {
                    dpi: self.dimensions.dpi as f32,
                    pixel_max: self.dimensions.pixel_height as f32,
                    pixel_cell: metrics.cell_size.height as f32,
                },
                width: DimensionContext {
                    dpi: self.dimensions.dpi as f32,
                    pixel_max: self.dimensions.pixel_width as f32,
                    pixel_cell: metrics.cell_size.width as f32,
                },
                bounds: euclid::rect(
                    border.left.get() as f32 + x0,
                    0.,
                    bar_width - (border.left + border.right).get() as f32,
                    tab_bar_height,
                ),
                metrics: &metrics,
                gl_state: self.render_state.as_ref().unwrap(),
                zindex: 10,
            },
            &tabs,
        )?;

        computed.translate(euclid::vec2(
            0.,
            if pos == TabBarPosition::Bottom {
                self.dimensions.pixel_height as f32
                    - (computed.bounds.height() + border.bottom.get() as f32)
            } else {
                border.top.get() as f32
            },
        ));

        Ok(computed)
    }

    /// Build the vertical fancy tab bar (Left/Right positions).
    /// Tabs are stacked vertically in a column with configurable width.
    fn build_vertical_fancy_tab_bar(
        &self,
        palette: &ColorPalette,
        pos: TabBarPosition,
    ) -> anyhow::Result<ComputedElement> {
        let tab_bar_width = self.tab_bar_pixel_width();
        let font = self.fonts.title_font()?;
        let metrics = RenderMetrics::with_font_metrics(&font.metrics());
        let items = self.tab_bar.items();
        let colors = self
            .config
            .colors
            .as_ref()
            .and_then(|c| c.tab_bar.as_ref())
            .cloned()
            .unwrap_or_else(TabBarColors::default);

        let bar_colors = self.tab_bar_colors();

        // For vertical layout, each tab is a Block element stacked vertically.
        // Important: we override vertical_align to Top for all children because
        // the parent container has min_height = window_height. With Bottom or Middle
        // alignment, all children would be translated to overlap at the bottom/middle
        // of the window instead of stacking from the top.
        let mut tab_eles = vec![];

        for item in items {
            match item.item {
                TabBarItem::LeftStatus | TabBarItem::RightStatus | TabBarItem::None => {
                    let mut elem = self.tab_item_to_element(
                        item,
                        &font,
                        &metrics,
                        palette,
                        &colors,
                        &bar_colors,
                        true,
                    );
                    elem.display = DisplayType::Block;
                    elem.vertical_align = VerticalAlign::Top;
                    elem.min_width = Some(Dimension::Pixels(tab_bar_width));
                    elem.max_width = Some(Dimension::Pixels(tab_bar_width));
                    tab_eles.push(elem);
                }
                TabBarItem::WindowButton(_)
                | TabBarItem::TabSearch
                | TabBarItem::Browser { .. }
                | TabBarItem::Button { .. }
                | TabBarItem::History { .. } => {
                    // Window buttons, the search box and the history
                    // buttons live on the horizontal bar.
                }
                TabBarItem::Tab { tab_idx, active } => {
                    let mut elem = self.tab_item_to_element(
                        item,
                        &font,
                        &metrics,
                        palette,
                        &colors,
                        &bar_colors,
                        true,
                    );
                    // In vertical mode, tabs fill the full bar width and stack
                    elem.display = DisplayType::Block;
                    elem.vertical_align = VerticalAlign::Top;
                    elem.min_width = Some(Dimension::Pixels(tab_bar_width));
                    elem.max_width = Some(Dimension::Pixels(tab_bar_width));
                    // Round all four corners equally for vertical tabs
                    elem.border_corners = Some(Corners {
                        top_left: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: TOP_LEFT_ROUNDED_CORNER,
                        },
                        top_right: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: TOP_RIGHT_ROUNDED_CORNER,
                        },
                        bottom_left: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: BOTTOM_LEFT_ROUNDED_CORNER,
                        },
                        bottom_right: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: BOTTOM_RIGHT_ROUNDED_CORNER,
                        },
                    });
                    elem.content = match elem.content {
                        ElementContent::Text(_) => unreachable!(),
                        ElementContent::Poly { .. } => unreachable!(),
                        ElementContent::Children(mut kids) => {
                            if self.config.show_close_tab_button_in_tabs {
                                kids.push(make_x_button(&font, &metrics, &colors, tab_idx, active));
                            }
                            ElementContent::Children(kids)
                        }
                    };
                    tab_eles.push(elem);
                }
                TabBarItem::NewTabButton => {
                    let mut elem = self.tab_item_to_element(
                        item,
                        &font,
                        &metrics,
                        palette,
                        &colors,
                        &bar_colors,
                        true,
                    );
                    elem.display = DisplayType::Block;
                    elem.vertical_align = VerticalAlign::Top;
                    elem.min_width = Some(Dimension::Pixels(tab_bar_width));
                    elem.max_width = Some(Dimension::Pixels(tab_bar_width));
                    tab_eles.push(elem);
                }
            }
        }

        let content = ElementContent::Children(tab_eles);

        let tabs = Element::new(&font, content)
            .display(DisplayType::Block)
            .item_type(UIItemType::TabBar(TabBarItem::None))
            .min_width(Some(Dimension::Pixels(tab_bar_width)))
            .min_height(Some(Dimension::Pixels(self.dimensions.pixel_height as f32)))
            .colors(bar_colors);

        let border = self.get_os_border();

        let mut computed = self.compute_element(
            &LayoutContext {
                height: DimensionContext {
                    dpi: self.dimensions.dpi as f32,
                    pixel_max: self.dimensions.pixel_height as f32,
                    pixel_cell: metrics.cell_size.height as f32,
                },
                width: DimensionContext {
                    dpi: self.dimensions.dpi as f32,
                    pixel_max: tab_bar_width,
                    pixel_cell: metrics.cell_size.width as f32,
                },
                bounds: euclid::rect(
                    0.,
                    border.top.get() as f32,
                    tab_bar_width,
                    self.dimensions.pixel_height as f32 - (border.top + border.bottom).get() as f32,
                ),
                metrics: &metrics,
                gl_state: self.render_state.as_ref().unwrap(),
                zindex: 10,
            },
            &tabs,
        )?;

        // Position the tab bar on the correct side
        let translate_x = if pos == TabBarPosition::Right {
            self.dimensions.pixel_width as f32 - tab_bar_width - border.right.get() as f32
        } else {
            // Left
            border.left.get() as f32
        };
        computed.translate(euclid::vec2(translate_x, 0.));

        // More tabs than fit: slide the column (not the bar background) so
        // the active tab is in view. The offset persists between builds and
        // moves only as far as needed, so selecting a tab that is already
        // visible does not shift the list. Tabs pushed above the top just
        // draw off-screen; the wheel and the keys walk through them.
        let avail = self.dimensions.pixel_height as f32 - (border.top + border.bottom).get() as f32;
        let ui_items = computed.ui_items();
        let bottom_of = |item: &UIItem| (item.y + item.height) as f32;
        let active = ui_items.iter().find(|item| {
            matches!(
                item.item_type,
                UIItemType::TabBar(TabBarItem::Tab { active: true, .. })
            )
        });
        let last_tab = ui_items
            .iter()
            .filter(|item| matches!(item.item_type, UIItemType::TabBar(TabBarItem::Tab { .. })))
            .max_by_key(|item| item.y);
        let new_tab = ui_items
            .iter()
            .find(|item| matches!(item.item_type, UIItemType::TabBar(TabBarItem::NewTabButton)));
        // Keep the active tab in view; when it is the last one, keep the `+`
        // below it in view too, so the end of the list always offers a new tab.
        let margin = metrics.cell_size.height as f32 * 0.5;
        let total = ui_items
            .iter()
            .filter(|item| matches!(item.item_type, UIItemType::TabBar(_)))
            .map(|item| bottom_of(item))
            .fold(0f32, f32::max)
            + margin;
        let max_offset = (total - avail).max(0.);
        let mut offset = self.tab_bar_scroll_offset.get().clamp(0., max_offset);
        if let Some(a) = active {
            let top = a.y as f32 - margin;
            let mut bottom = bottom_of(a);
            if last_tab.is_some_and(|l| l.y == a.y) {
                if let Some(plus) = new_tab {
                    bottom = bottom.max(bottom_of(plus));
                }
            }
            let bottom = bottom + margin;
            if bottom - offset > avail {
                offset = (bottom - avail).clamp(0., max_offset);
            } else if top - offset < 0. {
                offset = top.clamp(0., max_offset);
            }
        }
        self.tab_bar_scroll_offset.set(offset);
        if offset > 0. {
            if let ComputedElementContent::Children(kids) = &mut computed.content {
                for kid in kids {
                    kid.translate(euclid::vec2(0., -offset));
                }
            }
        }

        Ok(computed)
    }

    /// Compute the bar background colors based on focus state.
    fn tab_bar_colors(&self) -> ElementColors {
        ElementColors {
            border: BorderColor::default(),
            bg: if self.focused.is_some() {
                self.config.window_frame.active_titlebar_bg
            } else {
                self.config.window_frame.inactive_titlebar_bg
            }
            .to_linear()
            .into(),
            text: if self.focused.is_some() {
                self.config.window_frame.active_titlebar_fg
            } else {
                self.config.window_frame.inactive_titlebar_fg
            }
            .to_linear()
            .into(),
        }
    }

    /// Convert a TabEntry into an Element, used for both horizontal and vertical tab bars.
    fn tab_item_to_element(
        &self,
        item: &TabEntry,
        font: &Rc<LoadedFont>,
        metrics: &RenderMetrics,
        palette: &ColorPalette,
        colors: &TabBarColors,
        bar_colors: &ElementColors,
        _vertical: bool,
    ) -> Element {
        let element = Element::with_line(font, &item.title, palette);
        let is_bottom = matches!(self.resolved_tab_bar_position(), TabBarPosition::Bottom);
        let tab_vertical_alignment = if is_bottom {
            VerticalAlign::Top
        } else {
            VerticalAlign::Bottom
        };

        let bg_color = item
            .title
            .get_cell(0)
            .and_then(|c| match c.attrs().background() {
                ColorAttribute::Default => None,
                col => Some(palette.resolve_bg(col)),
            });
        let fg_color = item
            .title
            .get_cell(0)
            .and_then(|c| match c.attrs().foreground() {
                ColorAttribute::Default => None,
                col => Some(palette.resolve_fg(col)),
            });

        let new_tab = colors.new_tab();
        let new_tab_hover = colors.new_tab_hover();
        let active_tab = colors.active_tab();

        // While a tab is being click-dragged, give it a "lifted" look by
        // shifting its background lightness until the mouse is released.
        let dragging_tab_idx = self.dragging.as_ref().and_then(|(d, _)| match d.item_type {
            UIItemType::TabBar(TabBarItem::Tab { tab_idx, .. }) => Some(tab_idx),
            _ => None,
        });
        let is_dragging = matches!(item.item, TabBarItem::Tab { tab_idx, .. } if Some(tab_idx) == dragging_tab_idx);
        let drag_bg = |c: SrgbaTuple| -> SrgbaTuple {
            if is_dragging {
                // Orange (#FFA500) while the tab is being dragged.
                SrgbaTuple(1.0, 0.647, 0.0, 1.0)
            } else {
                c
            }
        };

        match item.item {
            TabBarItem::RightStatus | TabBarItem::LeftStatus | TabBarItem::None => element
                .item_type(UIItemType::TabBar(TabBarItem::None))
                .line_height(Some(1.75))
                .margin(BoxDimension {
                    left: Dimension::Cells(0.),
                    right: Dimension::Cells(0.),
                    top: Dimension::Cells(0.0),
                    bottom: Dimension::Cells(0.),
                })
                .padding(BoxDimension {
                    left: Dimension::Cells(0.5),
                    right: Dimension::Cells(0.),
                    top: Dimension::Cells(0.),
                    bottom: Dimension::Cells(0.),
                })
                .border(BoxDimension::new(Dimension::Pixels(0.)))
                .colors(bar_colors.clone()),
            TabBarItem::History { back, enabled } => {
                let text = if back { "←" } else { "→" };
                // A dead end is drawn faint and does not light up on hover.
                let alpha = if enabled { 0.7 } else { 0.25 };
                Element::new(font, ElementContent::Text(text.to_string()))
                    .vertical_align(VerticalAlign::Middle)
                    .item_type(UIItemType::TabBar(item.item.clone()))
                    .margin(BoxDimension {
                        left: Dimension::Cells(if back { 0.5 } else { 0. }),
                        right: Dimension::Cells(0.25),
                        top: Dimension::Cells(0.2),
                        bottom: Dimension::Cells(0.),
                    })
                    .padding(BoxDimension {
                        left: Dimension::Cells(0.5),
                        right: Dimension::Cells(0.5),
                        top: Dimension::Cells(0.),
                        bottom: Dimension::Cells(0.),
                    })
                    .border(BoxDimension::new(Dimension::Pixels(1.)))
                    .colors(ElementColors {
                        border: BorderColor::new(new_tab.fg_color.to_linear().mul_alpha(alpha)),
                        bg: new_tab.bg_color.to_linear().into(),
                        text: new_tab.fg_color.to_linear().mul_alpha(alpha).into(),
                    })
                    .hover_colors(enabled.then(|| ElementColors {
                        border: BorderColor::new(new_tab_hover.fg_color.to_linear()),
                        bg: new_tab_hover.bg_color.to_linear().into(),
                        text: new_tab_hover.fg_color.to_linear().into(),
                    }))
            }
            TabBarItem::Browser { selected } | TabBarItem::Button { selected, .. } => {
                let label = match item.item {
                    TabBarItem::Button { index, .. } => {
                        let button = self.config.tab_bar_buttons.get(index);
                        button.map(|b| b.label.clone()).unwrap_or_default()
                    }
                    _ => self.config.browser_button_label.clone(),
                };
                // Looks like a tab: lit like the active tab while the browser is shown.
                let (bg, fg) = if selected {
                    (
                        active_tab.bg_color.to_linear(),
                        active_tab.fg_color.to_linear(),
                    )
                } else {
                    (
                        new_tab.bg_color.to_linear(),
                        new_tab.fg_color.to_linear().mul_alpha(0.7),
                    )
                };
                Element::new(font, ElementContent::Text(label))
                    .vertical_align(VerticalAlign::Middle)
                    .item_type(UIItemType::TabBar(item.item.clone()))
                    .margin(BoxDimension {
                        left: Dimension::Cells(0.5),
                        right: Dimension::Cells(0.),
                        top: Dimension::Cells(0.2),
                        bottom: Dimension::Cells(0.),
                    })
                    .padding(BoxDimension {
                        left: Dimension::Cells(0.75),
                        right: Dimension::Cells(0.75),
                        top: Dimension::Cells(0.),
                        bottom: Dimension::Cells(0.),
                    })
                    .border(BoxDimension::new(Dimension::Pixels(1.)))
                    .colors(ElementColors {
                        border: BorderColor::new(fg.mul_alpha(0.5)),
                        bg: bg.into(),
                        text: fg.into(),
                    })
                    .hover_colors(Some(ElementColors {
                        border: BorderColor::new(new_tab_hover.fg_color.to_linear()),
                        bg: new_tab_hover.bg_color.to_linear().into(),
                        text: new_tab_hover.fg_color.to_linear().into(),
                    }))
            }
            TabBarItem::TabSearch => {
                Element::new(font, ElementContent::Text("⌕ search".to_string()))
                    .vertical_align(VerticalAlign::Middle)
                    .item_type(UIItemType::TabBar(item.item.clone()))
                    .margin(BoxDimension {
                        left: Dimension::Cells(0.5),
                        right: Dimension::Cells(0.5),
                        top: Dimension::Cells(0.2),
                        bottom: Dimension::Cells(0.),
                    })
                    .padding(BoxDimension {
                        left: Dimension::Cells(0.5),
                        right: Dimension::Cells(0.5),
                        top: Dimension::Cells(0.),
                        bottom: Dimension::Cells(0.),
                    })
                    .border(BoxDimension::new(Dimension::Pixels(1.)))
                    .colors(ElementColors {
                        border: BorderColor::new(new_tab.fg_color.to_linear().mul_alpha(0.5)),
                        bg: new_tab.bg_color.to_linear().into(),
                        text: new_tab.fg_color.to_linear().mul_alpha(0.7).into(),
                    })
                    .hover_colors(Some(ElementColors {
                        border: BorderColor::new(new_tab_hover.fg_color.to_linear()),
                        bg: new_tab_hover.bg_color.to_linear().into(),
                        text: new_tab_hover.fg_color.to_linear().into(),
                    }))
            }
            TabBarItem::NewTabButton => Element::new(
                font,
                ElementContent::Poly {
                    line_width: metrics.underline_height.max(2),
                    poly: SizedPoly {
                        poly: PLUS_BUTTON,
                        width: Dimension::Pixels(metrics.cell_size.height as f32 / 2.),
                        height: Dimension::Pixels(metrics.cell_size.height as f32 / 2.),
                    },
                },
            )
            .vertical_align(VerticalAlign::Middle)
            .item_type(UIItemType::TabBar(item.item.clone()))
            .margin(BoxDimension {
                left: Dimension::Cells(0.5),
                right: Dimension::Cells(0.),
                top: Dimension::Cells(0.2),
                bottom: Dimension::Cells(0.),
            })
            .padding(BoxDimension {
                left: Dimension::Cells(0.5),
                right: Dimension::Cells(0.5),
                top: Dimension::Cells(0.2),
                bottom: Dimension::Cells(0.25),
            })
            .border(BoxDimension::new(Dimension::Pixels(1.)))
            .colors(ElementColors {
                border: BorderColor::default(),
                bg: new_tab.bg_color.to_linear().into(),
                text: new_tab.fg_color.to_linear().into(),
            })
            .hover_colors(Some(ElementColors {
                border: BorderColor::default(),
                bg: new_tab_hover.bg_color.to_linear().into(),
                text: new_tab_hover.fg_color.to_linear().into(),
            })),
            TabBarItem::Tab { active, .. } if active => element
                .vertical_align(tab_vertical_alignment)
                .item_type(UIItemType::TabBar(item.item.clone()))
                .margin(if is_bottom {
                    BoxDimension {
                        left: Dimension::Cells(0.),
                        right: Dimension::Cells(0.),
                        top: Dimension::Cells(0.),
                        bottom: Dimension::Cells(0.2),
                    }
                } else {
                    BoxDimension {
                        left: Dimension::Cells(0.),
                        right: Dimension::Cells(0.),
                        top: Dimension::Cells(0.2),
                        bottom: Dimension::Cells(0.),
                    }
                })
                .padding(BoxDimension {
                    left: Dimension::Cells(0.5),
                    right: Dimension::Cells(0.5),
                    top: Dimension::Cells(0.25),
                    bottom: Dimension::Cells(0.25),
                })
                .border(BoxDimension::new(Dimension::Pixels(1.)))
                .border_corners(Some(if is_bottom {
                    Corners {
                        top_left: SizedPoly::none(),
                        top_right: SizedPoly::none(),
                        bottom_left: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: BOTTOM_LEFT_ROUNDED_CORNER,
                        },
                        bottom_right: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: BOTTOM_RIGHT_ROUNDED_CORNER,
                        },
                    }
                } else {
                    Corners {
                        top_left: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: TOP_LEFT_ROUNDED_CORNER,
                        },
                        top_right: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: TOP_RIGHT_ROUNDED_CORNER,
                        },
                        bottom_left: SizedPoly::none(),
                        bottom_right: SizedPoly::none(),
                    }
                }))
                .colors(ElementColors {
                    border: BorderColor::new(
                        drag_bg(bg_color.unwrap_or_else(|| active_tab.bg_color.into())).to_linear(),
                    ),
                    bg: drag_bg(bg_color.unwrap_or_else(|| active_tab.bg_color.into()))
                        .to_linear()
                        .into(),
                    text: fg_color
                        .unwrap_or_else(|| active_tab.fg_color.into())
                        .to_linear()
                        .into(),
                }),
            TabBarItem::Tab { .. } => element
                .vertical_align(tab_vertical_alignment)
                .item_type(UIItemType::TabBar(item.item.clone()))
                .margin(if is_bottom {
                    BoxDimension {
                        left: Dimension::Cells(0.),
                        right: Dimension::Cells(0.),
                        top: Dimension::Cells(0.),
                        bottom: Dimension::Cells(0.2),
                    }
                } else {
                    BoxDimension {
                        left: Dimension::Cells(0.),
                        right: Dimension::Cells(0.),
                        top: Dimension::Cells(0.2),
                        bottom: Dimension::Cells(0.),
                    }
                })
                .padding(BoxDimension {
                    left: Dimension::Cells(0.5),
                    right: Dimension::Cells(0.5),
                    top: Dimension::Cells(0.25),
                    bottom: Dimension::Cells(0.25),
                })
                .border(BoxDimension::new(Dimension::Pixels(1.)))
                .border_corners(Some(if is_bottom {
                    Corners {
                        top_left: SizedPoly {
                            width: Dimension::Cells(0.),
                            height: Dimension::Cells(0.33),
                            poly: &[],
                        },
                        top_right: SizedPoly {
                            width: Dimension::Cells(0.),
                            height: Dimension::Cells(0.33),
                            poly: &[],
                        },
                        bottom_left: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: BOTTOM_LEFT_ROUNDED_CORNER,
                        },
                        bottom_right: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: BOTTOM_RIGHT_ROUNDED_CORNER,
                        },
                    }
                } else {
                    Corners {
                        top_left: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: TOP_LEFT_ROUNDED_CORNER,
                        },
                        top_right: SizedPoly {
                            width: Dimension::Cells(0.5),
                            height: Dimension::Cells(0.5),
                            poly: TOP_RIGHT_ROUNDED_CORNER,
                        },
                        bottom_left: SizedPoly {
                            width: Dimension::Cells(0.),
                            height: Dimension::Cells(0.33),
                            poly: &[],
                        },
                        bottom_right: SizedPoly {
                            width: Dimension::Cells(0.),
                            height: Dimension::Cells(0.33),
                            poly: &[],
                        },
                    }
                }))
                .colors({
                    let inactive_tab = colors.inactive_tab();
                    let bg = drag_bg(bg_color.unwrap_or_else(|| inactive_tab.bg_color.into()))
                        .to_linear();
                    let edge = colors.inactive_tab_edge().to_linear();
                    ElementColors {
                        border: BorderColor {
                            left: bg,
                            right: edge,
                            top: bg,
                            bottom: bg,
                        },
                        bg: bg.into(),
                        text: fg_color
                            .unwrap_or_else(|| inactive_tab.fg_color.into())
                            .to_linear()
                            .into(),
                    }
                })
                .hover_colors({
                    let inactive_tab_hover = colors.inactive_tab_hover();
                    Some(ElementColors {
                        border: BorderColor::new(
                            bg_color
                                .unwrap_or_else(|| inactive_tab_hover.bg_color.into())
                                .to_linear(),
                        ),
                        bg: bg_color
                            .unwrap_or_else(|| inactive_tab_hover.bg_color.into())
                            .to_linear()
                            .into(),
                        text: fg_color
                            .unwrap_or_else(|| inactive_tab_hover.fg_color.into())
                            .to_linear()
                            .into(),
                    })
                }),
            TabBarItem::WindowButton(button) => window_button_element(
                button,
                self.window_state.contains(window::WindowState::MAXIMIZED),
                font,
                metrics,
                &self.config,
            ),
        }
    }

    pub fn paint_fancy_tab_bar(&self) -> anyhow::Result<Vec<UIItem>> {
        let computed = self.fancy_tab_bar.as_ref().ok_or_else(|| {
            anyhow::anyhow!("paint_fancy_tab_bar called but fancy_tab_bar is None")
        })?;
        self.paint_fancy_bar(computed)
    }

    pub fn paint_fancy_sub_tab_bar(&self) -> anyhow::Result<Vec<UIItem>> {
        let computed = self.fancy_sub_tab_bar.as_ref().ok_or_else(|| {
            anyhow::anyhow!("paint_fancy_sub_tab_bar called but fancy_sub_tab_bar is None")
        })?;
        self.paint_fancy_bar(computed)
    }

    fn paint_fancy_bar(&self, computed: &ComputedElement) -> anyhow::Result<Vec<UIItem>> {
        let ui_items = computed.ui_items();
        let gl_state = self.render_state.as_ref().unwrap();
        self.render_element(computed, gl_state, None)?;
        Ok(ui_items)
    }
}

/// Which horizontal bar `build_horizontal_fancy_tab_bar` lays out.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum BarRow {
    /// The tab bar itself, at the Top or Bottom.
    Main,
    /// The child-tab row beside a vertical bar.
    Sub,
}

fn make_x_button(
    font: &Rc<LoadedFont>,
    metrics: &RenderMetrics,
    colors: &TabBarColors,
    tab_idx: usize,
    active: bool,
) -> Element {
    Element::new(
        font,
        ElementContent::Poly {
            line_width: metrics.underline_height.max(2),
            poly: SizedPoly {
                poly: X_BUTTON,
                width: Dimension::Pixels(metrics.cell_size.height as f32 / 2.),
                height: Dimension::Pixels(metrics.cell_size.height as f32 / 2.),
            },
        },
    )
    // Ensure that we draw our background over the
    // top of the rest of the tab contents
    .zindex(1)
    .vertical_align(VerticalAlign::Middle)
    .float(Float::Right)
    .item_type(UIItemType::CloseTab(tab_idx))
    .hover_colors({
        let inactive_tab_hover = colors.inactive_tab_hover();
        let active_tab = colors.active_tab();

        Some(ElementColors {
            border: BorderColor::default(),
            bg: (if active {
                inactive_tab_hover.bg_color
            } else {
                active_tab.bg_color
            })
            .to_linear()
            .into(),
            text: (if active {
                inactive_tab_hover.fg_color
            } else {
                active_tab.fg_color
            })
            .to_linear()
            .into(),
        })
    })
    .padding(BoxDimension {
        left: Dimension::Cells(0.25),
        right: Dimension::Cells(0.25),
        top: Dimension::Cells(0.25),
        bottom: Dimension::Cells(0.25),
    })
    .margin(BoxDimension {
        left: Dimension::Cells(0.5),
        right: Dimension::Cells(0.),
        top: Dimension::Cells(0.),
        bottom: Dimension::Cells(0.),
    })
}
