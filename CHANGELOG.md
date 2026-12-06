# Change Log

All notable changes to the "hoi4modutilities" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

### Added
* Support current allied-country, scientist, purchase-contract, collection and special-project scopes, preserving the previous purchase-contract spellings as aliases.
* Persist the GUI name index and share nested-window lookup between Focus inlays and Decision previews, including referenced GUI and GFX files.
* Search event option identifiers and translated labels, and restore open event details after preview updates and reloads.
* Add optional shape-fitted World Map country names, rotated/curved labels, bitmap map fonts and export support, adapted from upstream PR #147 by 1985312383. Country-name resolution follows selected bookmark conditions, politics, cosmetic tags and subject relationships.

### Changed
* Skip vanilla files by default in document, range, on-type, and workspace formatting and in lint Quick Fixes and `Source: Fix All` edits: files under `hoi4ModUtilities.installPath`, including DLC folders, and vanilla-derived folders (`interface`, `gfx`, `common/names`, `common/occupation_laws`, `common/special_projects`, `common/technologies`, `common/units` except division and ship name lists, and `history/states`), following the Kaiserreich formatter skip list. Lint warnings are still shown. Turn off `hoi4ModUtilities.skipVanillaFiles` to format and fix them; `hoi4ModUtilities.formatter.ignoreFiles` patterns apply to formatting independently.

* Update Focus Tree Preview in place: edits, drags, links, and asset loading now change only the affected focus cards and connections instead of rebuilding the tree, and typing above a focus no longer re-renders it. Updates while editing large trees are sent as small deltas, and hovering, selecting, and filtering restyle only the focuses involved.
* Parse HOI4 scripts about twice as fast in previews, indexes, and formatting.
* Hydrate on-screen Focus Tree icons, card templates, and inlays before nearby or newly selected content; scrolling, zooming, and condition/branch reveals request newly needed assets while retaining the full catalog.
* Reduce Windows Focus Tree loading and editing delays by yielding render and loader progress batches with `setImmediate` instead of zero-delay timers.
* Prioritize interactive preview reads over background index reads in a shared bounded pool, while preserving coalescing, file precedence, unsaved content, and background progress.
* Extract shared-focus IDs and GFX sprite names with a lightweight Rust/WASM scanner; keep the original parser for unsupported syntax and resolve ready workspace hits without waiting for global indexes.
* Serialize Focus Tree root/dependency refreshes, retain only the latest pending update, and remove the extra Undo/Redo debounce.
* Publish in-memory indexes before best-effort disk persistence; move cache JSON, UTF-8 and checksums into a bounded worker, validate decoded snapshot shapes, and rebuild old cache files in the new format.
* Send versioned Focus Tree style deltas instead of repeated full CSS, resynchronise mismatched bases, and compact superseded rules without dropping loaded scenes or raw style content.
* Crop and PNG-encode only requested sprite frames, retaining encoded frames without keeping decoded atlas scratch indefinitely.
* Propagate World Map cancellation through shared-loader consumer leases and compute jobs; cooperatively yield TypeScript fallback, zone and region processing.
* Remove machine-local automation, private Office outputs and copied real-mod focus files from public tracking; use project-authored fixtures for desktop/schema tests, parameterize legacy utility paths, and keep profiling sessions private.

