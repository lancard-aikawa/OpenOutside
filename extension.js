// Open Outside: hand files to the OS default app instead of opening a VS Code tab.
// Which file types go outside is decided by the user's `workbench.editorAssociations`.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

/* Hand a local file or folder to the OS, as a double-click in Explorer / Finder would.
   Not vscode.env.openExternal on Windows: VS Code turns the path into a percent-encoded file URL
   (encodeURI(uri.toString(true))), Electron passes it to ShellExecuteW, and Windows does not decode the
   UTF-8 escapes back. Any path with non-ASCII characters (e.g. Japanese) then fails with
   "Failed to open: The system cannot find the file specified. (0x2)" (checked on VS Code 1.148, Windows 11).
   explorer.exe takes the plain path. The path is quoted by hand (verbatim) because explorer.exe splits an
   unquoted argument at commas, and Node only quotes arguments that contain spaces. Its exit code is 1 even
   on success, so whether the file exists is checked beforehand. */
function openWithOS(uri) {
  if (process.platform !== "win32") return vscode.env.openExternal(uri);
  const target = uri.fsPath;
  if (!fs.existsSync(target)) return Promise.resolve(false);
  const explorer = path.join(process.env.SystemRoot || "C:\\Windows", "explorer.exe");
  return new Promise((resolve) => {
    try {
      const child = spawn(explorer, [`"${target}"`], { detached: true, stdio: "ignore", windowsVerbatimArguments: true });
      child.on("error", () => resolve(false));
      child.on("spawn", () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

async function openOutside(uri) {
  if (!uri || uri.scheme !== "file") {
    // Remote (WSL / SSH) paths do not exist on this machine; fall back to the normal editor.
    if (uri) await vscode.commands.executeCommand("vscode.openWith", uri, "default");
    vscode.window.showWarningMessage("Open Outside: only local files can be opened outside.");
    return false;
  }
  const ok = await openWithOS(uri);
  if (!ok) vscode.window.showErrorMessage(`Open Outside: could not open ${uri.fsPath}`);
  return ok;
}

class ExternalEditorProvider {
  openCustomDocument(uri) {
    return { uri, dispose() {} };
  }
  async resolveCustomEditor(document, panel) {
    // Hand the file to the OS, then close the placeholder tab.
    // Close it through the tab API, not panel.dispose(): disposing the webview
    // under the workbench races with the explorer's preview-tab replacement
    // (single click on the next file) and VS Code shows
    // "'<previous file>' cannot be opened: OverlayWebview has been disposed".
    panel.webview.html = "<html><body></body></html>";
    setTimeout(() => closePlaceholder(document.uri, panel), 0);
    await openOutside(document.uri);
  }
}

function closePlaceholder(uri, panel) {
  const key = uri.toString();
  const tabs = vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .filter((t) => t.input instanceof vscode.TabInputCustom
      && t.input.viewType === "openOutside.external"
      && t.input.uri.toString() === key);
  if (tabs.length === 0) {
    // No tab to close (should not happen); fall back to the old way.
    try { panel.dispose(); } catch { /* already gone */ }
    return;
  }
  vscode.window.tabGroups.close(tabs).then(undefined, () => { /* already closed */ });
}

function activate(context) {
  require("./chatFiles").register(context, openOutside, openWithOS);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider("openOutside.external", new ExternalEditorProvider(), {
      supportsMultipleEditorsPerDocument: true,
    }),
    vscode.commands.registerCommand("openOutside.open", (uri) => {
      uri = uri || vscode.window.activeTextEditor?.document.uri;
      return openOutside(uri);
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
