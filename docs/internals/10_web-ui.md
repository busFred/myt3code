# Web UI

## Primitives

Controls come from [`components/ui`](../../apps/web/src/components/ui), and those exports own
their look. Pick a `variant` or `size`; do not restyle one with `className`. If none fits and the
look is a generic concept, add a variant to the component; a look that belongs to one feature stays
in that feature's own component, not in `components/ui`. Layout classes (width, flex, margin,
position) belong on the parent. `shadcn/no-restyle` fails lint on violations.

Don't style a raw `<button>`, `<input>`, `<select>`, or `<textarea>` to look like a control a
primitive provides. Raw elements are right when the element isn't that control: semantic rows, tabs,
resize handles, swatches, editor surfaces, anything whose behavior or geometry differs by design.

## Styles

Style with Tailwind classes in the component that renders the element.

- Global CSS, in [`index.css`](../../apps/web/src/index.css) or any other stylesheet, is only for
  what classes on the owning component can't express: generated Markdown or imperative DOM, custom
  elements and shadow roots, animations, runtime theme variables, and browser or Electron
  integration.
- No `style={{ ... }}` or inline `<style>` for static values a class covers. Values computed at
  runtime are fine.
- Theme-only rules use `@variant dark` and `@variant light`, not `.dark` selectors.

## Text direction

Names, titles and comments can be right to left in any interface language. `truncate`,
`line-clamp-*`, tooltips, `Input` and `Textarea` already follow the first letter of their text, so a
call site is readable without a `dir`. Code and monospace text stay left to right.

- Set `dir="ltr"` on a path, file name, command or branch that is not monospace, in a field (a
  search over them too) or cut off on screen. Otherwise a right-to-left folder name moves the file
  name in front of it.
- Set `dir="auto"` on cut-off text that people or agents write. The default is only a fallback
  there: on right-to-left text Safari draws its ellipsis over the first letters. A file name alone in
  a narrow spot, such as a tab, also uses `auto`, or its first word is what gets cut. A wrapped
  tooltip has no ellipsis and needs nothing, nor do `Input` and `Textarea`.

Set `dir={textDirection(text)}` where the first letter is a poor guide or the default does not reach:

- Thread, issue and pull request titles, which often open with an English term. `textDirection` goes
  by most of the words.
- A name inside a longer line, as in "project · machine". Wrap it in `<bdi>` so it cannot reorder
  the text around it.
- Prose that wraps without a clamp.

A `dir` on the element or an ancestor below `<body>` turns the default off; `Input`, `Textarea` and
`TooltipPopup` only look at their own. A field's own side padding flips with its text, so space
reserved for an icon beside it uses `pl`/`pr`, not `ps`/`pe`.

## Composition

The composer banners are the reference.

- [`ComposerBanner.tsx`](../../apps/web/src/components/chat/ComposerBanner.tsx) exports one object
  of small slots. Slots own their classes, take `className`, and spread the rest of their props,
  merging classes with `cn`. Variants and density are props on `Root`. A slot that needs a control
  renders `Button`.
- [`ComposerBannerStack.tsx`](../../apps/web/src/components/chat/ComposerBannerStack.tsx) composes
  the slots and owns only stack behavior: priority, expand and collapse, dismiss transitions.

Build new UI the same way. Compose or extend a component instead of copying its markup and classes.
When a call site repeats a treatment another one already uses, make it a variant or a slot on the
shared component. A new composer banner or notice uses the `ComposerBanner` slots.

## Handlers in large components

V8 gives every closure created in one render a single shared scope. A memoized handler keeps
the scope of the render that created it, and that scope holds the other memoized values of that
render. When handlers in one component change at different times, each keeps an older scope that
holds older handlers, and old renders, with their server config and thread data, stay in memory
for as long as the component is mounted. React Compiler's memoized closures do the same.