### Fixed
* Read canonical GUI `positionType` focus spacing, including referenced GUI files, while retaining the existing direct-block syntax.
* Load explicitly declared `#!focus_inlay_window` dependencies outside the standard inlay folder and track them for refresh.
* Navigate inlay windows to the selected tree's source reference, retaining definition navigation for scripted images and buttons.
* Close file previews when their last source text tab closes, retaining previews while the same file remains open in another tab group.
* Read unsaved GUI and other text documents from selected and dependency mod roots outside the workspace.
* Stop Focus Tree Preview stylesheets from growing with every edit, and keep search-filter dimming after hovering a focus.
* Keep the latest requested Focus Tree selected when asynchronous scene loading finishes, and require real on-screen icons before reporting assets ready.
* Preserve loaded shared-icon styles when merging a newly selected Focus Tree, so an off-screen placeholder cannot erase an already hydrated icon on cached revisits.
* Restore hidden allow-branch selections in Focus Tree Preview when conditions are disabled.
* Refresh dependent previews after workspace localisation commits, and reject stale per-file parses during the existing typing debounce window.
* Publish generation-tagged World Map collection diffs atomically on matching completion; ignore stale or repeated completion without mutating already published maps.
* Include late-mounted Focus Tree cards in Enter/Shift+Enter search traversal, mounting the target before scrolling and preserving Alt+Enter source navigation.
* Make shared dropdown options keyboard-accessible without nested checkbox Tab stops, name each focus completion checkbox, and isolate covered content while warnings are open, including focus restoration on Escape or automatic close.
* Format blocks that start with content on the opening-brace line and close on a later line: a lone entry closes back into an inline block, such as `traits = { AFR_red_queen_trait }`, and other content moves to its own line. Wrapped lists that close right after their last entry keep their layout.
* Stop classifying non-script `.txt` files in a Steam game folder (`steamapps/common/<game>`) as HOI4 scripts.

## [1.0.1] - 2026-12-06

### Added
* Show enclosing control blocks, weights and combined delays on event calls, and sum mean-time-to-happen units.
* Show target conditions on decision cards and inherited availability on MIO traits.
* Restore World Map display preferences when opening a new panel in the same workspace.

### Fixed
* Resolve decision icons from indexed sprites and explicit GFX files, and use the game's fallback artwork for missing decision and idea pictures.
* Bind GUI navigation and visibility controls to the defining window in imported hierarchies.
* Scroll overflowing preview panels with the mouse wheel while preserving modifier zoom.
* Report missing Focus Tree inlay IDs, positions and override guards at their source locations.
* Decode padded DDS rows and select a consistent layout across mip levels and texture arrays.
* Discover integrated and loose DLC content after cache refreshes and respect mod replacement paths.
* Redraw stationary World Map labels after language display changes and include distinct file paths in map warnings.

## [1.0.0] - 2026/09/19

### Added
* Port upstream v0.14.1-v0.17.2 preview features, including progress-bar sprites, fullscreen/common GUI controls, manual preview refresh, and Focus Tree search filters.
* Add World Map country view, localised labels, state-category colors, province warnings, scaled export, demilitarized-zone display, province-definition navigation, and state/strategic-region editing.

### Changed
* Preserve source order when projecting nested scripted effects.
* Show the selected Hearts of Iron IV installation path after it changes.

## [0.14.0] - 2026/07/14

### Added
* Add bookmark/scenario and condition selection to World Map Preview for owner, controller, and core history.
* Add owner and controller country color sets to World Map Preview.
* Add condition selection, zooming, and `force_use_small_tech_layout` support to Technology Tree Preview.
* Add conditional-map, alternate, and overlay artwork support to Focus Tree Preview.
* Add ID/name label toggles to Focus Tree and Technology Tree previews.

### Changed
* Expose supported feature flags as selectable values in VS Code settings while retaining the fork-specific `technologyShowId` option.
* Resolve preview files in workspace or selected-mod-root, DLC, then base-game order.
* Use right-button preview panning by default, with `!rightButtonDrag` available for the previous left-button behavior.
* Keep partial parser results for files with a redundant closing brace or an unfinished block at EOF.

### Fixed
* Ignore stale Focus Tree drag edits after the source document changes and refresh from the latest document instead.

## [0.13.7] - 2026/04/30

### Added
* Add a native HOI4 document formatter for supported script, GUI, and GFX files, including full-document, range, and on-type indentation support.
* Add local performance tracing for preview orchestration, file loading, index builds, image/GFX caches, and Focus Tree debug state.
* Add live Focus Tree refresh coverage for dependency files from the workspace and selected mod root, including focus, localisation, GFX, GUI, image, and `.mod` changes.

