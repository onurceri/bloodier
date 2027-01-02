# Changelog

## 0.5.2

- Works with Blood 0.0.27 to 0.0.30, and still with 0.0.19, 0.0.25 and 0.0.26. The grammar now comes from 0.0.30.
- Formats tagged strings in match arms and inside each other (`html"${html"…"}"`), and tests with `${` in their name, which left the file unchanged before.
- A project can pin an older Blood version that a newer compiler does not switch to on its own. Completion, references and lints then stopped without a word. Bloodier now says so, and **Use Blood … Here** runs the pinned version in that project if it is installed.

## 0.5.1

- Works with Blood 0.0.26, and still with 0.0.19 and 0.0.25. The grammar now comes from 0.0.26.
- Formats `let assert`, a typed closure after a call (`fold(a) |x: u64| x + 1`) and type arguments on a value (`Option.None<u64>`), which left the file unchanged before.
- Completion shows `pub fn add(...)` on every version. Blood 0.0.26 writes the namespace into the name.

## 0.5.0

- **Run Tests That Reach This Function** in the right-click menu and the Command Palette runs only the tests that call the function at the cursor, directly or through other functions.
- **Run with Arguments…** above `main` and in the Command Palette. It remembers the last arguments you used.
- Works with Blood 0.0.25 as well as 0.0.19. The grammar now comes from 0.0.25.
- The debugger shows the text of `str` values (Blood 0.0.25).
- With 0.0.25, a lint about a whole type or function still underlines its name. Blood no longer adds `@derive(Copy)` itself (since 0.0.23), so that lint has no quick fix there.
- The reference count above a declaration counts uses, not the functions that use it. It opens exactly those places.
- Reference counts no longer run the compiler while you type, and a new name shows no count instead of zero.
- Outgoing calls in Call Hierarchy no longer point at an unrelated function with the same name. Method calls on values are left out.
- Postfix `.not` negates the whole expression, `.if`, `.while` and `.match` add parentheses where Blood needs them, `.dbg` works on `true` and `false`, and `.try` is offered only after a call.
- **Install / Update Compiler** now works on a new Windows machine, and says when another compiler is still the one in use.
- The command line reports a file it cannot read or write, goes on with the rest and exits with 2.
- A failed debug build shows its reason, and the debugger does not start.
- Each project has its own folder for debug builds, and a program that is being debugged is not built again.
- **Debug** is not shown above `main` in a file outside a project.
- Outgoing calls in Call Hierarchy include generic calls and calls with a trailing block.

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