In large, long-lived components such as `ChatView` and `ChatComposer`, write handlers as plain
functions and wrap them with [`useStableCallback`](../../apps/web/src/hooks/useStableCallback.ts)
only where they leave the component: props, hook dependency arrays, and effect or memo bodies.
Calls inside the component keep the plain function, so work that resumes after an `await` still
acts on the render it started in. A function that a child calls during render, or after an
`await`, comes from a module-level factory memoized on its inputs, so its closure keeps only
those inputs.

## Timeline columns

With several message columns, the timeline is still one list with one scroll position, in the last
column. The columns before it draw the rows above that list's viewport and derive their place from
it, so follow, find, position restore and the minimap know only the list.
[`timelineColumnLayout.ts`](../../apps/web/src/components/chat/timelineColumnLayout.ts) decides where
each column starts and ends, without the DOM:

- A block that can't be read in two parts (`data-timeline-whole`, pictures, videos, frames) goes whole
  to the column with its larger part. That works because `--timeline-block-max-height` keeps it to half
  a column: the gap it leaves is then a quarter at most. A new kind of block needs both.
- The list's content is then drawn off its scroll position by a `translate`. Code that measures rows
  sees what is drawn; code that computes a scroll position from that has to add the shift.
- At the thread's start the scroll position stops where the first message is at the top of the first
  column. A jump may ask for less; the content is drawn there, and the position follows at rest.

A row that crosses a seam is mounted twice, which puts these rules on row components:

- State that changes what a row shows, such as an open section, uses
  [`useTimelineRowState`](../../apps/web/src/components/chat/timelineRowState.ts) instead of
  `useState`, or the two copies differ and the text no longer lines up at the seam.
- A row that acts when it mounts checks `leadingColumn` in its row context, or it acts twice.
- Both copies must have one height, also while a picture is still loading.
- A page or an app runs once, in an element that moves between the copies
  ([`timelineMovables.tsx`](../../apps/web/src/components/chat/timelineMovables.tsx)) with `moveBefore`,
  the only way to move a frame without starting it again. Firefox and Safari may lack it.

A picture that people can enlarge takes `hoverPreviewProps`
([`hoverPreview.ts`](../../apps/web/src/components/media/hoverPreview.ts)); a click on the larger one is
passed on to that element, so it must be the one that opens the viewer.

## Tool tabs in the VS Code-like layout

The right panel's tools are tabs in chat groups there. A tool tab in the pane layout only points at a
surface by thread and id. `rightPanelStore` owns the surface: opening, deduplicating, reconciling and
closing it go through that store, in either layout.

[`toolTabBridge.ts`](../../apps/web/src/toolTabBridge.ts) is the only writer between the two. It
turns store changes into tabs, and writes the tabs on screen back as each thread's `isOpen` and
`activeSurfaceId`, so code that reads those still works. The traps:

- Opening a tool from new code means calling `rightPanelStore`. Adding a tab to the layout yourself
  gives a tab without a surface.
- `isOpen` is an answer here, not a request. Setting it by hand is undone by the next write-back.
- Close from code with `closePaneTabByUser`, and move focus with `showPaneTab` or `focusPane`.
  Changing the layout alone skips the close confirmations or leaves the URL on another thread.
- Several pages can be visible at once. Only the focused one may answer window-wide actions.
- A desktop page is drawn in a fixed layer outside its group, so hit tests, presses and moves do not
  reach the group by themselves.
- Each surface follows into the window that has its tab, so a panel change is applied once per
  window, and each window takes only the surfaces that are its own. Pages belong to the main window.

## Corners

Every box in the VS Code-like layout is a rectangle: `--roundness` in `index.css` is 0 there and 1
elsewhere, and all radius tokens multiply it in.

- Use the tokens (`rounded-md`, `rounded-icon`, `rounded-pill`). In plain CSS, multiply a length by `var(--roundness)`.
- `rounded-full` on an element is a pill or a bar and gets square, unless the element has a `size-*` class and is no
  button. Write `rounded-circle` for a circle that rule does not see, such as the send button.

## Theme colors of tabs

A VS Code theme's tab and title bar colors are in `workbench` of a theme, not in its color roles:
an older version refuses a whole theme over one role it does not know. `index.css` uses them only
under `[data-workbench-colors]`, so other themes keep their look.