### Changed
* Make Focus Tree first paint more responsive by posting a deferred structural snapshot first, delaying full hydration, coalescing dependency refresh bursts, and cancelling stale refresh work earlier.
* Reduce Focus Tree hydration pressure by coalescing in-flight file loads, throttling index reads, capping global file-read concurrency, lazily scanning interface GFX fallback files, and bounding focus-icon fallback scans.
* Improve HOI4 parser compatibility for signed and trailing-dot numbers, dotted date-like symbols, longest-match comparison operators, permissive bare symbols, and anonymous block lists.
* Resolve Focus Tree localisation from ready index data without blocking preview rendering on a full localisation index build.

### Fixed
* Fix Focus Tree `shared_focus` import resolution so only actual shared or joint focuses are imported, and local focuses are not overwritten by imported ID conflicts.
* Load localisation files from the selected `.mod` or `descriptor.mod` content root, and accept filenames such as `MEO - New Soul l_korean.yml`.
* Reuse resolved focus icon GFX mappings, ignore placeholder icon names, include resolved texture dependencies, and refresh previews when dependent asset files change.
* Fix stale Focus Tree navigation and warning zoom behavior after document edits.
* Keep temporary Focus Tree parse errors while typing inside the preview trace instead of surfacing unhandled refresh failures.
* Restrict `Preview HOI4 File` visibility and command execution to resolved previewable file resources.
* Replace mod-derived webview option and warning HTML injection paths with DOM/text-based rendering.

## [0.13.6] - 2026/04/13

### Changed
* Refactor preview, index, editor, and custom-editor registration around feature-owned catalog modules, keeping contribution ordering stable while making extension wiring easier to evolve.
* Split TypeScript project configuration into extension-host, webview, and test roles, and refresh local build/watch tasks to match the new workflow.
* Regroup command-palette exposure around preview, tools, setup, and development flows, and document the current extension architecture under `docs/architecture/overview.md`.

### Fixed
* Move feature-flag and configuration reads out of module import time, split `PreviewManager` context/session responsibilities into smaller services, and remove redundant custom-editor activation entries now covered by modern VS Code activation.
* Always resolve imported `focus_tree.shared_focus` data regardless of the condition-in-focus feature flag, fixing shared or joint focus schema and lint coverage.
* Harden focustree schema/lint unit tests so full-suite execution no longer depends on module-cache or VS Code mock load order.

## [0.13.5] - 2026/04/06

### Changed
* Unify Focus Tree preview startup and refresh around a single shell bootstrap plus snapshot-update protocol, removing the old small-file inline render heuristic and the separate `mode=full|patch` message split.
* Refactor Focus Tree host/webview updates to use explicit changed-slot metadata with snapshot versions, reducing duplicated refresh logic and keeping selection state stable across tree-list updates.

### Fixed
* Narrow incremental Focus Tree DOM work to changed nodes only while preserving targeted selector and warnings refreshes, and add host/webview timing logs that separate load, diff, render, apply, rebuild, and rebind phases.

## [0.13.4] - 2026/04/04

### Fixed
* Cache Focus Preview inlay-window, scripted GUI, and interface GFX fallback discovery so repeated preview loads no longer rescan and reparse those folders on every render.
* Rebuild shared-focus lookup around a reverse `focus id -> file` index, reducing imported shared-focus resolution from repeated linear scans to direct lookups on large mods.
* Reuse the cached interface GFX fallback map for focus-icon resolution so missing indexed icons stop triggering a fresh `interface/*.gfx` parse pass for each preview load.
* Replace ambiguous preview-type detection with bounded text sampling plus unchanged-document provider caching, reducing active-editor and visibility update cost on large `.txt` files.
* Prewarm eligible shared-focus, GFX, and localisation indexes shortly after activation so the first preview open is less likely to pay the full lazy index build cost on the foreground path.
* Skip the expensive localisation-highlighting full-text parse and decoration application path for HOI4 localisation files that currently contain no highlightable inline tokens.
* Add a budgeted world-map incremental diff path that bails out to a summary refresh sooner when large edits would otherwise spend too long in deep object comparison.

