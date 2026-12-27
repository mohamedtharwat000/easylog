# Publishing EasyLog

[← Back to README](../README.md)

This section is a complete walkthrough for shipping EasyLog to the **VS Code Marketplace** and the **Zed Extension Registry**. Publishing is free on both stores. The extension is already structured for both: `package.json` has `"publisher": "mohamedtharwat000"` and `"repository"`, the VSIX packaging script works, `extension.toml`/`Cargo.toml` define the Zed extension, and the project is MIT-licensed.

## Before you publish

1. **Publish the source on GitHub as a public repository.** Both stores need a public repository URL that matches the manifests. If you have not pushed the repository yet, create `https://github.com/mohamedtharwat000/easylog` (public, empty — no README or license files) on GitHub, then push:

   ```sh
   cd /path/to/easylog
   git remote add origin https://github.com/mohamedtharwat000/easylog.git   # if no remote exists yet
   git push -u origin main
   ```

   If you choose a different repository name or owner, update `repository.url` in `package.json` and `repository` in `extension.toml` to match.

2. **Keep the version in sync everywhere.** All manifests currently say `0.1.0`. When releasing, update the same version in:

   - `package.json` (`"version"`) — used by VS Code;
   - `extension.toml` (`version = "0.1.0"`) — used by Zed;
   - `Cargo.toml` (`version = "0.1.0"`) and `Cargo.lock` after building;
   - the `extensions.toml` entry in the Zed registry PR.

3. **Run the checks and build everything:**

   ```sh
   npm --prefix server ci
   npm run typecheck
   npm test                 # server unit + LSP integration tests (119 when runtimes are cached; runtime tests skip cleanly without a cache)
   npm run test:vscode      # 10 VS Code integration tests (needs local VS Code)
   npm run build
   cargo build --release --target wasm32-wasip2
   cp target/wasm32-wasip2/release/easylog.wasm extension.wasm
   npm run package          # produces easylog-0.1.0.vsix
   ```