## Windows in the VS Code-like layout

[`chatPaneStore`](../../apps/web/src/chatPaneStore.ts) holds every window's groups, and a tab is in
one of them. [`paneWindows.ts`](../../apps/web/src/paneWindows.ts) opens and closes native windows to
match the store, so to open a window, change the store. The native window is a pop-out as described
below. The traps:

- The main window and the ones dragged out of it are one space, and so are a workspace's windows
  (`paneWindowSpace`). A chat has at most one tab in a space, so the same chat can be on screen in
  several windows. A tool has one tab at all. "The window of this thread" therefore has no answer
  without asking from where: `findPaneTabWindow` takes the window that asks, and
  `threadPopoutWindow` prefers the window in use, then the main one.
- What a chat owns once stays once. Its draft, sends and queue are shared by thread. The terminal
  drawer and a tool's app run in one window (`onePlace.ts`), as two would answer the shell or call
  the tool twice. What is typed in one window must not open menus in the other: check `workingWindow()`.
- Every mounted chat of a thread runs its effects. One that writes to the server, speaks, opens
  something or shows a dialog must do so in one window: ask `isActingChat` (`threadToolHost.ts`).
- A workspace's own window has a session list and stays without tabs. Closing it keeps its tabs in
  `closedWorkspaces`; they never go to the main window. Workspace windows are saved apart from
  `windows`, so an older version reads past them.
- What a workspace holds goes by `workspaceMembership`, not by a project's key: `matchProjectsByName` also
  joins a copy without a repository, such as one whose folder is gone, by its name. The session list
  groups by the same rule, but leaves apart what the user separated. Entries keep their old form, which older versions read.
- The tabs of the groups at the top edge are drawn into the title bar
  ([`ChatPaneTitleBar.tsx`](../../apps/web/src/components/ChatPaneTitleBar.tsx)), so they are not
  inside their `[data-chat-pane]`: find them by `[data-chat-pane-tab-bar="<group id>"]`. Their place
  counts from the window's right edge, so the session list moves none of them.
- The desktop app reserves 40 px for the system's window buttons in this layout and 52 px in the
  other one (`titleBarHeight` in `DesktopWindow.ts`), and hears of a change with the saved settings.
- A group's id names its window (`paneWindowId`). An action that takes a group needs no window, and
  one without a group has to say which window it means: the main one, or `paneWindowInUse()`.
- A dialog or toast is drawn once for all windows. What it opens goes through the router of the
  window it is in: `DialogWindow` provides it, and a toast asks `windowRouter(workingWindow())`.
- The URL is the main window's alone. So are `router.state`, `router.history` and `useLocation`: work
  that asks later whether the user has gone elsewhere uses `readRouterPlace`. A route to a chat that
  another window has shows it there and puts the URL back. The router inside another window opens
  chats in that window.
- Code that asks for "the current thread" uses `readRouterThread` or `useThreadRouteTarget`, never
  the route's parameters. In another window those name the main window's thread, and an action such
  as archive then hits the wrong chat.
- A dragged-out window that closes returns its tabs only if the user closed it. The desktop app says
  whether it is quitting, since windows then close one by one before this page unloads. It cannot
  answer once the main window is gone, so no answer counts as quitting (`isQuitting` in the preload).
- A drag's pointer events stay with the window it began in, so the target window comes from screen
  coordinates. Wayland does not give those. There a drop waits for the window the released pointer
  enters, and no window shows drop marks for a drag from another one.

## Thread pop-out windows

The native layout can show a thread in a window of its own. A pop-out is an empty `about:blank` window that the main page draws into with a React portal
([`ThreadPopoutHost.tsx`](../../apps/web/src/components/ThreadPopoutHost.tsx)). It is not a second
client: the chat stays in the main page's React tree, so it shares that page's connections, atoms,
drafts and pending sends, and there is nothing to keep in sync between windows. The main window
shows a placeholder for a popped-out thread, so there a thread has one editor, one terminal view and
one panel. The windows of the VS Code-like layout can show one thread twice; see above.

