# Bookmark Sync

A browser extension for Chrome and other Chromium-based browsers (Brave, Edge, Vivaldi, Helium and so on) that syncs **bookmarks** between all your computers, in every direction, using a **private GitHub repo** that you own. No other services are involved, and everything stored on GitHub is end-to-end encrypted.

It was first written for the Helium browser, which has no built-in sync, but it works in any Chromium browser (version 116 or newer).

Add, change, move or delete a bookmark on any PC, and the other PCs get the change within a few minutes. There is no "main" PC.

Only bookmarks are synced. Use a password manager of your choice for passwords.

## How it keeps your bookmarks private

- You pick a **sync passphrase**. Each PC turns it into an encryption key (PBKDF2 with 600,000 rounds, then HKDF). Your bookmarks are encrypted with AES-256-GCM before they leave the PC.
- GitHub only ever stores one encrypted file. Without your passphrase it is unreadable, even to GitHub or to someone who has your token.
- You type the passphrase once per PC. After that, the PC keeps only the derived key, never the passphrase itself.
- The setup code holds your GitHub details, encrypted with your passphrase.
- The GitHub token is stored on each PC. Make it a fine-grained token that can reach **only** the sync repo.
- If you forget the passphrase, you can't read the old sync file. Your bookmarks are still on your PCs, though, so you can start over with a new repo.

## One-time setup on GitHub (about 3 minutes)

1. Create a new repository at https://github.com/new. Name it something like `bookmark-sync-data`, choose **Private**, and leave it empty.
2. Create a token at https://github.com/settings/personal-access-tokens/new:
   - Token name: `bookmark-sync`. Expiration: whatever you like (up to 1 year; you'll paste a new one when it expires).
   - Repository access: **Only select repositories**, then pick `bookmark-sync-data`.
   - Permissions, under Repository permissions: **Contents: Read and write**. Leave everything else off.
   - Click Generate and copy the token (it starts with `github_pat_`).

## Install on the first PC

1. Export your bookmarks first, just in case: open `chrome://bookmarks`, click the ⋮ menu, then **Export bookmarks**.
2. Download this repo (**Code → Download ZIP**, or `git clone`) and keep the folder somewhere permanent, for example `~/bookmark-sync`. The browser loads the extension from that folder.
3. In your browser, open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked**, and choose the folder.
4. Pin the extension: click the puzzle icon, then the pin.
5. Click the extension icon, then **Settings**. Fill in your GitHub username, the repo name and the token. Click **Test connection**, then **Save**.
6. Click the icon again, choose a **sync passphrase**, and click **Start syncing**.

## Install on PC 2 and PC 3 (about a minute each)

1. On the first PC, open **Settings** and click **Show setup code**, then **Copy**. Send the code to yourself any way you like. It's encrypted with your passphrase, so on its own it's useless.
2. On the new PC, do steps 1 to 4 above (export, download, Load unpacked, pin).
3. Click the icon, paste the setup code, type the same sync passphrase, and click **Set up this PC**.

That's it. The new PC downloads all your bookmarks, and its own bookmarks are merged in. Exact duplicates (same folder, title and address) are matched instead of copied.

## Daily use

There's nothing to do. Syncing runs every 5 minutes, about 30 seconds after you change a bookmark, and when the browser starts. The popup shows when it last synced, and has a **Sync now** button.

Each sync that changes something becomes a commit in your repo, so you can roll back the file from GitHub's history if something goes wrong.

## Duplicate bookmarks are removed automatically

If the same address is bookmarked more than once, on one PC or across PCs, every sync keeps **one** copy and deletes the others on all your PCs.

**Which copy is kept:** the one you'd see first.
1. The Bookmarks bar comes before Other bookmarks, which comes before Mobile bookmarks.
2. A bookmark directly in a folder beats one inside a subfolder.
3. Within the same folder, the higher one in the list wins.

The title doesn't matter, only the address. Small differences such as `https://Site.com` and `https://site.com/` count as the same address. Different pages, or the same page with a different `?query`, `#section`, or `http` instead of `https`, are kept as separate bookmarks.

Every PC applies the same rule to the same data, so they all keep the same copy. The removals sync like normal deletes. The popup shows how many duplicates have been removed.

Folders that end up empty are left in place. To turn this off, untick **Remove duplicate bookmarks** in Settings.

The first sync on a PC with lots of bookmarks may remove many duplicates at once. That's a good reason to export your bookmarks first, as the install steps say. GitHub's commit history also lets you roll back.

## How conflicts are handled

- Every bookmark gets a hidden id that is shared by all PCs. A sync is a 3-way merge between this PC's last-synced state, its current bookmarks, and the copy on GitHub.
- If only one PC changed a bookmark, that change wins. If two did, the newer change wins.
- If you add a bookmark into a folder that another PC deleted, it is moved to **Other bookmarks** instead of being lost.
- If two PCs write at the same moment, GitHub rejects the second write, and that PC merges again and retries.

## Known limits of version 0.4

- Installing means "Load unpacked" from a folder, and the browser may remind you that developer-mode extensions are on. That's expected for an extension that isn't from a web store.
- Only bookmarks are synced, not history, tabs or settings.
- Everything was tested against a fake GitHub server, not yet against real GitHub (see Tests below).

## Tests

- `node --test test/unit.test.mjs` covers the merge logic (three simulated PCs, deletes, conflicts, cycles, duplicate removal) and the encryption.
- `node test/e2e.cjs` needs Playwright. It runs three real Chromium browsers with the extension against a fake GitHub API, and checks joining with a setup code, duplicate removal across PCs, merging without duplicates, propagating deletes, renames and new bookmarks across all three, wrong-passphrase rejection, and that no plaintext reaches the server.

## Sponsor

If Bookmark Sync is useful to you, you can support it on [GitHub Sponsors](https://github.com/sponsors/jgalvez21). ♥

## License

MIT. See [LICENSE](LICENSE).