4. **Check store metadata.**
   - `README.md` is the VS Code Marketplace listing content and the main documentation for both editors. Zed's registry listing uses the metadata in `extension.toml` (`name`, `description`, `authors`, `repository`), so keep those fields current.
   - `LICENSE` (MIT) is at the repository root (required by Zed's registry and recommended by VS Code). Keep the `LICENSE` filename.
   - Optional for VS Code: a PNG `icon` (at least 128×128, no SVG), `galleryBanner`, `"pricing": "Free"` (the default is Free when omitted), `CHANGELOG.md`, and `SUPPORT.md`. Add a `CHANGELOG.md` as the project grows so Marketplace shows release notes.
   - VS Code README rules: image URLs must be `https`, and SVGs in README/badges are only allowed from trusted badge providers. Keep the keyword count under 30.
   - Zed requires all user-facing text to be in English and all user-facing strings to avoid anything other than the extension's purpose.

5. **Commit, tag, and push the release commit** so it is reachable from a branch (Zed requires the submitted submodule commit to be on a branch, not a detached commit):

   ```sh
   git add -A
   git commit -m "Release 0.1.0"
   git tag v0.1.0
   git push origin main --tags
   ```

## Publish to the VS Code Marketplace

The Marketplace is operated through Azure DevOps. You need a **publisher** whose ID matches `"publisher": "mohamedtharwat000"` in `package.json` and a way to authenticate `vsce`.

### Step 1 — Create the publisher

1. Sign in at the [Visual Studio Marketplace publisher management page](https://marketplace.visualstudio.com/manage) with your Microsoft account.
2. Click **Create publisher**.
3. Set **ID** to `mohamedtharwat000` (this must match `package.json`; the ID cannot be changed later). Set **Name** to whatever display name you want (for example `Mohamed Tharwat`).
4. Save.

If `mohamedtharwat000` is taken by someone else or you prefer another ID, use your own ID and change `"publisher"` in `package.json` before packaging.

### Step 2 — Choose how to authenticate

**Option A — Trusted Publishing from GitHub Actions (recommended).** No long-lived token is stored. This is the durable path because Azure DevOps is retiring global Personal Access Tokens on **January 27, 2027**.

1. On the Marketplace publisher page, open your publisher → **Trusted Publishing** → **Create**, and fill in:
   - **Policy name:** `Release workflow`
   - **Repository owner:** `mohamedtharwat000`
   - **Repository:** `easylog`
   - **Workflow:** `publish-vscode.yml` (the filename under `.github/workflows`)
   - **Environment:** leave empty unless your workflow uses a GitHub environment
2. Commit this workflow as `.github/workflows/publish-vscode.yml`:

   ```yaml
   name: Publish VS Code extension

   on:
     workflow_dispatch:
     release:
       types: [published]

   permissions:
     contents: read
     id-token: write

   jobs:
     publish:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - uses: actions/setup-node@v4
           with:
             node-version: 22
         - run: npm --prefix server ci
         - run: npm run typecheck
         - run: npm test
         - run: npx --yes @vscode/vsce@latest publish --oidc
   ```

   `vsce publish` runs the `vscode:prepublish` script (`npm run build`) automatically before packaging. Trusted Publishing requires `@vscode/vsce` 4.0.0 or later and Node.js 22 or later (hence `@latest` and `node-version: 22`). If your repository is private, run the workflow within 48 hours of creating the policy so the first token exchange activates it.
3. Run the workflow from the Actions tab (or let it run on a GitHub Release). Adjust the policy fields if you rename the workflow file or repository.

**Option B — Local publish with a Personal Access Token (quick start; PATs retire January 27, 2027).**

1. Sign in to [Azure DevOps](https://dev.azure.com) with the same Microsoft account you used for the Marketplace publisher (create a free organization if you do not have one).
2. Open **User settings → Personal access tokens → New Token**:
   - **Organization:** **All accessible organizations** (not a single organization — this is the most common cause of `401`/`403`);
   - **Scopes:** Custom defined → **Marketplace → Manage**;
   - copy the token.
3. Log in once (paste the token when prompted):

   ```sh
   npx --yes @vscode/vsce login mohamedtharwat000
   ```

   Verify with `npx --yes @vscode/vsce ls-publishers` if needed.
4. Install server dependencies and publish:

   ```sh
   npm --prefix server ci
   npx --yes @vscode/vsce publish
   ```

   - `vsce publish` packages the extension, runs `vscode:prepublish` (which runs `npm run build`), and uploads it. This creates the listing on first publish and updates it afterwards.
   - To bump the version at the same time, use `npx --yes @vscode/vsce publish patch` (or `minor`, `major`, or an explicit version such as `0.2.0`). This edits `package.json`; remember to sync `extension.toml` and `Cargo.toml` too. In a git repository, version bumps also create a version commit and tag.
   - If you do not want a login prompt, pass the token with `--pat <token>` (or set `VSCE_PAT` in CI environments); avoid committing tokens.

**Option C — Manual upload (no token, no CLI auth).**

```sh
npm --prefix server ci
npm run package   # creates easylog-0.1.0.vsix
```

Then go to the Marketplace manage page, open your publisher, click **New extension** (or **Add extension** for an existing listing), and upload `easylog-0.1.0.vsix`.

### Step 3 — Verify

- Listing URL: `https://marketplace.visualstudio.com/items?itemName=mohamedtharwat000.easylog`
- Install it like a user:

  ```sh
  code --install-extension mohamedtharwat000.easylog
  ```

- Open a `.ts` and a `.py` file and verify inline output, hover, errors, and the **Copy full output** action.

### Common VS Code publishing errors

| Error | Fix |
| --- | --- |
| `401 Unauthorized` / `403 Forbidden` | Recreate the PAT with **All accessible organizations** and **Marketplace → Manage** scope; confirm the publisher ID matches `package.json`. |
| `The extension 'easylog' already exists` | Names and display names are unique across the Marketplace. If the listing is yours, use `vsce publish`/upload under that publisher; otherwise choose another `name`. |
| SVG image error | Replace SVG icons/screenshots; README badges/images must be HTTPS, and non-trusted SVGs are rejected. |
| The published page shows stale README | Republish with a new version; Marketplace caches listings briefly. |

## Publish to the Zed Extension Registry

Zed extensions are distributed through the [`zed-industries/extensions`](https://github.com/zed-industries/extensions) repository. You do **not** upload a `.wasm` to a store. Instead, you open a pull request that adds your public GitHub repository as a git submodule. After the PR is merged, Zed CI builds the extension and publishes it to the registry, where it appears in **`zed: extensions`**.

### Step 0 — Check Zed's publishing prerequisites (important)

Read the official prerequisites before preparing the PR: [Publishing Prerequisites](https://github.com/zed-industries/zed/blob/main/docs/src/extensions/publishing/prerequisites.md), [Publishing Guide](https://github.com/zed-industries/zed/blob/main/docs/src/extensions/publishing/publishing-guide.md), and [License Requirements](https://github.com/zed-industries/zed/blob/main/docs/src/extensions/publishing/license-requirements.md).

- **License:** MIT is on Zed's accepted license list. The `LICENSE` file must be at the extension root (it is) and the repository must be public. Missing/mismatched licenses fail CI.
- **ID and version:** the extension ID must be unique, kebab-case, must not contain `zed` or `extension`, and must indicate what the extension provides. `easylog` passes the naming rules; verify it is still free in `extensions.toml` before submitting. The version must match `extension.toml` at the submitted commit.
- **PR rules:** every PR must add or update **exactly one** extension; you may have at most **3 open PRs** at a time; respond to maintainer feedback within **3 weeks** or the PR is closed. Forking under your personal GitHub account (not an organization) is recommended.
- **Test at the submitted commit:** install the extension in Zed from the exact commit you are submitting and verify it works.
- **Language-server policy gap to resolve first:** Zed's prerequisites for language-server extensions say to identify the extension with a suffix such as `-lsp` or `-language-server` and **"Do not bundle a language server with the extension. Download it or check for it in the user's environment."** EasyLog currently embeds `easylog-server.cjs` and `easylog-runner.cjs` inside the WASM via `include_bytes!` so it works without downloading anything at runtime. Before opening the registry PR, you should either:
  1. **Refactor the Zed adapter** to fetch the server/runner bundles from GitHub Releases (or another HTTPS host) into the extension work directory on first launch, and rename the registry ID (for example `easylog-lsp`) if maintainers require the suffix; or
  2. **Ask maintainers first** in a discussion/issue or draft PR whether the embedded-bundle approach can be accepted as a documented exception. Maintenance decisions are at their discretion.

  Local dev installation (`zed: install dev extension`) is unaffected either way. Address this before investing in a registry PR, because it can otherwise be closed during review.

### Step 1 — Prepare the extension repository

1. Bump the version in `extension.toml` and `Cargo.toml` (both currently `0.1.0`).
2. Rebuild and test locally:

   ```sh
   npm --prefix server ci
   npm run build
   cargo build --release --target wasm32-wasip2
   cp target/wasm32-wasip2/release/easylog.wasm extension.wasm
   ```

   Install it in Zed as a dev extension and confirm logs, hover, errors, start/stop, Python, Lua, Bash, PHP, C/C++, Java, Kotlin, Go, Swift, and Rust all work.
3. Commit and push the release commit to your public repository on a branch (for example `main`), and tag it:

   ```sh
   git add -A
   git commit -m "Release 0.1.0"
   git tag v0.1.0
   git push origin main --tags
   ```

   The commit must be present on a branch (not only a detached commit). The submodule URL must be HTTPS.

### Step 2 — Fork and clone the extensions registry

Fork [`zed-industries/extensions`](https://github.com/zed-industries/extensions) to your personal GitHub account (for example `https://github.com/mohamedtharwat000/extensions`), then:

```sh
git clone https://github.com/mohamedtharwat000/extensions.git
cd extensions
git submodule init
git submodule update
git checkout -b add-easylog
```

### Step 3 — Add EasyLog as a submodule

```sh
git submodule add https://github.com/mohamedtharwat000/easylog extensions/easylog
git add extensions/easylog
```

The submodule must use an HTTPS URL (not `git@github.com:...`), and the repository must be public.

### Step 4 — Register it in `extensions.toml`

Add this entry to the top-level `extensions.toml` in the `extensions` repository:

```toml
[easylog]
submodule = "extensions/easylog"
version = "0.1.0"
```

- `version` must equal `version` in `extension.toml` at the commit checked out in the submodule.
- If the extension lived in a subdirectory of the repository, add a `path = "..."` field pointing at the extension folder. EasyLog is at the repository root, so no `path` is needed.

### Step 5 — Sort and run the registry checks

```sh
pnpm sort-extensions
```

This sorts `extensions.toml` and `.gitmodules`. If you do not have `pnpm`, install it first (`corepack enable` or `npm install -g pnpm`). Running the repository's test/lint scripts (see its README/CI) before pushing is recommended.

### Step 6 — Commit, push, and open the PR

```sh
git add .gitmodules extensions.toml extensions/easylog
git commit -m "Add EasyLog extension"
git push -u origin add-easylog
```

Open a pull request from `mohamedtharwat000:add-easylog` to `zed-industries/extensions:main`. In the PR description, briefly explain what EasyLog does, confirm the MIT license, and mention the tested commit. If you have not resolved the bundling policy in Step 0, state your plan there before maintainers ask.

- Review timing: first feedback can take a few weeks and sometimes up to a month or two; respond to feedback within 3 weeks to keep the PR open.
- After the PR is merged, CI packages the extension and publishes it to the Zed extension registry. Users then find it in **`zed: extensions`** and install it with one click. The registry listing URL follows `https://zed.dev/extensions/easylog`.

### Step 7 — Publish an update later

1. In the EasyLog repository, bump `version` in `extension.toml` and `Cargo.toml` (and `package.json` if also releasing on VS Code), rebuild, commit, push to `main`, and tag the release (`v0.2.0`).
2. In your fork of `zed-industries/extensions`:

   ```sh
   git checkout main
   git pull
   git checkout -b update-easylog-0.2.0
   cd extensions/easylog
   git fetch --tags
   git checkout v0.2.0
   cd ../..
   ```

3. Update the version in the top-level `extensions.toml`:

   ```toml
   [easylog]
   submodule = "extensions/easylog"
   version = "0.2.0"
   ```

4. Sort, commit, push, and open a new PR (again: one extension per PR):

   ```sh
   pnpm sort-extensions
   git add extensions/easylog extensions.toml
   git commit -m "Update EasyLog to 0.2.0"
   git push -u origin update-easylog-0.2.0
   ```

## Release checklist

Use this order when releasing to both stores:

1. Bump the version in `package.json`, `extension.toml`, `Cargo.toml`, and (if you keep one) `CHANGELOG.md`. Update `Cargo.lock` via `cargo build`.
2. Run `npm run typecheck`, `npm test`, `npm run test:vscode`, and test manually in both editors.
3. `npm run build`; rebuild the WASM (`cargo build --release --target wasm32-wasip2` and copy to `extension.wasm`); `npm run package` to produce the VSIX.
4. Commit, push `main`, and tag the release (`vX.Y.Z`).
5. VS Code: `npx --yes @vscode/vsce publish` (or run the Trusted Publishing workflow, or upload the VSIX manually). Verify the listing and install from the Marketplace.
6. Zed: update the submodule commit and `extensions.toml` version in your `extensions` fork, run `pnpm sort-extensions`, and open/update the PR.
7. Verify the live listings in both editors and close the milestone.