A pop-out shows one thread's whole workspace: header, thread details, terminal and right panel.
`ChatView` has three cases. The main window's chat follows the route and takes app-wide actions. A
pop-out's chat is pinned to its thread and draws the same workspace. A side chat leaves its panels
to its parent. A pop-out's panel leaves out the tabs that hold another conversation; they stay
stored for the thread's return. Code that opens such a tab checks `isThreadPoppedOut()` first and
opens the conversation's own page instead, or the click shows nothing.

A link to a side chat that has its own window depends on where the click was, so
`resolveThreadOpenRoute` takes that origin and never guesses it from focus. From a pop-out the
side chat is the destination, and the pop-out's router raises its window. From the main window the
link still opens the parent with the side chat's tab. A clicked quote is not a route question:
only the thread's own window can show it, so `openAssistantCitation` gives the quote to that
window from either origin and leaves the clicking window where it is.

The app has one router, and its location is what the main window shows. A pop-out gets a router
whose `navigate` asks for a place to be shown: in the window of the thread it names, or else in
the main window, which comes to the front. Nothing a pop-out does on its own thread changes the
route, so its quote links are kept in `threadPopoutStore`, not in the URL.

It is desktop only. All of the app's code runs in the main page, and Chromium stops the frames,
timers and resize observers of a page that is covered, minimized or in a background tab, which
freezes every pop-out that page draws. The desktop main process turns background throttling off
for the main window while a pop-out is open. A browser has no such switch.

The code runs in one window and the nodes live in another, so:

- The pop-out's document makes its nodes with the main document's `createElement` and similar
  methods, so nodes that React or a library makes stay instances of the main window's `Element`, and
  `instanceof` checks keep working. Markup parsed from `innerHTML` and events do not: a key pressed
  in a pop-out is a `KeyboardEvent` of that window. Key routing uses `isElementOfAnyWindow()`.
  A shadow root can lose its class too: Chromium may collect its JavaScript object and recreate it
  as the pop-out's `ShadowRoot`. Check roots with `isShadowRootOfAnyWindow()`.
- The globals `window` and `document` are the main window's. Code a pop-out can show reads sizes,
  selection, focus and listeners from `useOwnerWindow()` or from an element's `ownerDocument`.
  A shortcut scope a pop-out registers passes its window as `view`.
- Two chats are mounted at once, each for a different checkout. A listener on the global `window`
  in code both can show makes a key in the main window act on the pop-out's thread. Listen on the
  owner window. A pop-out is not a background thread (`BackgroundThreadContext`): it is in the
  front of its own window.
- State that was one-per-app is one-per-window where a window acts on it: thread find, area focus
  (`workspaceFocus`) and the preview action bus.
- Every portal mounts in `usePortalContainer()`. The `components/ui` popups already do. A bare
  `createPortal(…, document.body)` opens in the main window.
- Toasts draw in the last active window if that window also holds any anchor. Root dialogs
  use `DialogWindow` to stay in the window that opened them and cancel when it closes.
  Each window hosts its own confirmation queue. A terminal close passes its window explicitly
  because focus can move while the app reads settings.
- `openThreadPopout` loads `ChatView` before it lists the window, and the host mounts it without
  `Suspense`. React can delay committing a suspended tree, and
  Tiptap destroys an editor that is not committed right after its first render. A lazy chat
  crashed the composer on the first pop-out of each launch.
- A desktop-hosted browser page is a webview in the main document, and Electron destroys a
  webview that moves. `BrowserSurfaceSlot` does not present it in a pop-out; it offers the way
  back instead.

## React Compiler

The compiler memoizes a component or hook only when it can prove the code follows React's rules.
Anything it can't prove, such as reading a ref during render or calling `setState` from an effect,
makes it skip the whole function without a build error. Lint reports each skip as a
`react(...)` warning with the note "React Compiler skipped optimizing this component or hook".

