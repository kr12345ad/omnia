import * as path from "node:path"
import * as vscode from "vscode"
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
} from "vscode-languageclient/node"

// The TS/JS engine is tsserver, the same one VS Code's built-in extension
// uses. typescript-language-server wraps it in LSP, so the same server also
// backs the legacy VS for Mac addin in ../vsmac-typescript.
let client: LanguageClient | undefined

function serverCommand(): { command: string; args: string[] } {
  const configured = vscode.workspace
    .getConfiguration("omnia.typescript")
    .get<string>("serverPath", "")
    .trim()
  return {
    command: configured.length > 0 ? configured : "typescript-language-server",
    args: ["--stdio"],
  }
}

function createClient(): LanguageClient {
  const { command, args } = serverCommand()
  const serverOptions: ServerOptions = {
    command,
    args,
    transport: TransportKind.stdio,
    options: { cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath },
  }

  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      { scheme: "file", language: "typescript" },
      { scheme: "file", language: "typescriptreact" },
      { scheme: "file", language: "javascript" },
      { scheme: "file", language: "javascriptreact" },
    ],
    synchronize: {
      fileEvents: vscode.workspace.createFileSystemWatcher("**/*.{ts,tsx,js,jsx,json}"),
    },
    outputChannelName: "Omnia TypeScript",
  }

  return new LanguageClient("omnia-typescript", "Omnia TypeScript", serverOptions, clientOptions)
}

async function start(): Promise<void> {
  client ??= createClient()
  await client.start()
}

async function stop(): Promise<void> {
  if (!client) return
  const current = client
  client = undefined
  await current.stop()
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  context.subscriptions.push(
    vscode.commands.registerCommand("omnia.typescript.restart", async () => {
      await stop()
      await start()
      void vscode.window.showInformationMessage("Omnia TypeScript server restarted.")
    }),
    vscode.commands.registerCommand("omnia.open", async () => {
      // The desktop app registers the omnia:// scheme; this is the same link
      // shape the phone pairing uses.
      await vscode.env.openExternal(vscode.Uri.parse("omnia://open"))
    }),
  )

  try {
    await start()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    void vscode.window.showErrorMessage(
      `Omnia TypeScript failed to start: ${message}. Install it with "npm i -g typescript-language-server typescript" or set omnia.typescript.serverPath.`,
    )
  }

  // Restart when the workspace changes so tsserver picks up the new root.
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(async () => {
      await stop()
      await start().catch(() => undefined)
    }),
  )
}

export async function deactivate(): Promise<void> {
  await stop()
}

// Keeps the import used for the workspace root when bundlers tree-shake.
void path
