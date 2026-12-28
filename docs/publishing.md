# Publishing

## GitHub Releases (current way to distribute)

While the extension is not on the Marketplace, each version is distributed as a `.vsix` attached to
a GitHub release. The `Release` workflow (`.github/workflows/release.yml`) builds, tests and packages
the extension and creates the release, using that version's section of `CHANGELOG.md` as the notes.

1. Bump `version` in `package.json` and add a `## <version>` section to `CHANGELOG.md`; merge to `main`.
2. Push a tag that matches the version:

   ```sh
   git tag v0.0.3 && git push origin v0.0.3
   ```

   Or run it by hand: **Actions → Release → Run workflow** (uses the version in `package.json` and
   creates the tag). Running it again for a version that already has a release replaces the `.vsix`.

While `.github/release-notice.md` exists, its text (now the security notice about the Marketplace removal)
is put on top of the notes of every new release. Edit the file to change the notice, and delete it when the
notice is no longer needed. Releases that are already published keep their notes.

Every CI run also keeps the built `.vsix` for 30 days as a download on the run's page
(**Actions → CI → the run → Artifacts**), for trying a change before it is released.

# Publishing to the VS Code Marketplace

Neither way below needs an Azure subscription, an Azure DevOps organization or a Personal
Access Token (PAT). Global PATs in Azure DevOps are being retired (on January 27, 2027,
according to the
[VS Code publishing guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)),
so the old `vsce login` + PAT flow is not used here.

## 0. Create the publisher (once)

1. Sign in to the [publisher management page](https://marketplace.visualstudio.com/manage)
   with a Microsoft account.
2. Create a publisher. Its ID must match `publisher` in `package.json` (currently `yasstake`).

## A. Upload a .vsix by hand

```sh
npm ci --ignore-scripts
npx --no -- vsce package        # the version in package-lock.json; builds dot-git-explorer-<version>.vsix
```

1. Optional: try it locally with `code --install-extension dot-git-explorer-<version>.vsix`.
2. On the [publisher management page](https://marketplace.visualstudio.com/manage), open the
   publisher, choose **New extension → Visual Studio Code**, and upload the `.vsix`.
3. For an update, bump `version` in `package.json` (and `CHANGELOG.md`), package again, then
   use **⋯ → Update** on the extension's row and upload the new `.vsix`.

The Marketplace verifies the upload; it usually appears within a few minutes.

## B. Publish from GitHub Actions with Trusted Publishing (OIDC)

The workflow gets a short-lived credential from GitHub's OIDC token, so no secret is stored
in the repository. Needs `@vscode/vsce` 4.0.0 or later (Node.js 22 or later);
`package.json` pins the version.

1. On the [publisher management page](https://marketplace.visualstudio.com/manage), open the
   publisher, select **Trusted Publishing**, expand **Create**, and enter:
   - Policy name: e.g. `Release workflow`
   - Repository owner: `yasstake`
   - Repository: `dot_git_explorer`
   - Workflow: the file name under `.github/workflows`, e.g. `publish.yml`
   - Environment: leave empty unless the workflow uses a GitHub environment
2. Add the workflow, for example `.github/workflows/publish.yml`:

   ```yaml
   name: Publish
   on:
     workflow_dispatch:
     release:
       types: [published]
   jobs:
     publish:
       runs-on: ubuntu-latest
       permissions:
         contents: read
         id-token: write
       steps:
         - uses: actions/checkout@v4
         - uses: actions/setup-node@v4
           with:
             node-version: 22
         - run: npm ci --ignore-scripts
         - run: npm test
         - run: npx --no -- vsce publish --oidc
   ```

3. Bump `version` in `package.json` and `CHANGELOG.md`, merge, then run the workflow
   (Actions → Publish → Run workflow, or publish a GitHub release).

Each OIDC token can be exchanged once and the Marketplace credential lasts 15 minutes. See
[Visual Studio Marketplace Trusted Publishing](https://aka.ms/vsm/trustedpublishing) and
[vscode-vsce: Trusted Publishing](https://github.com/microsoft/vscode-vsce#trusted-publishing).

## Notes

- Update `CHANGELOG.md` before each release; versions must be plain `major.minor.patch`.
- The icon is drawn by `scripts/make-icon.py`.
