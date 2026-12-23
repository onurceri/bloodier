# Bloodier

**A code formatter, Test Explorer and VS Code support for the [Blood](https://blood-lang.org) language.**

![The same Blood code before and after formatting](images/before-after.png)

Bloodier lays out your code the same way every time and wraps long lines. The formatter is built in, so it works even without the Blood compiler installed.

It also runs your tests from the editor and shows each failure on the line that failed:

![The Test Explorer with passing tests and one failure shown next to its assert](images/test-explorer.png)

> Bloodier is a community project, not made or endorsed by the Blood team. Blood is pre-alpha and changes often. This version was tested with Blood 0.0.19.

## Features

| | Needs the `blood` compiler |
|---|:---:|
| **Formatting** for whole files | |
| **Syntax highlighting**, snippets, bracket matching | |
| **Errors as you type**, hover, go to definition, outline | ✓ |
| **Test Explorer**: run tests from the editor, see failures on their line | ✓ |
| **Run, Test, Check, Build and Lint** from the Command Palette | ✓ |

## Install

Search for **Bloodier** in the Extensions view, or run:

```sh
code --install-extension bloodier.bloodier
```

It is also on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=bloodier.bloodier).

## Use

- **Format a file:** run **Format Document** (`Shift+Option+F` on macOS, `Shift+Alt+F` on Windows).
- **Run something:** open the Command Palette and type `Blood:`. The play button in the editor title runs the project.
- **Run a test:** click the play icon next to it, or open the **Testing** view to run a file or the whole project.

### Tests

A failed test shows its message on the line that failed. A test that does not compile shows the compiler's error there instead.

Tests that take random input remember the input that made them fail. In the Testing view, choose **Replay Failure in Terminal** on such a test to run that exact case again and see its values.

### Format on save

It is off by default, because the first save can change many lines. To turn it on, add this to your settings:

```json
"[blood]": {
  "editor.formatOnSave": true
}
```

## Will it break my code?

Bloodier reads its own output back before touching your file. The code structure and comments must be the same, and line breaks may only change where Blood ignores them. If anything differs, or the file has a syntax error, your file stays as it was. The **Bloodier** output channel says why.

We tested this on the Blood repository at v0.0.19:

- 5,750 of 5,764 files were formatted. The other 14 were left unchanged.
- Formatting a second time changed nothing.
- The compiler loaded the formatted code without errors, and the 1,980 tests we ran on it, from 12 parts of the repository, passed.

Commit your work before formatting a whole project, so the changes are easy to review.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `bloodier.printWidth` | `100` | Line width the formatter tries to stay within |
| `bloodier.compilerPath` | empty | Path to `blood`. When empty, Bloodier looks on your PATH, then in `~/.blood/bin` |
| `bloodier.languageServer` | `auto` | `on`, `off`, or `auto`, which steps aside if the official Blood extension brings its own language support |

The compiler only starts in [trusted workspaces](https://code.visualstudio.com/docs/editor/workspace-trust). Formatting and highlighting work everywhere.

## Command line

The same formatter runs in a terminal or in CI. Build it from source first (see [Development](#development)):

```sh
node dist/cli.mjs FILE...           # print the formatted code
node dist/cli.mjs --check FILE...   # list unformatted files and exit with 1
node dist/cli.mjs --write FILE...   # format files in place
```

It exits with 2 if a file could not be formatted safely.

## Known limits

- It formats whole files, not a selection.
- A few files with unusual syntax are left unchanged.
- There is no completion or find references yet.
- Test results arrive when the whole run ends, not one by one. There is no debugging or coverage.
- Tested on macOS only. Blood 0.0.19 has no Windows or Intel Mac build, so the compiler features don't work there.

Found code that formats badly? [Open an issue](https://github.com/onurceri/bloodier/issues) with the code before and after.

## Development

You need [Bun](https://bun.sh) and Node.js 20 or later.

```sh
git clone https://github.com/onurceri/bloodier
cd bloodier
bun install
bun run test      # build, type-check and unit tests
bun run package   # build the .vsix
bun run test:vscode   # package, then check it inside VS Code (macOS, needs blood)
```

The formatter is in `src/formatter.mjs`. It reads code with Blood's own Tree-sitter grammar and lays it out with Prettier's printing engine.

## License

MIT. `THIRD-PARTY.md` lists the grammars and libraries included.
