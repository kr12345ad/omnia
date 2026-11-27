using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.VisualStudio.LanguageServer.Client;
using Microsoft.VisualStudio.Threading;
using StreamJsonRpc;

namespace Omnia.TypeScript
{
	/// <summary>
	/// Legacy bridge for Visual Studio for Mac. The IDE is retired and its
	/// addin host is frozen on Mono/.NET Framework, so this project deliberately
	/// keeps that toolchain. The language server itself is modern: it runs the
	/// same tsserver-backed typescript-language-server as the VS Code extension
	/// in extensions/vscode-omnia-typescript.
	///
	/// Resolution order:
	///   1. OMNIA_TYPESCRIPT_SERVER (absolute path or command name)
	///   2. typescript-language-server on PATH
	/// </summary>
	[ContentType ("typescript")]
	[ContentType ("typescriptreact")]
	[ContentType ("javascript")]
	[ContentType ("javascriptreact")]
	[Export (typeof (ILanguageClient))]
	class OmniaTypeScriptLanguageClient : ILanguageClient, ILanguageClientCustomMessage
	{
		public string Name => "Omnia TypeScript/JavaScript";

		public IEnumerable<string> ConfigurationSections => null;

		public IEnumerable<string> FilesToWatch => new [] {
			"**/*.ts", "**/*.tsx", "**/*.js", "**/*.jsx", "**/tsconfig.json", "**/jsconfig.json", "**/package.json"
		};

		public object InitializationOptions => null;

		public object CustomMessageTarget => null;

		public object MiddleLayer => null;

		public event AsyncEventHandler<EventArgs> StartAsync;

#pragma warning disable CS0067 // Raised by the IDE, never by this addin.
		public event AsyncEventHandler<EventArgs> StopAsync;
#pragma warning restore CS0067

		public Task<Connection> ActivateAsync (CancellationToken token)
		{
			string command = Environment.GetEnvironmentVariable ("OMNIA_TYPESCRIPT_SERVER");
			if (string.IsNullOrWhiteSpace (command))
				command = "typescript-language-server";

			var info = new ProcessStartInfo {
				FileName = command,
				Arguments = "--stdio",
				RedirectStandardInput = true,
				RedirectStandardOutput = true,
				RedirectStandardError = true,
				UseShellExecute = false,
				CreateNoWindow = true,
				WorkingDirectory = WorkspaceDirectory (),
			};

			var process = new Process { StartInfo = info };
			process.ErrorDataReceived += (_, args) => {
				if (!string.IsNullOrEmpty (args.Data))
					Console.WriteLine ("[omnia-typescript] " + args.Data);
			};

			if (!process.Start ())
				throw new InvalidOperationException ("Could not start " + command + ".");

			process.BeginErrorReadLine ();
			return Task.FromResult (new Connection (process.StandardOutput.BaseStream, process.StandardInput.BaseStream));
		}

		static string WorkspaceDirectory ()
		{
			string solution = Environment.GetEnvironmentVariable ("OMNIA_WORKSPACE");
			if (!string.IsNullOrWhiteSpace (solution) && Directory.Exists (solution))
				return solution;
			return Environment.CurrentDirectory;
		}

		public Task AttachForCustomMessageAsync (JsonRpc rpc) => Task.CompletedTask;

		public Task OnLoadedAsync () => StartAsync?.InvokeAsync (this, EventArgs.Empty) ?? Task.CompletedTask;

		public Task OnServerInitializedAsync () => Task.CompletedTask;

		public Task OnServerInitializeFailedAsync (Exception e)
		{
			Console.WriteLine ("[omnia-typescript] language server failed: " + e.Message);
			return Task.CompletedTask;
		}
	}
}
