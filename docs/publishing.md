# Publishing to the VS Code Marketplace

One-time setup (your own accounts):

1. Sign in to https://marketplace.visualstudio.com/manage with a Microsoft account and create a
   publisher. Its ID must match `publisher` in `package.json` (currently `yasstake`).
2. In Azure DevOps (https://dev.azure.com), create a Personal Access Token with
   Organization "All accessible organizations" and Scope "Marketplace → Manage".

Each release:

```sh
npm install
npx @vscode/vsce login <publisher-id>   # paste the token (first time only)
npx @vscode/vsce package                # builds dot-git-explorer-<version>.vsix to try locally
npx @vscode/vsce publish                # or: publish patch / minor / major to bump the version
```

Try a `.vsix` locally with `code --install-extension dot-git-explorer-<version>.vsix`.
Update `CHANGELOG.md` before each publish. The icon is drawn by `scripts/make-icon.py`.