## [0.13.3] - 2026/04/04

### Added
* Add a native VS Code RGB color picker for `common/countries/colors.txt`, `common/countries/color.txt`, `common/countries/cosmetic.txt`, and `common/ideologies/*.txt`, so definition color values can be chosen directly from the editor instead of typed by hand.
* Add focused prerequisite and mutually exclusive relation visualization to Focus Preview, with hover or selection emphasis and node-adjacent summaries for large trees.
* Add a fixed Focus Preview minimap for large trees, including viewport tracking, click or drag jump navigation, search-result dots, and quick jumps to the selected or continuous focus area.
* Add `Edit`-mode dragging for the `Continuous focuses` helper so `continuous_focus_position` can be moved directly from the Focus Preview and written back into the current `focus_tree`.
* Add structural Focus Preview linting for asymmetric `mutually_exclusive`, `relative_position_id` without matching prerequisites, missing relation targets, and candidate unreachable focuses, surfaced through node badges and the existing warnings panel.

### Fixed
* Tighten RGB picker range discovery to parsed HOI4 `color` and `color_ui` nodes, preventing the editor from showing color-picker decorations on stray color-like text in supported definition files.

## [0.13.2] - 2026/04/04

### Added
* Add edit-mode focus linking: double-click an existing focus to start a parent link line, then click another focus to write the child focus's `prerequisite` and `relative_position_id` back into the current document.
* Add an edit-mode focus context menu so right-clicking an editable focus can delete it directly from the preview.

### Fixed
* Snap blank-space create coordinates to the grid cell that contains the click, preventing focus templates from appearing one column or row to the side when clicking near slot edges.
* Preserve a child's rendered position when applying a new focus link by recalculating and saving local `x` and `y` together with the new `relative_position_id`.
* Align the focus preview toolbar's `Edit` button and `Search` controls on the same centered row instead of leaving them on slightly mismatched baselines.
* Reorder the focus preview toolbar so the main controls now read `Focus tree`, `Edit`, `Search`, `Conditions`, and `Inlay window` from left to right while keeping them aligned.
* Replace the native `Inlay window` selector with the same dropdown styling used by `Conditions`, remove the separate `Inlay conditions` control, and make inlay-window visibility follow the main condition selection.
* Split the crowded focus preview toolbar into two explicit rows and move the canvas offset down with it so the controls stay aligned instead of fighting for one compressed line.
* Keep the `Conditions` label inline with its dropdown by preserving flex layout during toolbar visibility updates, and place the `Edit` button inside the same grouped rhythm as the other controls.
* Leave extra blank canvas below the lowest rendered focus so edit-mode double-click creation can continue downward even when the current tree already reaches the bottom of the viewport.
* Add a blank-canvas pan fallback in the focus preview so dragging empty space still scrolls reliably even when the visible canvas sits above the generic `#dragger` overlay.
* Remove local `prerequisite` and `relative_position_id` references automatically when deleting a focus from the preview, so linked child focuses do not keep stale dependencies on the deleted node.
* Reuse the same preview-pan session for blank-canvas fallback drags as the original `#dragger` path, restoring smoother empty-space panning while keeping the missed-drag fix.
* Restyle the focus preview `Edit` toggle as an icon button and anchor it immediately to the right of the `Search` box on the first toolbar row.

## [0.13.1] - 2026/04/03

### Added
* Reintroduce a minimal Focus Preview `Edit` toggle that lets you drag focuses defined in the current file and saves their `x`/`y` positions on mouseup.

### Changed
* Keep drag editing local to current-file `focus`, `shared_focus`, and `joint_focus` entries while leaving imported dependency focuses read-only in the preview.
* Derive saved local `x`/`y` values from the rendered drop position so `relative_position_id` and active focus `offset` rules stay intact.

