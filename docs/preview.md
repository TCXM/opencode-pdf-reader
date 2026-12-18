# PDF preview in OpenCode Desktop 2.6.4

The built-in viewer already has the document bytes. It registers them with
a loopback-only server, gives the private browser tab a revocable URL, and
serves `application/pdf` with byte ranges. Chromium handles the PDF. A
range request here reads Desktop's in-memory copy; it does not imply that
Desktop fetched just that range from the remote workspace.

`AddFileViewer` receives the path, session and directory. Contract 1.22
does not pass the byte buffer or its temporary URL. The EmbedPDF path
therefore reads its own copy and also has to load the viewer JS and WASM
before rendering. Browser startup and file I/O can overlap. The native
preview needs none of this plugin work.

## Failure modes

- A matching viewer always returns a host column. A null render leaves the
  column empty. Use `Contribution.Withdraw()` to restore native handling.
  This affects every PDF in the window.
- `epdf:ready` only means the viewer API is available. Check `openedMs`
  (document open), `stageMs` (render services), `layoutMs` (page and
  viewport), and `paintMs` (current picture ready). Web timings start
  inside the document. Host timers overlap; do not sum them.
- A zero-height frame can finish opening a PDF without laying out a page.
  Keep minimum dimensions for the page host. `preparedMs` indicates a
  picture ready before a nonzero window resize. Check `width`, `height`
  and the actual screen before interpreting a first-paint result.

## Source references

- [Desktop preview lifecycle](https://github.com/anomalyco/opencode/blob/v2.6.4/packages/desktop/apps/desktop/src/surfaces/files/pdf/mod.rs)
- [Local byte server](https://github.com/anomalyco/opencode/blob/v2.6.4/packages/desktop/apps/desktop/src/surfaces/files/pdf/server.rs)
- [File viewer selection](https://github.com/anomalyco/opencode/blob/v2.6.4/packages/desktop/features/files/src/viewer/inner.rs)
- [Plugin wrapper and props](https://github.com/anomalyco/opencode/blob/v2.6.4/packages/desktop/apps/desktop/src/plugin_host/ui/surfaces.rs)
- [Embedded browser surface](https://github.com/anomalyco/opencode/blob/v2.6.4/packages/desktop/apps/desktop/src/plugin_host/native/embeds/view.rs)
