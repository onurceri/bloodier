# Changelog

## Unreleased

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
