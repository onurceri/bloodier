# Changelog

## 0.4.0

- Smart Selection (`SelectionRangeProvider`) expands through Blood AST nodes without needing the compiler.
- Postfix completion (`value.if`, `value.match`, `value.let`, `value.return`, `value.dbg`, `value.try`, `value.not`, `value.some`, `value.ok`, `value.err`) works after any expression dot.
- Call Hierarchy (Incoming and Outgoing Calls) and reference count CodeLens (`bloodier.referencesLens`) above top-level declarations.
- Breakpoints in `.blood` files, **Blood: Debug**, and **Debug** CodeLens above `main` using CodeLLDB (`blood build --dev --symbols`).
- **Blood: Install / Update Compiler** downloads the latest Blood release, verifies its SHA-256 checksum, and installs it to `~/.blood`.
- Compiler auto-detection now also checks `%LOCALAPPDATA%\Programs\Blood\bin` on Windows.

## 0.3.0

- Completion for your project, `std` and keywords, with signatures and documentation.
- Find All References across the project.
- Lints appear when you open or save a file. Quick fixes apply the compiler's own fixes or mark a local as unused, and **Blood: Fix Lints in File** fixes the whole file.
- Format Selection, and formatting only changed lines on save.
- **Run** and **Run (Release)** above `main`. A file outside a project runs as a script.
- Test Explorer: run tests in release mode, or fuzz the ones that take random input.
- Check, Build, Test, Run and Lint are VS Code tasks, and their errors go to the Problems view.
- The language status menu shows the Blood version in use.
- A failed test shows the compared values first, such as `90 != 80`.
- The README and the description present the Test Explorer.

## 0.2.0

- Test Explorer: run Blood tests from the Testing view or next to the code, one by one or all together.
- A failed test shows its message on the line that failed. Tests with random input can be replayed in the terminal.
- Long signatures put `needs` and `fails` on lines of their own when they do not fit after the parameters.
- A long `provide` list gets one layer per line, and a `while` condition that breaks also breaks the body.
- A long comparison breaks before the operator.

## 0.1.3

- The README explains how to install from the Marketplace.

## 0.1.2

- Long function signatures put each parameter on its own line before splitting `needs` and `fails`.
- Formatting stops after 20 seconds instead of waiting forever on a file it cannot finish.
- Updated the language client.

## 0.1.1

- Generic functions, types behind packages (`http.Answered`) and constants get their own colors.
- Icon for `.blood` files.

## 0.1.0

- Formatter, syntax highlighting, snippets, `blood lsp` support, and Run, Test, Check, Build and Lint commands.
