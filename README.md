# Dot Git Explorer

A VS Code extension that shows the contents of your workspace's `.git` directory
(HEAD, refs, objects, config, hooks, logs, ...) as a tree in the Explorer sidebar.

## Features

- A **.git** view in the Explorer sidebar.
- Folder/file tree of the git directory, folders first.
- Click a file to open it in the editor (binary files such as `index`, loose objects
  and packfiles are marked with a binary icon).
- Short hints next to well-known entries (`refs/heads` → local branches, etc.).
- Works with worktrees and submodules (`.git` file containing `gitdir: ...`).
- Multi-root workspaces: one root node per repository.
- Auto refresh when files are created/deleted under `.git`; manual Refresh button.
- Context menu: Reveal in File Explorer, Copy Path.

## Development

```sh
npm install
npm run compile      # or: npm run watch
npm test             # unit tests (node:test, no VS Code needed)
npm run test:integration   # launches a real VS Code (downloads it on first run)
```

Press `F5` in VS Code to start an Extension Development Host.