## [0.13.0] - 2026/04/01

### Added
* Add fixture-backed parser, dependency-header, and extension smoke coverage with the current VS Code test runner.
* Add regression coverage for newer HOI4 scoped variable syntax such as array references, scoped variables, and attached values.
* Add focus tree preview support for focus inlay windows, including scripted GUI resolution and preview toggles.
* Add localisation editor highlighting for HOI4 color codes, text icons, localisation references, and scripted localisation tokens inside `.yml` strings.

### Changed
* Modernize the development toolchain around local `npm ci`, TypeScript 6, esbuild-based desktop VS Code bundling, and desktop-only release packaging.
* Limit webview resource roots to extension static assets and remove obsolete web-extension runtime branches.
* Complete `joint_focus` preview handling so joint focus files render as their own tree and linked national focus trees can surface them consistently.
* Activate on plaintext and YAML documents so localisation highlighting is available when opening HOI4 localisation files directly.
* Rename the packaged extension identity from `chaofan.hoi4modutilities` to `server.hoi4modutilities` so this fork can be installed independently from upstream.

### Fixed
* Accept quoted `.mod` file paths copied from Explorer or terminal output when resolving the working mod descriptor.

## [0.12.2] - 2024/12/07

### Fixed
* Allow `|` in symbol type (to support the case `localization_key = building_state_modifier|dam`) (#105) (Contributor: [IShiraiKurokoI(Shirai_Kuroko)](https://github.com/IShiraiKurokoI)).

## [0.12.1] - 2024/09/11

### Added
* Add shared focus dependency parsing for focus preview (#97) (Contributor: [IShiraiKurokoI(Shirai_Kuroko)](https://github.com/IShiraiKurokoI)).
* Add support for `remove_trait` in MIO preview (#96).

## [0.12.0] - 2024/09/03

### Added
* Reading text from localisation files and show them in previews (Contributor: [IShiraiKurokoI(Shirai_Kuroko)](https://github.com/IShiraiKurokoI)).

## [0.11.2] - 2023/12/06

### Added
* Updated Korean translation (Contributor: [gyhs(NIKA)](https://github.com/gyhs)).

### Fixed
* Fix a bug that some conditions are treated as scope.

## [0.11.1] - 2023/11/17

### Fixed
* Preview world map will stuck if resource icons are not available.

## [0.11.0] - 2023/11/17

### Added
* Preview map shows X and Z from HOI4 coordinate system.
* Show resources of each state on previewed map.
* Show river on previewed map.

### Fixed
* Remove supply value if supply area is not enabled.

## [0.10.0] - 2023/11/07

### Added
* Military industrial organization preview.

### Changed
* GFX index now searches `.gfx` recursively in `interface` folder.
* Icons and buttons in preview GUI uses the first frame if the frame specified is not found.

## [0.9.1] - 2023/10/30

### Fixed
* Korean localization.

## [0.9.0] - 2023/10/29

### Added
* GUI preview.
* Language settings for event localization.

### Fixed
* Warning message of "Terrain "ocean" is not defined".
* In some cases the tech tree item in preview may be missing.

## [0.8.0] - 2023/10/25

### Added
* Support joint_focus.
* Support focus icon with condition.

### Changed
* Move `has_completed_focus` condition from dropdown to left-top corner of focus icon.

### Fixed
* Cannot scroll dropdown via mouse wheel in preview UI.

## [0.7.4] - 2023/09/20

### Added
* GFX index (under feature flag).
* Updated Korean translation (Contributor: [gyhs(NIKA)](https://github.com/gyhs)).

### Fixed
* NSB tank tech tree (NSB_armor.txt) doesn't preview (#71).

## [0.7.3] - 2023/07/04

### Fixed
* A bug that focus condition doesn't work correctly.

## [0.7.1] - 2023/07/03

### Fixed
* Add more support to `.dds` format.
* A bug that focus condition doesn't work correctly for those who have two optional prerequisites.

## [0.7.0] - 2023/05/13

### Added
* Support web based vscode.
  * Known issues:
    * `.zip` based DLCs can't be loaded.
    * HOI4 install path must be set every time you open it.
* Add command "Select HOI4 Install Path" to set HOI4 install path

### Fixed
* Latin extension characters is not supported in HOI format symbols.
* A potential issue that some images can't be load.

## [0.6.2] - 2023/05/09

### Fixed
* Unable to load extension in older vscode versions.

## [0.6.1] - 2023/05/07

### Fixed
* Update the way to read DLC content.
* Fix doctrine tree preview.
* Keep focus tree condition after focus file change.
* Allow prefix spaces in railways.txt.

## [0.5.2] - 2021/12/20

### Added
* Russian translation (Contributor: [Ivan-Corporation(Koma Human)](https://github.com/Ivan-Corporation)).

## [0.5.1] - 2021/12/15

### Fixed
* Support negative value of country colour.

## [0.5.0] - 2021/12/13

### Added
* Preview new supply system based on railway.
* New setting `hoi4ModUtilities.enableSupplyArea` to switch to old version development.

## [0.4.8] - 2021/10/15

### Fixed
* Remove context menu from preview panels.

## [0.4.7] - 2021/10/09

### Fixed
* `meta_effect` can't be parsed.

## [0.4.6] - 2021/05/22

### Added
* Support preview of `frameanimatedspritetype` and `textspritetype`.
* Support trusted workspaces feature in VSCode.

## [0.4.5] - 2020/12/08

### Changed
* Items in world map preview can be opened by double click instead of clicking button on toolbar.

### Fixed
* Show error message when size of map image is not multiply of 256.

## [0.4.4] - 2020/11/11

### Added
* `Display` option in world map preview, which can show or hide map components.
* `Export as image` button to export whole world map to an image.

### Fixed
* An issue that not all terrain definitions are read.
* An issue that connection between provinces are not visible when one of the province is out of view.

## [0.4.3] - 2020/10/07

### Added
* Show event picture in event tree.
* Partially supported Korean translation (Contributor: [gyhs(NIKA)](https://github.com/gyhs)).

### Fixed
* An issue that preview window closes even when text editor exists.

## [0.4.2] - 2020/08/23

### Added
* Focus tree preview supports multiple trees in one file now.

### Changed
* Changed preview `.tga` editor name.
* This extension will automatically activate when there're previewable files in workspace.

### Fixed
* Improve performace of edge rendering in world map preview.

## [0.4.1] - 2020/08/11

### Added
* Support `.tga` format image in all previews.

### Changed
* Event preview will show delay time of each event if not happen immediately.

### Fixed
* Preview doesn't properly update when document has circular dependencies.

## [0.4.0] - 2020/07/29

### Added
* Event tree preview
  * Show relationship of events.
  * Easily navigate from preview to event definition.
  * Resolve and show event target scope and other informations.
  * Localization support.
  * Zoom event tree using wheel.
* Command
  * `HOI4 Mod Utilities: Scan References` to automatically discover references of current script.

## [0.3.7] - 2020/07/25

### Fixed
* Add check before all usage of fsPath to make sure error message popup.
* An issue that D01 not treated as country scope.
* An issue that `dynamic_tags` is treated as a country in country tags files.
* An issue that world map still loading even preview page closed.

## [0.3.6] - 2020/07/17

### Changed
* Add telemetry to record usage and exceptions to provide better experience. It can be disabled with VSCode telemetry settings.

### Fixed
* Localization now can fallback to lang code when country code not present. For example, `en-us` will fallback to `en`.

## [0.3.5] - 2020/07/11

### Changed
* Update parser.
  * Strings without quote will be treated as string now.
  * Variables can be parsed now. The default value will be used.
* Focus tree preview will show warnings for invalid code.

### Fixed
* An issue that preview button shows incorrect type of preview.
* An issue that in some case focus tree preview shows nothing.

## [0.3.4] - 2020/06/23

### Added
* Focus tree
  * Focus can reference shared focuses now.

### Changed
* Focus tree
  * Change allow branches to condition, offset will also be calculated. This can be disabled by specifying feature flag `!useConditionInFocus`.

### Fixed
* Position of continuous focuses.
* Position of focus icons and titles in focus tree.
* An issue that preview will refresh twice.

## [0.3.3] - 2020/06/21

### Added
* Focus tree
  * Zoom focus tree using wheel.
  * Search item in focus tree by ID.

### Changed
* Change allow branches from checkboxes to multi-selection combobox.

### Fixed
* Update missing Chinese localization.

## [0.3.2] - 2020/06/06

### Added
* View mode `warnings` in world map.
* Warning filter in world map.

### Changed
* Align style of checkbox and combobox with VSCode.
* Click item in GFX file preview will navigate to name of sprite instead of type.
* Placeholder of search box in world map.

### Fixed
* Performance issue when opening world map preview.

## [0.3.1] - 2020/05/28

### Added
* World map preview
  * New view modes: strategic region and supply area.
  * New color sets: supply value.

### Changed
* Refine map loading and auto reload.
* Changed scale level to show edges and labels for different view modes.

### Fixed
* Fixed bug that can't copy file if parent folder not exist.
* Fixed bug that sometimes world map not properly reloaded.

## [0.3.0] - 2020/05/24

### Added
* Command
  * `HOI4 Mod Utilities: Preview World Map` to open world map preview window.
* World map preview
  * Possible view modes: province and state.
  * Copy (if not in mod) and open state file from world map.
  * Show warnings and informations about provinces and states.
  * Various of color sets.
  * Search province or state by ID.
  * Auto reload world map when related file updates.
  * Force reload world map from tool bar.

### Changed
* Update UI in preview page to match VSCode style.

### Fixed
* Fixed parsing rules of HOI4 file parser.

## [0.2.1] - 2020/05/02

### Added
* Reads `replace_path` of `.mod` file.
  * New setting `hoi4ModUtilities.modFile` to set working mod definition.
  * Read `replace_path` from working mod when loading files.
  * Show and change selected mod file from status bar.
* Focus tree preview
  * Show continuous focuses zone in focus tree preview.
* Add ability to reference more `.gfx` file in previewed file (focus tree, technology tree, gui, etc.).

### Changed
* Refine error message generated by HOI file parser.
* Added "Loading..." text to focus tree preview.
* Support more dds format so that they can be shown now.
* Changed icon of preview window.

### Fixed
* Fixed bug that sometimes icon in technology view not shown.
* Update strings in Chinese simplified localization.

## [0.2.0] - 2020/04/25

### Added
* Technology tree preview
  * Render technology tree as GUI defined in `interface\countrytechtreeview.gui` (icons, texts defined in this file will also be rendered).
  * Navigate to related technology tag by clicking technology or subtechnology.
  * Auto update preview when technology file changed.
  * Switch technology folder if a technology tree contains technology from different folder.
  * Can be dragged to scroll.
* GFX file preview
  * Support `corneredTileSpriteType` tags.

### Changed
* GFX file preview
  * Show image size on tooltip.
* Focus tree preview
  * Can be dragged to scroll.

### Fixed
* Fix 1 pixel offset of read `.dds` file.

## [0.1.1] - 2020/04/19

### Fixed
* Fix bug that the tokenizer will read `={` as one token.

## [0.1.0] - 2020/04/18

### Added
* Focus tree preview
  * Render focus tree as graph.
  * Navigate to `focus` tag in document by clicking a focus in graph.
  * Show/hide focus branches (available for focuses has `allow_branch` tag).
  * Auto update preview when document updates.
  * Preview focus tree file that contains `shared_focus` tree.
* GFX file preview
  * Preview all `spritetype` tags in `.gfx` files.
  * Filter sprites by name.
  * Navigate to `spritetype` tag in document by clicking a sprite in list.
* DDS preview
  * Supports RGB and RGBA format.
