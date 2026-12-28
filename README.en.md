# Minigit

[Español](README.md) · **English**

Desktop app for Windows and Linux that keeps your repositories identical across all your git accounts: GitHub, GitLab and Forgejo (such as Codeberg). You run `git push` and Minigit copies it to all of them. From the same app you move projects from one account to another, clone them, archive them, make them private or delete them, without opening any service's website.

It runs on your computer, in the background, with an icon next to the clock. There is no intermediate server: your tokens and your code only leave your computer to go to your own accounts.

## Documentation

The documents are in Spanish.

- [User guide](docs/guia.md): every screen and what you can do on it, with common problems.
- [How it works](docs/como-funciona.md): what happens on each push, catching up, what it stores, security and how it is built.
- [Tokens](docs/tokens.md): how to create the GitHub and GitLab tokens step by step, and the exact permissions each one needs.

## What it does

- **One push, every account.** Each Minigit project has a copy in every account. Your folder pushes to Minigit and Minigit replicates it to all of them at once. If one does not respond, it retries on its own; if one has different changes, it overwrites nothing and lets you choose.
- **Home, your projects dashboard.** One tab with the projects Minigit manages, one per connected account (those that are still only there) and one with projects shared with you. Select one or several and choose what to do:
  - *Move to Minigit*: creates it in your other accounts with all its content (branches and tags) and keeps them identical from then on. With many at once it works in the background.
  - *Clone* to your working folder, *Open on the web*, *Archive* / *Unarchive*, *Make private* / *Make public*, *Hide* / *Show*.
  - *Delete*: really deletes it in all its accounts and in Minigit, for example to clean up old repositories. It asks for your delete key and never touches the folders on your computer.
  - Only the actions that apply to the selection are shown.
- **Each project's page.** Branches and their state in each account, code, commits, tags, issues, pull requests, people with access and settings (name, description, visibility, default branch, archived), all across every account at once.
- **This computer.** The git projects on your computer and where each one pushes. One click to *Connect to Minigit*. Each project has its own page with:
  - its changes (and what changed in each file), plus commit and push;
  - pull and the latest commits;
  - and branches: switch, create, merge into main with a preview and conflicts, and delete.
- **Accounts.** Add each account with its token; the app tells you how to create it and opens the page for you. It checks each token's permissions and, if one is missing, tells you which and where to set it in that service. You can have several accounts on the same service.
- **Activity.** Everything that has happened: each replicated push, conversions, changes made from the app, deletions and problems.
- **Settings.** Your working folder, your commit signature, the delete key, start with Windows and appearance.
- **Notifications and updates.** It warns you next to the clock if a change does not reach an account or if a new version is available, which installs with one button.

## Installation

1. Download `Minigit.exe` from the latest version, in this repository's *Releases* section.
2. Open it once. It installs for your user (no administrator rights needed), creates shortcuts in the Start menu and on the desktop, and is set to start when you sign in.
3. It opens in its own window. When you close it, it keeps running in the background: the icon next to the clock opens it again.

Requires Windows 10 or 11 and git.

On **Ubuntu or Debian** (64-bit), download the `.deb` from the latest version and run `sudo apt install ./minigit_*_amd64.deb`. There is no tray icon on Linux: alerts are desktop notifications, and you quit Minigit from Settings.

## First steps

1. **Accounts → Add account**, and choose the service. The window opens the page to create the token and tells you what to tick:
   - GitHub: a classic token with `repo` and `workflow`, plus `delete_repo` if you want to delete repositories from Minigit.
   - GitLab: a token with `api` and `write_repository` (already ticked).
   - Forgejo / Codeberg: read and write on `repository` and `issue`, and read on `user` and `organization`.

   The full walkthrough is in [Tokens](docs/tokens.md).
2. **Settings → Working folder**: the folder where you keep your projects.
3. **Home → your account's tab**: select the projects (or *Select all*) and click *Move to Minigit*.
4. **This computer**: connect the folders on your computer to Minigit. From then on you work as usual: `git commit` and `git push`.

## How it works, in short

| What happens on push | State | What Minigit does |
| --- | --- | --- |
| Every account accepts the change | Up to date | Nothing else |
| An account does not respond | Pending | Retries on its own every minute until it gets through |
| An account has commits the others do not | Diverged | Overwrites nothing: shows you the differences and you choose which one wins |

- **Changes made directly on a service** (for example, a merge on GitHub's website): Minigit checks every 10 minutes for anything new and copies it to the other accounts.
- **With Minigit closed** your push is not lost: it is replicated as soon as you open it again.
- **Archived projects** do not accept changes, and Minigit rejects the push telling you how to unarchive it.
- **It never rewrites history**: it does not accept force pushes or delete anything without asking you.

More detail in [How it works](docs/como-funciona.md).

## Deleting repositories

*Delete*, on Home, removes a project in all its accounts and then in Minigit (or a repository of yours that only exists in one account). To prevent mistakes:

- It asks for your **delete key**, which you set once in *Settings*. Only an encrypted hash of it is stored, and after five failed attempts it locks for five minutes.
- Before deleting it shows exactly what will be deleted and where.
- It deletes one account after another and stops at the first failure, so a project is never left half deleted without you knowing.
- The folders on your computer are not touched.

On GitHub deletion is immediate and permanent, and the token needs the `delete_repo` permission. On gitlab.com the project can be restored for 30 days.

## Updates

Minigit checks for a new version at startup and then once a day. If there is one, it tells you next to the clock and in the app, with an *Update* button: it downloads the new version, checks that it is the published one (its SHA-256 hash) and reinstalls itself. You can also check manually with *Check for updates*, at the bottom of the menu.

## What it stores and where

Everything lives in `%LOCALAPPDATA%\Minigit`:

- `repos`: one repository per project.
- `minigit.db`: projects, their state and activity.
- `secrets`: your tokens, encrypted with Windows data protection (only your Windows user can decrypt them).
- `delete-key.json`: the hash of your delete key (never the key).
- `minigit.log`: the log, in case something fails.

The app is installed in `%LOCALAPPDATA%\Programs\Minigit`.

## Security and privacy

- Minigit only listens on your own computer (127.0.0.1) and the window signs in with a one-time code.
- Each token is only used with its own service and is never written to your folders: to clone a private repository it is passed to git only for that clone.
- The only thing Minigit checks on its own, apart from your services, is whether there is a new version.
- Releases are built on GitHub Actions from this code and published manually; the app only installs an `.exe` whose hash matches the published one.

## Development

You need Node.js 24 and git.

```text
npm install
npm run desktop       the desktop app from source
npm run check         types and all tests
npm run ui            the full interface in a headless browser
npm run ataques       attack tests (bad input, concurrency, crashes)
npm run exe           builds dist/Minigit.exe
npm run deb           on Linux, builds dist/minigit_<version>_amd64.deb
npm run exe:check     tests the built executable
```

The code follows a hexagonal architecture: the domain and use cases do not depend on any specific service. Each service is an independent connector, and an architecture test fails if any layer breaks its rules.

### Publishing a release

1. Change `version` in `package.json`.
2. `git commit`, `git tag vX.Y.Z` and `git push origin main vX.Y.Z`.
3. GitHub Actions runs the tests, builds and tests the `.exe`, and leaves the release as a draft.
4. Review it and publish it: installed copies will be notified of the new version.

## License

[MIT](LICENSE).

Created by Sergio Bernabé.