Every file under `apps/web/src` must compile. Lint makes those rules errors there, and
`t3code/no-manual-memo` rejects `useMemo` and `useCallback`, which the compiler makes redundant;
no upstream rule bans them outright. It also rejects `"use memo"`. The compiler withholds a cache
scope when a value reaches plain function calls on both sides of a hook call. A `"use memo"`
helper forces one, but hides the ordering problem. Fix the order instead: plain uses of a value go
before the hook, or the helper is inlined. A `use*` helper that calls no hook is compiled as a
plain function and caches nothing, so a derived-value helper reads its source hook itself instead
of taking the value as an argument. `t3code/no-hookless-use-function` rejects a `use*` function
that calls no hook. Lint misses some bailouts, notably `try` with `finally` and
`throw` inside `try`, so [`reactCompilerCoverage.test.ts`](../../apps/web/src/reactCompilerCoverage.test.ts)
compiles every file and fails on any skip. Async handlers rarely need `try`: an
atom command settles into a result, so cleanup can follow the `await`. `useStableCallback` still
marks handlers that leave a large component, as described above.

## The settings window

Settings run in a page of their own: a second Electron window with its own web contents, or a second
browser tab. It does not depend on the main window, which can reload, sleep or hide.

- [`openSettings.ts`](../../apps/web/src/settingsWindow/openSettings.ts) wraps `router.navigate`, so
  every link to `/settings/...` still works and opens the window. Do not open it another way.
- The page starts only what settings need. A service that must run once per app, such as alerts or
  drafts, goes into `startMainWindowServices` in `appInit.tsx`.
- Two pages now hold copies of the same data. What one of them saves must reach the other: see
  [`otherWindows.ts`](../../apps/web/src/lib/otherWindows.ts). To act in the main window, ask it
  through [`mainWindow.ts`](../../apps/web/src/settingsWindow/mainWindow.ts).
- `window.close()` destroys an Electron window without its `close` event, and with it the question
  about unsaved edits. Use `desktopBridge.closeSettingsWindow`, and report edits that closing would
  lose to [`unsavedEdits.ts`](../../apps/web/src/settingsWindow/unsavedEdits.ts).

- The desktop app prepares the next window: hidden, 20 seconds after the start and again after each
  close ([`AppPageWindow.ts`](../../apps/desktop/src/window/AppPageWindow.ts)). A closed window is
  always destroyed and never reused, so nothing of the last visit has to be undone. Computers with
  little memory get none (`canPrepareWindows`).
- A page nobody has seen yet (`hasBeenShown` in
  [`ownWindowPage.ts`](../../apps/web/src/ownWindowPage.ts)) talks to its own server only. What asks
  other machines, retries or may show a question waits for the first look.
- A prepared window is shown when its page calls `ownPageReady`, or after 250 ms. It is not an open
  window: check `waitingWindows` where windows are counted or asked. It goes with the main window,
  or the app would not end.
- While a page loads, `index.html` draws the window's frame instead of the splash.

## The limits window

Every account's usage limits, one line each, in a page of its own at `/limits-window`
([`limitsWindow`](../../apps/web/src/limitsWindow)). Usage → Limits shows the same table.

- It is built like the settings window, not as a window the main page draws, so it keeps working while
  the main window sleeps or hides. Both use
  [`AppPageWindow.ts`](../../apps/desktop/src/window/AppPageWindow.ts). It is prepared only for
  those who have opened it before.
- Numbers, names, grouping and order come from `packages/shared/src/usageLimits.ts`, as on the Usage
  page. Never compute them here.
- An automatic read asks every machine and usage source. Its 5-minute pause is kept in local storage,
  because the pause in `refreshUsageLimits` ends with the page.
- Renaming an account always saves the name shared by all machines, and sends each machine only the
  name. A server without `providerInstanceRename` gets nothing: it would replace the whole account,
  and bring back a removed one. The card of the account says where the old name stays.
- The window follows the height of its page until the user picks a height.
- Agents cannot open it: not supported for any provider for now. It is a view for a person at the
  screen.
