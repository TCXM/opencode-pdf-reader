# PDF Reader for OpenCode

Read PDFs in **OpenCode Desktop → Files**, resume where you left off, and
quote passages in chat with the file path and page range attached.

**[Download the latest release](https://github.com/TCXM/opencode-pdf-reader/releases/latest)** · Tested with OpenCode Desktop 2.6.4 · Chinese viewer controls

![Selecting a passage and opening the floating quote and copy buttons](docs/selection.png)

## Install

1. Download `opencode-pdf-reader-0.5.5.zip` from [Releases](https://github.com/TCXM/opencode-pdf-reader/releases/latest) and extract it to a permanent directory. The release ZIP includes the viewer, PDFium and server dependencies. GitHub's source archives require a build.
2. Add the absolute path of the extracted folder containing `package.json` to `plugins` in `~/.config/opencode/opencode.json`. Keep existing entries. For remote workspaces, install the same version on the server too, using its local path.

   ```json
   {
     "plugins": ["/absolute/path/to/opencode-pdf-reader"]
   }
   ```

3. Review the plugin permissions in Desktop, then open a PDF in **Files**. To uninstall, remove the entry. To delete cached PDFs, run **清空 PDF 阅读缓存** before uninstalling.

## Reading and quoting

Files uses EmbedPDF by default when the desktop supports embedded pages.
Open a workspace PDF in OpenCode Desktop's Files pane. Select text and press
**引用** beside Copy in the floating toolbar to attach a quote with the file path and page number to the
active draft. The plugin never sends the draft or modifies the PDF.

This is a read-only reader for Desktop 2.6.4 (experimental GUI contract
1.22). File viewer registration and quote cards use Rune. The viewer follows
OpenCode's theme as it changes, leaving the PDF's page colors intact.
EmbedPDF 3.8.0 supplies the reading interface, thumbnails, search, zoom,
continuous scrolling and selection. PDFium (WASM) runs on the embedded
page's own thread, without a separate Web Worker.
The viewer and engine ship with the plugin and work offline.
On macOS, two-finger scrolling works. Desktop 2.6.4 does not forward
[native trackpad pinches](https://github.com/anomalyco/opencode/issues/72475)
to the viewer. Use the zoom controls in the toolbar.
Use **视图控件 → 从工作区重新读取** to refresh the file. Run **使用内置 PDF 预览**
to withdraw the viewer for the window. A startup failure also withdraws it.
This closes the window's EmbedPDF surfaces; positions and cached bytes remain.
Run **使用 EmbedPDF 预览** to retry. Reloading the plugin restores EmbedPDF.

## Build and load

Use Node 22.13+ and npm. Run `npm ci` and `npm run build` in this directory.
To create the standalone ZIP in `dist/`, run `npm run release` with `zip` installed.
Add the absolute directory path to the existing `plugins` array in the
Desktop host's global `opencode.json`. Review the permission prompt in
Desktop. A remote workspace also needs the server part installed on its
OpenCode server. The GUI and server use the same package and version.
Remove the entry to unload. No MCP server, custom HTTP listener or prompt
configuration is required.

`Workspace.ReadBytesAsync` reads a complete workspace PDF on a remote cache
miss or when opening a local document. Local documents bypass both the
disk cache and revision RPC; use refresh to reload an already open view.
`embeds` hosts the page. The desktop passes the bundled PDFium binary
and document bytes through the local message bridge. The binary is split
at build time to stay below Rune's HTML and message limits. Reading the
document and starting the embedded browser run concurrently.
Rune requires `server-write` for the read-only `pdf-reader.inspect` RPC.
This checks the file signature, size and revision without returning PDF bytes.
Remote `Workspace.StatAsync` does not provide file modification times in 2.6.4.

## Local data

The reader stores unencrypted copies of remote PDFs in Desktop's private plugin data
directory. The cache uses up to 60 MiB of the shared 64 MiB quota, evicting
least recently read copies first. Keys include server, workspace and path.
On a hit, the local copy is shown while the server checks its revision.
Refresh to bypass the cache when an update is reported or validation fails.
Cached copies may remain accessible after the source is removed. Run
**清空 PDF 阅读缓存** from the command palette to remove cached files.
This leaves open views and reading positions intact. Store keeps the page,
viewport anchor and zoom of up to 80 documents. Closing the session releases
its views. A failed cache write does not prevent reading.

Limit: 32 MiB per file, three cached viewers per window, 8,000 characters per quote. No OCR,
annotation editing or synchronization, or external font packs. Use the built-in viewer
if a document doesn't render correctly. Close the session tab to release its
cached viewers.

## Test

Install the matching test browser with `npx playwright-core install chromium`
or point `CHROMIUM_PATH` at an existing Chromium executable. Run `npm test`.
Set `OPENCODE_BIN` to an absolute path to include an isolated, authenticated
loopback OpenCode server test. It uses a temporary home and no user config.
Set `TEST_PDF` to a large portrait PDF with selectable text, such as a
multi-page A4 paper, to test cache reuse, stale revisions and scroll restoration.
The browser test renders an actual two-page PDF offline with simulated Rune
services. Desktop embed mounting, native controls and remote reading require
a separate manual check in Rune.
