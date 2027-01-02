# Bloodier

**A code formatter, Test Explorer and VS Code support for the [Blood](https://blood-lang.org) language.**

![The same Blood code before and after formatting](images/before-after.png)

Bloodier lays out your code the same way every time and wraps long lines. The formatter is built in, so it works even without the Blood compiler installed.

It also runs your tests from the editor and shows each failure on the line that failed:

![The Test Explorer with passing tests and one failure shown next to its assert](images/test-explorer.png)

> Bloodier is a community project, not made or endorsed by the Blood team. Blood is pre-alpha and changes often. This version was tested with Blood 0.0.19, 0.0.25, 0.0.26 and 0.0.30.

## Features

| | Needs the `blood` compiler |
|---|:---:|
| **Formatting** for a file, a selection or only the lines you changed | |
| **Syntax highlighting**, snippets, bracket matching, **smart selection** | |
| **Postfix completion** (`value.if`, `value.match`, `value.let`, `value.dbg`, …) | |
| **Errors as you type**, hover, go to definition, outline | ✓ |
| **Completion** for your project, `std` and keywords, with signatures and docs | ✓ |
| **Find All References**, **Call Hierarchy** and reference count CodeLens | ✓ |
| **Lints** when you open or save a file, with quick fixes | ✓ |
| **Test Explorer**: run tests from the editor, see failures on their line | ✓ |
| **Run Tests That Reach This Function**: only the tests that call it | ✓ |
| **Run, Debug (CodeLLDB), Test, Check, Build, Lint and Compiler Update** | ✓ |

## Install

Search for **Bloodier** in the Extensions view, or run:

```sh
code --install-extension bloodier.bloodier
```

It is also on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=bloodier.bloodier) and on [Open VSX](https://open-vsx.org/extension/bloodier/bloodier).

## Use

- **Format a file:** run **Format Document** (`Shift+Option+F` on macOS, `Shift+Alt+F` on Windows).
- **Run or debug:** click **Run** or **Debug** above `main`, or open the Command Palette and type `Blood:`. Debugging uses [CodeLLDB](https://marketplace.visualstudio.com/items?itemName=vadimcn.vscode-lldb) with `blood build --dev --symbols` and lets you set breakpoints in `.blood` files. It needs a Blood project, not a single script. On the last line of `main`, press Continue (`F5`) rather than Step Over, because stepping past it shows machine code that has no source. With Blood 0.0.25, 0.0.26 and 0.0.30, `str` values show their text, or `<not available>` once Blood has freed them; 0.0.19 gives the debugger no variables.
- **Run with arguments:** click **Run with Arguments…** above `main` and type them as in a terminal, such as `check --json`. The last ones are remembered.
- **Install or update Blood:** run **Blood: Install / Update Compiler** to download the latest release, verify its SHA-256 checksum, and install it to `~/.blood`. If `bloodier.compilerPath` or a `blood` on your PATH still wins over the new one, the message says which.
- **Work on a project that pins an older Blood:** a manifest can name its version, such as `toolchain: "0.0.26"`, and a newer compiler may refuse to switch to it. Bloodier then offers **Use Blood 0.0.26 Here** if that version is installed. Your choice holds for this project until its pin changes. To see the offer again, run **Blood: Restart Language Server**.
- **Build:** **Run Build Task** (`Cmd+Shift+B` or `Ctrl+Shift+B`) offers Check and Build. Errors in files you don't have open are listed in the Problems view too.
- **Fix a lint:** put the cursor on it and open the quick fixes, or run **Blood: Fix Lints in File**. This saves the file first.
- **Run a test:** click the play icon next to it, or open the **Testing** view to run a file or the whole project.
- **Test one function:** put the cursor in it, right-click and choose **Run Tests That Reach This Function**. It runs the tests that call it, directly or through other functions. This saves the file first.

### Tests

A failed test shows its message on the line that failed. A test that does not compile shows the compiler's error there instead.

Tests that take random input remember the input that made them fail. In the Testing view, choose **Replay Failure in Terminal** on such a test to run that exact case again and see its values.

The menu next to the run button also has **Run (Release)**, and **Fuzz for 10 Seconds per Test**, which looks for failing input in tests that take random input.

### Format on save

It is off by default, because the first save can change many lines. To turn it on, add this to your settings:

```json
"[blood]": {
  "editor.formatOnSave": true
}
```

To format only the lines you changed, also add `"editor.formatOnSaveMode": "modifications"`. This needs a Git repository.

## Will it break my code?

Bloodier reads its own output back before touching your file. The code structure and comments must be the same, and line breaks may only change where Blood ignores them. If anything differs, or the file has a syntax error, your file stays as it was. The **Bloodier** output channel says why.

We tested this on the Blood repository:

| | v0.0.19 | v0.0.25 | v0.0.26 | v0.0.30 |
|---|---:|---:|---:|---:|
| Files formatted | 5,755 of 5,764 | 6,236 of 6,248 | 6,539 of 6,553 | 7,007 of 7,022 |
| Left unchanged | 9 | 12 | 14 | 15 |
| Tests run on the formatted code, from 12 packages, all passed | 2,124 | 2,140 | 2,239 | 1,135 |

The 12 packages for v0.0.30 are not the same ones as before.

Formatting a second time changed nothing, and the compiler of the same version checked the formatted repository without errors.

Commit your work before formatting a whole project, so the changes are easy to review.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `bloodier.printWidth` | `100` | Line width the formatter tries to stay within |
| `bloodier.compilerPath` | empty | Path to `blood`. When empty, Bloodier looks on your PATH, then on Windows in `~/.blood/default`, then in `~/.blood/bin`, and on Windows also in `%LOCALAPPDATA%\Programs\Blood\bin` |
| `bloodier.languageServer` | `auto` | `on`, `off`, or `auto`, which steps aside if the official Blood extension brings its own language support |
| `bloodier.lintOnSave` | `true` | Show what `blood lint` finds in a file when you open or save it |
| `bloodier.runLens` | `true` | Show **Run** and **Debug** above `main` |
| `bloodier.referencesLens` | `true` | Show reference counts above top-level declarations |

The compiler only starts in [trusted workspaces](https://code.visualstudio.com/docs/editor/workspace-trust). Formatting and highlighting work everywhere.

## Command line

The same formatter runs in a terminal or in CI. Build it from source first (see [Development](#development)):

```sh
node dist/cli.mjs FILE...           # print the formatted code
node dist/cli.mjs --check FILE...   # list unformatted files and exit with 1
node dist/cli.mjs --write FILE...   # format files in place
```

It exits with 2 if a file could not be read, written or formatted safely. The other files are still handled.

## Known limits

- A few files with unusual syntax are left unchanged.
- Completion does not know the type of a value, so after `value.` it offers postfix templates (`if`, `match`, `let`, `dbg`, …) rather than type members. Your project's names update when you save.
- Find All References reads the saved project, and works for functions, types and constants, not for local variables. The compiler reports which functions use a name; Bloodier then looks for the name inside them, so a method with the same name on another type can appear too. The reference counts above declarations count these places, and update when you save.
- Outgoing calls in Call Hierarchy leave out method calls on values, such as `list.len()`, because their type is not known.
- Lints need a project without errors. If linting a file takes over 30 seconds, it stops until the window reloads.
- Test results arrive when the whole run ends, not one by one. Program debugging uses CodeLLDB (`--dev --symbols`); there is no test debugging or coverage yet.
- **Run Tests That Reach This Function** does not work on a method inside an `impl` block, because the compiler cannot name it.
- One language server works for the whole window. If you use a pinned version in one project, errors and hover in the window's other projects come from that version too.
- Tested on macOS, and Blood 0.0.30 also on Linux with code-server. Blood has an experimental Windows x86-64 build since 0.0.21, which Bloodier has not been tried with. There is no Intel Mac build, so the compiler features don't work there.

Found code that formats badly? [Open an issue](https://github.com/onurceri/bloodier/issues) with the code before and after.

## Development

You need [Bun](https://bun.sh) and Node.js 20 or later.

```sh
git clone https://github.com/onurceri/bloodier
cd bloodier
bun install
bun run test      # build, type-check and unit tests
bun run package   # build the .vsix
bun run test:vscode   # package, then check it inside VS Code (macOS, needs blood; BLOOD=/path/to/blood picks another one)
```

The formatter is in `src/formatter.mjs`. It reads code with Blood's own Tree-sitter grammar and lays it out with Prettier's printing engine.

## License

MIT. `THIRD-PARTY.md` lists the grammars and libraries included.
